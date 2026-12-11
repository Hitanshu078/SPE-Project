## What and why

<!-- What does this change, and why? Link the issue if there is one. -->

## How it was tested

<!-- Commands run, tests added, screenshots for UI changes. -->

- [ ] `npm run check` passes locally
- [ ] New behaviour is covered by tests

## Deployment

- [ ] Touches `deploy/` (charts, Argo CD apps or environment values)
- [ ] Needs a new or changed Secret (update `scripts/bootstrap.sh` and `.env.compose.example`)
- [ ] Adds a database migration (it runs automatically before the new pods start)
