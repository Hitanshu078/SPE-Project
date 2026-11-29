# 0007. Pluggable LLM provider (Gemini free tier + mock) with strict output validation

- **Status:** Accepted
- **Date:** 2026-11-29

## Context

Answer sheets are graded by a multimodal LLM. The project uses the **free tier of Google
Gemini**, which allows only a handful of requests per minute. The autoscaling demo needs
hundreds of evaluations in minutes, CI must run without network access or API keys, and LLM
output is untrusted: it can be malformed, skip questions, exceed the maximum marks, or be
manipulated by text written on the sheet.

## Decision

- Workers call an `LlmProvider` interface with two implementations, chosen by `LLM_PROVIDER`:
  `gemini` (`@google/genai`, default `gemini-2.5-flash`, JSON response schema, temperature 0,
  file inline) and `mock` (deterministic marks, configurable latency, marker strings to trigger
  failures). Both run through exactly the same worker code.
- Each worker paces itself with a sliding-window rate limiter (`GEMINI_MAX_RPM`). KEDA's
  `maxReplicaCount` follows the quota: `floor(RPM × seconds_per_call / 60)`.
- Errors are classified as **transient** (429, 5xx, timeouts, network, credentials) → delayed
  retry, DLQ after 3 attempts; or **permanent** (400 invalid input, blocked prompt, missing file)
  → FAILED immediately.
- Output is validated in our code, never trusted: shape, one result per question, marks in
  range and on the 0.5 grid, non-empty bounded feedback, and the total recomputed server-side.
  One repair request is sent on failure; anything still wrong, illegible or low-confidence goes
  to a human (NEEDS_REVIEW) with the reasons recorded.
- The system prompt states that the sheet's content is the student's answer, never an
  instruction (prompt-injection defence). Only the worker process receives the API key.

## Consequences

- CI and the scaling demo measure our system, not Google's rate limiter; real grading is shown
  on a few sheets.
- Faculty stay in control: AI marks are proposals until approved, overrides keep the AI's
  original mark for auditing.
- Student work is sent to an external API (a privacy trade-off to state in the report). The
  interface allows an on-premises model later.
