#!/usr/bin/env node
/**
 * Fills a running stack with demo data, so every feature can be shown without typing anything:
 *
 *   npm run seed:demo                 (with `docker compose --profile apps up -d` running)
 *
 * 1. Accounts (via the Identity database, since no API sets roles): an admin, two faculty
 *    members and four students, all with the same demo password.
 * 2. A question bank for CS816 Software Production Engineering, with course outcomes, Bloom
 *    levels, difficulty, model answers and rubrics.
 * 3. Question papers in every moderation state: approved, waiting for review (one for each
 *    faculty member), changes requested, and a draft.
 * 4. AI evaluation for the approved paper:
 *      "Section A": graded, five sheets approved, one mark overridden by faculty, one sheet
 *                   flagged illegible (NEEDS_REVIEW), the rest waiting for review;
 *      "Section B": sheets uploaded but NOT started, so the demo can press "Start" and watch
 *                   the queue, the worker and the live progress.
 *
 * Everything except the accounts goes through the public API (the same calls as the web app).
 * Safe to rerun: existing items are found by title or text and only missing steps are done.
 * To start over completely: `docker compose --profile apps down -v`, then up again and reseed.
 *
 * No dependencies: Node 22's built-in fetch, FormData and Blob.
 */
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { parseArgs } from 'node:util';

const USAGE = `Usage: npm run seed:demo -- [options]

  --base-url <url>   where the app is served (default $SEED_BASE_URL, else
                     http://localhost:$WEB_PORT, else http://localhost:8080)
  --skip-users       do not create/reset the demo accounts (they must already exist)
  --no-grade         upload Section A but do not grade it (no worker needed)
  --help             show this help

Environment: DEMO_PASSWORD (default "${'yoursarthi-demo'}") is set on every demo account.
The root .env is read automatically (WEB_PORT, IDENTITY_DB_PASSWORD).`;

function fail(message) {
  process.stderr.write(`seed:demo: ${message}\n`);
  process.exit(1);
}

let args;
try {
  ({ values: args } = parseArgs({
    options: {
      'base-url': { type: 'string' },
      'skip-users': { type: 'boolean', default: false },
      'no-grade': { type: 'boolean', default: false },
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

const baseUrl = (
  args['base-url'] ??
  process.env.SEED_BASE_URL ??
  `http://localhost:${process.env.WEB_PORT || '8080'}`
).replace(/\/+$/, '');
const password = process.env.DEMO_PASSWORD || 'yoursarthi-demo';

// ── Demo cast ─────────────────────────────────────────────────────────────────────────────
// Keep in sync with DEMO_USERS in services/identity-service/scripts/seed-demo-users.ts.

const USERS = {
  admin: { email: 'admin@yoursarthi.test', name: 'Neha Kulkarni', role: 'ADMIN' },
  priya: { email: 'priya.sharma@yoursarthi.test', name: 'Dr. Priya Sharma', role: 'FACULTY' },
  arjun: { email: 'arjun.mehta@yoursarthi.test', name: 'Dr. Arjun Mehta', role: 'FACULTY' },
  ananya: { email: 'ananya.rao@yoursarthi.test', name: 'Ananya Rao', role: 'STUDENT' },
  rohan: { email: 'rohan.gupta@yoursarthi.test', name: 'Rohan Gupta', role: 'STUDENT' },
  kavya: { email: 'kavya.nair@yoursarthi.test', name: 'Kavya Nair', role: 'STUDENT' },
  vikram: { email: 'vikram.singh@yoursarthi.test', name: 'Vikram Singh', role: 'STUDENT' },
};

const COURSE = 'CS816';

// ── Question bank ─────────────────────────────────────────────────────────────────────────
// `key` is only used inside this script to refer to questions; the API never sees it.

const PRIYA_QUESTIONS = [
  {
    key: 'devops',
    coCode: 'CO1',
    bloomLevel: 'L2',
    difficulty: 'EASY',
    maxMarks: 2,
    text: 'What is DevOps? State two of its goals.',
    modelAnswer:
      'DevOps is a culture and set of practices that brings development and operations together ' +
      'to deliver software quickly and reliably. Goals: shorter lead time for changes and more ' +
      'frequent, lower-risk releases (also: faster recovery, shared ownership).',
    rubric: [
      { criterion: 'Defines DevOps as collaboration between development and operations', marks: 1 },
      { criterion: 'States two valid goals', marks: 1 },
    ],
  },
  {
    key: 'ci-cd',
    coCode: 'CO1',
    bloomLevel: 'L2',
    difficulty: 'EASY',
    maxMarks: 3,
    text: 'Differentiate between continuous integration, continuous delivery and continuous deployment.',
    modelAnswer:
      'CI: every commit is merged often and verified by an automated build and tests. Continuous ' +
      'delivery: every change that passes the pipeline is releasable, but production release is a ' +
      'manual decision. Continuous deployment: every passing change is released to production ' +
      'automatically.',
    rubric: [
      { criterion: 'Continuous integration explained', marks: 1 },
      { criterion: 'Continuous delivery explained (manual release gate)', marks: 1 },
      { criterion: 'Continuous deployment explained (automatic release)', marks: 1 },
    ],
  },
  {
    key: 'dockerfile',
    coCode: 'CO2',
    bloomLevel: 'L3',
    difficulty: 'MEDIUM',
    maxMarks: 5,
    text:
      'Write a multi-stage Dockerfile for a Node.js web service and explain why multi-stage ' +
      'builds produce smaller and safer images.',
    modelAnswer:
      'Stage 1 (node:22 AS build): COPY package*.json, RUN npm ci, COPY source, RUN npm run build. ' +
      'Stage 2 (node:22-slim): COPY --from=build the dist folder and production node_modules, ' +
      'USER node, EXPOSE 3000, CMD ["node","dist/server.js"]. The final image has no compilers, ' +
      'dev dependencies or source, so it is smaller and has a smaller attack surface; running as ' +
      'a non-root user limits damage if compromised.',
    rubric: [
      { criterion: 'Correct build stage (install, build)', marks: 2 },
      { criterion: 'Correct runtime stage copying only artefacts, non-root user', marks: 2 },
      { criterion: 'Explains size and security benefits', marks: 1 },
    ],
  },
  {
    key: 'blue-green',
    coCode: 'CO2',
    bloomLevel: 'L4',
    difficulty: 'MEDIUM',
    maxMarks: 5,
    text: 'Compare blue-green and canary deployments. When would you prefer each?',
    modelAnswer:
      'Blue-green runs two identical environments and switches all traffic at once; rollback is ' +
      'an instant switch back, but it needs double capacity. Canary shifts a small share of ' +
      'traffic to the new version and increases it while monitoring metrics; problems affect few ' +
      'users. Prefer blue-green for simple, fast cut-overs; canary for risky changes on large ' +
      'user bases where gradual validation matters.',
    rubric: [
      { criterion: 'Explains blue-green with rollback and cost', marks: 2 },
      { criterion: 'Explains canary with gradual traffic shift and monitoring', marks: 2 },
      { criterion: 'Sensible guidance on when to prefer each', marks: 1 },
    ],
  },
  {
    key: 'rolling-update',
    coCode: 'CO3',
    bloomLevel: 'L3',
    difficulty: 'MEDIUM',
    maxMarks: 5,
    text:
      'Explain how a Kubernetes Deployment performs a rolling update. What role do readiness ' +
      'probes, maxSurge and maxUnavailable play?',
    modelAnswer:
      'Changing the pod template creates a new ReplicaSet; the controller scales it up and the ' +
      'old one down step by step. maxSurge limits how many extra pods may exist, maxUnavailable ' +
      'how many may be missing. A new pod only receives traffic and counts as available once its ' +
      'readiness probe passes, so a broken version stalls the rollout instead of taking the ' +
      'service down; kubectl rollout undo reverts.',
    rubric: [
      { criterion: 'New ReplicaSet scaled up while old is scaled down', marks: 2 },
      { criterion: 'maxSurge and maxUnavailable explained', marks: 1.5 },
      { criterion: 'Readiness probes gate traffic and stall bad rollouts', marks: 1.5 },
    ],
  },
  {
    key: 'autoscaling',
    coCode: 'CO3',
    bloomLevel: 'L5',
    difficulty: 'HARD',
    maxMarks: 10,
    text:
      'Evaluate the Horizontal Pod Autoscaler (CPU-based) against KEDA (event-driven) for a ' +
      'worker that consumes jobs from a RabbitMQ queue. Justify which you would choose.',
    modelAnswer:
      'HPA scales on resource metrics such as CPU; an I/O-bound worker waiting on an AI API may ' +
      'use little CPU while the queue grows, so HPA reacts late or not at all, and it cannot ' +
      'scale to zero. KEDA scales on the queue length itself (messages per replica), reacts ' +
      'before latency builds up, and can scale to zero when idle, saving cost. KEDA is the better ' +
      'fit; it still creates an HPA underneath, so limits (max replicas, API rate limits) must be ' +
      'set carefully.',
    rubric: [
      { criterion: 'Explains HPA and why CPU is a poor signal for this worker', marks: 3 },
      { criterion: 'Explains KEDA queue-length scaling and scale to zero', marks: 3 },
      { criterion: 'Justified choice with trade-offs (limits, cost, rate limits)', marks: 4 },
    ],
  },
  {
    key: 'ansible-idempotency',
    coCode: 'CO4',
    bloomLevel: 'L2',
    difficulty: 'EASY',
    maxMarks: 3,
    text: 'What does idempotency mean in Ansible? Give one example.',
    modelAnswer:
      'Running a playbook many times leaves the system in the same state as running it once; ' +
      'tasks only change what is not already in the desired state. Example: the apt module with ' +
      'state=present installs nginx only if it is missing and reports "ok" otherwise.',
    rubric: [
      { criterion: 'Correct definition of idempotency', marks: 2 },
      { criterion: 'Valid example', marks: 1 },
    ],
  },
  {
    key: 'jenkins-pipeline',
    coCode: 'CO4',
    bloomLevel: 'L6',
    difficulty: 'HARD',
    maxMarks: 10,
    text:
      'Design a Jenkins CI/CD pipeline for a microservice application that is built into Docker ' +
      'images and deployed to Kubernetes. Describe each stage and how failures are handled.',
    modelAnswer:
      'Stages: checkout (webhook-triggered), install and lint, unit tests, build images tagged ' +
      'with the commit SHA, integration tests against containers, push to a registry, deploy to ' +
      'staging (kubectl/Helm/Ansible), smoke tests, manual approval, production rollout with ' +
      'rolling update and automatic rollback on failed health checks. Failures stop the pipeline, ' +
      'notify the team and never publish an image; credentials come from the Jenkins credential ' +
      'store.',
    rubric: [
      { criterion: 'Build, test and image stages in a sensible order', marks: 3 },
      { criterion: 'Registry push and deployment to Kubernetes', marks: 3 },
      { criterion: 'Failure handling, rollback and notifications', marks: 2 },
      { criterion: 'Secrets handled securely', marks: 2 },
    ],
  },
  {
    key: 'git-branching',
    coCode: 'CO2',
    bloomLevel: 'L1',
    difficulty: 'EASY',
    maxMarks: 2,
    text: 'Name four commonly used Git branch types in a feature-branch workflow.',
    modelAnswer: 'main (or master), develop, feature/*, release/* (also hotfix/*).',
    rubric: [{ criterion: 'Half a mark per correct branch type', marks: 2 }],
  },
  {
    key: 'elk',
    coCode: 'CO4',
    bloomLevel: 'L3',
    difficulty: 'MEDIUM',
    maxMarks: 5,
    text:
      'Explain how the ELK stack provides centralised logging for containerised services. ' +
      'Describe the role of each component.',
    modelAnswer:
      'Services log to stdout; a shipper (Filebeat/Logstash) collects the container logs, ' +
      'Logstash parses and enriches them, Elasticsearch indexes and stores them for search, and ' +
      'Kibana provides dashboards and queries. Centralising them lets you trace one request ' +
      'across services after pods have been replaced.',
    rubric: [
      { criterion: 'Collection and processing (Beats/Logstash)', marks: 2 },
      { criterion: 'Elasticsearch storage and search', marks: 1.5 },
      { criterion: 'Kibana visualisation and why centralising helps', marks: 1.5 },
    ],
  },
];

const ARJUN_QUESTIONS = [
  {
    key: 'prometheus',
    coCode: 'CO3',
    bloomLevel: 'L2',
    difficulty: 'EASY',
    maxMarks: 3,
    text: 'What is a Prometheus exporter? How does Prometheus collect metrics from it?',
    modelAnswer:
      'An exporter exposes metrics of a system in the Prometheus text format on an HTTP /metrics ' +
      'endpoint. Prometheus pulls (scrapes) that endpoint at a fixed interval, using targets from ' +
      'its configuration or service discovery.',
    rubric: [
      { criterion: 'Defines an exporter', marks: 1.5 },
      { criterion: 'Explains pull-based scraping', marks: 1.5 },
    ],
  },
  {
    key: 'playbook',
    coCode: 'CO4',
    bloomLevel: 'L3',
    difficulty: 'MEDIUM',
    maxMarks: 5,
    text:
      'Write an Ansible playbook that installs nginx, deploys a configuration file from a ' +
      'template and restarts nginx only when the configuration changes.',
    modelAnswer:
      'hosts: web, become: true; tasks: apt name=nginx state=present; template src=nginx.conf.j2 ' +
      'dest=/etc/nginx/nginx.conf notify: restart nginx; service name=nginx state=started ' +
      'enabled=true. handlers: - name: restart nginx, service name=nginx state=restarted. The ' +
      'handler runs only if the template task reported a change.',
    rubric: [
      { criterion: 'Install and service tasks correct', marks: 2 },
      { criterion: 'Template task with notify', marks: 1.5 },
      { criterion: 'Handler defined and explained', marks: 1.5 },
    ],
  },
  {
    key: 'observability',
    coCode: 'CO3',
    bloomLevel: 'L4',
    difficulty: 'MEDIUM',
    maxMarks: 5,
    text: 'Compare logs, metrics and traces. Which would you use to find a slow API call, and why?',
    modelAnswer:
      'Logs are detailed event records, metrics are cheap numeric time series for alerting and ' +
      'trends, traces follow one request across services with timing per span. To find a slow ' +
      'call: metrics (latency percentiles) show that it is slow, traces show which service or ' +
      'span is slow, logs explain why.',
    rubric: [
      { criterion: 'Each of the three signals described correctly', marks: 3 },
      { criterion: 'Reasoned approach to diagnosing the slow call', marks: 2 },
    ],
  },
];

// ── Papers ────────────────────────────────────────────────────────────────────────────────

const MID_SEM = 'CS816 Mid-Semester Examination 2026';

const PAPERS = [
  {
    author: 'priya',
    title: MID_SEM,
    instructions: 'Answer all questions. Write the question number before each answer.',
    durationMinutes: 90,
    questions: [
      'devops',
      'ci-cd',
      'git-branching',
      'dockerfile',
      'blue-green',
      'rolling-update',
      'ansible-idempotency',
    ],
    target: 'APPROVED',
    moderator: 'arjun',
    comment: 'Good coverage of CO1-CO4 and the rubrics add up. Approved.',
  },
  {
    author: 'priya',
    title: 'CS816 End-Semester Examination 2026',
    instructions: 'Answer all questions. Justify design decisions; diagrams are welcome.',
    durationMinutes: 180,
    questions: ['autoscaling', 'jenkins-pipeline', 'elk'],
    target: 'SUBMITTED', // waits in Dr. Arjun Mehta's moderation queue
  },
  {
    author: 'priya',
    title: 'CS816 Quiz 1 – Containers',
    instructions: 'Short quiz, 20 minutes.',
    durationMinutes: 20,
    questions: ['git-branching', 'dockerfile'],
    target: 'CHANGES_REQUESTED',
    moderator: 'arjun',
    comment:
      'The Git question is not about containers. Please replace it with one on Docker ' +
      'networking or volumes.',
  },
  {
    author: 'arjun',
    title: 'CS816 Quiz 2 – Configuration Management',
    instructions: 'Short quiz, 30 minutes.',
    durationMinutes: 30,
    questions: ['playbook', 'observability'],
    target: 'SUBMITTED', // waits in Dr. Priya Sharma's moderation queue
  },
  {
    author: 'arjun',
    title: 'CS816 Lab Viva – Monitoring',
    instructions: 'Oral viva; questions are read out by the examiner.',
    durationMinutes: 15,
    questions: ['prometheus', 'observability'],
    target: 'DRAFT',
  },
];

// ── Answer sheets ─────────────────────────────────────────────────────────────────────────

const STUDENT_NAMES = [
  'Aarav Patel',
  'Diya Iyer',
  'Kabir Khan',
  'Meera Joshi',
  'Ishaan Reddy',
  'Sara Thomas',
  'Vihaan Das',
  'Anika Bose',
  'Reyansh Pillai',
  'Myra Kapoor',
  'Arnav Chatterjee',
  'Tara Menon',
  'Aditya Rao',
  'Zoya Sheikh',
  'Krish Malhotra',
  'Riya Banerjee',
  'Dev Saxena',
  'Nisha Verma',
  'Yash Agarwal',
  'Pooja Hegde',
];

/** Three answer qualities per mid-sem question, so the sheets differ (and Gemini can grade them). */
const ANSWERS = {
  devops: [
    'DevOps combines development and operations teams so software is delivered fast and reliably. Goals: frequent releases and quick recovery from failures.',
    'DevOps means developers and operations work together. It makes releases faster.',
    'DevOps is a tool used for deployment.',
  ],
  'ci-cd': [
    'CI: developers merge often and each commit is built and tested automatically. Continuous delivery: every passing build can be released, but someone decides when. Continuous deployment: every passing change goes to production automatically.',
    'CI builds and tests code automatically. Delivery and deployment both release code, deployment is automatic.',
    'All three mean the same thing: automating the pipeline.',
  ],
  'git-branching': [
    'main, develop, feature branches and release branches (and hotfix).',
    'main, feature, hotfix.',
    'master and backup.',
  ],
  dockerfile: [
    'FROM node:22 AS build / COPY package*.json . / RUN npm ci / COPY . . / RUN npm run build. FROM node:22-slim / COPY --from=build /app/dist ./dist / COPY --from=build /app/node_modules ./node_modules / USER node / CMD ["node","dist/server.js"]. The final image has no build tools or source so it is smaller and has fewer vulnerabilities.',
    'First stage builds the app with npm, second stage copies the build output. This makes the image smaller.',
    'FROM node / COPY . . / RUN npm install / CMD npm start. Multi stage is used to run many containers.',
  ],
  'blue-green': [
    'Blue-green keeps two environments and switches all traffic at once, rollback is instant but costs double. Canary sends a small percentage of users to the new version and increases it while watching metrics. Use canary for risky changes, blue-green for quick switch-overs.',
    'Blue-green has two environments and switches between them. Canary releases to some users first.',
    'Blue-green uses two colours for servers. Canary is a bird used for testing.',
  ],
  'rolling-update': [
    'A new ReplicaSet is created and scaled up while the old one is scaled down. maxSurge is how many extra pods are allowed and maxUnavailable how many can be down. Pods get traffic only after the readiness probe passes, so a bad version stops the rollout.',
    'Kubernetes replaces old pods with new pods one by one. Readiness probe checks if the pod is ready.',
    'Kubernetes deletes all old pods and then starts new pods.',
  ],
  'ansible-idempotency': [
    'Running the playbook many times gives the same result as running it once. Example: apt with state=present installs nginx only if it is not installed.',
    'Idempotent means it can run again without problems.',
    'Idempotency means the playbook runs fast.',
  ],
};

function wrap(text, width = 88) {
  const lines = [];
  let line = '';
  for (const word of text.split(/\s+/)) {
    if (line && line.length + word.length + 1 > width) {
      lines.push(line);
      line = word;
    } else {
      line = line ? `${line} ${word}` : word;
    }
  }
  if (line) lines.push(line);
  return lines;
}

/**
 * A minimal, valid one-page PDF with the given lines of text (same approach as burst.mjs: the
 * mock provider searches the raw bytes for its markers, so the text must stay unencoded).
 */
function makePdf(lines) {
  const escape = (text) => text.replace(/[\\()]/g, (c) => `\\${c}`);
  const content = [
    'BT /F1 10 Tf 13 TL 50 760 Td',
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

/** Sheets for students `from`..`to` (1-based); `illegible` roll numbers get the mock marker. */
function buildSheets(from, to, illegible = new Set()) {
  const keys = PAPERS[0].questions;
  const sheets = [];
  for (let n = from; n <= to; n++) {
    const rollNo = `21CS${String(n).padStart(3, '0')}`;
    const lines = [
      `CS816 Mid-Semester Examination 2026 - Answer sheet`,
      `Name: ${STUDENT_NAMES[(n - 1) % STUDENT_NAMES.length]}    Roll number: ${rollNo}`,
      '',
    ];
    keys.forEach((key, i) => {
      // Deterministic mix of strong, partial and weak answers per student.
      const quality = (n * 7 + i * 3) % 5 === 0 ? 2 : (n + i) % 3 === 0 ? 1 : 0;
      lines.push(...wrap(`Q${i + 1}. ${ANSWERS[key][quality]}`), '');
    });
    if (illegible.has(rollNo)) lines.push('MOCK:ILLEGIBLE');
    sheets.push({ rollNo, filename: `${rollNo}.pdf`, data: makePdf(lines) });
  }
  return sheets;
}

// ── API client ────────────────────────────────────────────────────────────────────────────

class ApiError extends Error {}

const started = Date.now();
function log(message) {
  const seconds = ((Date.now() - started) / 1000).toFixed(0).padStart(4);
  process.stdout.write(`[${seconds}s] ${message}\n`);
}
const sleep = (ms) => new Promise((resolveSleep) => setTimeout(resolveSleep, ms));

/** One signed-in user. Unwraps the { success, data } envelope; logs in again once on a 401. */
class Session {
  constructor(user) {
    this.user = user;
    this.token = null;
  }

  async login() {
    const data = await this.request(
      'POST',
      '/api/v1/auth/login',
      { json: { email: this.user.email, password } },
      false,
    );
    this.token = data.accessToken;
    if (data.user.role !== this.user.role) {
      fail(
        `${this.user.email} is ${data.user.role}, expected ${this.user.role}; ` +
          'run without --skip-users so the accounts are reset',
      );
    }
    return this;
  }

  async request(method, path, { json, form } = {}, authenticated = true) {
    const headers = {};
    if (authenticated) headers.Authorization = `Bearer ${this.token}`;
    if (json) headers['Content-Type'] = 'application/json';
    let response;
    try {
      response = await fetch(`${baseUrl}${path}`, {
        method,
        headers,
        body: json ? JSON.stringify(json) : form,
      });
    } catch (error) {
      throw new ApiError(
        `cannot reach ${baseUrl} (${error.cause?.code ?? error.message}); is the stack running?`,
      );
    }
    if (response.status === 401 && authenticated) {
      await this.login();
      return this.request(method, path, { json, form }, true);
    }
    const body = await response.json().catch(() => null);
    if (!response.ok || !body?.success) {
      const error = body?.error;
      const details = error?.details ? `\n  details: ${JSON.stringify(error.details)}` : '';
      throw new ApiError(
        `${this.user.email}: ${method} ${path} → HTTP ${response.status}` +
          (error ? ` ${error.code}: ${error.message}${details}` : ''),
      );
    }
    return body.data;
  }

  get = (path) => this.request('GET', path);
  post = (path, json = {}) => this.request('POST', path, { json });
}

const A = '/api/v1/assessment';
const E = '/api/v1/evaluations';

// ── Steps ─────────────────────────────────────────────────────────────────────────────────

function seedUsers() {
  log('creating/resetting demo accounts in the Identity database...');
  const env = { ...process.env, DEMO_PASSWORD: password };
  // The service's own .env (if any) supplies DATABASE_URL; otherwise use the Compose database.
  if (!existsSync('services/identity-service/.env') && !env.DATABASE_URL) {
    if (!env.IDENTITY_DB_PASSWORD) {
      fail('IDENTITY_DB_PASSWORD is not set; create the root .env from .env.compose.example');
    }
    env.DATABASE_URL = `postgres://yoursarthi_identity:${encodeURIComponent(
      env.IDENTITY_DB_PASSWORD,
    )}@localhost:5433/identity_db`;
  }
  const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
  const result = spawnSync(
    npm,
    ['run', '--silent', 'seed:demo-users', '-w', '@yoursarthi/identity-service'],
    { env, stdio: 'inherit', shell: process.platform === 'win32' },
  );
  if (result.status !== 0) fail('creating the demo accounts failed (see above)');
}

async function seedQuestions(session, questions) {
  const { questions: mine } = await session.get(`${A}/questions?mine=true&pageSize=100`);
  const ids = {};
  let created = 0;
  for (const { key, ...input } of questions) {
    const existing = mine.find((q) => q.text === input.text);
    ids[key] = existing
      ? existing.id
      : (await session.post(`${A}/questions`, { courseCode: COURSE, ...input })).question.id;
    if (!existing) created++;
  }
  log(`${session.user.name}: ${questions.length} questions (${created} new)`);
  return ids;
}

async function seedPaper(sessions, questionIds, spec) {
  const author = sessions[spec.author];
  const { papers } = await author.get(`${A}/papers?mine=true&pageSize=100`);
  let paper = papers.find((p) => p.title === spec.title);
  if (!paper) {
    ({ paper } = await author.post(`${A}/papers`, {
      title: spec.title,
      courseCode: COURSE,
      instructions: spec.instructions,
      durationMinutes: spec.durationMinutes,
    }));
    ({ paper } = await author.request('PUT', `${A}/papers/${paper.id}/questions`, {
      json: { questionIds: spec.questions.map((key) => questionIds[key]) },
    }));
  }
  if (spec.target !== 'DRAFT' && paper.status === 'DRAFT') {
    ({ paper } = await author.post(`${A}/papers/${paper.id}/submit`));
  }
  if (paper.status === 'SUBMITTED' && spec.moderator) {
    const action = spec.target === 'APPROVED' ? 'approve' : 'request-changes';
    ({ paper } = await sessions[spec.moderator].post(`${A}/papers/${paper.id}/${action}`, {
      comment: spec.comment,
    }));
  }
  log(`paper "${spec.title}": ${paper.status} (${paper.totalMarks ?? '?'} marks)`);
  return paper;
}

async function findOrCreateBatch(session, paperId, title) {
  const { batches } = await session.get(`${E}/batches?pageSize=200`);
  const existing = batches.find((b) => b.title === title && b.paperId === paperId);
  if (existing) return existing;
  const { batch } = await session.post(`${E}/batches`, { paperId, title });
  return batch;
}

async function waitForRubric(session, batchId) {
  const deadline = Date.now() + 3 * 60_000;
  for (;;) {
    const { batch } = await session.get(`${E}/batches/${batchId}`);
    if (batch.rubricStatus === 'READY') return;
    if (batch.rubricStatus === 'FAILED') fail(`rubric generation failed: ${batch.rubricError}`);
    if (Date.now() > deadline) fail('rubric not ready after 3 minutes; is a worker running?');
    await sleep(2_000);
  }
}

async function fillBatch(session, batch, sheets) {
  const total = Object.values(batch.counts).reduce((a, b) => a + b, 0);
  if (total > 0) return;
  const form = new FormData();
  for (const sheet of sheets) {
    form.append('files', new Blob([sheet.data], { type: 'application/pdf' }), sheet.filename);
  }
  const result = await session.request('POST', `${E}/batches/${batch.id}/sheets`, { form });
  for (const r of result.rejected) log(`  rejected ${r.filename}: ${r.reason}`);
  log(`  uploaded ${result.accepted.length} sheets`);
}

async function listSheets(session, batchId) {
  return (await session.get(`${E}/batches/${batchId}/sheets?pageSize=100`)).sheets;
}

async function gradeAndReview(session, batch) {
  let { batch: current } = await session.get(`${E}/batches/${batch.id}`);
  if (current.counts.UPLOADED > 0) {
    const { queued } = await session.post(`${E}/batches/${batch.id}/start`);
    log(`  started: ${queued} sheets queued; the mock AI takes ~4-8 s per sheet per worker`);
  }
  const deadline = Date.now() + 10 * 60_000;
  let lastLine = '';
  for (;;) {
    ({ batch: current } = await session.get(`${E}/batches/${batch.id}`));
    const c = current.counts;
    const pending = c.UPLOADED + c.QUEUED + c.PROCESSING;
    const line = `  grading: ${pending} pending, ${c.EVALUATED} evaluated, ${c.NEEDS_REVIEW} need review, ${c.FAILED} failed`;
    if (line !== lastLine) log(line);
    lastLine = line;
    if (pending === 0) break;
    if (Date.now() > deadline) {
      log('  still grading after 10 minutes; skipping the review step (rerun later to finish it)');
      return;
    }
    await sleep(3_000);
  }

  const sheets = await listSheets(session, batch.id);
  // One faculty override, on the third sheet: shows the AI mark kept next to the new mark.
  const overrideTarget = sheets.find((s) => s.rollNo === '21CS003');
  if (overrideTarget && ['EVALUATED', 'NEEDS_REVIEW'].includes(overrideTarget.status)) {
    const { sheet } = await session.get(`${E}/sheets/${overrideTarget.id}`);
    const result = sheet.results.find((r) => r.position === 5) ?? sheet.results[0];
    if (result && result.aiMarks === null) {
      const marks = Math.min(
        result.maxMarks,
        Math.max(0, result.marksAwarded >= 3 ? result.marksAwarded - 1 : result.marksAwarded + 1),
      );
      await session.request('PATCH', `${E}/sheets/${sheet.id}/results`, {
        json: {
          results: [
            {
              questionId: result.questionId,
              marksAwarded: marks,
              feedback:
                'Faculty review: the trade-off between the two strategies is only partly explained.',
            },
          ],
        },
      });
      log(
        `  faculty override on ${sheet.rollNo} Q${result.position}: ${result.marksAwarded} → ${marks}`,
      );
    }
  }
  // Approve the first five evaluated sheets; the rest stay for the live review demo.
  let approved = 0;
  for (const sheet of sheets.slice(0, 5)) {
    if (sheet.status === 'EVALUATED') {
      await session.post(`${E}/sheets/${sheet.id}/approve`);
      approved++;
    }
  }
  if (approved) log(`  approved ${approved} sheets`);
}

// ── Main ──────────────────────────────────────────────────────────────────────────────────

async function main() {
  log(`seeding demo data at ${baseUrl}`);
  if (!args['skip-users']) seedUsers();

  const sessions = {
    priya: await new Session(USERS.priya).login(),
    arjun: await new Session(USERS.arjun).login(),
  };
  log('signed in as both faculty members');

  const questionIds = {
    ...(await seedQuestions(sessions.priya, PRIYA_QUESTIONS)),
    ...(await seedQuestions(sessions.arjun, ARJUN_QUESTIONS)),
  };

  let midSem;
  for (const spec of PAPERS) {
    const paper = await seedPaper(sessions, questionIds, spec);
    if (spec.title === MID_SEM) midSem = paper;
  }
  if (midSem.status !== 'APPROVED') fail(`"${MID_SEM}" is ${midSem.status}, expected APPROVED`);

  const priya = sessions.priya;
  log('evaluation batch "Mid-Sem – Section A"');
  const sectionA = await findOrCreateBatch(priya, midSem.id, 'Mid-Sem – Section A');
  await waitForRubric(priya, sectionA.id);
  await fillBatch(priya, sectionA, buildSheets(1, 12, new Set(['21CS007'])));
  if (args['no-grade']) log('  not graded (--no-grade)');
  else await gradeAndReview(priya, sectionA);

  log('evaluation batch "Mid-Sem – Section B" (left un-started for the live demo)');
  const sectionB = await findOrCreateBatch(priya, midSem.id, 'Mid-Sem – Section B');
  await waitForRubric(priya, sectionB.id);
  await fillBatch(priya, sectionB, buildSheets(13, 20));

  const pad = (s) => s.padEnd(30);
  process.stdout.write(
    `\nDemo data ready. Open ${baseUrl} and sign in with password "${password}":\n` +
      `  ${pad(USERS.admin.email)} ADMIN    sees every user and every batch\n` +
      `  ${pad(USERS.priya.email)} FACULTY  author: question bank, papers, Section A/B batches\n` +
      `  ${pad(USERS.arjun.email)} FACULTY  moderator: End-Semester paper awaits his review\n` +
      `  ${pad(USERS.ananya.email)} STUDENT  (also rohan.gupta, kavya.nair, vikram.singh)\n` +
      `\nLive demo: as Priya, open "Mid-Sem – Section B" and press Start; watch the queue at\n` +
      `http://localhost:15672 and the sheets turn green as the worker grades them.\n`,
  );
}

main().catch((error) => {
  if (error instanceof ApiError) fail(error.message);
  throw error;
});
