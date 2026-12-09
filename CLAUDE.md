# Instructions for Claude Code

This repo is a self-hosted click tracker replacing Keitaro. Read `docs/STATUS.md` first for the current state and next steps.

## Rules

- The spec and release plan (links in `docs/STATUS.md`) are the source of truth. Build **one release at a time, exactly as the plan says**; never add features from later releases.
- Everything runs locally until the whole project is finished; do not deploy or touch servers unless asked.
- Complete, ready-to-run code, not snippets. Add or update tests for every change; test names carry the plan's test-case IDs (e.g. `T-0105`).
- Keep the README and `docs/STATUS.md` current when something changes.

## Layout

`apps/click` (public click server), `apps/api` (private API, serves the panel), `apps/panel` (React + Vite + Tailwind),
`packages/core` (placeholders, subid, statuses, page rendering: shared by all apps), `packages/db` (pg, SQL queries, numbered migrations),
`packages/config` (.env validation), `deploy/`, `tests/`.

## Conventions

- Node 22, ESM, Express 5, PostgreSQL 16, Redis 7, zod for validation, plain SQL (no ORM), node-pg-migrate migrations in `packages/db/migrations`.
- Integer IDs; subid = 12 chars `[a-z0-9]`; times in UTC `timestamptz`; money `numeric(14,4)`.
- Role checks and validation live on the server, never only in the UI.
- Secrets only in `.env` (never commit it); config is validated at start-up.

## Testing

- `npm run test:unit` — `packages/*/test`; `npm run test:api` — Supertest against the `tracker_test` database (schema is dropped and re-migrated each run, the name must end in `_test`).
- CI (`.github/workflows/ci.yml`) runs unit tests, API tests, the panel build and a migration up/down/up on every push.
