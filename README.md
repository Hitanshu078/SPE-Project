# YourSarthi

Cloud-native Learning Management System with AI-assisted answer-sheet evaluation.
CSE 816 (Software Production Engineering) capstone.

> **Status:** Phase 1, Milestone M0 (monorepo foundation). Only the Identity Service skeleton
> exists so far. Full documentation arrives in M7.

## Repository layout

```
services/identity-service/   Authentication, users, roles, RS256 JWT + JWKS (in progress)
packages/                    Shared code, added only when genuinely reused (from M2)
docs/                        Architecture notes, API reference, ADRs
```

## Prerequisites

- Node.js >= 22.12 and npm >= 10
- PostgreSQL 16+ (needed from M1)

## Quick start

```bash
npm install                                   # installs all workspaces
cp services/identity-service/.env.example services/identity-service/.env
npm run dev -w @yoursarthi/identity-service   # http://localhost:4001/health/live
```

## Commands (from the repo root)

| Command             | What it does                                          |
| ------------------- | ----------------------------------------------------- |
| `npm run check`     | format check + lint + typecheck + tests (the CI gate) |
| `npm test`          | run every workspace's tests                           |
| `npm run lint`      | ESLint (type-aware, strict)                           |
| `npm run typecheck` | `tsc --noEmit` in every workspace                     |
| `npm run format`    | apply Prettier                                        |
| `npm run build`     | compile every workspace to `dist/`                    |
