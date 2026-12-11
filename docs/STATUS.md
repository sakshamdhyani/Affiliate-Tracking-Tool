# Project status

_Last updated: 2026-12-11 — v0.1 verified locally and tagged; v0.2 built (see below)._

## Source documents

The product spec and the release plan are the source of truth. Copies (snapshot 2026-12-09, diagrams omitted) are in this repo:

- [`docs/spec.md`](spec.md) — product and technical spec
- [`docs/release-plan.md`](release-plan.md) — release plan v0.1 to v1.1

The live originals are claude.ai documents: spec https://claude.ai/artifact/DyrgngY2mJQth2vBAM2U2Y and release plan
https://claude.ai/artifact/VrGatXc6tfzCN4j75eWSMc. If they change, update the copies here.

Working rule: **follow the release plan exactly, one release at a time. Do not add features from later releases.**

## Where we are: v0.2 "Affiliate-ready" (built, verified locally; not deployed)

v0.1 was verified on the Mac on 2026-12-11 (tests, build, smoke, panel click-through) and tagged `v0.1.0`.
v0.2 is code-complete. **`npm test` 119/119** (unit + API incl. T-0201 … T-0212), panel builds, migration 0002 up → down → up
works, and `npm run smoke:v02` passes against real Postgres, real Redis, the click server and the worker.

| Area | State |
| --- | --- |
| Migration `0002_affiliate_ready` | sources, tracking columns on clicks, conversion_types, payout_rules, conversion_history, campaign_postbacks, postback_out_log; `conversions.payout/currency` renamed to `revenue/revenue_currency`, new `payout*`, `payable` columns |
| `packages/core` | placeholders (full list, `{date:}`, `{conversion_time:}`, `{status:a=1 …}`), parameter mapping + unresolved-macro flag, payout rule matching + payable table, retry delays, CSV reader |
| `packages/db` | `conversionService.applyConversion` = the one transaction used by postbacks and CSV import; reports query |
| `packages/queue`, `apps/worker` | BullMQ `postback-out`; 6 attempts (now, +1 min, +5 min, +30 min, +2 h, +6 h ≈ 8.6 h); every attempt in `postback_out_log` |
| `apps/api` | sources (+ test-postback), payout rules, conversion types, campaign postbacks, outgoing log + resend, conversion detail, CSV import, daily report |
| `apps/panel` | Sources, Payout rules, Statuses, Daily report, Import CSV, Outgoing postbacks, Conversion detail; campaign form (source, mapping override, extra postbacks); click log shows tracking fields and unresolved macros |
| Not done | the real side-by-side test with an affiliate, the server deploy (local only by decision), the CRM changes |

### Decisions and assumptions in v0.2 (the plan was silent or ambiguous)

- **Outgoing jobs are queued after the DB commit**, not inside the transaction (Redis cannot join it). If Redis is down at that moment the conversion is saved but the postback is not queued; the failure is logged (`[queue] could not queue …`) and it can be sent with Resend only once it has a log row, so for now check the click server log. An outbox table would close this; not in the plan.
- **"5 attempts … about 9 hours"** is implemented as the first attempt plus 5 retries (1 min, 5 min, 30 min, 2 h, 6 h = 8 h 36 min), 6 attempts in total.
- **Job id** is `<conversion>-<status>-<target type>-<target id>` (BullMQ forbids `:` in custom ids); finished jobs are kept 30 days so the id is not reused. A sale → rejected → sale cycle therefore sends the second "sale" only through Resend.
- **Postback `payout=` is our revenue**; the affiliate's payout comes only from payout rules. The payout sent to the affiliate is the amount if `payable`, else 0.
- **Revenue when the CRM sends none stays empty.** The plan says "else the offer's default revenue", but no `offers.default_revenue` column is in the v0.2 database changes (the spec has it for later). **Question for the owner:** add it now or leave it for the offer settings in v0.4?
- **Profit** is not defined in the plan; the report uses confirmed revenue − payable payout, per currency (hold revenue is shown separately). Tell me if you want it computed differently.
- Conversions count in the report on the day they were first recorded, by current status. Unique clicks = distinct IP + user agent per day.
- Rule country is stored and compared but no geo exists before v0.3, so a rule with a country never matches yet.
- CSV import accepts `revenue` (or `payout`, as the CRM names it); it does not write to the incoming postback log, results are shown per line.
- A new package `packages/queue` was added (not in the plan's layout) so the click server, API and worker share job options.

### Known gaps / not yet verified

1. ZIP-offer click-through in the panel, and the full v0.2 demo by hand in the browser (create source, rule, campaign in the UI, then click and postback). The screens load without errors, and the API flow is covered by tests and `smoke:v02`.
2. Real retry timing over hours was not waited for; the delay table and one real delayed job in Redis were checked.
3. CRM side (separate MERN app): store `window.KT.subid` on the lead, send postbacks to the URL in Settings; to send repeat orders add `tid`.
4. Side-by-side test with Keitaro (plan: redirect offer to the Keitaro campaign with `sub_id_5={subid}`; keep our source postback OFF during the test so the affiliate is not paid twice).

## Windows note (why development moved to the MacBook)

On the Windows PC, Windows Application Control blocks the native file `@rolldown/binding-win32-x64-msvc` that Vitest 5 and Vite 8 need, so `npm test` and `npm run build` cannot run there. CI (Linux) is where they were verified. Other machines are not affected.

## Next steps

1. Answer the open questions above (offer default revenue, profit definition).
2. Click through the v0.2 demo by hand in the panel, fix what shows.
3. Tag `v0.2.0`, then start **v0.3 — Smart routing** (flows, filters, geo/device, bots, landings, uniqueness, simulation).

## Handy commands

```bash
npm test                    # unit + API tests (needs Postgres; tracker_test database)
npm run test:unit
npm run test:api
npm run build               # panel
npm run migrate             # / migrate:down
npm run admin:create -- you@example.com 'a-long-password'   # password arg needed when there is no terminal
npm run dev:worker          # outgoing postbacks (needs Redis)
npm run smoke:v02 -- --host track.localhost   # v0.2 end-to-end (click server + worker running)
npm run domain:add -- track.localhost
```
