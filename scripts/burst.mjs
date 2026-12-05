#!/usr/bin/env node
/**
 * Burst load generator for the evaluation pipeline (the KEDA autoscaling demo).
 *
 * Creates an evaluation batch through the public API, generates N small mock answer-sheet PDFs
 * in memory, uploads them, starts the batch, and (with --watch) reports progress and throughput.
 * It uses the same endpoints as the web app, so the demo exercises the real system end to end.
 *
 *   BURST_EMAIL=faculty@example.com BURST_PASSWORD='...' \
 *     npm run burst -- --sheets 300 --poison 2 --illegible 5 --watch
 *
 *   npm run burst -- --out ./mock-sheets --sheets 20      only write the PDFs (no API calls),
 *                                                          e.g. to drag them into the UI
 *
 * Credentials come from environment variables, never arguments, so the password does not end up
 * in shell history or the process list. The account must be FACULTY or ADMIN.
 *
 * The PDFs are meant for LLM_PROVIDER=mock, which ignores the content except for these markers:
 *   MOCK:TRANSIENT  every attempt fails → retries → dead-letter queue → FAILED  (--poison)
 *   MOCK:ILLEGIBLE  answers flagged illegible → NEEDS_REVIEW                    (--illegible)
 *
 * No dependencies: Node 22's built-in fetch, FormData and Blob.
 */
import { mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';

const USAGE = `Usage: npm run burst -- [options]

  --sheets <n>       number of answer sheets (default 300)
  --poison <n>       sheets that always fail, to show retries and the DLQ (default 0)
  --illegible <n>    sheets the mock flags as illegible → NEEDS_REVIEW (default 0)
  --paper <id>       approved paper to evaluate (default: the newest approved paper)
  --base-url <url>   where the app is served (default $BURST_BASE_URL or http://localhost:8080)
  --title <text>     batch title (default "Load test – <n> sheets – <time>")
  --prefix <text>    roll-number prefix; files are <prefix>0001.pdf ... (default MOCK)
  --chunk <n>        files per upload request, at most the service's UPLOAD_MAX_FILES (default 50)
  --upload-only      create and fill the batch but do not start it (start it from the UI)
  --watch            after starting, print progress every 5 s and a throughput summary
  --out <dir>        only write the PDFs to <dir>; no login, no API calls
  --help             show this help

Environment: BURST_EMAIL, BURST_PASSWORD (FACULTY or ADMIN account), optional BURST_BASE_URL.`;

// ── Arguments ─────────────────────────────────────────────────────────────────────────────

function fail(message) {
  process.stderr.write(`burst: ${message}\n`);
  process.exit(1);
}

let args;
try {
  ({ values: args } = parseArgs({
    options: {
      sheets: { type: 'string', default: '300' },
      poison: { type: 'string', default: '0' },
      illegible: { type: 'string', default: '0' },
      paper: { type: 'string' },
      'base-url': { type: 'string' },
      title: { type: 'string' },
      prefix: { type: 'string', default: 'MOCK' },
      chunk: { type: 'string', default: '50' },
      'upload-only': { type: 'boolean', default: false },
      watch: { type: 'boolean', default: false },
      out: { type: 'string' },
      help: { type: 'boolean', default: false },
    },
    strict: true,
  }));
} catch (error) {
  fail(`${error.message}\n\n${USAGE}`);
}
if (args.help) {
  process.stdout.write(`${USAGE}\n`);
  process.exit(0);
}

function intArg(name, min, max) {
  const value = Number(args[name]);
  if (!Number.isInteger(value) || value < min || value > max) {
    fail(`--${name} must be a whole number from ${min} to ${max}`);
  }
  return value;
}

const sheetCount = intArg('sheets', 1, 10_000);
const poisonCount = intArg('poison', 0, sheetCount);
const illegibleCount = intArg('illegible', 0, sheetCount - poisonCount);
const chunkSize = intArg('chunk', 1, 500);
// Roll numbers must match the service's pattern; 4+ digits keep the files in order.
const prefix = args.prefix.toUpperCase();
const digits = Math.max(4, String(sheetCount).length);
if (!/^[A-Z0-9][A-Z0-9._-]{0,20}$/.test(prefix)) {
  fail('--prefix may contain only letters, digits, ".", "_" and "-"');
}
const baseUrl = (args['base-url'] ?? process.env.BURST_BASE_URL ?? 'http://localhost:8080').replace(
  /\/+$/,
  '',
);

// ── Mock answer sheets ────────────────────────────────────────────────────────────────────

/**
 * A minimal, valid one-page PDF with the given lines of text. Written by hand because the
 * mock provider only checks the "%PDF-" signature and searches the raw bytes for its markers,
 * which therefore must appear unencoded in the content stream.
 */
function makePdf(lines) {
  const escape = (text) => text.replace(/[\\()]/g, (c) => `\\${c}`);
  const content = [
    'BT /F1 12 Tf 16 TL 72 750 Td',
    ...lines.map((line) => `(${escape(line)}) Tj T*`),
    'ET',
  ].join('\n');
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] ' +
      '/Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>',
    `<< /Length ${Buffer.byteLength(content, 'latin1')} >>\nstream\n${content}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ];

  let pdf = '%PDF-1.4\n';
  const offsets = [];
  objects.forEach((body, i) => {
    offsets.push(Buffer.byteLength(pdf, 'latin1'));
    pdf += `${i + 1} 0 obj\n${body}\nendobj\n`;
  });
  const xrefOffset = Buffer.byteLength(pdf, 'latin1');
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  pdf += offsets.map((offset) => `${String(offset).padStart(10, '0')} 00000 n \n`).join('');
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
  return Buffer.from(pdf, 'latin1');
}

/** Indices of `count` sheets spread evenly over the batch, skipping ones already taken. */
function spread(count, total, taken) {
  const picked = new Set();
  for (let k = 0; k < count; k++) {
    let i = Math.floor(((k + 0.5) * total) / count);
    while (taken.has(i) || picked.has(i)) i = (i + 1) % total;
    picked.add(i);
  }
  return picked;
}

function buildSheets() {
  const poison = spread(poisonCount, sheetCount, new Set());
  const illegible = spread(illegibleCount, sheetCount, poison);
  const answers = [
    'Q1. A process is a program in execution; a thread is a unit of execution within it.',
    'Q2. Deadlock needs mutual exclusion, hold and wait, no preemption and circular wait.',
    'Q3. Paging splits memory into fixed-size frames, which avoids external fragmentation.',
  ];
  return Array.from({ length: sheetCount }, (_, i) => {
    const rollNo = `${prefix}${String(i + 1).padStart(digits, '0')}`;
    const kind = poison.has(i) ? 'poison' : illegible.has(i) ? 'illegible' : 'normal';
    const marker = { poison: 'MOCK:TRANSIENT', illegible: 'MOCK:ILLEGIBLE', normal: null }[kind];
    const lines = [
      'YourSarthi mock answer sheet (generated by scripts/burst.mjs)',
      `Roll number: ${rollNo}`,
      '',
      ...answers,
      ...(marker ? ['', marker] : []),
    ];
    return { rollNo, kind, filename: `${rollNo}.pdf`, data: makePdf(lines) };
  });
}

// ── API client ────────────────────────────────────────────────────────────────────────────

class ApiError extends Error {}

let accessToken = null;

async function login() {
  const email = process.env.BURST_EMAIL;
  const password = process.env.BURST_PASSWORD;
  if (!email || !password) {
    fail('set BURST_EMAIL and BURST_PASSWORD (a FACULTY or ADMIN account)');
  }
  const data = await request('POST', '/api/v1/auth/login', { json: { email, password } }, false);
  accessToken = data.accessToken;
  return data.user;
}

/** Calls the API and unwraps the { success, data } envelope; logs in again once on a 401. */
async function request(method, path, { json, form } = {}, authenticated = true) {
  const headers = {};
  if (authenticated) headers.Authorization = `Bearer ${accessToken}`;
  if (json) headers['Content-Type'] = 'application/json';

  let response;
  try {
    response = await fetch(`${baseUrl}${path}`, {
      method,
      headers,
      body: json ? JSON.stringify(json) : form,
    });
  } catch (error) {
    throw new ApiError(`cannot reach ${baseUrl} (${error.cause?.code ?? error.message})`);
  }

  // Access tokens expire after ~15 minutes, which a long --watch can outlive.
  if (response.status === 401 && authenticated) {
    await login();
    return request(method, path, { json, form }, true);
  }

  const body = await response.json().catch(() => null);
  if (!response.ok || !body?.success) {
    const error = body?.error;
    const details = error?.details ? `\n  details: ${JSON.stringify(error.details)}` : '';
    throw new ApiError(
      `${method} ${path} → HTTP ${response.status}` +
        (error ? ` ${error.code}: ${error.message}${details}` : ''),
    );
  }
  return body.data;
}

const sleep = (ms) => new Promise((resolveSleep) => setTimeout(resolveSleep, ms));
const evaluations = '/api/v1/evaluations';

async function pickPaper() {
  if (args.paper) return { id: args.paper, title: args.paper };
  const { papers } = await request('GET', '/api/v1/assessment/papers?status=APPROVED');
  const paper = papers.find((p) => p.questionCount > 0);
  if (!paper) {
    fail('no approved question paper found; approve one in the UI first, or pass --paper <id>');
  }
  return paper;
}

async function waitForRubric(batchId) {
  const deadline = Date.now() + 5 * 60_000;
  let reported = false;
  for (;;) {
    const { batch } = await request('GET', `${evaluations}/batches/${batchId}`);
    if (batch.rubricStatus === 'READY') return;
    if (batch.rubricStatus === 'FAILED') {
      fail(
        `rubric generation failed: ${batch.rubricError ?? 'unknown error'}\n` +
          `  Fix or regenerate it in the UI (${baseUrl}/evaluations/${batchId}), then start the batch there.`,
      );
    }
    if (!reported) {
      log('waiting for the AI rubric (needs at least one evaluation worker running)...');
      reported = true;
    }
    if (Date.now() > deadline) {
      fail('rubric still not ready after 5 minutes; is an evaluation worker running?');
    }
    await sleep(2_000);
  }
}

async function upload(batchId, sheets) {
  let accepted = 0;
  const rejected = [];
  for (let i = 0; i < sheets.length; i += chunkSize) {
    const chunk = sheets.slice(i, i + chunkSize);
    const form = new FormData();
    for (const sheet of chunk) {
      form.append('files', new Blob([sheet.data], { type: 'application/pdf' }), sheet.filename);
    }
    const result = await request('POST', `${evaluations}/batches/${batchId}/sheets`, { form });
    accepted += result.accepted.length;
    rejected.push(...result.rejected);
    log(`uploaded ${Math.min(i + chunkSize, sheets.length)}/${sheets.length}`);
  }
  for (const r of rejected) log(`  rejected ${r.filename}: ${r.reason}`);
  return accepted;
}

// ── Progress ──────────────────────────────────────────────────────────────────────────────

const started = Date.now();
function log(message) {
  const seconds = ((Date.now() - started) / 1000).toFixed(0).padStart(4);
  process.stdout.write(`[${seconds}s] ${message}\n`);
}

function formatDuration(ms) {
  const total = Math.round(ms / 1000);
  return total >= 60 ? `${Math.floor(total / 60)}m ${total % 60}s` : `${total}s`;
}

async function watch(batchId, queuedAt, total) {
  let finished = false;
  let last = null;
  let firstDoneAt = null;
  const summary = () => {
    if (!last) return;
    const done = last.EVALUATED + last.NEEDS_REVIEW + last.FAILED;
    const elapsed = Date.now() - queuedAt;
    const minutes = elapsed / 60_000;
    process.stdout.write(
      `\n${finished ? 'Batch drained' : 'Stopped watching'} after ${formatDuration(elapsed)}.\n` +
        `  sheets done:     ${done}/${total} (evaluated ${last.EVALUATED}, ` +
        `needs review ${last.NEEDS_REVIEW}, failed ${last.FAILED})\n` +
        (firstDoneAt
          ? `  first result:    ${formatDuration(firstDoneAt - queuedAt)} after start\n`
          : '') +
        `  throughput:      ${minutes > 0 ? (done / minutes).toFixed(1) : '0'} sheets/minute\n` +
        `  open in the UI:  ${baseUrl}/evaluations/${batchId}\n`,
    );
  };
  process.once('SIGINT', () => {
    summary();
    process.stdout.write('  (the batch keeps running; only this script stopped)\n');
    process.exit(0);
  });

  for (;;) {
    const { batch } = await request('GET', `${evaluations}/batches/${batchId}`);
    const c = batch.counts;
    last = c;
    const done = c.EVALUATED + c.NEEDS_REVIEW + c.FAILED;
    if (done > 0 && !firstDoneAt) firstDoneAt = Date.now();
    log(
      `waiting ${String(c.QUEUED).padStart(4)} · processing ${String(c.PROCESSING).padStart(3)} · ` +
        `evaluated ${String(c.EVALUATED).padStart(4)} · review ${String(c.NEEDS_REVIEW).padStart(3)} · ` +
        `failed ${String(c.FAILED).padStart(3)}`,
    );
    if (c.UPLOADED + c.QUEUED + c.PROCESSING === 0) {
      finished = true;
      summary();
      return;
    }
    await sleep(5_000);
  }
}

// ── Main ──────────────────────────────────────────────────────────────────────────────────

async function main() {
  const sheets = buildSheets();
  const special = `${poisonCount} poison, ${illegibleCount} illegible`;

  if (args.out) {
    const dir = resolve(args.out);
    await mkdir(dir, { recursive: true });
    await Promise.all(sheets.map((s) => writeFile(join(dir, s.filename), s.data)));
    log(`wrote ${sheets.length} mock sheets (${special}) to ${dir}`);
    return;
  }

  const user = await login();
  log(`logged in at ${baseUrl} as ${user.email} (${user.role})`);

  const paper = await pickPaper();
  const time = new Date().toTimeString().slice(0, 5);
  const title = args.title ?? `Load test – ${sheetCount} sheets – ${time}`;
  const { batch } = await request('POST', `${evaluations}/batches`, {
    json: { paperId: paper.id, title },
  });
  log(`created batch "${title}" for paper "${paper.title}" (${batch.id})`);

  await waitForRubric(batch.id);
  log('rubric ready');

  const accepted = await upload(batch.id, sheets);
  log(`${accepted} sheets uploaded (${special})`);

  if (args['upload-only']) {
    log(`not started (--upload-only): ${baseUrl}/evaluations/${batch.id}`);
    return;
  }

  const queuedAt = Date.now();
  const { queued } = await request('POST', `${evaluations}/batches/${batch.id}/start`);
  log(`started: ${queued} sheets queued; watch the workers with: kubectl get pods -w`);

  if (args.watch) await watch(batch.id, queuedAt, queued);
  else log(`follow it in the UI: ${baseUrl}/evaluations/${batch.id}`);
}

main().catch((error) => {
  if (error instanceof ApiError) fail(error.message);
  throw error;
});
