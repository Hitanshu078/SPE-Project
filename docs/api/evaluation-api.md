# Evaluation API reference

Base path `/api/v1/evaluations` (Evaluation Service API, port 4003). Every endpoint requires
`Authorization: Bearer <access token>` and the **ADMIN** or **FACULTY** role. Faculty see only
the batches they created (others answer 404); administrators see all.

## Batches

| Method & path                   | Purpose                                                                                                                                                                                                                                                                                                                                                                    |
| ------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /batches`                  | list (`page`, `pageSize` ≤ 200), newest first, with sheet `counts` by status                                                                                                                                                                                                                                                                                               |
| `POST /batches`                 | `{ paperId, title?, generateRubric? }`: snapshots the **approved** paper from the Assessment Service and (unless `generateRubric: false`) queues the rubric job; `rubricStatus` is GENERATING, or READY if the paper's rubric covers every question. 409 `PAPER_NOT_APPROVED`, 404 if the paper is missing, 503 `DEPENDENCY_UNAVAILABLE` if the Assessment Service is down |
| `GET /batches/:id`              | one batch with counts                                                                                                                                                                                                                                                                                                                                                      |
| `POST /batches/:id/sheets`      | `multipart/form-data`, field `files` (one or many). Each file is named `<rollNo>.<ext>` (PDF, PNG, JPEG, WebP). 201 `{ accepted: Sheet[], rejected: [{ filename, reason }] }`; 400 if nothing was accepted; 413 if a file is too large; 409 if the batch is closed                                                                                                         |
| `GET /batches/:id/sheets`       | sheets (`status`, `page`, `pageSize`), ordered by roll number                                                                                                                                                                                                                                                                                                              |
| `POST /batches/:id/start`       | queue every UPLOADED sheet for AI evaluation. 202 `{ queued }`; 409 `RUBRIC_NOT_READY` while the rubric is GENERATING or FAILED                                                                                                                                                                                                                                            |
| `POST /batches/:id/approve-all` | approve every EVALUATED sheet (not NEEDS_REVIEW). `{ approved }`                                                                                                                                                                                                                                                                                                           |

`Batch` includes `rubricStatus` (`GENERATING` \| `READY` \| `FAILED`) and `rubricError`.

## Rubric

Rubric-first grading ([ADR 0009](../decisions/0009-rubric-first-grading.md)): the AI writes
criteria before any sheet is graded; faculty can check and change them until grading starts.

| Method & path                       | Purpose                                                                                                                                                                                        |
| ----------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /batches/:id/rubric`           | `{ rubric: { batchId, status, error, generatedBy, updatedAt, locked, questions: [{ questionId, position, text, maxMarks, modelAnswer, source, criteria: [{ criterion, marks }] }] } }`         |
| `POST /batches/:id/rubric/generate` | `{ scope?: "missing" \| "all" }` (default `missing`: only questions with no criteria). 202, status GENERATING. Supersedes a generation in flight. 409 `RUBRIC_LOCKED` once grading has started |
| `PUT /batches/:id/rubric`           | `{ questions: [{ questionId, criteria: [{ criterion, marks }] }] }`: 1-8 criteria per question, marks > 0 in steps of 0.5, adding up to the question's maximum. Saved as `FACULTY`; READY      |

`source` says where a question's criteria came from: `PAPER` (moderated paper rubric), `AI`,
`FACULTY`, or `NONE` (graded against the model answer only). `locked` becomes true when any sheet
has been queued; the rubric then no longer changes.

## Sheets and review

| Method & path               | Purpose                                                                                                                                                                 |
| --------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /sheets/:id`           | sheet with per-question `results` and review `events`                                                                                                                   |
| `GET /sheets/:id/file`      | the uploaded file (inline, `nosniff`)                                                                                                                                   |
| `PATCH /sheets/:id/results` | faculty override: `{ results: [{ questionId, marksAwarded, feedback? }] }`; EVALUATED or NEEDS_REVIEW only; keeps the AI's original mark in `aiMarks`; total recomputed |
| `POST /sheets/:id/approve`  | EVALUATED/NEEDS_REVIEW → APPROVED; publishes `evaluation.result.approved`                                                                                               |
| `POST /sheets/:id/reject`   | `{ comment }` → REJECTED                                                                                                                                                |
| `POST /sheets/:id/retry`    | FAILED, NEEDS_REVIEW, EVALUATED or REJECTED → QUEUED (results cleared, attempts reset). 202                                                                             |
| `DELETE /sheets/:id`        | UPLOADED, FAILED or REJECTED sheets only; deletes the file too                                                                                                          |

A sheet's `status` is one of `UPLOADED, QUEUED, PROCESSING, EVALUATED, NEEDS_REVIEW, FAILED,
APPROVED, REJECTED`; `lastError` explains FAILED and NEEDS_REVIEW sheets.

## Live progress (Socket.io)

```js
import { io } from 'socket.io-client';
const socket = io({ path: '/socket.io', auth: { token: accessToken } });
socket.emit('subscribe', { batchId }, (reply) => console.log(reply)); // { ok: true }
socket.on('sheet:progress', (e) => console.log(e.rollNo, e.status, e.totalMarks));
```

## Messages (RabbitMQ)

- Sheet job (`eval.jobs` / `eval.jobs.q`): `{ kind: "sheet", jobId, batchId, sheetId, attempt, objectKey, mimeType }`
  (`kind` may be absent in older messages).
- Rubric job (same queue): `{ kind: "rubric", jobId, batchId, attempt, scope }`.
- Progress (`eval.progress`, fanout): `{ batchId, sheetId, rollNo, status, totalMarks, at }`.
- Domain event (`domain.events`, routing key `evaluation.result.approved`):
  `{ eventId, sheetId, batchId, paperId, courseCode, rollNo, totalMarks, maxMarks, questions: [{ questionId, coCode, marksAwarded, maxMarks }], approvedAt, approvedBy }`.

Types for all of these are in `@yoursarthi/contracts` (`evaluation.ts`).

## Try it with curl

```bash
API=http://localhost:4003/api/v1/evaluations
AUTH="Authorization: Bearer $TOKEN"     # a FACULTY token from the Identity Service

BATCH=$(curl -s -X POST $API/batches -H "$AUTH" -H 'Content-Type: application/json' \
  -d "{\"paperId\":\"$PAPER_ID\"}" | node -pe 'JSON.parse(require("fs").readFileSync(0)).data.batch.id')
curl -s -X POST $API/batches/$BATCH/sheets -H "$AUTH" -F files=@21CS001.pdf -F files=@21CS002.pdf
curl -s -X POST $API/batches/$BATCH/start -H "$AUTH"
curl -s "$API/batches/$BATCH/sheets" -H "$AUTH"
```
