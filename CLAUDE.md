# Instructions for Claude Code

This repo is a self-hosted click tracker that replaces Keitaro (owner: Saksham). It is built **one release at a time**
from a written release plan.

## Read these first (in this order)

1. `docs/STATUS.md` — where the project is now, decisions made, known gaps, next steps. **Start here every session.**
2. `docs/spec.md` — product and technical spec (goals, decisions, modules, roles, database design, performance targets).
   Read all of it once per session before writing code; it is about 28 KB.
3. `docs/release-plan.md` — the release plan. It is large (about 75 KB), so do **not** load all of it. Read:
   - "Shared foundation" (repository layout, technology choices, conventions, testing approach), and
   - the full section of the release you are working on (e.g. `## v0.2 — Affiliate-ready`): goal, user stories, scope,
     technical design, database changes, API endpoints, screens, acceptance criteria, test cases, risks, demo.
   - Skim the next release's "Scope" only to avoid building things in the wrong place.

These files are copies of the owner's claude.ai documents (snapshot 2026-12-09). If something in the code, the spec and
the plan disagree, **stop and ask the owner**; do not pick silently. If the owner changes a decision in chat, update the
doc in `docs/` and `docs/STATUS.md` in the same commit.

## Rules

- **Follow the release plan exactly, one release at a time. Never add features from later releases**, even if they look
  easy. "Not in (later releases)" lists in each release are binding.
- Before coding a release: list the files you will create/change and the stack versions, then build it with tests.
- Everything runs **locally** until the whole project is finished. Do not deploy, SSH, or touch servers unless asked.
  `deploy/` files exist but are untested.
- Deliver complete, ready-to-run code, not snippets. Every change gets tests; test names carry the plan's test-case IDs
  (e.g. `T-0105`). A release is done only when its acceptance criteria and test cases pass.
- Keep `README.md` and `docs/STATUS.md` current. Update STATUS.md at the end of every session (what changed, what is
  verified, what is not, next steps).
- Public repo: never commit `.env`, tokens, keys or real customer data.
- Commit in small steps with clear messages; push when the owner says so (they have allowed commits and pushes to `main`).

## Layout

`apps/click` (public click server), `apps/api` (private API; also serves the built panel), `apps/panel` (React + Vite +
Tailwind + TanStack Query), `packages/core` (placeholders, subid, statuses, page rendering: shared by all apps),
`packages/db` (pg, SQL queries, numbered migrations), `packages/config` (.env validation), `deploy/`, `tests/`, `docs/`.
`apps/worker` (BullMQ worker: outgoing postbacks) and `packages/queue` (shared queue setup, Redis kv) arrived in v0.2; v0.3 added flows, filters, enrichment and the routing engine to `packages/core` (`routing.js`, `filters.js`, `enrich/`).

## Conventions

- Node 22 (`.nvmrc`), ESM, Express 5, PostgreSQL 16, Redis 7, zod for validation, plain SQL (no ORM), node-pg-migrate
  migrations in `packages/db/migrations` (new numbered file per release; never edit an applied migration).
- Integer IDs; subid = 12 chars `[a-z0-9]`; times in UTC `timestamptz` (shown in Asia/Kolkata); money `numeric(14,4)`.
- Role checks and validation live on the server, never only in the UI.
- Secrets only in `.env`; config is validated at start-up (the app refuses to start if a value is missing).
- Shared logic goes in `packages/core` so click server, API and workers use the same code.

## Testing

- `npm run test:unit` — `packages/*/test`.
- `npm run test:api` — Supertest against the `tracker_test` database (schema is dropped and re-migrated each run; the
  name must end in `_test`). Uses an in-memory session store, so it needs Postgres but not Redis.
- `npm run smoke -- --host <tracking host> --alias smoke --setup` — real click + postbacks against a running click server.
- CI (`.github/workflows/ci.yml`) runs unit tests, API tests, the panel build and a migration up/down/up on every push.
  On Windows, Application Control may block Vite/Vitest's native rolldown binary; use CI or another machine there.
