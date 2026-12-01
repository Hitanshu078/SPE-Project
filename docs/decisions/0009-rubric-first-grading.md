# 0009. Rubric-first grading: the AI writes the rubric, faculty check it, then sheets are graded

- **Status:** Accepted
- **Date:** 2026-12-01

## Context

The prototype (YourSarthi) graded in two steps: Gemini first turned the question paper and model
answer into a detailed, mark-by-mark rubric, the teacher could adjust it, and only then was each
answer sheet graded against that rubric. Grading against explicit criteria was noticeably more
consistent than grading against a model answer alone.

In this system, a paper's rubric is written by its author and approved in moderation
([ADR 0008](0008-paper-moderation-and-snapshots.md)), but it is optional and often missing or
coarse ("Correct definition: 4 marks"). Without criteria, every worker improvises its own
reading of the model answer, so two sheets with the same answer can earn different marks,
depending on the call.

## Decision

- **Each batch carries a rubric.** When a batch is created, a **rubric job** is queued for
  every question the moderated paper leaves without criteria (scope `missing`). Moderated
  criteria are kept as they are; faculty can ask the AI to rewrite all of them (scope `all`).
- **The rubric job uses the sheet pipeline.** It travels on `eval.jobs.q` as
  `{ kind: "rubric", ... }`, so it gets the outbox, delayed retries, the DLQ, attempt counting
  and KEDA scale-from-zero for free. A job is claimed only while the batch is still waiting for
  exactly that job id, so duplicates and superseded requests are dropped.
- **The model is not trusted.** Every question's criteria must be non-empty, positive, on the
  0.5 grid, at most 8, and **add up exactly to the question's maximum marks**. One repair request
  is sent on failure. Questions still invalid are left out and named (they fall back to the model
  answer until faculty write criteria); if none is usable, the rubric is FAILED.
- **Faculty stay in control.** The rubric can be read, edited (`PUT`, same rules) or regenerated
  until grading starts. Then it is **locked**: every sheet of a batch is graded against the same
  rubric. `POST /start` answers 409 `RUBRIC_NOT_READY` while the rubric is GENERATING or FAILED.
- **Grading applies it criterion by criterion.** The worker grades with the paper snapshot with
  each question's effective rubric applied (batch criteria, else the moderated ones, else none).

## Consequences

- One extra LLM call per batch (not per sheet), which barely affects the free-tier budget.
- Marks become explainable: feedback can name the criteria that were missed, and reviewers see
  the same rubric the AI used.
- A batch cannot start until its rubric is ready (usually seconds with Gemini; the mock takes its
  configured latency). Uploading can go on in parallel.
- Only staff-written paper content goes into the rubric prompt; student answers never do, so
  the rubric cannot be steered by a sheet.
