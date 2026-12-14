# Project status

_Last updated: 2026-12-13 — v1.7 networks, groups, offer fields, Trends built (not clicked through); v1.6 pop-up forms with tabs built (not clicked through); v1.5 Keitaro-style panel part 1 built (dark theme, icon menu, dashboard, stats lists; not clicked through yet); v1.4 Facebook at scale built (connect many accounts from one token, saved pixels, CPL, 20-minute import); v1.3 campaign archive/clone/delete added (spec gap), first deployment on a DigitalOcean droplet works; earlier: v1.2 daily roll-up built and measured: little gain on generated data, see below; v1.1 partly done (what needs no real traffic); v1.0 not verified against Facebook; full test suite green on the Mac (227 passed, 3 skipped)._

## Source documents

The product spec and the release plan are the source of truth. Copies (snapshot 2026-12-09, diagrams omitted) are in this repo:

- [`docs/spec.md`](spec.md) — product and technical spec
- [`docs/release-plan.md`](release-plan.md) — release plan v0.1 to v1.1

The live originals are claude.ai documents: spec https://claude.ai/artifact/DyrgngY2mJQth2vBAM2U2Y and release plan
https://claude.ai/artifact/VrGatXc6tfzCN4j75eWSMc. If they change, update the copies here.

Working rule: **follow the release plan exactly, one release at a time. Do not add features from later releases.**

## Where we are: v1.7 "Keitaro-style panel, part 3" (built; not clicked through in a browser)

Owner's request 2026-12-13 (phase D). Plan: last section of [`release-plan.md`](release-plan.md). `npm test` 271 passed, 3 skipped (T-1701, T-1702 in `packages/core/test/redirect.test.js`; T-1703 … T-1708 in `tests/api/networks.test.js`; T-1709, T-1711 in `apps/panel/src/lib/stats.test.js`); migration 0011 down → up works; panel build passes.

- **Affiliate networks** (menu: Affiliate networks): admin creates/edits/deletes; buyers read. A network's *offer parameters* (e.g. `subid={subid}`) are added to the URL of each of its redirect offers when the visitor is sent. The screen shows each network's numbers (sum of its offers) for a period.
- **Offer fields:** network, countries (information only; flows still route by country), redirect type 302 / 301 / meta refresh / JavaScript.
- **Groups** for campaigns, offers, landing pages, sources: a Group column and filter in each list; only an admin sets one (click the group cell; a prompt box asks for the name, empty removes it). Stored in `entity_groups`, no change to the existing APIs.
- **Trends** (Reports ▸ Trends): top 5 values of campaign / offer / landing page / source / country / network over days or hours, any of clicks, UC, conversions, cost, revenue, profit.
- **Looked at in Chrome (2026-12-13):** dashboard, Campaigns/Offers lists, Affiliate networks (empty), Trends (real smoke data), the Offer, Landing and Campaign pop-ups. Found and fixed: Save/Cancel showed on the Flows, Postbacks and Facebook events tabs. Not yet tried: saving from a pop-up, creating a network, setting a group, the redirect types in a browser.
- **Not verified:** the redirect pages meta/js were tested on the click server but not in a real browser; the network parameters were not tried against a real network.
- **Not in:** buyers setting groups, routing by an offer's countries, a postback URL per network, saving Trends reports.
- **Fixed 2026-12-14:** creating, editing or deleting a network was not announced to the click servers, so old offer parameters could be used for up to 5 minutes (test added under T-1704; all 207 API tests pass on the Windows PC).
- **Noticed in a code read, not fixed:** the Dashboard and Trends charts draw a loss as zero; a list's total row leaves out archived campaigns; Trends ignores a report cut off at 5,000 rows; clicking outside a pop-up discards what was typed.

## Earlier: v1.6 "Keitaro-style panel, part 2"

Owner's request 2026-12-13 (phase C). Plan: last section of [`release-plan.md`](release-plan.md). Panel only, no API or database change. T-1601, T-1602 in `apps/panel/src/components/Modal.test.js`; panel build passes.

- Offer, Landing page, Source and Campaign forms open in a pop-up (Esc, × or a click outside closes it) with tabs: Offer Main/Settings; Landing Main/Offer link (copyable `<a href="{offer}">` snippet); Source Main/Postback (test postback moved there); Campaign Main/Settings, and after saving also Flows/Postbacks/Facebook events.
- All tabs stay mounted, so typing survives tab switching; a required field left empty on a hidden tab switches to that tab.
- **Not verified:** nobody opened the pop-ups. Check each of the four, including saving and the flow editor inside the Campaign pop-up.
- **Not in:** Affiliate Networks, groups, offer countries and redirect types, Trends (phase D).

## Earlier: v1.5 "Keitaro-style panel, part 1"

Owner's request 2026-12-13: make the panel look and work like Keitaro. Plan: last section of [`release-plan.md`](release-plan.md). `npm test` 259 passed, 3 skipped (T-1501 … T-1506 in `apps/panel/src/lib/stats.test.js`, T-1507 in `tests/api/panelstats.test.js`); panel build passes. No API or database change.

- **Look:** dark theme (colour variables in `index.css`), green primary buttons, icon sidebar with groups (Reports, Settings, Maintenance, Integrations).
- **Dashboard:** period dropdown, 7 coloured tiles, by-hour chart with switchable lines, breakdown tables (campaign, landing page, offer, source) with totals, recent clicks, Health card kept.
- **Stats lists** for Campaigns, Offers, Landing pages, Sources: period, search, sortable columns, column picker (saved in the browser), totals row, paging, CSV export.
- **Not verified:** nobody looked at the screens in a browser (dark colours on every old screen, the chart, the column picker). Look through every screen once.
- **Not in (later parts):** pop-up edit forms with tabs, Affiliate Networks, groups, Trends, offer countries and redirect types, a "clicks log" with Keitaro's columns.

## Earlier: v1.4 "Facebook at scale" (built; the new Facebook screens not clicked through, no real Facebook account used)

Owner's request 2026-12-13: Keitaro runs 53 ad accounts for costs and 16 pixels for conversions; entering those one by one was too slow.
Plan: last section of [`release-plan.md`](release-plan.md). `npm test` 252 passed, 3 skipped (T-1401 … T-1408 in `tests/api/fbscale.test.js`); migration 0010 up → down → up works.

- **Connect from one token:** `POST /api/fb/discover` lists every ad account a token can read (several pages, connected ones marked, nothing stored); `POST /api/fb/accounts/bulk` adds the ticked ones with an optional media buyer. A never-imported account pulls 7 days on the worker's next run.
- **Saved pixels:** `fb_pixels` + `campaigns.fb_pixel_id`; a campaign picks a saved pixel, and the pixel/token are looked up at send time, so replacing a saved token changes all campaigns using it. Delete is refused while a campaign uses one.
- **CPL** in reports, CSV and totals: cost ÷ (leads + sales + rejected). CPA (cost ÷ leads + sales) is unchanged.
- **Facebook import every 20 minutes** (was 30). `docs/spec.md` and the v1.0 plan lines were changed to match.
- A test (T-0504) pinned the exact CSV header; it now includes `cpl`.
- **Not verified:** the new panel screens (build passes, nobody clicked them); everything against real Facebook (stand-in only); 53 accounts at once. Try with a few real accounts first.
- **Not in:** "Log in with Facebook" (needs a Meta app review), TikTok, Google Ads.

## Earlier: v1.3 "Campaign housekeeping"

(Built; panel buttons not clicked through by hand yet.)

The spec lists "Clone campaign, archive/restore", which v0.1–v1.2 never built; delete was missing too. The owner asked for all three
on 2026-12-13; the plan is the last section of [`release-plan.md`](release-plan.md). `npm test` 244 passed, 3 skipped
(T-1301 … T-1307 in `tests/api/housekeeping.test.js`); migration 0009 up → down → up works on `tracker_test`.

- **Archive / restore:** status `archived` (hidden unless "Show archived"), link answers 404, data kept; restore returns it as `paused`.
- **Clone:** settings, mapping, flows with targets and filters, extra postbacks; not the Facebook CAPI token; status `paused`; alias `<alias>-copy`, `-copy2` …
- **Delete:** only a campaign with no clicks, no conversions and no summary rows (else 409: archive it). Flows and postbacks go with it.
- All four are in the audit log; a media buyer only reaches their own campaigns.
- **Not verified:** the new buttons in the panel (the build passes, nobody has clicked them).

**First deployment (2026-12-13, owner):** a 2 vCPU / 4 GB DigitalOcean droplet (Ubuntu 24.04), `deploy/setup-server.sh` plus the printed steps, release `v1.2.0`; all 12 `npm run smoke` checks passed there; panel and tracking domain are live. Found on the way: `setup-server.sh` failed on bash 5.2 (apostrophe inside `${…:?…}`), fixed in `8180fbe`. Not done yet on that server: backups (`BACKUP_S3_*`), a reboot test, Telegram, a real click and postback by hand. Do not use an existing busy server: the first one tried had Ubuntu 20.04, Postgres 12, Redis 5, nginx on 80/443 and no free memory.

## Earlier: v1.2 "Daily roll-up" (built and measured; the speed gain is small on generated data)

Chosen by the owner on 2026-12-12 from the backlog; its plan is the last section of [`release-plan.md`](release-plan.md).
`npm test` 237 passed, 3 skipped, also after the rebuild fix (T-1201 … T-1207 in `tests/api/rollup.test.js`); migration 0008 up → down → up works.

| Area | State |
| --- | --- |
| Migration `0008_daily_rollup` | `stats_daily`, `stats_rollup_state`, `stats_dirty_days`, triggers that mark a day when an hourly row older than 48 h changes |
| `packages/db` | `stats.rollup` (job), `rollupDailyTo` (what a report may read), `rollupDifferences` (check); the report builder reads `stats_daily` for rolled-up days and `stats_hourly` for the rest; `rollup_to` in the result |
| Worker | job every 15 minutes; the nightly summary check also compares the roll-up |
| Benchmark | `tests/load/report-bench.mjs` (scratch `_bench` database, generated clicks, roll-up off vs on) |

Design points: today and the two days before are always hourly; a marked (changed) day and everything after it is read from
the hourly rows until the job rebuilds it, so reports are exact at all times; a changed reporting time zone makes the job rebuild.
Reports by hour or by a raw-click field (browser, OS …) do not use the roll-up. Found by T-1205: after a time-zone change `through`
must be set exactly, not with GREATEST (fixed).

### Report times (Mac, PostgreSQL 16, 3,000,000 generated clicks over 30 days, median of 3, `tests/load/report-bench.mjs`)

All numbers are identical with the roll-up on and off (checked by the script). Seconds, roll-up off → on:

| Report | Default `work_mem` (4 MB), 300 sub IDs | Default `work_mem`, 5 sub IDs | `work_mem` 256 MB, 5 sub IDs |
| --- | --- | --- | --- |
| Campaign + affiliate | 0.63 → 0.72 | 0.60 → 0.63 | 0.63 → 0.69 |
| Day + campaign + country | 1.26 → 2.08 | 1.07 → 1.93 | 1.23 → **0.93** |
| Affiliate + country + device | 0.73 → 2.15 | 0.73 → 2.03 | 0.73 → 0.79 |
| Day + campaign + sub_id_1 | 4.65 → 4.61 | 1.00 → 1.86 | 1.12 → **0.85** |
| Day + campaign | 0.96 → 0.75 | 0.87 → 0.66 | 0.95 → 0.73 |
| Hour + campaign (hourly rows, unchanged) | 1.11 | 1.07 | 1.12 |
| Day + campaign + browser (raw clicks, unchanged) | 2.82 | 2.80 | 2.81 |

**What this says, plainly:**

- **The roll-up barely shrinks the data here.** The generated clicks spread over so many field combinations that the hourly summary has about one row per click (3.0 M hourly rows → 2.7–2.8 M daily rows). A daily roll-up only helps where the same combinations come back many times a day, which is what real traffic at much higher volume does; the generated 3 M clicks do not show it. **Whether it helps on real traffic is not known.**
- **With the default memory setting it can be slower** (2.0 s instead of 1.1 s on three reports): the grouping sorts millions of rows and spills to disk, and reading both tables costs extra. With `work_mem` at 256 MB the spill disappears and the roll-up is about 25% faster (0.93 vs 1.23 s).
- **The memory setting matters more than the roll-up.** Raising `work_mem` (and the planner's `shared_buffers`) is the cheaper first step on the server; the plan already lists "tune Postgres memory settings" for v1.1.
- **Target "slowest 30-day report under 2 s":** met by every report that reads summaries, once memory is set (default memory: 1 of the 4 summary reports tested here took 4.65 s in the 300-sub-ID case, with or without the roll-up). **Not met** by reports on raw-click fields (browser, OS …), 2.8 s; this release does not change them.
- The generator is a rough stand-in: a real campaign has fixed offers, sources and flows, so real data has far fewer combinations. Repeat the benchmark on real data before deciding to keep the roll-up job running.

**Found while measuring:** `stats:rebuild` ran for 30+ minutes on 3 M clicks because the per-row trigger that marks days for the roll-up ran once per rewritten row. Fixed: the rebuild now marks its days itself and switches the trigger off inside its own transaction.

**Kept as built:** the roll-up is correct (T-1201 … T-1207) and costs little (a 15-minute job, one extra table). It can be left running or the worker line `every(15 * 60_000, 'rollup', …)` removed; reports stay correct either way because they fall back to the hourly rows.

## Earlier: v1.1 "Polish" — partly done, **not complete**

The owner chose (2026-12-11) to do now what needs no real traffic, and to test everything on the Mac at the end.

| Done | State |
| --- | --- |
| Lost postbacks | Outgoing postbacks and Facebook events are written to `postback_outbox` with the conversion (migration `0007_polish`); the worker queues what a request could not. The queue is given 2 s, so a postback is answered with Redis away |
| Report speed | Time zone functions marked parallel-safe, the date range visible to the query planner, names looked up after grouping |
| Runbook | [`docs/runbook.md`](runbook.md). Followed: *restoring from backup* (local database) and *rotating a leaked postback key* (test). The server commands in the others are untried |
| Server script | `setup-server.sh` now creates `APP_KEY` (untested like the rest of it) |

Report times on 3,000,000 generated clicks over 30 days (Windows PC, default Postgres settings):

| Report | Before | Now |
| --- | --- | --- |
| Campaign + affiliate | 1.9 s | 0.7 s |
| Day + campaign + country | 6.3 s | 1.2 s |
| Affiliate + country + device | 2.2 s | 0.7 s |
| Browser (raw clicks) | 2.7–3.5 s | 1.2 s |
| Day + campaign + sub_id_1 | — | **3.1 s** |
| Day + campaign + browser (raw clicks) | — | **3.9 s** |

So "slowest report under 2 s" is **not met** for the heaviest three-way groupings. Measure on real data first; the plan's
next steps are server memory settings and a daily roll-up table.

**Waiting for real use:** bug and request triage, tuning from real query statistics, the 14-day comparison with Keitaro,
Keitaro history export, switch-off checklist.

**Small request noted for triage:** the Conversions screen cannot search by the affiliate's click ID.

**Verified on the Mac (2026-12-12), after pulling:** `npm test` 227 passed, 3 skipped, 0 failed. T-1010 (backup → restore) first failed
there because the Mac runs PostgreSQL 16 but `pg_dump` / `pg_restore` on the PATH were 17 (a 17 dump does not restore into 16).
Fixed in code (`0643541`): with `PG_BIN_DIR` unset, the worker uses the client tools matching the database's major version
(Homebrew `postgresql@N`, `/usr/lib/postgresql/N/bin`), else the PATH. v0.3 smoke scripts (`smoke:v02`, `smoke:v03`) were
run on the Mac at the time of v0.3; not re-run since v0.4–v1.1.

Also fixed: three v1.0 tests that compared summaries with raw data called the function wrongly and could not fail. Called
correctly, they pass.

## Earlier: v1.0 "Facebook" (code complete; Facebook not verified, not run by hand, not deployed)

The owner has no Facebook ad account connected yet and chose (2026-12-11) to build all of v1.0 anyway and connect it
later. Everything that talks to Facebook is tested only against a stand-in that answers as Meta documents it.

| Area | State |
| --- | --- |
| Migration `0006_facebook` | `fb_accounts`, `fb_costs`, `cost_allocations`, `fb_unattributed`, `fb_sync_log`, `capi_log`, `backups`; cost mode and CAPI columns on campaigns; `cost_inr` on clicks; source type `facebook`; setting `fb_api_version` (`v26.0`) |
| Cost | payout / Facebook / manual per campaign, carried into summaries, reports and dashboard |
| Worker | Facebook import every 30 minutes, Conversions API jobs, nightly backup + weekly restore check, five new alerts |
| API / panel | Facebook screen, Facebook events log, campaign cost fields and Conversions API section, Facebook source template, backup state under Health |

### Changed behaviour in v1.0 — confirmed by the owner (2026-12-11)

- **Profit is now confirmed revenue − cost.** Before it was revenue − payable payout. For payout campaigns the number is
  the same (their cost *is* the payable payout). For Facebook and manual campaigns payout is no longer subtracted.
- Existing campaigns were set to cost mode *payout*, so their old data now also shows a Cost, ROI and CPA.

### Assumptions in v1.0 (the plan was silent)

- Cost is stored on each click (`clicks.cost_inr`) so reports on raw clicks and the summaries agree.
- Spend is split to the last 0.0001 rupee; bot clicks get none. Each import re-allocates the days it pulled, so late clicks are picked up. Clicks that arrive more than 3 days after their day was last pulled get no cost.
- A campaign's mode is remembered on the click and on the conversion, so a change affects new data only.
- `cost=` / `currency=` are read from the link's parameters (kept in extra parameters).
- Connecting, changing and importing ad accounts and Conversions API settings: admin only. A buyer sees accounts assigned to them. Without the revenue switch the value of a Purchase is hidden in the log.
- A 10-digit `ph=` is treated as an Indian number (91 is added before hashing).
- The "more than 10% unattributed" alert is about yesterday, once per account and day. The CAPI error alert needs at least 5 events in the last hour.
- Backups have their own S3 signing code instead of an SDK package. The restore check wipes its scratch database.

### Not verified

1. **Anything against real Facebook**: token and permissions, import numbers against Ads Manager (T-1002), paging and rate limits, events in Events Manager (T-1006 live), the API version.
2. **No backup was sent to real S3 storage.** The signing matches Amazon's published example; backup and restore were run with a local folder.
3. **Nothing was clicked in a browser.** CI only proves the panel compiles.

## Earlier: v0.5 "Team" (code complete; not run by hand, not deployed)

Built on the Windows PC. There: 200 tests with a stand-in runner on a throwaway PostgreSQL 18, and migration 0005 down
and up again with data. CI runs the real suite, Redis, the panel build and the smoke scripts.

| Area | State |
| --- | --- |
| Migration `0005_team` | roles, source / revenue switch / forced password change on users, campaign owner, offer and landing creator, `audit_log`, `alert_settings`, `alert_sent`, `monitors`, `monitor_results` |
| Access | every list query takes a scope; revenue removed from answers in one place; affiliates reach only `/api/portal/*` |
| API | users, `/me/password`, audit, alerts, monitors, portal |
| Worker / API | page monitors, health alerts; the API raises "worker down" |
| Panel | menus by role, forced password change, Users, Alerts, Page monitors, Audit log, affiliate portal (7 screens) |

### Owner decisions for v0.5 (2026-12-11)

- The audit log is kept **12 months** (the spec said 2).
- **No separate lead or sale Telegram alerts**; a campaign postback to Telegram covers that.
- Affiliates **can view their own payout rates** (portal screen "Rates", `GET /api/portal/rates`): the spec had it, the release plan did not.

### Assumptions in v0.5 (the plan was silent)

- A deactivated user or a changed password ends sessions on their next request (the user is read on every request), instead of deleting rows from the session store. Nothing can be done with the old session.
- Single records reached through an already checked parent (a campaign's flows and postbacks) are not scoped a second time inside the query.
- Only the admin can: import CSV, change statuses, sources, payout rules, domains, bot lists, settings and users.
- Buyers see every offer and landing by name, but the address only of their own; sources without their postback URL.
- A buyer without the revenue switch: the CRM's `payout=` is removed from the incoming log, filled postback URLs show only the host, and a campaign postback may not use `{revenue}` or `{profit}`.
- Affiliate source postbacks now send `{revenue}` empty. **A source URL that used `{revenue}` before v0.5 gets nothing there now.**
- Affiliates see the campaign's alias, not its internal name.
- In production, postbacks, test postbacks and page checks refuse private and local addresses (`ALLOW_PRIVATE_URLS=true` allows them).
- A monitor that switched an offer off is undone with "Turn on" under Offers; a flow is turned on by editing it.
- The temporary password is shown once to the admin, who passes it on; the tracker sends no email.

### Not verified

1. **Nothing was clicked in a browser**, including the affiliate portal on a phone. CI only proves the panel compiles.
2. **No real Telegram message was sent**; tests use a stand-in. Needs the owner's bot token.
3. Page checks against real sites over HTTPS, and the private-address block with real DNS.
4. T-0509 was run by moving the clock, not by stopping a real worker.

## Earlier: v0.4 "Ready for full traffic" (code complete; not run by hand, not deployed)

Built on the Windows PC. Verified there with a throwaway PostgreSQL 18 and a stand-in test runner (182 tests, migration
from v0.3 data, down to empty and up again). CI (Node 22, PostgreSQL 16, Redis 7) runs the real Vitest suite, the Redis
tests, the panel build and the three smoke scripts against running click, worker and API processes.

| Area | State |
| --- | --- |
| Migration `0004_full_traffic` | `stats_hourly` (filled from existing data), `saved_reports`, `currency_rates`, INR columns on conversions, offer cap / default revenue, domain columns, `maintain_partitions()`; database triggers keep INR amounts and conversion summaries |
| Click path | in-memory configuration snapshot (API publishes `config:changed`; full reload every 5 minutes), `q:clicks` / `q:lp` queues, `c:<subid>` cache for 48 h, direct write when Redis is away |
| `apps/worker` | click writer, nightly partitions + summary check, domain check every 10 minutes, heartbeat, cap counters at start |
| API | report query / CSV export / saved reports, dashboard, health, domains, currency rates, `/internal/domain-allowed` |
| Panel | Dashboard, Reports (replaces Daily report), Domains; offer cap and default revenue; retention and exchange rates in Settings |
| Deploy | Caddy on-demand SSL, PM2 one click process per core minus one, Redis AOF (all untested) |

### Decisions and assumptions in v0.4

**Confirmed by the owner (2026-12-11):** a full offer with no alternative is skipped (404 if the flow has no other offer); saving a rate converts the covered conversions again and a currency with no rate counts as 0; revenue, EPC and profit use confirmed money only and bots are not counted as clicks; the reporting time zone is changed only through `.env`. Details below; points beyond these are my assumptions.


- **Owner decisions (2026-12-11):** exchange rates are typed in by hand until a provider is chosen; offer default revenue is an amount plus a currency; server-only checks wait.
- A rate applies from its date until the next entry. Saving or deleting one converts the conversions it covers again. A currency with no rate counts as 0 in reports and is listed in Settings. An amount without a currency is INR.
- A full offer with no free alternative is skipped; if the flow has no other offer the visitor gets 404 (`cap_reached`). Rejecting a conversion does not free a cap place.
- Reports: bot clicks are only in the "Bots" column; unique = unique for the campaign; revenue, EPC and profit use confirmed money; CR = (leads + sales) / unique. Cost, ROI and CPA stay empty until v1.0. The old daily-report API is unchanged.
- The configuration cache reloads a single campaign on campaign changes, and everything for other changes.
- The reporting time zone is shown in Settings but set by `REPORT_TZ`; changing it does not re-bucket old summaries.
- Domain status "Waiting for DNS" also covers a domain whose A record points elsewhere. Without `SERVER_IP` any A record counts.

### Report speed, measured on the Windows PC (2026-12-11)

3,000,000 clicks over 30 days (2.7 million summary rows), PostgreSQL 18 with default settings, after speed fixes:

| Report | Before | After |
| --- | --- | --- |
| Campaign + affiliate (plan target: under 2 s) | 6–8 s | **2.1 s** |
| Day + campaign + country | 29–33 s | 5.8 s |
| Affiliate + country + device | 5–6 s | 2.3 s |
| Dashboard | 3.1 s | about 0.35 s |

So the 2 s target is **not quite met** on this data. About 1 s is reading the summary rows; the random test data barely compresses into summaries, and Postgres was not tuned. Measure again on real data and the server.
Saved reports keep fixed dates, not "last 7 days".

### Load tests on the Windows PC (2026-12-11)

Run with a one-off script (not `tests/load/k6.js`, k6 is not installed): real click app and PostgreSQL, **in-memory stand-in for Redis**, load made on the same PC, one click process.

| Test | Result |
| --- | --- |
| T-0401: 100 clicks/s + 5 postbacks/s, 10 min (no ramp) | 60,000 clicks all answered and stored; p95 4.3 ms, max 263 ms; 2,999 of 2,999 postbacks OK; queue empty 0.8 s after |
| T-0402: database stopped for 60 s | 18,000 clicks all answered and stored; p95 4.6 ms during the stop; queue reached 6,115 and emptied after restart |

**Postbacks fail while the database is down:** they get a 500 and are not saved (about 300 in the 60 s test). The plan does not say what should happen; the CRM has to resend them (**owner to check that it retries**).

### Not verified

1. **Nothing was clicked in a browser.** The panel could not be built on the Windows PC; CI only proves it compiles.
2. T-0401 with k6 and real Redis, on the server.
3. T-0407 (real certificate) and the Caddyfile, PM2 and Redis settings need a server.
4. Click speed with real Redis, the network and Caddy.
5. Stopping Redis under traffic (only simulated in tests).

## Earlier: v0.3 "Smart routing" (built, verified locally; not deployed)

**`npm test` 160/160** (unit + API incl. T-0301 … T-0312), panel builds, migration 0003 up → down → up works on `tracker_test`
and ran on the dev database (existing campaigns got a default flow + offer target), `npm run smoke:v03` passes through real
Redis (bot → 404, device flow, click limit 2/day, uniqueness) and `smoke:v02` still passes. Panel checked in the browser:
campaign form, flow list, simulator, bot lists, landings and click log load without errors.

| Area | State |
| --- | --- |
| Migration `0003_smart_routing` | landings, flows, flow_targets, bot_ips, bot_user_agents; campaign routing settings; click enrichment + routing columns; `conversions.country` |
| `packages/core` | enrichment (device, language, geo, bots), filters, flow engine (`chooseFlow` / `decideRoute` / `commitRoute`), memory kv |
| `packages/queue` | `createRedisKv` (uniqueness, sticky, click-limit counters) |
| `apps/click` | flow routing, landings (`/l/:id` files, `/_lp` and `/?_lp=1` landing → offer), actions, 3-hop limit |
| `apps/api` | flows CRUD + reorder, simulator, landings (ZIP/URL), bot lists, meta lists, click-log filters |
| `apps/panel` | flow editor in the campaign (filters, targets, up/down order), simulator, Landings, Bot lists, richer click log |

### Decisions and assumptions in v0.3

- **Geo needs the user's MaxMind account.** No GeoLite2 files are bundled or downloaded; set `GEOIP_CITY_PATH` / `GEOIP_ASN_PATH`. Without them country/region/city/ISP stay empty and country filters never match. Tests use a fake reader.
- **`ua-parser-js` is pinned to 1.0.42** (MIT); 2.x is AGPL.
- Evaluation only reads; uniqueness, click-limit counters and sticky are written when a real click is routed. The simulator never writes.
- Sticky applies to any non-forced flow when the campaign has it on. Landing and offer are each picked by weight.
- After a "send to campaign" hop the click row's `campaign_id` is the **final** campaign; max 3 hops, then 404 with reason `loop`. 404 clicks are recorded with `route_reason`; unknown or paused campaigns record nothing.
- ISP filter is a case-insensitive substring; language is the primary subtag only; empty user agent counts as bot (switch in Bot lists).
- Bot-list changes reach the click server within its cache TTL. Reserved aliases now include `p`, `l`, `_lp`.
- Flow reorder uses up/down buttons instead of drag and drop.
- `campaigns.offer_id` is nullable and ignored on edit; the offer given at creation only seeds the default flow.
- Clicks sent without a User-Agent (such as the smoke scripts) are flagged `ua_empty` bots; harmless unless a flow filters on bots.
- No `{country}` placeholder (not in the plan).

### Known gaps / not verified

1. Real geo lookup with GeoLite2 files (needs the owner's MaxMind licence key) and the `geoipupdate` cron on the server.
2. Landing upload through the panel's file input was not clicked through (API upload is tested).
3. Filter editor UI for every filter type was not hand-tested; API validation is covered by tests.

### Fixed after a review (2026-12-11)

- A cookie with a stray `%` made every click from that visitor fail with a 500.
- A non-hex `h` in the landing → offer link could 500 instead of falling back to the cookie.
- Outgoing postbacks took `{offer_name}` from the campaign's first offer, not the click's; `{campaign_name}` and `{offer_name}` were empty for campaigns created without an offer.

Covered by `tests/api/regressions.test.js` (run in CI; not re-run on the Mac).

## Earlier: v0.2 "Affiliate-ready" (built, verified locally; not deployed)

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
- **Revenue when the CRM sends none stays empty.** The plan says "else the offer's default revenue", but no `offers.default_revenue` column is in the v0.2 database changes (the spec has it for later). **Owner decision (2026-12-11): leave it for the offer settings in v0.4.**
- **Profit** is not defined in the plan; the report uses confirmed revenue − payable payout, per currency (hold revenue is shown separately). **Owner confirmed 2026-12-11.**
- Conversions count in the report on the day they were first recorded, by current status. Unique clicks = distinct IP + user agent per day.
- Rule country is stored and compared; since v0.3 it matches the click's country (needs geo files).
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

1. On the Mac: `git pull`, `npm install`, `npm run migrate`, add `APP_KEY` to `.env`, start click, API, worker and panel.
2. Click through v0.4, v0.5 and v1.0 (cost modes in the campaign form, Reports, Facebook screens).
3. Connect a Telegram bot under Alerts and press Test.
4. Choose backup storage (S3-compatible) and set `BACKUP_S3_*` and `BACKUP_CHECK_DATABASE_URL`.
5. When there is a Facebook ad account: system-user token, connect it, compare a day's spend with Ads Manager, send a CAPI test event.
6. Check that the CRM resends a postback that got an error.
7. Get GeoLite2 files (owner's MaxMind account) and try real country/ISP routing.
8. Run the side-by-side with Keitaro, collect problems, then finish **v1.1**.

## Handy commands

```bash
npm test                    # unit + API tests (needs Postgres; tracker_test database)
npm run test:unit
npm run test:api
npm run build               # panel
npm run migrate             # / migrate:down
npm run admin:create -- you@example.com 'a-long-password'   # password arg needed when there is no terminal
npm run dev:worker          # click writer, outgoing postbacks, scheduled jobs (needs Redis)
npm run smoke:v02 -- --host track.localhost   # v0.2 end-to-end (click server + worker running)
npm run smoke:v03 -- --host track.localhost   # v0.3 routing through real Redis (click server running)
npm run domain:add -- track.localhost
npm run stats:rebuild -- 2026-12-01 2026-12-07   # recompute summaries from raw data
```
