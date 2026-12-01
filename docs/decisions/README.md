# Architecture Decision Records

Short records of significant decisions: the context, what we chose, and what it costs us.
An accepted ADR is not edited to change its meaning; a later ADR supersedes it instead.

| ADR                                                | Decision                                                                   | Status   |
| -------------------------------------------------- | -------------------------------------------------------------------------- | -------- |
| [0001](0001-rs256-asymmetric-access-tokens.md)     | RS256 (asymmetric) access tokens with a published JWKS                     | Accepted |
| [0002](0002-refresh-token-rotation.md)             | Opaque, rotated refresh tokens with reuse detection                        | Accepted |
| [0003](0003-database-per-service.md)               | Each service owns its own PostgreSQL database                              | Accepted |
| [0004](0004-authn-authz-middleware.md)             | Shared `authenticate` + `authorizeRoles` middleware                        | Accepted |
| [0005](0005-browser-session-handling.md)           | Browser sessions: in-memory access token, cross-tab refresh lock           | Accepted |
| [0006](0006-transactional-outbox.md)               | Transactional outbox for evaluation jobs and domain events                 | Accepted |
| [0007](0007-llm-provider-and-output-validation.md) | Pluggable LLM provider (Gemini free tier + mock), strict output validation | Accepted |
| [0008](0008-paper-moderation-and-snapshots.md)     | Four-eyes paper moderation and immutable paper snapshots                   | Accepted |
| [0009](0009-rubric-first-grading.md)               | Rubric-first grading: AI-written, faculty-checked rubric per batch         | Accepted |
