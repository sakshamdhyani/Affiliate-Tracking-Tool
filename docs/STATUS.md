# Project status

_Last updated: 2026-12-11 — local verification session on the Mac._

## Source documents

The product spec and the release plan are the source of truth. Copies (snapshot 2026-12-09, diagrams omitted) are in this repo:

- [`docs/spec.md`](spec.md) — product and technical spec
- [`docs/release-plan.md`](release-plan.md) — release plan v0.1 to v1.1

The live originals are claude.ai documents: spec https://claude.ai/artifact/DyrgngY2mJQth2vBAM2U2Y and release plan
https://claude.ai/artifact/VrGatXc6tfzCN4j75eWSMc. If they change, update the copies here.

Working rule: **follow the release plan exactly, one release at a time. Do not add features from later releases.**

## Where we are: v0.1 "Walking skeleton"

**Code-complete; CI green; verified locally on the Mac (2026-12-11):** `npm test` 71/71, panel build, real Postgres 17 + Redis, smoke script all PASS (incl. click < 100 ms), admin login via Redis sessions, every panel page loads without errors. Still open: ZIP-offer click-through in the panel UI and the CRM side (gap 4).

| Area | State |
| --- | --- |
| `packages/core` (placeholders, subid, statuses, page rendering) | Done, unit tests pass in CI |
| `packages/db` (migration 0001, queries) | Done; migration up → down → up passes in CI |
| `apps/click` (click, `/p/:offerId/*`, incoming postback) | Done, covered by API tests |
| `apps/api` (auth, offers + ZIP upload, campaigns, logs, settings, domains, scripts) | Done, covered by API tests T-0101 … T-0113 |
| `apps/panel` (login, offers, campaigns, click log, conversions, postback log, settings) | Builds in CI; **never opened in a browser** |
| `tests/smoke.mjs`, `deploy/*` | Written, **never run** |
| CI (`.github/workflows/ci.yml`) | Unit tests, API tests, panel build, migration round trip |

### Decisions made

- **Local only until the whole project is finished.** Nothing is deployed; the server steps of v0.1 (Ubuntu, Caddy, SSL, real phone demo) are postponed. The deploy files exist but are untested.
- **Login rate limit** is configurable (`LOGIN_MAX_ATTEMPTS`, default 10 per 15 min, as in the plan). Test T-0113 sets it to 6.
- **Placeholder engine** follows the spec: an unknown `{name}` becomes empty. This also affects `{x}` inside *inline* minified scripts in `index.html`. Vite builds keep JS in separate files, so it only matters for inline scripts.
- **API tests use an in-memory session store**, so they need Postgres but not Redis. The real Redis session path (`apps/api/src/server.js`) has not been run.

### Known gaps / not yet verified

1. Run the whole stack locally with real Postgres and Redis (`npm run dev:click`, `dev:api`, `dev:panel`) and click through the panel: create offer (redirect and ZIP), create campaign, open the link, send postbacks, read the logs.
2. Run `npm run smoke -- --host track.localhost --alias smoke --base http://127.0.0.1:3001 --setup` against the running click server.
3. Check the "click under 100 ms" criterion with a local page.
4. CRM side (separate MERN app): store the subid from `window.KT.subid` on the lead, send postbacks to the URL shown in the panel's Settings page.
5. Optional dev convenience (not built): a `SESSION_STORE=memory` option so local development does not need Redis.

## Windows note (why development moved to the MacBook)

On the Windows PC, Windows Application Control blocks the native file `@rolldown/binding-win32-x64-msvc` that Vitest 5 and Vite 8 need, so `npm test` and `npm run build` cannot run there. CI (Linux) is where they were verified. Other machines are not affected.

## Next steps

0. (Done 2026-12-11) Mac setup: local Postgres role `tracker`/db `tracker` + `tracker_test`, `.env` from example, `npm run migrate`, `domain:add track.localhost`. Note `admin:create` needs a TTY for the prompt; pass the password as 2nd arg otherwise.

1. On the Mac: follow "Run locally" in the README, run `npm test` and `npm run build`, fix anything that fails.
2. Do the manual run-through above (gaps 1–3) and fix what it shows.
3. When v0.1 works locally, tag it (`git tag v0.1.0`) and start **v0.2 — Affiliate-ready** from the release plan: sources with parameter mapping, placeholders in URLs and postbacks, statuses lead/sale/rejected/trash with transitions and `tid`, payout rules (CPL/CPA) and the payable flag, outgoing postback queue with retries and resend, the report by date/campaign/affiliate.

## Handy commands

```bash
npm test                    # unit + API tests (needs Postgres; tracker_test database)
npm run test:unit
npm run test:api
npm run build               # panel
npm run migrate             # / migrate:down
npm run admin:create -- you@example.com
npm run domain:add -- track.localhost
```
