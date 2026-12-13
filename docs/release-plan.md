<!--
  Snapshot of the claude.ai document "Own Click Tracker — Release Plan (v0.1 to v1.1)", copied into the repo on 2026-12-09 so Claude Code and
  collaborators can read it offline. Diagrams from the original are not included (marked below).
  If this file and the live document differ, tell the owner; the owner's latest decision wins.
-->

# Own Click Tracker — Release Plan (v0.1 to v1.1)

2026-12-09 ·

Seven two-week releases take the tracker from one working link to a full Keitaro replacement in 14 weeks; each ends deployed and working on real clicks. This plan details every release; the product spec holds the decisions it builds on.

## Release map

Each release builds on the one before and unlocks one step of the move away from Keitaro (marked with a diamond).

> _Diagram in the original document: release map · 7 releases, 5 migration steps._

Affiliates can run on our tracker from v0.4; v1.0 is the first release that replaces Keitaro completely.

## Shared foundation

Every release uses the same repository, environments, deploy steps and conventions, set up in v0.1 and never rebuilt.

### Repository layout

One repository, three deployable apps and shared code:

```
tracker/
  apps/
    click/        Express: click handler, pages, postback endpoint (public, fast path)
    api/          Express: admin + portal API, auth, reports
    worker/       Node: BullMQ workers (click writer, stats, postbacks, Facebook)
    panel/        React + Vite: admin panel and affiliate portal
  packages/
    db/           SQL migrations, query helpers (node-postgres)
    core/         shared logic: placeholders, filters, payout rules, status rules
    config/       env loading and validation
  deploy/         Caddyfile, PM2 ecosystem file, backup scripts
  tests/          end-to-end tests that hit a running server
```

Shared logic (placeholders, filters, status rules) lives in `packages/core` so the click server, API and workers use exactly the same code.

### Technology choices

| Need | Choice | Why |
| --- | --- | --- |
| HTTP servers | Express | Matches existing MERN skills |
| Database access | `pg` (node-postgres) + plain SQL migrations | Full control over partitions and indexes |
| Migrations | `node-pg-migrate` | Numbered SQL files, up and down |
| Queues | BullMQ on Redis | Retries, delays, dashboards |
| Validation | `zod` | Same schemas for API input and env config |
| Auth | bcrypt + HTTP-only session cookie (stored in Redis) | Simple and safe for a private panel |
| Panel | React + Vite + Tailwind, TanStack Query | Mobile-first, fast data screens |
| Geo / device / bot | `maxmind` (GeoLite2), `ua-parser-js`, `isbot` | Free, in-memory, fast |
| Process manager | PM2 | Restarts, logs, cluster mode for the click server |
| Web server / SSL | Caddy | Automatic certificates for every domain |

### Environments

| Environment | Where | Used for |
| --- | --- | --- |
| Local | Developer machine, Docker Compose for Postgres + Redis | Building and unit tests |
| Production | The tracker VPS | Real traffic; every release is deployed here |

A separate staging server is not needed: new features ship behind switches, and Keitaro remains the fallback until v1.0.

### Deploy steps (every release)

1. Tag the release in git (`v0.2.0`).
2. Back up the database (`pg_dump`, excluding `clicks`).
3. Pull the tag on the server, install dependencies, build the panel.
4. Run migrations.
5. Reload with PM2 (`pm2 reload` — zero downtime for the click server).
6. Run the release's smoke test: one click, one postback, check logs.

### Conventions

- **IDs:** settings tables use integer IDs; `subid` is a 12-character random string (`nanoid`, lowercase letters and digits).
- **Time:** stored in UTC (`timestamptz`); shown in each user's time zone, default Asia/Kolkata.
- **Money:** `numeric(14,4)`; original amount + currency + INR amount stored together.
- **Errors:** every error is logged with a request ID; postback errors are also stored in the postback log with a readable reason.
- **Config:** all secrets in `.env`, validated at start-up; the app refuses to start if one is missing.
- **Switches:** unfinished features hidden behind settings flags so a release can ship while the next is being built.

### Testing approach

- **Unit tests** (Vitest) for `packages/core`: placeholders, filters, status transitions, payout rules, currency conversion.
- **API tests** (Supertest) against a test database for every endpoint.
- **End-to-end smoke test** script per release: makes a real click on the server, sends a postback, checks the database and logs.
- **Load test** (k6) from v0.4 on.

### How each release section is laid out

Goal → user stories → scope → technical design → database changes → API endpoints → screens → acceptance criteria → test cases → risks and dependencies → demo.

## v0.1 — Walking skeleton (sprint 1, weeks 1–2)

### Goal

One tracking link shows our ZIP page with a real subid, the CRM's postback records a lead against that click, and both are visible in the panel — on the production server.

### User stories

| ID | As a… | I want… | So that… |
| --- | --- | --- | --- |
| US-0101 | Admin | to log in to the panel | only I can change settings |
| US-0102 | Admin | to create an offer from a ZIP or a URL | I can show our own page or an outside one |
| US-0103 | Admin | to create a campaign with a domain and alias that sends traffic to one offer | I have a link to give out |
| US-0104 | Visitor | the link to open the page immediately | I don't leave before it loads |
| US-0105 | Admin | the page to contain the click's subid | the form can send it to the CRM |
| US-0106 | CRM | to send `subid` + `status` to a postback URL | the tracker records the lead or sale |
| US-0107 | Admin | to see every click, conversion and postback request | I can check the chain works |

### Scope

**In:** server and SSL for one tracking domain and one admin domain; admin login; offers (local ZIP, redirect); campaigns with one offer each; click recording; placeholders `{subid}`, `{campaign_id}`, `{offer_id}` and any URL parameter; incoming postback with statuses lead and sale; click, conversion and postback logs.

**Not in (later releases):** flows and filters, sources, affiliate postbacks, payouts, rejected/trash, reports, caching and queues, multiple domains, roles.

### Technical design

**Server setup.** Ubuntu 24.04 LTS, Node 22 LTS, PostgreSQL 16, Redis 7 (sessions now, queues later), Caddy 2, PM2. Firewall open on 22, 80, 443 only. App runs as a non-root `tracker` user. Uploaded pages live in `/var/tracker/pages/`.

**Caddy routing.**

```
trk-example.in  → localhost:3001   (click app)
admin-example.in → /api/* to localhost:3002 (api app), everything else = panel build (static)
```

Caddy adds `X-Forwarded-For`; Express runs with `trust proxy` = 1 so `req.ip` is the visitor's real IP.

**Click request — `GET /:alias`:**

1. Find the campaign by host + alias (small in-process cache, 30-second expiry). Not found or paused → 404.
2. Create the subid: `nanoid(12)` with lowercase letters and digits.
3. Insert the click: subid, campaign_id, offer_id, ip, user_agent, referrer, all query parameters as `params` (jsonb), created_at.
4. Serve the offer:
    - **Redirect offer:** replace placeholders in its URL and respond `302`.
    - **Local offer:** read `index.html` (cached in memory, reloaded when the file changes), replace placeholders, insert `<base href="/p/<offer_id>/">` right after `<head>` so relative CSS/JS/images load from the page folder, respond `200` with `Cache-Control: no-store`.
5. Static files for local pages are served at `/p/:offerId/*` with long cache headers.

The `<base>` tag solves the asset-path problem from Keitaro: a Vite build with `base: './'` loads correctly without changes.

**Placeholder engine (first version, in `packages/core`).** Finds `{name}` and `{_name}` tokens; looks up the click's own fields first (`subid`, `campaign_id`, `offer_id`), then the click's URL parameters; `{name}` is URL-encoded, `{_name}` raw; an unknown token becomes an empty string. Unit-tested with every case.

**ZIP upload — `POST /api/offers/:id/upload`.** Max 50 MB. Unzipped with `yauzl` into a temporary folder; any entry with `..` or an absolute path is rejected (zip-slip protection); `.php` files are rejected. If the ZIP has a single top folder (e.g. `dist/`), its contents are moved up. `index.html` must exist at the top, or the upload fails with a clear message. On success, the folder atomically replaces the old one.

**Incoming postback — `GET|POST /:key/postback`.**

1. Check `key` against the setting; wrong key → logged, answer `Incorrect postback key`.
2. Read `subid`, `status`, `payout`, `currency`, `tid` from query or body.
3. Missing subid or status, or status not lead/sale → logged with the reason.
4. Find the click by subid; not found → logged as `Click not found`.
5. Insert or update the conversion for (subid, tid): a lead can become a sale; a sale is never turned back into a lead.
6. Answer `OK` (HTTP 200). Every request, good or bad, goes into `postback_in_log` with its outcome.

**Auth.** One admin created on the server with `npm run admin:create`. Login sets an HTTP-only, secure session cookie (sessions in Redis, 7-day expiry). Login is rate-limited to 10 tries per 15 minutes per IP.

### Database changes

| Table | Columns |
| --- | --- |
| `users` | id, email unique, password_hash, role (`admin` only for now), created_at |
| `settings` | key primary key, value — holds `postback_key` (random 16 characters, created at install) |
| `domains` | id, host unique, is_admin, created_at |
| `offers` | id, name, type (`local` / `redirect`), url, folder, created_at, updated_at |
| `campaigns` | id, name, domain_id, alias, offer_id, status (`active` / `paused`), created_at — unique (domain_id, alias) |
| `clicks` | subid, created_at, campaign_id, offer_id, ip inet, user_agent, referrer, params jsonb — **partitioned by month from day one**; index on subid in each partition |
| `conversions` | id, subid, tid default '', status, payout numeric, currency, campaign_id, offer_id, created_at, updated_at — unique (subid, tid) |
| `postback_in_log` | id, received_at, method, query jsonb, body jsonb, ip, outcome, error |

Partitioning `clicks` now avoids moving data later; v0.4 only adds the job that creates and drops partitions. For v0.1, partitions for the current and next 3 months are created by the migration.

### API endpoints

| Method and path | Purpose |
| --- | --- |
| `POST /api/auth/login`, `POST /api/auth/logout`, `GET /api/me` | Session login |
| `GET/POST /api/offers`, `GET/PUT/DELETE /api/offers/:id` | Offers |
| `POST /api/offers/:id/upload` | Upload ZIP for a local offer |
| `GET/POST /api/campaigns`, `GET/PUT /api/campaigns/:id` | Campaigns |
| `GET /api/clicks?campaign_id&from&to&page` | Click log (50 per page, newest first) |
| `GET /api/conversions?campaign_id&status&from&to&page` | Conversion log |
| `GET /api/postbacks/in?outcome&page` | Incoming postback log |
| `GET/PUT /api/settings` | Postback key, admin details |
| Public: `GET /:alias`, `GET /p/:offerId/*`, `GET\|POST /:key/postback` | Click, page files, postback |

### Screens

- **Login** — email, password.
- **Offers** — list; form with name, type, URL or ZIP upload; "preview" opens the page with a sample subid.
- **Campaigns** — list with status; form with name, domain, alias, offer; the full tracking link with a copy button.
- **Click log** — time, subid, campaign, IP, user agent, parameters; filter by campaign and date.
- **Conversion log** — time, subid, status, payout, campaign.
- **Postback log** — time, raw request, outcome, error reason.
- **Settings** — shows the full postback URL to give the CRM; regenerate key.

All screens mobile-first: tables become stacked cards below 640 px.

### Acceptance criteria

- The tracking link opens over HTTPS with a valid certificate.
- A local offer page loads with all its CSS, JS and images, and its source shows a real 12-character subid where `{subid}` was.
- A redirect offer sends the visitor to its URL with placeholders filled.
- Each visit creates exactly one click row with the visitor's real IP.
- A postback with a valid subid and `status=lead` creates one conversion; the same postback twice still leaves one conversion.
- A later `status=sale` for the same subid turns that conversion into a sale.
- A `status=lead` after a sale leaves it as a sale and logs the refusal.
- Wrong key, unknown subid and missing status each produce a log entry with a readable reason.
- Click handling takes under 100 ms on the server for a local page.
- Uploading a ZIP with `../` paths or without `index.html` fails with a clear message.

### Test cases

| ID | Steps | Expected |
| --- | --- | --- |
| T-0101 | Open the link on a phone (4G) | Page loads; click appears in the click log with the phone's IP |
| T-0102 | View source of the page | `value="<12 chars>"` in the hidden input; no `{subid}` left |
| T-0103 | Upload a Vite `dist` ZIP (single top folder) | Accepted; page and assets load |
| T-0104 | Upload a ZIP with `../evil.js` | Rejected with "unsafe path" |
| T-0105 | `GET /<key>/postback?subid=<real>&status=lead` | `OK`; one lead in the conversion log |
| T-0106 | Repeat T-0105 | `OK`; still one conversion |
| T-0107 | Same subid, `status=sale&payout=700` | Conversion becomes sale, payout 700 |
| T-0108 | Same subid, `status=lead` | Logged "status change not allowed"; still sale |
| T-0109 | `subid=doesnotexist&status=lead` | Logged "click not found" |
| T-0110 | Wrong key | Logged "incorrect postback key" |
| T-0111 | No status | Logged "status missing" |
| T-0112 | Paused campaign link | 404 |
| T-0113 | 6 wrong logins then a right one | Login blocked until the window passes |

### Risks and dependencies

- **DNS and SSL timing:** domains must point at the server before day 1; Let's Encrypt limits failed attempts. *Mitigation:* set DNS as soon as the server exists.
- **Asset paths in pages:** pages built with absolute paths (`/assets/...`) won't load. *Mitigation:* the `<base>` tag plus a check on upload that warns about absolute paths.
- **CRM changes:** the CRM must store the subid and send postbacks. *Dependency:* a CRM endpoint and the postback call, ready by week 2.

### Demo

Open the campaign link on a phone, submit the form with test data, and show: the click in the click log, the lead in the conversion log, the `OK` postback in the postback log, then send `status=sale` from the CRM and show the conversion change to sale.

## v0.2 — Affiliate-ready (sprint 2, weeks 3–4)

### Goal

One real affiliate can send traffic: their click ID is saved with our subid, leads move through lead → sale / rejected / trash, their payout follows their CPL or CPA deal, and they receive postbacks with their own click ID. The side-by-side test with Keitaro starts at the end of this release.

### User stories

| ID | As a… | I want… | So that… |
| --- | --- | --- | --- |
| US-0201 | Admin | to create a source for each affiliate with their postback URL | each affiliate is set up once |
| US-0202 | Admin | to map URL parameters to fields (`click_id` → `external_id`, `aff_sub` → `sub_id_2`, UTMs…) | every value the affiliate sends is stored and reportable |
| US-0203 | Affiliate | my click ID sent back in the postback | my tracker marks the right ad as converted |
| US-0204 | CRM | to send rejected and trash statuses | junk and cancelled leads are recorded |
| US-0205 | CRM | to send a repeat order with a new `tid` | repeat sales are counted separately |
| US-0206 | Admin | payout rules per affiliate (CPL or CPA, amount, currency, optional offer and country) | each affiliate is paid on their own deal |
| US-0207 | Admin | a failed affiliate postback to retry by itself, and a resend button | no conversion is lost when their server is down |
| US-0208 | Admin | extra postbacks per campaign (Telegram, CRM webhook) | I get notified of conversions |
| US-0209 | Admin | a daily report by campaign and affiliate | I can see clicks, leads, sales, payout and profit |
| US-0210 | Admin | to import conversions from a CSV | I can fix data an affiliate or CRM missed |

### Scope

**In:** sources; parameter mapping on sources and campaigns; all tracking fields on clicks (external_id, keyword, creative_id, ad_campaign_id, adset_id, source, fbclid, ttclid, gclid, UTMs, sub_id_1…30, extra_params); full placeholder list; statuses lead, sale, rejected, trash with allowed transitions; `tid`; revenue and payout with currency; CPL/CPA payout rules and the `payable` flag; outgoing postbacks (source and campaign) with retries; incoming and outgoing logs; daily report; CSV import.

**Not in:** flows and filters (v0.3), currency conversion to INR (v0.4 — until then reports total each currency separately), cost modes other than `payout` (v1.0), affiliate logins (v0.5).

### Technical design

**Parameter mapping.** A source holds a default mapping; a campaign can override it. Each row: URL parameter name → target field (one of the named fields or `sub_id_N`). On click:

1. Merge source mapping with campaign mapping (campaign wins).
2. For each row, copy the URL parameter's value into its field (trimmed, max 255 characters).
3. Every parameter not mapped goes into `extra_params` (jsonb).
4. A value that is still a raw macro (e.g. literally `{clickid}`) is stored empty and counted as "unresolved" in the click log, so a wrong affiliate macro is easy to spot.

**Placeholders (full list).** `{subid}`, `{external_id}`, `{keyword}`, `{creative_id}`, `{ad_campaign_id}`, `{adset_id}`, `{source}`, `{sub_id_1}`…`{sub_id_30}`, `{utm_*}`, `{campaign_id}`, `{campaign_name}`, `{offer_id}`, `{offer_name}`, `{source_name}`, `{ip}`, `{date:Y-m-d}`, any `extra_params` key, and in postbacks also `{status}`, `{payout}`, `{payout_currency}`, `{revenue}`, `{revenue_currency}`, `{tid}`, `{conversion_time:U}`. Status mapping form: `{status:lead=1 sale=2 rejected=3 trash=4}`.

**Conversion types and transitions.** Seeded table, editable from a settings screen:

| Status | Counts as conversion | Counts revenue | Allowed next statuses |
| --- | --- | --- | --- |
| lead | yes | as "hold" | sale, rejected, trash |
| sale | yes | as "confirmed" | rejected |
| rejected | no | as "rejected" | sale |
| trash | no | no | — |

**Incoming postback (extended), in one database transaction:**

1. Validate key, subid, status (now any status in `conversion_types`); load the click (`SELECT … FROM clicks WHERE subid = $1`).
2. `SELECT … FOR UPDATE` the conversion for (subid, tid).
3. **New conversion:** copy click fields onto it (campaign, offer, source, external_id, sub_id_1–5, country later); set revenue from the postback's `payout` parameter, else the offer's default revenue; find the payout rule and set payout, payout_currency and payout_model; compute `payable`.
4. **Existing conversion:** if the new status equals the current one, update revenue only if a new value was sent, and stop; if the change isn't in `next_statuses`, log "status change not allowed" and stop; otherwise update the status and recompute `payable`.
5. Insert a `conversion_history` row.
6. Queue outgoing postbacks for this status (step below).
7. Commit, answer `OK`.

Naming note: the CRM's `payout=` parameter means **our revenue** (as in Keitaro). The affiliate's money is always called **payout** in the panel and comes from payout rules.

**Payout rules.** Columns: source (required), offer (optional), country (optional, used once geo exists in v0.3), model, amount, currency, valid_from. Matching picks the active rule with the most matching optional fields; ties go to the newest `valid_from`. The chosen amount is saved on the conversion and never recalculated.

**Payable flag.**

| Model | lead | sale | rejected | trash |
| --- | --- | --- | --- | --- |
| CPL | payable | payable | payable | not payable |
| CPA | not payable | payable | not payable | not payable |

**Outgoing postbacks.** Targets: the click's source (if the status is in its list) and every campaign postback for that status. For each target a BullMQ job `postback-out` is added with job ID `<conversion_id>:<status>:<target_id>` so the same status is never sent twice. The worker fills placeholders, sends GET or POST with a 10-second timeout, and treats any 2xx as success. Retries: 5 attempts at 1 min, 5 min, 30 min, 2 h, 6 h. Every attempt goes to `postback_out_log` (URL, status code, response first 500 characters, attempt number). Resend creates a new job with a new ID.

**Daily report.** Plain SQL over `clicks` and `conversions` grouped by date + campaign or date + source: clicks, unique by IP+UA per day, leads, sales, rejected, trash, revenue per currency, payable payout per currency, profit per currency. Fast enough at this stage; v0.4 replaces it with summary tables.

**CSV import.** Columns `subid,status,revenue,currency,tid`; each line runs through the same postback logic, so rules and transitions apply; results shown per line.

**Side-by-side setup.** No new code: a redirect offer whose URL is the Keitaro campaign link with `sub_id_5={subid}`. The CRM stores both subids and sends postbacks to both trackers; only Keitaro's source sends to the affiliate during the test (our source postback is switched off).

### Database changes

| Change | Detail |
| --- | --- |
| New `sources` | id, name, type (`affiliate` / `network`), mapping jsonb, postback_url, postback_method, postback_statuses text[], active |
| `campaigns` add | source_id, mapping jsonb |
| `clicks` add | source_id, external_id, keyword, creative_id, ad_campaign_id, adset_id, source, fbclid, ttclid, gclid, utm_source, utm_medium, utm_campaign, utm_content, utm_term, sub_id_1…30, extra_params jsonb, unresolved_params text[] |
| New `conversion_types` | status, counts_conversion, revenue_bucket, next_statuses text[] — seeded with the table above |
| New `payout_rules` | id, source_id, offer_id null, country null, model, amount, currency, valid_from, active |
| `conversions` add | source_id, external_id, sub_id_1–5, revenue, revenue_currency, payout, payout_currency, payout_model, payable, payout_rule_id |
| New `conversion_history` | id, conversion_id, from_status, to_status, at, via (`postback` / `import` / `manual`) |
| New `campaign_postbacks` | id, campaign_id, url, method, statuses text[], active |
| New `postback_out_log` | id, conversion_id, target_type, target_id, url, method, attempt, http_status, response, error, sent_at |

### API endpoints

| Method and path | Purpose |
| --- | --- |
| `GET/POST /api/sources`, `GET/PUT/DELETE /api/sources/:id` | Sources |
| `POST /api/sources/:id/test-postback` | Send a test postback with sample values and show the response |
| `GET/POST /api/payout-rules`, `PUT/DELETE /api/payout-rules/:id` | Payout rules |
| `GET/PUT /api/conversion-types` | Statuses and transitions |
| `GET/POST /api/campaigns/:id/postbacks`, `PUT/DELETE …/:pbId` | Campaign postbacks |
| `GET /api/postbacks/out?status&target&page` | Outgoing log |
| `POST /api/postbacks/out/:logId/resend` | Resend one |
| `GET /api/conversions/:id` | One conversion with history and outgoing attempts |
| `POST /api/conversions/import` | CSV import |
| `GET /api/reports/daily?group=campaign\|source&from&to` | Daily report |

### Screens

- **Sources** — list; form with mapping rows (parameter → field dropdown), postback URL with placeholder helper, status checkboxes, "send test postback".
- **Campaign form** gains source, mapping override and a postbacks tab.
- **Payout rules** — table per affiliate; add rule (offer, country, model, amount, currency, from date).
- **Statuses** — edit allowed next statuses.
- **Conversion detail** — status history, payout rule used, outgoing attempts with responses, resend button.
- **Outgoing postback log** — filter failed / pending / sent.
- **Daily report** — date range, group by campaign or affiliate, totals row.
- **Import** — paste or upload CSV, see per-line results.
- **Click log** gains all tracking fields and highlights unresolved macros.

### Acceptance criteria

- A click with `click_id=TEST123&aff_sub=xyz&utm_campaign=c1` stores `external_id=TEST123`, the mapped sub ID and the UTM; an unmapped `&placement=reels` lands in `extra_params`.
- A click with `click_id={clickid}` (raw macro) stores an empty external_id and is flagged in the click log.
- Lead → sale, lead → rejected, lead → trash, sale → rejected and rejected → sale all work; trash → anything and sale → lead are refused and logged.
- A second sale with a new `tid` creates a second conversion.
- CPL affiliate: lead, sale and rejected are payable; trash is not. CPA affiliate: only sale is payable.
- Changing a payout rule does not change existing conversions.
- The affiliate's postback arrives with their own click ID, the right status and the payable payout; never twice for the same status.
- When the affiliate's server returns 500, the postback retries on schedule and the log shows every attempt; resend works.
- The daily report totals match the conversion log for the same dates.
- A CSV import of 100 lines applies the same rules as live postbacks.

### Test cases

| ID | Steps | Expected |
| --- | --- | --- |
| T-0201 | Source "Test Aff" with postback to webhook.site; click with `click_id=TEST123` | Click log shows external_id TEST123 |
| T-0202 | Postback `status=lead` | webhook.site gets `clickid=TEST123&status=lead&payout=<CPL amount>` |
| T-0203 | Same subid `status=sale` | Second call with status sale; conversion is sale |
| T-0204 | Same subid `status=lead` again | Refused, logged; nothing sent |
| T-0205 | New click, lead then `trash` (CPL) | Payable becomes false; affiliate gets status trash, payout 0 |
| T-0206 | CPA source: lead then sale | Lead sends payout 0 (if lead is in its statuses); sale sends the CPA amount |
| T-0207 | `status=sale&tid=order2` on a converted subid | Second conversion row |
| T-0208 | Point the source postback at a URL returning 500 | 5 attempts over about 9 hours, all logged; resend succeeds after fixing the URL |
| T-0209 | Campaign postback to Telegram for sale | Telegram message with campaign name, status, revenue |
| T-0210 | Rule ₹200 → change to ₹250 | Old leads stay 200, new leads 250 |
| T-0211 | Import CSV with one bad subid | That line reports "click not found"; others applied |
| T-0212 | Click with `click_id={clickid}` | Flagged as unresolved macro |

### Risks and dependencies

- **Affiliate macros:** affiliates often send the wrong macro name. *Mitigation:* the unresolved-macro flag and the test-postback button.
- **Double payouts during side-by-side:** if both trackers notify the affiliate, they might be paid twice. *Mitigation:* our source postback stays off until the affiliate is moved in v0.4.
- **Revenue in several currencies** totals separately until v0.4.
- **Depends on v0.1:** clicks, conversions, postback endpoint, logs.

### Demo

With a webhook.site URL as the affiliate's postback: click with `click_id=DEMO1`, submit the form, show the lead arrive at webhook.site with `DEMO1`; send sale from the CRM, show the second call; send trash for another lead and show payout 0; break the URL, show the retries, fix it and resend. Then start the side-by-side test with one real affiliate.

## v0.3 — Smart routing (sprint 3, weeks 5–6)

### Goal

Every click is enriched with location, device and bot status, and a flow engine sends each visitor to the right place: bots to a 404, target visitors through a landing page to the offer, everyone else to a default — with A/B splits, uniqueness and a simulator to prove the rules before real traffic hits them.

### User stories

| ID | As a… | I want… | So that… |
| --- | --- | --- | --- |
| US-0301 | Admin | each click to show country, city, ISP, device, OS, browser and language | I can target and report on them |
| US-0302 | Admin | bots and reviewers detected and sent to a 404 | they never see our offer and don't count as real traffic |
| US-0303 | Admin | forced, regular and default flows with filters | each visitor goes to the right page |
| US-0304 | Admin | to split traffic between landings and offers by weight | I can A/B test them |
| US-0305 | Admin | landing pages that link to the offer with the same subid | the full path is tracked |
| US-0306 | Admin | to mark clicks unique per campaign and flow | I can count real visitors |
| US-0307 | Admin | returning visitors to see the same flow, landing and offer | tests stay clean |
| US-0308 | Admin | to simulate a visitor and see which flow it hits and why | I can check rules safely |
| US-0309 | Admin | to add my own bot IPs, ranges and user-agent patterns | I can block what I find in the logs |

### Scope

**In:** geo (country, region, city), ISP/operator via ASN, device type, model, OS and browser with versions, language; bot detection; flows (forced / regular / default) with position or weight rotation; filters listed below; schemas: landings + offers, redirect, action (404, text, HTML, send to campaign); local and redirect landing pages; `{offer}` and `/?_lp=1`; LP clicks; uniqueness (campaign, flow, global); sticky visitors; daily click limits; traffic simulation; bot list management; country in payout rules.

**Not in:** connection type and proxy detection (need paid IP databases — later if needed), redirect types other than 302, caching of flows in Redis (v0.4).

### Technical design

**Click enrichment (in-process, under 2 ms).**

| Field | Source |
| --- | --- |
| country, region, city | MaxMind GeoLite2-City `.mmdb`, loaded into memory at start; updated weekly by `geoipupdate` (free MaxMind account and licence key) |
| isp / operator, asn | GeoLite2-ASN (e.g. "Reliance Jio Infocomm") |
| device_type, vendor, model, os, os_version, browser, browser_version | `ua-parser-js`; no device type = desktop |
| language | First tag of `Accept-Language` |

**Bot detection, in order (first hit wins, reason stored):**

1. `isbot(userAgent)` → `ua_known_bot`.
2. Empty user agent and the setting is on → `ua_empty`.
3. IP inside a `bot_ips` range → `ip_list`. Ranges are loaded into an in-memory prefix tree (`ipaddr.js`), refreshed when the list changes.
4. User agent contains a custom pattern → `ua_custom`.

**Filters.** Each filter is JSON `{ type, mode: "is" | "is_not", values }`; a flow says whether **all** or **any** filters must match. Implemented as pure functions in `packages/core`, each unit-tested.

| Group | Filters |
| --- | --- |
| Quality | bot, unique in campaign / flow / globally |
| Geo | country, region, city, ISP, IP or CIDR |
| Device | device type, OS (+ version range), browser (+ version range), model, language, user agent contains |
| Request | URL parameter equals / contains / is empty, sub ID 1–30, referrer contains, empty referrer, keyword, creative ID, ad campaign ID |
| Time | schedule (days and hours in the campaign's time zone), date between, click limit per hour / day / total |

Click limits use Redis counters `lim:<flowId>:<period>` with expiry at the period end.

**Flow engine (`chooseFlow`), per click:**

1. **Forced flows** in position order: the first whose filters match wins.
2. **Sticky check** (weight mode, if on): Redis key `b:<campaignId>:<visitorHash>` names a flow that is still active and still matches → use it.
3. **Regular flows:** position mode → first match; weight mode → take all matching flows and pick one at random by weight; save the sticky key with the uniqueness period as expiry.
4. **Default flow** if nothing matched.
5. No default → 404 with reason `no_flow` stored on the click.

`visitorHash` = SHA-1 of IP + user agent.

**Flow targets.**

- **Landings and offers:** pick a landing by weight (or none) and an offer by weight; sticky visitors keep the same pair.
- **Redirect:** URL with placeholders, 302.
- **Action:** `404`, `text` (plain text), `html` (stored HTML), `campaign` (run another campaign's flows with the same click; at most 3 hops to prevent loops).

**Landing → offer.** When a landing is served, the response sets a cookie `_s=<subid>` (path `/`, 24 h, SameSite=Lax) and `{offer}` expands to `/_lp?s=<subid>&h=<8-char HMAC>`. Requests to `/_lp` or `/?_lp=1` find the click from the signed `s` value or the cookie, then:

1. Load the click and its flow.
2. Pick the offer (from `offer_id` in the URL if given and allowed in this flow, else by weight, else the sticky one).
3. Set `lp_clicked_at` and `offer_id` on the click.
4. Serve the offer with the **same subid**.

**Uniqueness.** Default method IP + user agent, 24 h (configurable per campaign; cookie method also available). Redis keys `u:c:<campaignId>:<visitorHash>`, `u:f:<flowId>:<visitorHash>`, `u:g:<visitorHash>`, each set with `SET NX EX`; a successful set means unique. Results stored on the click as three booleans.

**Simulation.** `POST /api/campaigns/:id/simulate` with IP, user agent, language, URL parameters, referrer and time. It runs the same enrichment and engine without writing anything, and returns the enriched fields plus a trace: each flow, each filter, matched or not, and the final target.

### Database changes

| Change | Detail |
| --- | --- |
| `campaigns` add | rotation (`position` / `weight`), sticky bool, uniqueness_method, uniqueness_hours, timezone |
| New `flows` | id, campaign_id, name, type, position, weight, match_all, filters jsonb, schema (`targets` / `redirect` / `action`), redirect_url, action jsonb, active |
| New `flow_targets` | id, flow_id, landing_id null, offer_id null, weight |
| New `landings` | id, name, type (`local` / `redirect`), url, folder |
| New `bot_ips` | id, range cidr, note, created_at |
| New `bot_user_agents` | id, pattern, note |
| `settings` add | empty_ua_is_bot |
| `clicks` add | flow_id, landing_id, country, region, city, isp, asn, device_type, device_vendor, device_model, os, os_version, browser, browser_version, language, is_bot, bot_reason, is_unique_campaign, is_unique_flow, is_unique_global, lp_clicked_at, route_reason |
| Migration | Every existing campaign gets one default flow pointing at its current offer, so v0.2 links keep working |

### API endpoints

| Method and path | Purpose |
| --- | --- |
| `GET/POST /api/campaigns/:id/flows`, `PUT/DELETE /api/flows/:id` | Flows |
| `PUT /api/campaigns/:id/flows/order` | Reorder |
| `GET/POST /api/landings`, `PUT/DELETE /api/landings/:id`, `POST /api/landings/:id/upload` | Landings |
| `GET/POST/DELETE /api/bots/ips`, `POST /api/bots/ips/bulk` | Bot IPs and ranges |
| `GET/POST/DELETE /api/bots/user-agents` | Bot user-agent patterns |
| `POST /api/campaigns/:id/simulate` | Simulation |
| `GET /api/meta/countries`, `/os`, `/browsers` | Dropdown values for filters |
| Public: `GET /_lp`, `GET /?_lp=1` | Landing → offer |

### Screens

- **Flow editor** (inside campaign) — list of flows grouped by type, drag to reorder, weight field; each flow opens a panel with a filter builder (add filter → type → is / is not → values with search), all/any switch, and targets with weights.
- **Landings** — like offers: ZIP upload or URL, preview.
- **Bot lists** — IP/range table with bulk paste, user-agent patterns, empty-UA switch.
- **Simulator** (campaign tab) — form for IP, user agent (presets: Android Chrome, iPhone Safari, Googlebot, facebookexternalhit), country override, URL parameters; shows the trace.
- **Click log** — new columns and filters for country, device, bot, flow, landing, unique.
- **Payout rules** — country field enabled.

### Acceptance criteria

- A click from an Indian Jio phone shows country IN, ISP Jio, device mobile, OS Android with version.
- `facebookexternalhit` and Googlebot user agents are marked bot with a reason and hit the forced bot flow.
- An IP inside an added range (e.g. `66.249.64.0/19`) is marked bot.
- Position mode picks the first matching regular flow; weight mode splits about 50/50 over 1,000 simulated clicks (within ±5%).
- With sticky on, the same visitor gets the same flow, landing and offer on repeat visits within the period.
- A landing's `{offer}` link opens the offer with the same subid and sets `lp_clicked_at`.
- Schedule filter sends traffic outside the hours to the default flow.
- A click limit of 10/day lets 10 through, then falls to the next flow.
- "Send to campaign" works and a loop between two campaigns stops after 3 hops with a 404.
- Simulation shows the same result as a real click with the same inputs and writes nothing.
- v0.2 campaigns still work unchanged after the migration.
- Enrichment + engine add under 5 ms per click.

### Test cases

| ID | Steps | Expected |
| --- | --- | --- |
| T-0301 | Real click from a phone on 4G | Geo and device fields filled in the click log |
| T-0302 | Simulate Googlebot | Forced bot flow, reason `ua_known_bot` |
| T-0303 | Add own IP as bot, click | 404, reason `ip_list`; remove it, click works |
| T-0304 | Flow A: country IN + mobile; Flow B default; simulate desktop IN | Default flow |
| T-0305 | Weight 50/50 between two offers, 1,000 simulated clicks | Between 450 and 550 each |
| T-0306 | Sticky on; click twice from same phone | Same offer both times |
| T-0307 | Landing → click its button | Offer opens; click shows landing, offer and LP click time |
| T-0308 | Landing link with a tampered `h` | Falls back to the cookie; with no cookie, 404 |
| T-0309 | Schedule 9:00–21:00 IST; simulate 23:00 | Default flow |
| T-0310 | Click limit 3/day; 5 simulated clicks | First 3 matched, next 2 skip to the next flow |
| T-0311 | Campaign A → B → A | Stops after 3 hops, 404 `loop` |
| T-0312 | Payout rule with country NP; conversion from IN | Falls back to the rule without country |

### Risks and dependencies

- **City accuracy:** free GeoLite2 is approximate at city level, especially for Indian mobile networks. *Mitigation:* target by country, region and ISP; treat city as indicative.
- **Engine complexity:** many filter combinations. *Mitigation:* every filter is a pure, unit-tested function; the simulator exposes the trace.
- **Clicks read from Postgres** on landing → offer until v0.4 adds the Redis click cache; acceptable at side-by-side volumes.
- **Depends on v0.2:** sources, mapping and tracking fields used by filters.

### Demo

In the simulator, run Googlebot, an iPhone from Mumbai at 23:00 and an Android from Pune at 14:00, and show three different routes with the trace. Then from a real phone go through landing → offer → form and show the click with landing, offer, LP click time, geo and device, and its lead in the conversion log.

## v0.4 — Ready for full traffic (sprint 4, weeks 7–8)

### Goal

The tracker handles 1 lakh clicks a day with bursts of 100 clicks per second, answers each click in under 50 ms without touching the database, keeps 2 months of raw clicks, and opens any report for any date range in under 2 seconds. Affiliates start moving over from Keitaro at the end of this release.

### User stories

| ID | As a… | I want… | So that… |
| --- | --- | --- | --- |
| US-0401 | Visitor | the page to open instantly even during traffic bursts | I don't bounce |
| US-0402 | Admin | reports grouped by up to 3 fields for any date range, fast | I can find what's profitable |
| US-0403 | Admin | to save report setups and export CSV | I don't rebuild them every day |
| US-0404 | Admin | a dashboard of today vs yesterday | I see problems at a glance |
| US-0405 | Admin | to add domains that get SSL by themselves | a banned domain can be swapped in minutes |
| US-0406 | Admin | a daily conversion cap per offer with an alternative offer | the call centre isn't overloaded |
| US-0407 | Admin | all money in reports converted to INR | totals across currencies add up |
| US-0408 | Admin | old raw clicks removed automatically | the disk doesn't fill up |

### Scope

**In:** in-memory config cache with change notifications; Redis click queue and batch writer; Redis click cache; PM2 cluster for the click app; partition maintenance and 2-month retention; `stats_hourly` summaries; report builder, saved reports, CSV export; dashboard; multiple domains with on-demand SSL, index campaign and catch-404; conversion caps; currency rates and INR conversion; load test.

**Not in:** roles and scoping (v0.5), Facebook costs (v1.0).

### Technical design

**Config cache.** Each click process holds a snapshot: domains, campaigns by host + alias, flows, targets, landings, offers, sources, bot lists. Built from Postgres at start. When the API saves a change it publishes `config:changed {entity, id}` on Redis pub/sub; every click process reloads just that entity. A full reload every 5 minutes is the safety net. The click path makes **no** database queries.

**Click write path.**

1. The click process builds the full click row and `LPUSH`es it as JSON to `q:clicks`.
2. It also writes `c:<subid>` (Redis hash, 48 h expiry) with the fields needed later: campaign, flow, offer, source, external_id, sub IDs, country, device.
3. The **click writer** worker pops up to 500 rows (or whatever arrived within 1 second) and writes them with one multi-row `INSERT` (or `COPY`).
4. The same worker adds the batch's counts to `stats_hourly`.

Postbacks and landing → offer read `c:<subid>` first and fall back to Postgres, so a postback that arrives before its click is written still works. Redis runs with AOF (`appendfsync everysec`) so queued clicks survive a restart. An alert fires if `q:clicks` passes 50,000 items.

**Click processes.** PM2 cluster mode, one process per CPU core minus one.

**Partitions and retention.** A nightly job (`pg_cron` or a worker schedule) creates partitions for the next 2 months and drops `clicks` partitions that ended more than 2 months ago (keeping the current and previous 2 months). Logs older than 2 months are deleted the same way. Conversions, history and stats are never deleted.

**Summary table `stats_hourly`.** One row per hour bucket × campaign × flow × source × offer × landing × country × device_type × sub_id_1. Hour buckets are in the **reporting time zone** (Asia/Kolkata), because India's +5:30 offset doesn't line up with UTC hours.

| Event | Update |
| --- | --- |
| Click batch written | + clicks, unique_clicks, bots |
| Landing → offer | + lp_clicks (small queue `q:lp` processed by the writer) |
| New conversion | + 1 in its status column; + revenue_inr in its bucket; + payout_inr if payable |
| Status change | − 1 from the old status, + 1 to the new; move revenue between hold / confirmed / rejected; adjust payable payout — in the same transaction as the conversion update |

Conversions count in the **click's** hour bucket, so CR is comparable; the separate "by conversion date" report reads `conversions` directly.

**Report builder.** Input: date range, up to 3 group-by fields, filters, metrics. If every group-by and filter field exists in `stats_hourly`, the query runs there; otherwise (city, OS, browser, creative, sub_id_2–30, UTMs) it runs on raw `clicks` joined to `conversions` and is limited to the 2-month retention window. Computed metrics: CR = conversions / unique clicks, EPC = revenue / clicks, ROI = profit / cost, CPA = cost / conversions. Since v1.0, profit = confirmed revenue − cost (owner decision 2026-12-11). CSV export streams rows so large exports don't use much memory.

**Dashboard.** Today vs yesterday (same hour): clicks, leads, sales, revenue, payout, profit; top 5 campaigns and affiliates; queue length and last postback errors.

**Domains with on-demand SSL.** Caddy uses `on_demand_tls` with an `ask` endpoint (`/internal/domain-allowed?domain=`) that returns 200 only for domains in our table. Adding a domain in the panel therefore needs no Caddy change. A background check resolves the domain's A record every 10 minutes and shows *Waiting for DNS*, *SSL active* or *Error*. Each domain can have an index campaign and catch-404.

**Conversion cap.** Offer fields: daily cap, time zone, alternative offer. Redis counter `cap:<offerId>:<localDate>` increases on each new conversion that counts as a conversion. At click time, if the chosen offer is at its cap, the engine follows the alternative chain (max 5 hops). The counter is rebuilt from Postgres at start-up.

**Currency.** A daily job fetches rates into `currency_rates` (provider to be decided). Each new conversion stores `fx_rate`, `revenue_inr`, `payout_inr` using that day's rate; a migration fills these for v0.2–v0.3 conversions. Reports use INR; affiliate views (v0.5) use the original currency.

**Load test (k6).** Ramp to 100 clicks/second for 10 minutes against a test campaign with a local page, plus 5 postbacks/second. Pass: p95 server time under 50 ms, no errors, `q:clicks` drains within 5 seconds after the test.

### Database changes

| Change | Detail |
| --- | --- |
| New `stats_hourly` | bucket timestamptz, campaign_id, flow_id, source_id, offer_id, landing_id, country, device_type, sub_id_1 + clicks, unique_clicks, bots, lp_clicks, leads, sales, rejected, trash, revenue_hold_inr, revenue_confirmed_inr, revenue_rejected_inr, payout_inr, cost_inr — unique on all key columns |
| New `saved_reports` | id, user_id, name, definition jsonb |
| New `currency_rates` | date, currency, rate_to_inr — primary key (date, currency) |
| `conversions` add | fx_rate, revenue_inr, payout_inr, click_bucket |
| `domains` add | index_campaign_id, catch_404, dns_status, ssl_status, last_checked_at |
| `offers` add | cap_daily, cap_timezone, alt_offer_id |
| Function | `maintain_partitions()` called nightly |

### API endpoints

| Method and path | Purpose |
| --- | --- |
| `POST /api/reports/query` | Run a report definition |
| `POST /api/reports/export` | Same, streamed as CSV |
| `GET/POST/PUT/DELETE /api/reports/saved` | Saved reports |
| `GET /api/dashboard` | Dashboard numbers |
| `GET/POST/PUT/DELETE /api/domains`, `POST /api/domains/:id/check` | Domains |
| `GET /api/currency-rates?date` | Rates used |
| `GET /api/health` | Queue lengths, worker heartbeat, disk use |
| Internal: `GET /internal/domain-allowed` | Caddy's on-demand SSL check |

### Screens

- **Dashboard** — KPI cards, today-vs-yesterday chart by hour, top lists, health strip.
- **Reports** — date range, group-by pickers (up to 3, nested drill-down rows), filter chips, metric columns, save, export; a badge shows "summary" or "raw (last 2 months)".
- **Domains** — add domain, DNS instructions with the server IP, status, index campaign, catch-404.
- **Offer form** — cap, time zone, alternative offer; today's count vs cap.
- **Settings** — reporting time zone, base currency (INR), retention months.

### Acceptance criteria

- Load test passes: 100 clicks/s for 10 min, p95 under 50 ms, zero errors, queue drains in under 5 s.
- Stopping Postgres for 1 minute during traffic loses no clicks; they are written when it returns.
- A postback for a click still in the queue succeeds.
- Saving a flow change takes effect on the next click without a restart.
- Reports from `stats_hourly` match raw-click reports for the same 7 days (difference 0).
- A 30-day report grouped by campaign and affiliate returns in under 2 s.
- Day boundaries in reports follow IST midnight.
- A new domain gets a valid certificate on its first request after DNS points at the server.
- An offer with cap 5 sends the 6th visitor of the day to its alternative.
- A USD payout shows in INR in reports, using that day's rate.
- Partitions older than 2 months are dropped; conversions from those months still appear in reports.

### Test cases

| ID | Steps | Expected |
| --- | --- | --- |
| T-0401 | k6 ramp to 100 rps for 10 min | p95 < 50 ms, 0 errors |
| T-0402 | Stop Postgres for 60 s mid-test, then start | Queue grows then drains; click count = requests sent |
| T-0403 | Click, then immediately postback (before writer runs) | Conversion created |
| T-0404 | Change a flow's offer in the panel | Next click goes to the new offer |
| T-0405 | Compare summary vs raw report for last 7 days | Identical numbers |
| T-0406 | Lead at 23:50 IST and 00:10 IST | Counted on two different days |
| T-0407 | Add domain, point DNS, open it | Status "SSL active", page loads over HTTPS |
| T-0408 | Cap 2 on offer A, alt B; 3 conversions | 3rd visitor of the day sent to B |
| T-0409 | Payout rule in USD; lead | payout_inr = amount × day's rate |
| T-0410 | Run partition job with clock set 3 months ahead | Oldest partition dropped; its conversions still in reports |
| T-0411 | Export 200,000-row raw report | CSV downloads; API memory stays flat |

### Risks and dependencies

- **Redis is now critical:** if it dies, clicks can't be queued. *Mitigation:* AOF persistence, health alert, and a fallback where the click process writes directly to Postgres if Redis is unreachable.
- **Summary drift:** a bug in delta updates makes summaries disagree with raw data. *Mitigation:* nightly check comparing yesterday's summary with raw data; a rebuild command for any date range.
- **Exchange-rate provider not chosen yet.** *Fallback:* manual rate entry screen until it is.
- **Depends on v0.3:** enrichment fields and flow engine are cached here.

### Demo

Run the load test live and show the latency graph and queue draining. Open a 30-day report grouped by affiliate → country → device. Add a new domain and open a link on it. Then move the side-by-side affiliate fully onto our tracker: switch on our source postback, give them the direct link, switch off Keitaro's postback for them.

## v0.5 — Team (sprint 5, weeks 9–10)

### Goal

Admins, media buyers and affiliates each log in and see only their own data — enforced on the server, not just hidden in the screens. Affiliates get their own portal with stats, conversions, links and postback settings. Alerts and page monitoring tell us when something breaks.

### User stories

| ID | As a… | I want… | So that… |
| --- | --- | --- | --- |
| US-0501 | Admin | to create admin, media buyer and affiliate users | everyone gets the right access |
| US-0502 | Admin | to link each affiliate user to their source | they see only their own traffic |
| US-0503 | Admin | to choose per media buyer whether they see revenue and profit | margins stay private unless I allow it |
| US-0504 | Media buyer | to create and manage my own campaigns and see their stats | I can work without seeing others' campaigns |
| US-0505 | Affiliate | a dashboard of my clicks, leads, sales, rejected, trash and payout | I know what I've earned |
| US-0506 | Affiliate | every conversion with my click ID and status | I can match them with my tracker |
| US-0507 | Affiliate | to see my links and which macro to use | I set up my campaigns correctly |
| US-0508 | Affiliate | to edit my postback URL and see every postback sent to me | I can fix problems myself |
| US-0509 | Admin | a log of who changed what | I can trace mistakes |
| US-0510 | Admin | Telegram alerts for failures | I react before money is lost |
| US-0511 | Admin | pages checked automatically and flows switched off when a page breaks | traffic isn't wasted on a dead page |

### Scope

**In:** three roles; server-side scoping on every endpoint; revenue visibility switch; affiliate portal; affiliate self-service postback settings; password change and forced change on first login; audit log; Telegram alerts; page monitoring with actions.

**Not in:** Facebook (v1.0); affiliates creating their own sub-affiliates; two-factor login (later, see backlog).

### Technical design

**Roles and scope.** After login, the API builds a `scope` object from the session:

| Role | Scope |
| --- | --- |
| admin | everything |
| buyer | campaigns where `owner_user_id` = me; conversions and stats of those campaigns; offers and landings: use all, edit only those I created |
| affiliate | `source_id` = my source; nothing else |

Every data function in `packages/db` takes `scope` as a required argument and adds the matching `WHERE` clause; there is no query helper without it. Affiliates call only `/api/portal/*` routes, which build the scope themselves and ignore any IDs sent in the request.

**Field masking.** Response serializers remove fields by role:

| Field | admin | buyer | affiliate |
| --- | --- | --- | --- |
| revenue, profit, ROI, EPC (revenue) | shown | only if `can_see_revenue` | never |
| cost | shown | shown | never |
| payout | shown | shown | only their own, in the deal's currency |
| other sources' names, flows, offers' URLs, settings | shown | partly | never |

Reports for affiliates allow only: clicks, unique clicks, leads, sales, rejected, trash, CR, payout, payout per click; group-by fields limited to date, link (campaign), offer name, country, device and their own sub IDs.

**Affiliate portal** (`/portal`, same React app, its own layout):

- **Overview** — today, yesterday, this month: clicks, leads, sales, rejected, trash, payout.
- **Stats** — the report builder with the allowed fields; CSV export.
- **Conversions** — list with time, their click ID, status, payout, sub IDs; search by click ID.
- **Links** — each campaign on their source with its link template, e.g. `https://trk.in/go-rahul?click_id={YOUR_CLICK_MACRO}&sub1=`.
- **Rates** — their own payout rates (offer, country, CPL or CPA, amount, start date); view only. Added by owner decision 2026-12-11, as the spec's role table says.
- **Postback** — edit URL and statuses (with placeholder help), test button, log of every postback sent to them with response code.
- **Account** — change password.

**Users and passwords.** Admin creates users with a temporary password; `must_change_password` forces a change at first login. Passwords bcrypt-hashed (cost 12). Sessions carry role and scope IDs; deactivating a user deletes their sessions immediately.

**Audit log.** API middleware records every create, update and delete: user, IP, entity, ID, and a before/after diff (secrets masked). Kept 12 months.

**Telegram alerts.** Settings: bot token and chat IDs. Alerts:

| Alert | When |
| --- | --- |
| Postback failed | An outgoing postback fails its last retry |
| Incoming postback errors | More than 20 errors in 10 minutes |
| Click queue backlog | `q:clicks` over 50,000 |
| Worker down | No heartbeat for 2 minutes |
| Disk | Over 80% used |
| Domain | SSL or DNS error |
| Page down / recovered | From page monitoring |

The same alert is not repeated within 15 minutes.

**Page monitoring.** A monitor belongs to a flow or an offer: URL, check (`status is 200`, `contains text`, `does not contain text`), interval (5, 15 or 60 minutes), action (`alert only`, `turn flow off`, `switch to alternative offer`), optional webhook. Two failures in a row trigger the action; the first success afterwards sends a recovery alert (the flow is not turned back on automatically).

### Database changes

| Change | Detail |
| --- | --- |
| `users` add | role (`admin` / `buyer` / `affiliate`), source_id null, can_see_revenue, must_change_password, timezone, active, last_login_at |
| `campaigns` add | owner_user_id |
| `offers`, `landings` add | created_by |
| New `audit_log` | id, at, user_id, ip, entity, entity_id, action, diff jsonb |
| New `alert_settings` | telegram_bot_token (encrypted), chat_ids text[], enabled alerts jsonb |
| New `monitors` | id, flow_id null, offer_id null, url, check_type, check_value, interval_min, action, webhook_url, active, fail_count, last_status, last_checked_at |
| New `monitor_results` | monitor_id, at, ok, http_status, ms, error — kept 2 months |

### API endpoints

| Method and path | Who | Purpose |
| --- | --- | --- |
| `GET/POST/PUT /api/users`, `POST /api/users/:id/reset-password` | admin | Users |
| `POST /api/me/password` | all | Change own password |
| `GET /api/portal/overview` | affiliate | Overview numbers |
| `POST /api/portal/reports/query`, `/export` | affiliate | Stats with allowed fields |
| `GET /api/portal/conversions` | affiliate | Their conversions |
| `GET /api/portal/links` | affiliate | Their links |
| `GET /api/portal/rates` | affiliate | Their payout rates |
| `GET/PUT /api/portal/postback`, `POST /api/portal/postback/test`, `GET /api/portal/postback/log` | affiliate | Postback self-service |
| `GET /api/audit` | admin | Audit log |
| `GET/PUT /api/alerts/settings`, `POST /api/alerts/test` | admin | Telegram alerts |
| `GET/POST/PUT/DELETE /api/monitors`, `GET /api/monitors/:id/results` | admin, buyer (own) | Page monitoring |

### Screens

- **Users** (admin) — list, create, role, linked source, revenue switch, deactivate, reset password.
- **Affiliate portal** — the seven screens above, mobile-first.
- **Panel for media buyers** — same panel with menus hidden by role; campaign list shows only theirs.
- **Audit log** — filter by user, entity, date; diff view.
- **Alerts** — bot token, chat IDs, toggles, test button.
- **Monitors** — per flow/offer; status, last checks, response time.

### Acceptance criteria

- An affiliate token calling any admin endpoint gets 403.
- An affiliate asking for another source's conversions (by changing IDs in the request) gets only their own.
- No portal response contains revenue, profit or another affiliate's data (checked by an automated scan of every portal response).
- A buyer without the revenue switch sees no revenue or profit in any screen, report or export.
- A buyer cannot open or edit another buyer's campaign.
- An affiliate changes their postback URL; the next conversion uses it; the change is in the audit log.
- Deactivating a user logs them out immediately.
- Telegram receives each alert type from a forced test, and repeats are suppressed for 15 minutes.
- A monitor on a page that returns 500 twice turns the flow off and alerts; recovery sends a second alert.

### Test cases

| ID | Steps | Expected |
| --- | --- | --- |
| T-0501 | Log in as affiliate, call `GET /api/campaigns` | 403 |
| T-0502 | Affiliate calls `/api/portal/conversions?source_id=<other>` | Only own conversions |
| T-0503 | Automated scan of all portal responses for revenue/profit keys | None found |
| T-0504 | Buyer without revenue switch exports a report | CSV has no revenue/profit columns |
| T-0505 | Buyer B opens buyer A's campaign URL | 404 |
| T-0506 | New user logs in with temporary password | Forced to set a new one |
| T-0507 | Affiliate edits postback, triggers a test | Test call shown with response |
| T-0508 | Admin changes a payout rule | Audit log shows old and new amount |
| T-0509 | Stop the worker for 3 minutes | "Worker down" alert once |
| T-0510 | Monitor a page, make it return 500 | After 2 checks: flow off + alert |
| T-0511 | Fix the page | Recovery alert; flow stays off until turned on |

### Risks and dependencies

- **Data leaks between roles** are the biggest risk of this release. *Mitigation:* scope required by every data function, field masking in one place, automated response scans in the test suite.
- **Affiliate portal is public-facing.** *Mitigation:* rate limits, secure cookies, the panel only on the private admin domain, no stack traces in responses.
- **Depends on v0.4:** reports and summaries the portal reads.

### Demo

Log in three times side by side: as admin (everything), as a media buyer without the revenue switch (own campaigns, no revenue), and as an affiliate (portal only, own conversions with their click IDs, payout but no revenue). Break a monitored page and show the flow switching off and the Telegram alert. Then send portal logins to the affiliates already moved over.

## v1.0 — Facebook (sprint 6, weeks 11–12)

### Goal

Media buyer campaigns move off Keitaro: Facebook spend flows into reports automatically, every campaign's cost follows its cost mode, conversions go back to Facebook through the Conversions API, and the server is backed up and watched. This is the first release that fully replaces Keitaro.

### User stories

| ID | As a… | I want… | So that… |
| --- | --- | --- | --- |
| US-1001 | Admin | to connect Facebook ad accounts whenever we buy them | their spend is tracked |
| US-1002 | Media buyer | ad set spend imported every 20 minutes (30 in the first plan; changed in v1.4) | I see real cost and profit during the day |
| US-1003 | Admin | each campaign's cost to follow its mode (payout, facebook, manual) | profit is right for affiliate and own-ads traffic |
| US-1004 | Media buyer | leads and sales sent to Facebook as events | Facebook optimises for buyers |
| US-1005 | Admin | to see spend that couldn't be matched to clicks | I can fix broken ad URLs |
| US-1006 | Admin | nightly backups stored off the server | a server failure doesn't lose our data |

### Scope

**In:** Facebook ad account connection (system-user token); cost import by ad set and day; cost allocation to clicks and summaries; cost modes in every report; Conversions API with status → event mapping and deduplication; Facebook source template; backups; Facebook health alerts.

**Not in:** TikTok and Google (backlog); Facebook ad management (pausing ads, budgets).

### Technical design

**Facebook setup (done by the admin).** In Meta Business Manager: create an app with the Marketing API, create a system user, give it access to the ad accounts and pixels, and generate a token with the ads-read permission (and the permission needed to send events for the pixel). Meta may require business verification or a review depending on the access level; the admin confirms this during setup. The token is pasted into the panel and stored encrypted (AES-256-GCM, key in `.env`). The Graph API version is a setting, so moving to a newer version is a config change.

**Connecting an account.** The panel calls the API with the token to read the account's name, currency and time zone; on success it's saved and a first import of the last 7 days starts.

**Cost import (worker every 20 minutes since v1.4, was 30; per account):**

1. Request ad-set-level insights with daily breakdown for the last 3 days (today and 2 days back), fields: ad set ID and name, campaign ID and name, spend, impressions, clicks.
2. Follow paging; watch Meta's usage headers and slow down above 75% of the limit.
3. Upsert each row into `fb_costs` (ad set, date) — re-pulled days replace old numbers because Facebook revises spend.
4. Convert spend from the account currency to INR with that day's rate.
5. Run cost allocation for every (ad set, date) that changed.

Dates from Facebook are in the ad account's time zone; accounts should use Asia/Kolkata to line up with our reporting days. A warning shows for accounts in another time zone.

**Cost allocation.** For one (ad set, date): find our clicks that day with that `adset_id`, in campaigns whose cost mode is `facebook`, grouped by `stats_hourly` key. Spread the spend in proportion to clicks, write the amounts to `cost_allocations`, and update `stats_hourly.cost_inr` with the difference from the previous allocation. Re-running is safe. Spend with no matching clicks is stored as **unattributed** and shown on the Facebook screen with the ad set name, which usually means a missing `adset_id` in the ad's URL.

**Cost modes everywhere.**

| Mode | When cost is added to `stats_hourly.cost_inr` |
| --- | --- |
| `payout` | When a conversion becomes payable (and removed if it stops being payable) |
| `facebook` | By cost allocation after each import |
| `manual` | At click batch time: fixed CPC × clicks, or the click's `cost` parameter |

The campaign form requires a mode; `facebook` requires a linked ad account and the `adset_id` mapping, and the form won't save without them. Changing a mode affects only new data.

**Facebook source template.** Pre-filled mapping for ad URLs: `adset_id={{adset.id}}`, `ad_id={{ad.id}}` (into `creative_id`), `fb_campaign={{campaign.id}}` (into `ad_campaign_id`), `placement={{placement}}` (into `sub_id_10`). Facebook adds `fbclid` itself; it's stored on the click.

**Conversions API.** Per campaign: pixel ID, access token, and a status → event map (default lead → `Lead`, sale → `Purchase`; none for rejected and trash). On each status change, a `capi` job sends one event:

| Field | Value |
| --- | --- |
| event_name | From the map |
| event_time | Conversion time (Unix seconds) |
| event_id | `<subid>:<status>` — lets Facebook remove duplicates if a browser pixel also fires |
| action_source | `website` |
| event_source_url | The landing or offer URL the visitor saw |
| user_data.fbc | `fb.1.<click time in ms>.<fbclid>` |
| user_data.client_ip_address, client_user_agent | From the click |
| user_data.ph, em | SHA-256 of normalised phone / email, only if the CRM sends them in the postback (`ph=`, `em=`); never stored in plain text |
| custom_data.value, currency | Revenue and its currency (Purchase only) |

Events are only sent for clicks that have an `fbclid`. Facebook rejects events older than 7 days, so later status changes are logged as skipped. A "test event code" field sends events to Events Manager's test view during setup. Retries as for postbacks; every request and response goes to `capi_log`.

**Backups.** Nightly at 03:00 IST: `pg_dump` of all tables except `clicks` data (schema included), compressed and uploaded to S3-compatible storage (provider to be chosen); 14 daily and 8 weekly copies kept. A weekly job restores the latest backup to a scratch database and checks row counts; failure sends an alert. Redis is not backed up (it only holds queues and caches).

**Health alerts added.** Facebook import failed twice in a row; token rejected or permissions lost; unattributed spend over 10% of an account's daily spend; CAPI error rate over 10%; backup missing or restore check failed.

### Database changes

| Change | Detail |
| --- | --- |
| New `fb_accounts` | id, ad_account_id, name, currency, timezone, token_encrypted, owner_user_id, active, last_import_at, last_error |
| New `fb_costs` | ad_account_id, adset_id, adset_name, fb_campaign_id, fb_campaign_name, date, spend, currency, spend_inr, impressions, clicks, imported_at — unique (adset_id, date) |
| New `cost_allocations` | adset_id, date, stats key columns, cost_inr |
| New `fb_unattributed` | adset_id, date, spend_inr, reason |
| `campaigns` add | cost_mode, manual_cpc, manual_cpc_currency, fb_account_id, capi_pixel_id, capi_token_encrypted, capi_event_map jsonb, capi_test_code |
| New `capi_log` | id, conversion_id, event_name, event_id, request jsonb, http_status, response, attempt, sent_at |
| New `backups` | id, started_at, finished_at, size_bytes, location, restore_checked_at, ok |

### API endpoints

| Method and path | Purpose |
| --- | --- |
| `GET/POST/PUT/DELETE /api/fb/accounts`, `POST /api/fb/accounts/:id/test` | Ad accounts |
| `POST /api/fb/accounts/:id/import` | Import now |
| `GET /api/fb/costs?account&from&to` | Imported spend by ad set and day |
| `GET /api/fb/unattributed` | Spend without matching clicks |
| `GET/PUT /api/campaigns/:id/capi`, `POST /api/campaigns/:id/capi/test` | CAPI settings and test event |
| `GET /api/capi/log` | Sent events |
| `GET /api/backups` | Backup history |

### Screens

- **Facebook** — connected accounts (status, currency, time zone, last import), import now, spend by ad set and day, unattributed spend list.
- **Campaign form** — cost mode selector with the right fields per mode; Facebook account picker; CAPI tab (pixel, token, event map, test code, send test).
- **Reports and dashboard** — cost, profit and ROI for every mode; group by ad set, Facebook campaign and placement.
- **CAPI log** — events, responses, skipped (too old).
- **Health** — backup status and last restore check.

### Acceptance criteria

- Connecting an account with a valid token shows its name, currency and time zone; an invalid token shows Facebook's error.
- Yesterday's spend per ad set in the panel matches Ads Manager within 1%.
- Changing a spend figure in a re-import updates reports without double-counting.
- For a `facebook` campaign, the sum of cost over its ad sets equals imported spend minus unattributed spend.
- `payout` and `manual` campaigns still show the same cost as before this release.
- A lead from a Facebook click appears in Events Manager (test view) as Lead with the right event ID; a later sale appears as Purchase with its value.
- Sending the same event twice results in one event in Facebook.
- A status change 8 days after the click is logged as skipped, not sent.
- The nightly backup is uploaded and the weekly restore check passes.

### Test cases

| ID | Steps | Expected |
| --- | --- | --- |
| T-1001 | Connect a real ad account | Details shown; 7-day import runs |
| T-1002 | Compare yesterday's spend with Ads Manager | Within 1% per ad set |
| T-1003 | Ad with `adset_id` missing from URL, spend ₹500 | ₹500 in unattributed list with ad set name |
| T-1004 | Run import twice | Report cost unchanged after second run |
| T-1005 | Campaign cost mode `manual`, CPC ₹2, 100 clicks | Cost ₹200 |
| T-1006 | CAPI test code set; lead postback | Lead event in Events Manager test view |
| T-1007 | Same postback again | No second event (same event ID) |
| T-1008 | Sale 8 days after click | Logged "skipped: older than 7 days" |
| T-1009 | Revoke token in Business Manager | Import fails; alert after 2 tries |
| T-1010 | Delete scratch DB, run restore check | Restore succeeds; counts match |

### Risks and dependencies

- **Meta access and approval** can take days. *Mitigation:* admin starts setup at the beginning of v0.5, two sprints early.
- **Facebook's numbers change for 1–3 days.** *Mitigation:* re-pull 3 days every run; reports note that today's cost is provisional.
- **Wrong or missing URL parameters on ads** break cost matching. *Mitigation:* source template, unattributed-spend list and alert.
- **API version changes.** *Mitigation:* version is a setting; integration isolated in one module.
- **Depends on v0.4** (summaries, currency) **and v0.5** (buyer scoping for accounts).

### Demo

Show an ad set's spend in the panel next to Ads Manager, a campaign report with cost, revenue and profit for a Facebook campaign beside an affiliate campaign, a Lead and a Purchase in Events Manager's test view, and last night's backup. Then move the first media buyer's campaigns off Keitaro.

## v1.1 — Polish and Keitaro switch-off (sprint 7, weeks 13–14)

### Goal

Fix what real traffic exposed in the first weeks, confirm every affiliate and media buyer runs only on our tracker, and stop the Keitaro license after 2 clean weeks.

### User stories

| ID | As a… | I want… | So that… |
| --- | --- | --- | --- |
| US-1101 | Admin | the bugs and small requests found since v0.2 fixed | daily work is smooth |
| US-1102 | Admin | a final comparison against Keitaro | I'm sure nothing is lost before switching it off |
| US-1103 | Admin | Keitaro's history exported and kept | old reports are still available |
| US-1104 | Admin | a short runbook for common problems | anyone can handle an incident |

### Scope

**In:** the bug and request backlog collected during v0.2–v1.0 (capped to what fits in the sprint, highest impact first); performance tuning from real query stats; the final comparison; Keitaro export; runbook; Keitaro switch-off.

**Not in:** new features — anything new goes to the backlog below.

### Work items

**1. Triage the collected backlog (day 1).** Every issue logged since v0.2 is sorted: *must fix* (wrong numbers, lost data, security), *should fix* (slow screens, confusing UI), *later*. Only must and should items enter the sprint.

**2. Performance tuning.** Turn on `pg_stat_statements`; take the 10 slowest queries from real use; add or adjust indexes (likely on `clicks` sub IDs used in reports, and `conversions (source_id, created_at)`); check `stats_hourly` row count and add a daily roll-up table if reports over long ranges slow down; tune Postgres memory settings to the real load.

**3. Final comparison with Keitaro.** For the last 14 days, for each affiliate and Facebook campaign still running in both: clicks, unique clicks, leads, sales, payout, cost. Accept differences under 2% with a written reason (e.g. different bot lists); anything larger is investigated in the click logs before switch-off.

**4. Export Keitaro history.** Export Keitaro's reports by day, campaign, affiliate and offer for its full history as CSV (via its export or Admin API) and store them with the backups. Optionally import the daily totals into a `legacy_daily_stats` table so old months appear in our reports.

**5. Runbook.** One page per situation: click queue growing, worker down, Postgres slow, disk full, domain SSL error, affiliate says postbacks are missing, Facebook import failing, restoring from backup, rotating a leaked postback key.

**6. Switch-off checklist.**

- Every affiliate link in use points to our domains (checked in each affiliate's portal and with the affiliates).
- Every Facebook ad's URL points to our domains.
- Keitaro has received no clicks for 7 days.
- CRM postbacks to Keitaro removed.
- Keitaro history exported and stored.
- 2 full weeks without a must-fix issue.
- Keitaro license not renewed; its server shut down after one more week.

### Acceptance criteria

- All must-fix items closed.
- Final comparison signed off for every affiliate and media buyer.
- Slowest report screen under 2 seconds for a 30-day range.
- Runbook written and tested by following two of its pages.
- Switch-off checklist complete.

### Risks and dependencies

- **A late surprise in the comparison** could delay switch-off. *Mitigation:* the side-by-side has run since v0.2, so most differences are already known.
- **Affiliates still using old Keitaro links** in running campaigns. *Mitigation:* watch Keitaro's click log for a week; contact any source still sending clicks.
- **Depends on v1.0.**

### Demo

Show the comparison table, the closed issue list and the empty Keitaro click log for the last 7 days; switch off Keitaro.

## After v1.1 — backlog

These are out of scope for the 14 weeks and wait in the backlog, highest expected value first. Each would be planned as its own release in the same format.

| Item | Why it might be needed | Rough size |
| --- | --- | --- |
| TikTok integration (cost import + Events API) | Media buyers start running TikTok | 1 sprint |
| Google Ads integration (cost + offline conversions) | Media buyers start running Google | 1 sprint |
| Two-factor login for admins | Extra protection for the panel | 2–3 days |
| Connection type and proxy filters | Paid IP database (MaxMind GeoIP2 or IP2Location) for better bot and fraud filtering | 2–3 days + database cost |
| More redirect types (meta, JS, blank referrer) | Hiding the tracker domain from the next site | 2–3 days |
| RevShare and per-click payouts | If an affiliate deal needs them | 3–4 days |
| Custom conversion types and custom metrics | Tracking steps like "call answered" or own formulas | 1 week |
| Multioffers and offer values | Showing price variants on one landing | 1 week |
| Daily roll-up table / ClickHouse | Only if reports over long ranges become slow | 1–2 weeks |
| Second server for failover | If downtime becomes too costly | 1 sprint + server cost |
| KClient-style JS snippet | Tracking pages hosted on other servers | 1 week |

## v1.2 — Daily roll-up (from the backlog; planned 2026-12-12, owner chose it)

### Goal

Reports over long date ranges stay fast as traffic grows, by reading one row per day instead of one per hour.
Numbers do not change: a report from the roll-up equals the same report from the hourly summaries.

### Scope

**In:** a `stats_daily` table (the hourly summary's fields, one row per local day); a worker job that builds it; reports
read it for whole days that are already rolled up; a check that compares it with the hourly summaries.

**Not in:** new report fields (browser, OS and the other raw-click fields still read raw clicks), ClickHouse, changes to the
dashboard (it only reads today and yesterday), changing the hourly summaries.

### Technical design

- `stats_daily` has the same dimensions and counters as `stats_hourly` with `day date` (in the reporting time zone) in place of `bucket`.
- Days before `through` (= today − 2, reporting time zone) are rolled up; today and the two days before it are always read from `stats_hourly`. `stats_rollup_state` holds `through` and the time zone the table was built for.
- A write to an hourly row older than 48 hours (a late sale, a Facebook cost update, `stats:rebuild`) marks its day in `stats_dirty_days` (database trigger, same transaction). A report never reads a marked day from the roll-up: it reads the marked day and everything after it from the hourly summaries, so numbers are exact before the job runs.
- The worker job (every 15 minutes) rebuilds marked days and the newly closed days in one repeatable-read transaction, so a mark is only removed together with the writes it stands for. If the reporting time zone changed, the table is rebuilt.
- Reports that group or filter by `hour`, or by a raw-click field, are unchanged.

### Acceptance criteria

- A report over a range that includes rolled-up days equals the same report forced onto the hourly summaries (all counters and money), including after a late conversion and after a time-zone change.
- A late conversion shows in a report immediately, before the job runs.
- The check finds a rolled-up day that was edited by hand.
- Report times on the generated clicks are measured before and after and written in `docs/STATUS.md`; the plan's target (slowest 30-day report under 2 s) is reported as met or not met, not assumed.

### Test cases

| ID | Case |
| --- | --- |
| T-1201 | Roll-up rows equal the hourly summaries day by day (counts and money) |
| T-1202 | A report over rolled-up days equals the hourly report, for several groupings and filters; the result says it used the roll-up |
| T-1203 | A late conversion on a rolled-up day is in the next report at once, and in the roll-up after the job |
| T-1204 | Today and the two days before it are never read from the roll-up |
| T-1205 | Changing the reporting time zone rebuilds the roll-up |
| T-1206 | A report grouped by hour or by a raw-click field does not use the roll-up |
| T-1207 | The check reports a rolled-up day that differs from the hourly summaries |
| T-1208 | Migration 0008 up → down → up |

## v1.3 — Campaign housekeeping (gap in the spec, found 2026-12-13, owner approved)

### Goal

The spec (Campaigns module) lists "Clone campaign, archive/restore", but v0.1–v1.2 only shipped create and edit with
`active` / `paused`. Test and mistaken campaigns could not be removed. This release adds archive, restore, clone and delete.

### Scope

**In:** status `archived` (hidden from the list by default, link answers 404, all data kept, restore → `paused`);
clone (settings, mapping, flows with their targets and filters, extra postbacks; not the Facebook CAPI token; new alias,
status `paused`); delete, only for a campaign that has **no clicks, no conversions and no summary rows**; panel buttons and
a "show archived" switch; audit records for all three.

**Not in:** deleting a campaign that has traffic (archive it), bulk actions, moving traffic between campaigns.

### Technical design

- Migration 0009 widens the `campaigns.status` check to `active | paused | archived`.
- `POST /api/campaigns/:id/archive`, `POST /api/campaigns/:id/restore`, `POST /api/campaigns/:id/clone`, `DELETE /api/campaigns/:id`.
  Same scope rules as editing: admin any, media buyer own campaigns. Affiliates have no access.
- `PUT` keeps accepting `active | paused` only; archive and restore go through their own routes.
- Clone alias: `<alias>-copy`, then `-copy2`, `-copy3` … on the same domain. Name: `<name> (copy)`.
- Delete answers 409 with the reason when the campaign has traffic. Flows, targets and extra postbacks go with it (cascade).
- The list answers without archived campaigns unless `?archived=1`.

### Acceptance criteria

- An archived campaign's link answers 404, its clicks and reports stay, and it can be restored (to paused).
- A clone routes the same way as the original once activated, and changes to the clone do not touch the original.
- A campaign with a click or a conversion cannot be deleted; an empty one can.
- A media buyer cannot archive, clone or delete another buyer's campaign.

### Test cases

| ID | Case |
| --- | --- |
| T-1301 | Archive hides the campaign from the list, its link answers 404, and restore brings it back as paused |
| T-1302 | Clone copies settings, flows with targets and filters, and extra postbacks; status paused; alias gets `-copy`, then `-copy2` |
| T-1303 | Editing the clone's flows leaves the original unchanged |
| T-1304 | Delete removes an empty campaign with its flows and postbacks |
| T-1305 | Delete is refused (409) once the campaign has a click or a conversion |
| T-1306 | A media buyer gets 404 for another buyer's campaign on all four routes |
| T-1307 | Archive, restore, clone and delete are written to the audit log |
| T-1308 | Migration 0009 up → down → up |

## v1.4 — Facebook at scale (owner's request 2026-12-13; he runs 53 ad accounts and 16 pixels in Keitaro)

### Goal

Connecting and running many Facebook accounts is quick, and the numbers a Facebook buyer watches are there. In v1.0 every
ad account is entered one by one with its own token, and the Conversions API pixel and token are typed again in every
campaign. With 53 accounts and 16 pixels that is slow and error-prone.

### Scope

**In:**
1. **Connect from one token:** paste a system-user token, the tracker lists every ad account the token can read (marking
   the ones already connected), the admin ticks the ones to add and optionally picks the media buyer. One encrypted copy of
   the token is stored per account (the model of v1.0 does not change).
2. **First import for new accounts:** an account that has never been imported pulls `FIRST_IMPORT_DAYS` days on the next
   run; later runs keep the short window.
3. **Saved pixels:** a list of pixels (name, pixel ID, token, stored encrypted) the admin enters once; a campaign picks one
   instead of typing the pixel ID and token. Replacing the token of a saved pixel changes every campaign that uses it.
4. **CPL** (cost per lead) column in reports.
5. **Facebook spend import every 20 minutes** (was 30).

**Not in:** "Log in with Facebook" (needs a Meta app review), TikTok and Google Ads, moving spend between accounts,
per-account import intervals, importing without a token.

### Technical design

- Core: `listAdAccounts({token, version, fetchImpl})` reads `GET /{version}/me/adaccounts?fields=account_id,name,currency,timezone_name,account_status`, following `paging.next` on Facebook's own host only (as for insights).
- `POST /api/fb/discover {token}` → `{items: [{ad_account_id, name, currency, timezone, account_status, connected}]}`. The token is used for this call only and is not stored or returned. Admin only.
- `POST /api/fb/accounts/bulk {token, ad_account_ids[], owner_user_id?}` → `{created: [...], skipped: [{ad_account_id, reason}]}`. Needs `APP_KEY`. An account the token cannot read, or that is already connected, is skipped with the reason; one failure never stops the others. No import inline (it would time out for many accounts).
- `importAll` uses `FIRST_IMPORT_DAYS` for accounts with no `last_import_at`, `IMPORT_DAYS` otherwise.
- Migration 0010: `fb_pixels (id, pixel_id unique, name, token_encrypted, created_at)` and `campaigns.fb_pixel_id → fb_pixels`.
- `GET/POST /api/fb/pixels`, `PUT/DELETE /api/fb/pixels/:id`: admin only, tokens never returned, delete refused (409) while a campaign uses the pixel.
- `PUT /api/campaigns/:id/capi` accepts `saved_pixel_id`; when set, the campaign's own pixel ID and token are cleared. Everything that reads CAPI settings (the click-to-conversion job, the test event, the worker) resolves the saved pixel first, so a token replaced in the saved pixel takes effect at once. Event map and test code stay per campaign.
- CPL = cost ÷ (leads + sales + rejected), i.e. every lead that came in except trash; null when there are none. Added to the report builder, the saved reports, the CSV export and the totals row.
- The worker's Facebook job runs every 20 minutes. Accounts are still imported one at a time and an account's failure is recorded and does not stop the next.

### Acceptance criteria

- With one token, 50+ accounts can be listed and 50 added in one action; each ends up with an encrypted token, currency, time zone, optional owner, and is imported on the next run with the long window.
- Already-connected accounts and accounts the token cannot read are reported, not duplicated or silently dropped.
- A saved pixel is entered once; two campaigns using it send events with its pixel and token; replacing the saved token changes both without touching the campaigns.
- Neither token is ever returned by the API or shown in the audit log.
- CPL in a report equals cost ÷ (leads + sales + rejected) for every grouping.

### Test cases

| ID | Case |
| --- | --- |
| T-1401 | Discover lists the accounts a token can read (several pages), marks connected ones, stores nothing and returns no token |
| T-1402 | Bulk connect adds the ticked accounts with one encrypted token and the chosen owner; skips connected ones and ones the token cannot read; refuses without APP_KEY |
| T-1403 | A never-imported account is imported with the long window by the scheduled run, later runs use the short window |
| T-1404 | Saved pixels: create, list (no token, campaigns-using count), update, delete refused while a campaign uses it |
| T-1405 | Two campaigns on one saved pixel send events with its pixel and token; replacing the saved token changes both; a campaign's own pixel still works |
| T-1406 | CPL = cost ÷ (leads + sales + rejected), null with no leads; in the CSV and the saved report |
| T-1407 | A media buyer gets 403 on discover, bulk connect and pixels |
| T-1408 | Audit log records bulk connect and pixel changes without any token |
| T-1409 | Migration 0010 up → down → up |

## v1.5 — Keitaro-style panel, part 1: look, dashboard, stats lists (owner's request 2026-12-13)

### Goal

The panel feels like Keitaro, which the owner and his buyers already know: dark theme, icon menu, a dashboard with colored
numbers and breakdown tables, and list screens that show the numbers next to each campaign, offer, landing and source.
No new data is stored; this is presentation on top of the reports the tracker already has.

### Scope

**In:**
1. **Dark theme** for the whole panel, and an **icon menu** with groups (Reports ▸, Settings ▸, Maintenance ▸, Integrations ▸) that open by themselves on the page you are on.
2. **Dashboard:** date range (Today, Yesterday, Last 7 days, Last 30 days, This month, custom); colored tiles (Clicks, UC, Conv., Cost, Revenue confirmed, Profit/Loss, ROI; a person without the revenue switch gets no money tiles); a chart by hour of day with switchable series; four breakdown tables (Campaign, Landing page, Offer, Source) with a totals row; Recent clicks; the admin Health card stays.
3. **Stats lists** for Campaigns, Offers, Landing pages and Sources: the existing columns plus Clicks, UC, Conv., CR, Revenue, Cost, Profit/Loss, ROI, CPA, CPL, EPC, CPC (Landing pages also LP clicks and LP CTR); a period dropdown; search; sortable columns; a column picker (kept in the browser); a totals row; paging (50 / 100 / 250); Export to CSV of what is shown. Rows without traffic stay in the list with zeros.

**Not in (later parts):** pop-up edit forms with tabs and the landing-page link snippet, Affiliate Networks, groups, offer countries and redirect types, Trends, per-user theme switch, saving a column layout on the server.

### Technical design

- Dark theme by redefining the colour variables the panel already uses (white and the slate, green, red, amber and blue scales are inverted in `index.css`), so every existing screen becomes dark without being rewritten. Buttons and the menu are restyled directly.
- All numbers come from `POST /api/reports/query` (group by campaign, offer, landing, source, hour), which already applies a person's scope and hides revenue for people who may not see it. Dashboard: one query for the tiles, one by `hour`, one per breakdown. Lists: one query grouped by the entity for the chosen period, merged with the entity list by ID.
- The merge, period dates, sorting, derived columns (CPC, LP CTR) and totals are plain functions in `apps/panel/src/lib/stats.js`, unit-tested.
- Dates are in the reporting time zone (Asia/Kolkata), like the rest of the panel.
- Money is shown in INR (the tracker's reporting currency).

### Acceptance criteria

- Every screen is readable in the dark theme: no white blocks, no unreadable text, forms and tables included.
- The dashboard tiles, the hourly chart and each breakdown table add up to the same totals for the same period.
- A list screen shows an entity with no traffic as zeros, and its totals row equals the report for the period.
- A media buyer without the revenue switch sees no revenue, profit, ROI, EPC columns or tiles anywhere in the new screens.
- Sorting, the column picker and the period survive going to another screen and back (period in the address, columns in the browser).

### Test cases

| ID | Case |
| --- | --- |
| T-1501 | Period names give the right from/to dates (today, yesterday, last 7, last 30, this month, custom) |
| T-1502 | Merging an entity list with grouped stats keeps entities with no traffic as zeros and ignores stats of unknown IDs |
| T-1503 | Derived columns: CPC, LP CTR, CPL, CPA, ROI are right and null when the base is zero |
| T-1504 | Sorting is numeric for numbers, text-aware for names, stable, and puts missing values last |
| T-1505 | Totals row equals the sum of the rows, with ratios worked out from the sums |
| T-1506 | CSV export of the shown rows and columns quotes cells that could run as spreadsheet formulas |
| T-1507 | Report queries grouped by campaign, offer, landing, source and hour all add up to the ungrouped totals; a buyer without the revenue switch gets no money fields from any of them |
| T-1508 | The production panel build succeeds |

## v1.6 — Keitaro-style panel, part 2: pop-up forms with tabs, landing offer-link snippet (owner's request 2026-12-13)

### Goal

Creating or editing a campaign, offer, landing page or source opens a pop-up window with tabs, like Keitaro, instead of
a long form pushed into the page. A landing page gets a tab that shows the exact link to put on its button. No server
change: the same API calls as before.

### Scope

**In:**
1. A **pop-up window** (Esc, the × button or a click outside closes it; the page behind does not scroll) with a **tab bar**, used by the four forms.
2. Tabs: **Offer** Main / Settings; **Landing page** Main / Offer link; **Source** Main / Postback (the test-postback box moves to this tab); **Campaign** Main / Settings / Flows / Postbacks / Facebook events (the last three only after the campaign is saved).
3. **Offer link tab** of a landing page: the link to use on the page's button (`{offer}`), a ready HTML snippet to copy, and for a ZIP page the reminder to use it as the `href`.
4. One Save button for the whole form. If a required field on another tab is empty, the pop-up switches to that tab.

**Not in (later parts):** Affiliate Networks, groups, offer countries and redirect types, Trends, saving a form half-filled.

### Technical design

- `components/Modal.jsx`: `Modal`, `TabbedModal`, `Tab`. All tabs stay mounted (hidden with CSS), so nothing typed is lost when switching tabs; `Tab` switches to itself when the browser reports one of its fields invalid.
- Forms keep their state and API calls; only the layout changes.

### Acceptance criteria

- Each of the four forms opens in a pop-up with the tabs above; Save and Cancel work; Esc closes.
- Typing in one tab, switching to another and back keeps the text.
- Saving with an empty required field on a hidden tab shows that tab, not a silent failure.
- The campaign pop-up shows Flows, Postbacks and Facebook events only for a saved campaign.

### Test cases

| ID | Case |
| --- | --- |
| T-1601 | A new campaign shows the tabs Main and Settings; a saved campaign also shows Flows, Postbacks and Facebook events |
| T-1602 | The offer-link snippet for a landing page uses `{offer}` as the link and the given button text |
| T-1603 | The production panel build succeeds |

## v1.7 — Keitaro-style panel, part 3: Affiliate Networks, groups, offer fields, Trends (owner's request 2026-12-13)

### Goal

Offers come from an **affiliate network** (the company whose offers you promote), as in Keitaro, and can be sorted into
**groups**. An offer says which countries it runs in and how the visitor is sent to it. A **Trends** screen shows how the
numbers move day by day. Until now the tracker's "Sources" mixed traffic sources and networks; this release separates
the offer side. Sources stay as they are.

### Scope

**In:**
1. **Affiliate Networks** (admin creates and edits; admins and buyers can pick one): name, **offer parameters** (for example `subid={subid}&sub1={campaign_id}`, added to the end of the URL of every redirect offer of that network when a visitor is sent), notes. A screen in the menu with a stats list (same period, columns and totals as other lists; the numbers of a network are the sum of its offers'). Deleting a network leaves its offers without one.
2. **Offer fields:** network, **countries** (ISO codes, information and filtering in the list; not used for routing, filters in flows do that), **redirect type** for redirect offers: 302 (default), 301, meta refresh, JavaScript.
3. **Groups** for campaigns, offers, landing pages and sources: a free-text name, set by an admin only; a group filter and a Group column in each list.
4. **Trends:** a screen with a chart and a table of one metric by day (or by hour) for the top 5 values of one dimension (campaign, offer, landing page, source, country, network; network is the sum of its offers), for a chosen period.

**Not in (later parts):** media buyers setting groups, routing by an offer's countries, a postback URL per network, per-network payout rules, saving Trends reports.

### Technical design

- Migration `0011`: table `networks (id, name unique, offer_parameters, notes, created_at, updated_at)`; `offers.network_id` (set null on delete), `offers.countries text[]`, `offers.redirect_type` (`302|301|meta|js`, check constraint); table `entity_groups (entity, entity_id, name)` with primary key (entity, entity_id), entity one of campaign, offer, landing, source. Groups live in their own table so no existing query or API shape changes; the panel joins them to lists by ID. Rows of deleted records are ignored when read.
- `packages/core/src/redirect.js`: `withParams(url, params)` appends the network's parameters (before any `#`, `?` or `&` as needed, nothing if empty or already present as a whole) and `redirectResponse(type, url)` returns status, headers and body. The click server uses it for offers only; routing, caps, redirect flows and landing redirects are unchanged. Placeholders in the parameters are filled like those in the URL.
- The click server's offer list (`listForRouting`) gives each redirect offer its final URL (own URL + network parameters) and redirect type; the click path is not given an extra query.
- API: `GET/POST/PUT/DELETE /api/networks` (reads for all panel users, writes admin only; audited), `GET /api/groups`, `PUT /api/groups/:entity/:id` (admin; empty name removes the group). Offer routes take `network_id`, `countries`, `redirect_type`.
- Trends use one `POST /api/reports/query` grouped by `day` (or `hour`) and the dimension; the panel keeps the top 5 values by clicks. Network is not a report field: its numbers are worked out in the panel from the offer numbers and each offer's network (the report tables are not changed).
- Redirect pages for meta and JavaScript escape the URL (HTML attribute / JSON with `<` escaped), and only http(s) URLs are ever sent.

### Acceptance criteria

- An offer of a network with parameters sends the visitor to its URL plus the parameters, with placeholders filled (the subid arrives at the network); an offer without a network, or a network without parameters, sends the URL unchanged.
- Each redirect type behaves: 302 and 301 give that status and a `Location`; meta and JavaScript give a 200 page that goes to the URL; a URL with quotes, `<`, or `</script>` cannot break out of the page.
- Groups can be set by an admin only, shown and filtered in the four lists, and deleting the record does not break the lists.
- Deleting a network keeps its offers. A buyer can read networks but not change them.
- Trends show the top 5 values with their per-day numbers; a buyer without the revenue switch gets no money metrics.

### Test cases

| ID | Case |
| --- | --- |
| T-1701 | `withParams` appends with `?` or `&`, keeps a `#` fragment last, and leaves the URL alone when the parameters are empty |
| T-1702 | `redirectResponse` gives 302 / 301 with `Location`, and a 200 page for meta and JavaScript that escapes hostile URLs |
| T-1703 | Network CRUD: admin creates, edits and deletes; a buyer can read but not write; deleting leaves the offers (network null) |
| T-1704 | Offer with a network and parameters redirects to URL + parameters with the subid filled in (click server) |
| T-1705 | Each redirect type of an offer produces the right answer on a real click |
| T-1706 | Offer validation: bad redirect type, bad country code and unknown network are rejected |
| T-1707 | Groups: admin sets, changes and removes; a buyer gets 403; a deleted record's group is ignored |
| T-1708 | Network audit entries are written; the migration goes up, down and up |
| T-1709 | Trends helper picks the top 5 and fills missing days with zeros |
| T-1710 | The production panel build succeeds |
| T-1711 | Rolling offers up to their network sums the rows and works the ratios out from the sums |
