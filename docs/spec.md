<!--
  Snapshot of the claude.ai document "Own Click Tracker — Product & Technical Spec", copied into the repo on 2026-12-09 so Claude Code and
  collaborators can read it offline. Diagrams from the original are not included (marked below).
  If this file and the live document differ, tell the owner; the owner's latest decision wins.
-->

# Own Click Tracker — Product & Technical Spec

2026-12-09 ·

A self-hosted tracker that replaces Keitaro for our affiliate and Facebook traffic: about 1 lakh clicks a day, 5–10 affiliates, one Facebook integration, three kinds of login, on its own server and run beside Keitaro until the numbers match.

## Goals and constraints

The tracker must do what we use Keitaro for today — route clicks, record them, match conversions, pay affiliates and report profit — on our own server and code, so we stop paying for a Keitaro license.

**It must:**

- Handle up to **1 lakh clicks/day**, with bursts of 50–100 clicks/second, answering each click in under 50 ms.
- Serve **5–10 affiliates**, each with their own links, payouts and postback URL.
- Support **Facebook** for media buyers from day one: cost import and Conversions API. TikTok and Google come later.
- Show **both** our own uploaded pages (local ZIP) and outside offers (redirect).
- Give **three kinds of login**: admin, media buyer, affiliate.
- Run on a **separate server** from the CRM; the two talk only over HTTP.
- Run **beside Keitaro** until both show the same numbers.

**It does not need to:** be sold to others, support many companies, or copy Keitaro features we don't use (30 redirect types, PHP extensions, MCP, multioffers).

**Stack:** Node.js + Express, PostgreSQL, Redis, React admin panel, Caddy for domains and SSL.

## Decisions so far

| Topic | Decision |
| --- | --- |
| Why build | Save the Keitaro license cost; personal use only, not for sale |
| Database | PostgreSQL for clicks, conversions and reports; Redis for cache and queues |
| Traffic | Up to 1 lakh clicks/day → cached click path, clicks written in batches |
| Affiliates | 5–10; each is a source with its own postback URL |
| Affiliate payouts | Variable: rules per affiliate, offer and country, each with a **payout model** (CPL or CPA) |
| When a payout is earned | Depends on the model: **CPL** pays per valid lead, **CPA** pays only on a confirmed sale |
| Payout amount on status change | **Does not change** — the amount is fixed when the conversion is first recorded; only whether it is payable changes |
| Currency | Any currency for payouts and revenue; reports in INR, converted at the day's rate |
| What affiliates see | All their own clicks and conversions in every status, their payout, their postback log — **not** our revenue or profit |
| Media buyer revenue | Each buyer sees revenue and profit only if the admin switches it on for them |
| Affiliate click ID and sub IDs | As in Keitaro: the affiliate's click ID is saved with our subid on every click (plus their sub IDs) and used in postbacks |
| Uniqueness | IP + browser for 24 hours by default, changeable per campaign |
| Cost | One **cost mode** per campaign: `payout`, `facebook` or `manual` |
| Ad platforms | Facebook only to start (cost import + Conversions API) |
| Pages | Both local ZIP pages and redirect offers |
| Panel | Full admin panel + affiliate portal |
| Logins | Admin, media buyer, affiliate |
| Hosting | Its own server, separate from the CRM |
| Raw click retention | 2 months; conversions and summaries kept forever |
| Migration | Run beside Keitaro; move affiliates over once numbers match |

## Architecture

Everything runs on one server. The click server answers visitors from memory and hands clicks to Redis; workers write them to PostgreSQL and send everything outward.

> _Diagram in the original document: tracker server and what it talks to._

Incoming postbacks from the CRM are handled by the click server in one database transaction; the panel and affiliate portal read PostgreSQL through the API.

## Features by module

### Domains

- Add a domain in the panel; Caddy issues SSL automatically once its A record points at the server.
- Status shown: waiting for DNS, SSL issued, error.
- Optional index campaign per domain, and "unknown path → index campaign".
- Admin panel and affiliate portal live on a separate private domain, never on ad domains.

### Campaigns

- Fields: name, domain, alias, source, **cost mode**, uniqueness method and period, status, owner (media buyer).
- **Cost mode** (required): `payout` (affiliate payouts), `facebook` (imported spend), `manual` (fixed CPC or `cost=` in the link).
- `facebook` campaigns must be linked to an ad account and map the ad set ID parameter before they can be saved.
- Parameter mapping: any URL parameter → a field. Named fields: `external_id`, `keyword`, `creative_id`, `ad_campaign_id`, `adset_id`, `source`, `cost`, `currency`, `fbclid`, `ttclid`, `gclid`, `utm_source`, `utm_medium`, `utm_campaign`, `utm_content`, `utm_term`. Free slots: `sub_id_1…30`. Parameters that aren't mapped are still saved in `extra_params` and can be used as placeholders.
- Rotation: position-based (first matching flow) or weight-based with optional sticky visitors.
- Clone campaign, archive/restore.

### Sources (affiliates and ad networks)

- Name, type (affiliate / Facebook / other), default parameters, outgoing postback URL with placeholders, which statuses to send.
- Linked affiliate login (one login per affiliate source).
- "Apply to campaigns" pushes parameter changes to every campaign using the source.

### Flows and filters

- Types: forced, regular, default; ordered; weight per flow.
- Filters (IS / IS NOT, AND / OR): bot, country, region, city, device type, OS, browser, language, ISP/operator, connection type, IP/CIDR, URL parameter, sub ID, referrer, schedule (days/hours, campaign time zone), daily click limit, uniqueness.
- Targets: landing + offer split by weight, redirect to URL, or action (404, show text, send to another campaign).
- Traffic simulation: fire fake requests and see which flow each hits.

### Offers and landing pages

- **Local**: upload a ZIP with `index.html` at the top; placeholders are replaced in `index.html`; other files are served as static assets (no PHP).
- **Redirect**: outside URL with placeholders, 302 redirect.
- Landing pages link to the offer with `{offer}` or `/?_lp=1`, keeping the same subid; LP clicks counted.
- Offer settings: payout default, daily conversion cap with time zone and alternative offer, notes.

### Placeholders

`{subid}`, `{external_id}`, `{sub_id_1…``3``0}`, `{campaign_id}`, `{campaign_name}`, `{offer_id}`, `{offer}`, `{country}`, `{city}`, `{device_type}`, `{os}`, `{status}`, `{payout}`, `{revenue}`, `{date:format}`, plus any incoming URL parameter by name. Raw form `{_name}` skips URL-encoding.

### Click handling

1. Read campaign, flows, offers and bot lists from memory cache.
2. Look up geo (MaxMind GeoLite2) and device (ua-parser-js); check bot lists.
3. Pick the flow, create the subid, set the uniqueness cookie.
4. Respond (page, redirect or action).
5. Push the click to a Redis queue; a worker inserts clicks into Postgres in batches every 1–2 seconds.

### Conversions and incoming postbacks

- URL: `/<secret key>/postback?subid=&status=&payout=&currency=&tid=`; GET and POST.
- Statuses: lead, sale, rejected, trash, plus custom ones; each with allowed next statuses.
- Same subid + new status → update (if allowed); new `tid` → new conversion (repeat order).
- Each conversion copies key click details (campaign, source, offer, country, device, external_id) so it survives raw-click deletion.
- Revenue: from the postback or the offer default. Currency converted to INR.
- Every incoming postback logged with result and error reason.
- Manual import: CSV of `subid,status,payout,tid`.

### Affiliate payouts

- Rules: affiliate (required) + offer, country (optional) → **payout model**, amount, currency.
- Most specific matching rule wins.
- **CPL** (pay per lead): the payout is earned when the lead arrives; it stays payable if the lead becomes a sale or is rejected (the lead was real), and is **not** payable if the lead is marked trash (fake or duplicate).
- **CPA** (pay per sale): the payout is earned only when the conversion reaches sale; leads, rejected and trash are not payable.
- The amount is fixed on the conversion when it is first recorded and **does not change**; a `payable` flag changes with the status.
- Rate changes apply only to new conversions.
- Affiliate reports and the outgoing `{payout}` show only payable amounts.

### Currency

- Payout rules, offer revenue and incoming postbacks can be in any currency (`currency=usd`).
- Each conversion stores the original amount and currency, the exchange rate used and the INR amount.
- Rates are fetched once a day from an exchange-rate API and stored in a `currency_rates` table (date, currency, rate to INR).
- Admin reports show INR; affiliates see their payout in the currency of their deal.

### Outgoing postbacks

- Per source (affiliates) and per campaign (Telegram, CRM webhook).
- Sent from a queue with retries (e.g. 1 min, 5 min, 30 min, 2 h); every attempt logged with response code.
- Never sent twice for the same conversion and status.

### Facebook

- Connect ad accounts with a system-user token.
- **Cost import**: spend by ad set and day, every 20 minutes (owner's change, 2026-12-13, was 30); the last 3 days re-pulled each run.
- **Conversions API**: map statuses to events (lead → Lead, sale → Purchase); send `fbc` from `fbclid`, IP, user agent, event time, value, `event_id` = subid + status.
- Import and send logs in the panel.

### Reports

- Metrics: clicks, unique clicks, bots, LP clicks, leads, sales, rejected, trash, CR, revenue (hold / confirmed / rejected), payout, cost, profit, ROI, EPC.
- Group by up to 3 levels: date, campaign, source, offer, landing, flow, country, city, device, OS, sub IDs, creative, ad set.
- Filters, date range, saved reports, CSV export.
- Built from hourly summary tables; raw-click drill-down only for the last 2 months.

### Logs

Click log, conversion log, incoming postback log, outgoing postback log, Facebook import/send log, system errors.

### Bot protection

Built-in bot user agents (`isbot`), bot IP list with CIDR ranges, empty user agent = bot (option), own additions, bulk upload. Bot clicks excluded from cost and reports by default.

### Alerts and monitoring

- Telegram alerts: postback failures, Facebook import errors, server health. No separate lead or sale alerts: a campaign postback to Telegram covers that (owner decision 2026-12-11).
- Page monitoring: check a URL or text every few minutes; on failure turn the flow off and alert.

## Roles and permissions

Every API query is filtered by role on the server; hiding something in the UI is never the only protection.

| Area | Admin | Media buyer | Affiliate |
| --- | --- | --- | --- |
| Campaigns | All, edit | Own, edit | — |
| Flows, offers, landings | All, edit | Use in own campaigns; edit own | — |
| Sources | All, edit | View | Own: postback URL and statuses only |
| Payout rules | Edit | View own campaigns' | View own rates |
| Clicks and conversions | All | Own campaigns | Own traffic, every status |
| Payout / cost | All | Own campaigns | Own payout only |
| Revenue, profit, ROI | All | Own campaigns (switch per buyer) | **Never** |
| Facebook accounts | Connect, edit | Own linked accounts, view | — |
| Logs | All | Own campaigns | Own outgoing postback log |
| Domains, bot lists, users, settings | Edit | — | — |

Affiliates log in to a separate, simpler **affiliate portal**; admins and media buyers use the full panel.

## Database design (PostgreSQL)

Settings tables are small and cached in Redis; `clicks` is the only big table and is partitioned by month; reports read summary tables.

### Settings

| Table | Key columns |
| --- | --- |
| `users` | id, email, password_hash, role (admin / buyer / affiliate), source_id (affiliates), can_see_revenue, active |
| `domains` | id, host, ssl_status, index_campaign_id, catch_404, is_admin_domain |
| `sources` | id, name, type, params jsonb, postback_url, postback_statuses text[], active |
| `campaigns` | id, name, domain_id, alias, source_id, owner_user_id, cost_mode, manual_cpc, fb_ad_account_id, rotation, uniqueness_method, uniqueness_hours, params jsonb, status |
| `flows` | id, campaign_id, type (forced / regular / default), position, weight, filters jsonb, match_all bool, schema (offers / redirect / action), action jsonb, status |
| `flow_targets` | flow_id, landing_id, offer_id, weight |
| `landings` | id, name, type (local / redirect), url, folder |
| `offers` | id, name, type (local / redirect), url, folder, default_revenue, cap_daily, cap_timezone, alt_offer_id |
| `payout_rules` | id, source_id, offer_id null, country null, payout_model (CPL / CPA), amount, currency, valid_from |
| `conversion_types` | status, counts_as_conversion, counts_revenue, send_to_source, next_statuses text[] |
| `campaign_postbacks` | id, campaign_id, url, method, statuses text[] |
| `bot_ips` | cidr (inet), note — GiST index for "IP inside range" |
| `bot_user_agents` | pattern, note |
| `fb_accounts` | id, ad_account_id, token_encrypted, owner_user_id, last_sync_at |

### Events

| Table | Key columns | Size and retention |
| --- | --- | --- |
| `clicks` | subid, created_at, campaign_id, flow_id, source_id, landing_id, offer_id, external_id, keyword, sub_id_1…30, creative_id, ad_campaign_id, adset_id, source, fbclid, ttclid, gclid, utm_source, utm_medium, utm_campaign, utm_content, utm_term, extra_params jsonb, ip inet, country, region, city, isp, device_type, os, browser, language, referrer, is_bot, is_unique, lp_clicked_at | About 30 lakh rows/month; **partitioned by month, kept 2 months** |
| `conversions` | id, subid, tid, status, revenue, revenue_currency, payout, payout_currency, payout_model, payable, fx_rate, revenue_inr, payout_inr, created_at, updated_at + copied click fields (campaign_id, source_id, offer_id, country, device_type, external_id, sub_id_1, adset_id) | Kept forever; unique (subid, tid) |
| `conversion_history` | conversion_id, from_status, to_status, at | Kept forever |
| `fb_costs` | ad_account_id, adset_id, date, spend_inr, impressions, clicks | Kept forever; unique (adset_id, date) |

### Logs

`postback_in_log`, `postback_out_log` (url, response code, attempt, next_retry_at), `fb_sync_log`, `capi_log`, `audit_log` (who changed what). Kept 2 months, except `audit_log`: 12 months (owner decision 2026-12-11).

### Report summaries

`stats_hourly`: hour, campaign_id, flow_id, source_id, offer_id, landing_id, country, device_type, sub_id_1 → clicks, unique_clicks, bots, lp_clicks, leads, sales, rejected, trash, revenue_hold, revenue_confirmed, revenue_rejected, payout, cost.

Updated by workers as clicks and conversions are written (upsert by key). Reports by date, campaign, affiliate, offer, country or device read this table only and stay fast for any date range. Reports needing city, OS, creative or other fields read raw `clicks` (last 2 months only).

### Postback in one transaction

1. Lock the conversion row for (subid, tid), or confirm the click exists if it is new.
2. Check the status change is allowed (`next_statuses`).
3. Insert or update the conversion; payout set only on insert.
4. Write `conversion_history` and update `stats_hourly`.
5. Queue outgoing postbacks and Facebook events.

All five succeed or none do, so a duplicate or late postback can never count twice.

## Screens

Both the panel and the portal are React, mobile-first, on the private admin domain.

### Admin panel (admin and media buyers)

| Screen | What it shows or does |
| --- | --- |
| Dashboard | Today vs yesterday: clicks, leads, sales, cost, revenue, profit; top campaigns and affiliates; alerts |
| Campaigns | List with today's metrics; create/edit campaign (general, parameters, cost mode, flows, postbacks, tracking link) |
| Flow editor | Ordered flows, drag to reorder, filter builder, targets with weights, simulation panel |
| Offers | List, create local (ZIP upload) or redirect, cap and alternative offer |
| Landings | List, create local or redirect, preview |
| Sources | Affiliates and networks, parameters, outgoing postback URL, statuses |
| Payout rules | Rules per affiliate with offer / status / country, effective date |
| Facebook | Connected ad accounts, sync status, CAPI event mapping, logs |
| Reports | Group by up to 3 fields, metrics picker, filters, date range, save, CSV export |
| Click log | Searchable list of raw clicks (last 2 months), full detail per click |
| Conversion log | Every conversion with status history and payout |
| Postback logs | Incoming and outgoing, with errors and retry state; resend button |
| Domains | Add domain, DNS/SSL status, index campaign |
| Bot lists | IPs, ranges, user agents, upload |
| Users | Create admins, media buyers, affiliates; link affiliate to source; revenue visibility switch |
| Settings | Postback key, currency rates, alerts (Telegram), retention |

### Affiliate portal

| Screen | What it shows or does |
| --- | --- |
| Overview | Today, yesterday, this month: clicks, leads, sales, rejected, trash, payout |
| Stats | Their traffic grouped by date, campaign/link, offer, country, sub ID; CSV export |
| Conversions | Every conversion in every status, with their click ID and payout |
| Links | Their tracking links and which macro to put in `click_id` |
| Postback | Their postback URL and statuses (editable), log of every call we sent and its response |

No revenue, profit, other affiliates' data, flows or settings appear anywhere in the portal.

## Performance, infrastructure and operations

### Click path targets

- Response in **under 50 ms** at the server, at **100 clicks/second** sustained.
- No database query on the click path: campaign, flows, offers and bot lists come from an in-memory cache, refreshed from Redis when an admin saves a change.
- Geo and device lookups in memory (MaxMind file loaded at start, refreshed weekly).
- Clicks pushed to a Redis queue; a worker inserts them in batches of up to 500 rows every 1–2 seconds.
- Uniqueness checked in Redis with a key per visitor that expires after the uniqueness period.

### Server

- One VPS: **4 vCPU, 8 GB RAM, 100+ GB SSD**, Ubuntu LTS.
- Processes (PM2 or Docker Compose): click server (2+ Node processes), API + panel server, workers (click writer, stats, postbacks, Facebook), PostgreSQL, Redis, Caddy.
- Caddy handles every tracking domain with automatic SSL and proxies to Node.

### Data

- `clicks` partitioned by month; a monthly job creates next month's partition and drops partitions older than 2 months.
- Nightly `pg_dump` of everything except `clicks`, kept 14 days and copied off the server (e.g. to S3-compatible storage).
- Postgres tuned for 8 GB (shared_buffers about 2 GB).

### Reliability and security

- If Postgres is slow or down, clicks keep being served and wait in the Redis queue.
- Outgoing postbacks and Facebook calls retry with backoff; nothing is lost if a receiver is down.
- Passwords hashed (bcrypt), sessions with HTTP-only cookies, rate-limited login, Facebook tokens encrypted at rest.
- Postback URL protected by a secret key; panel only on the private admin domain.
- Health check and Telegram alert if the click queue backs up, workers stop, or disk passes 80%.

## Running side by side with Keitaro

We switch an affiliate over only after both trackers report the same numbers for the same traffic.

### Stage 1 — same traffic through both (1–2 weeks, one affiliate)

1. The affiliate's link points to **our tracker**. It records the click and redirects to the matching **Keitaro campaign**, passing our subid as `sub_id_5`.
2. Keitaro records its own click and shows the page as today.
3. The page sends **both subids** to the CRM; the CRM stores both.
4. On every status change the CRM sends a postback to **both** trackers.
5. Only one tracker sends the postback to the affiliate (Keitaro during this stage), so they are never paid twice.
6. Daily compare: clicks, unique clicks, bots, leads, sales, rejected, payout. Differences above about 2% get investigated in the click logs.

### Stage 2 — move affiliates one by one

1. Give the affiliate a new link that goes **only** to our tracker, serving the page directly.
2. Switch their outgoing postback from Keitaro to our tracker.
3. Watch their stats for a few days, then move the next affiliate.
4. Move Facebook media buyer campaigns last, once cost import and CAPI match Keitaro's.

### Stage 3 — switch off Keitaro

When all traffic has run only through our tracker for 2 weeks without issues, stop renewing the Keitaro license. Export Keitaro reports first for our records.

## Releases (agile plan)

The build runs in **2-week sprints**, and every sprint ends with a release deployed to the server that works end to end on real clicks. We can stop after any release and still have a usable tracker. Keitaro stays live as the fallback until v1.0 has run cleanly for 2 weeks.

### Release plan

| Release | Sprint | Weeks | Goal | Working at the end |
| --- | --- | --- | --- | --- |
| **v0.1** Walking skeleton | 1 | 1–2 | One link, one page, one postback, end to end | A test affiliate link shows our ZIP page with the subid; the CRM's postback records a lead; we see both in the logs |
| **v0.2** Affiliate-ready | 2 | 3–4 | Real affiliates can be tracked and paid | Affiliate click IDs saved; lead → sale → rejected/trash; CPL/CPA payouts; postbacks sent to affiliates with retries; daily report. **Side-by-side test with one affiliate starts** |
| **v0.3** Smart routing | 3 | 5–6 | Right visitor to the right page | Bots blocked; geo/device filters; landing pages before offers; A/B splits; uniqueness; simulation |
| **v0.4** Ready for full traffic | 4 | 7–8 | Handle 1 lakh clicks/day and report fast | Redis cache + batch writes; monthly partitions; hourly stats; custom reports; many domains with SSL; conversion cap; currencies. **Affiliates move over one by one** |
| **v0.5** Team | 5 | 9–10 | Everyone logs in and sees only their own data | Media buyer and affiliate logins; affiliate portal; revenue switch; Telegram alerts; page monitoring |
| **v1.0** Facebook | 6 | 11–12 | Media buyer campaigns move over | Facebook cost import, cost modes in reports, Conversions API; backups and health alerts. **Media buyers move over** |
| **v1.1** Polish | 7 | 13–14 | Fix what real use showed | Bugs and requests from the first weeks; **Keitaro switched off** after 2 clean weeks |

### What each release contains

**v0.1 Walking skeleton** — the thinnest version of every layer.

- Server set up: Ubuntu, Node, PostgreSQL, Caddy with one tracking domain + SSL, deploy script.
- Admin login (one admin user) and simple screens: campaigns, offers, conversion log, click log.
- Campaign with alias; one flow sending all traffic to one offer.
- Offers: local ZIP (with `{subid}` replaced in `index.html`) and redirect.
- Click handler: creates subid, saves the click directly to Postgres.
- Incoming postback: `subid` + `status` (lead, sale), stored as a conversion.
- *Demo:* open the link on a phone, submit the form, see the click and the lead in the panel.

**v0.2 Affiliate-ready** — everything needed to run one real affiliate.

- Sources with parameter mapping (`click_id → external_id`, sub IDs) and outgoing postback URL.
- Placeholders in URLs and postbacks.
- Statuses lead, sale, rejected, trash with allowed transitions; `tid` for repeat orders.
- Payout rules (CPL / CPA, amount, currency) and the `payable` flag.
- Outgoing postback queue with retries; incoming and outgoing postback logs; resend button.
- Report by date, campaign and affiliate: clicks, leads, sales, payout, revenue, profit.
- *Demo:* a test click with `click_id=TEST123`, lead then sale from the CRM, a webhook.site catcher receives `TEST123` with the right status and payout.

**v0.3 Smart routing** — the flow engine.

- Geo (MaxMind) and device (ua-parser-js) lookup on every click.
- Bot detection: user-agent list, IP/CIDR list, own additions; bot flow.
- Flows: forced, regular, default; position or weight rotation; filters: bot, country, region, city, device, OS, browser, language, ISP, IP, URL parameter, sub ID, schedule, click limit.
- Actions: 404, show text, send to campaign.
- Landing pages with `{offer}` / `/?_lp=1`, LP clicks; A/B weights.
- Uniqueness (IP + browser, 24 h default) and sticky visitors.
- Traffic simulation screen.
- *Demo:* a bot user agent gets 404, a desktop visitor gets the default flow, an Android visitor from India gets the landing then the offer.

**v0.4 Ready for full traffic** — speed, scale and reports.

- In-memory/Redis cache for campaigns, flows, offers, bot lists; no database call on the click path.
- Click queue and batch writer; monthly click partitions and 2-month retention job.
- `stats_hourly` summaries; custom reports with up to 3 grouping levels, filters, saved reports, CSV export.
- Multiple domains with automatic SSL; index campaign per domain.
- Conversion cap with alternative offer.
- Currency rates and conversion to INR.
- Load test: 100 clicks/second for 10 minutes, under 50 ms per click.
- *Demo:* load test report, plus a 30-day report that opens in under 2 seconds.

**v0.5 Team** — logins and visibility.

- Users: admin, media buyer, affiliate; access rules enforced in the API.
- Media buyers see only their own campaigns; revenue/profit only if switched on.
- Affiliate portal: overview, stats, conversions, links, postback settings and log.
- Audit log of changes.
- Telegram alerts (conversions, postback failures, health) and page monitoring.
- *Demo:* log in as an affiliate and confirm no revenue, profit or other affiliates appear anywhere.

**v1.0 Facebook** — media buyer traffic.

- Connect Facebook ad accounts (admin); system-user token stored encrypted.
- Cost import by ad set and day, every 20 minutes (was 30; changed 2026-12-13), last 3 days re-pulled.
- Cost modes `payout`, `facebook`, `manual` used in every report.
- Conversions API: status-to-event mapping, `fbc` from `fbclid`, event ID to avoid duplicates; send log.
- Nightly backups off the server; health checks and disk alerts.
- *Demo:* a test ad set's spend appears in the campaign report and a test Lead event appears in Facebook's Events Manager.

**v1.1 Polish** — a buffer sprint for bugs and small requests found in real use, then Keitaro is switched off.

### How each sprint runs

1. **Plan (day 1):** pick the release's items from the backlog; anything that won't fit moves to the next release.
2. **Build (days 2–8):** small commits; each feature behind a switch if it isn't finished.
3. **Test (days 9–10):** run the release's demo on the real server with real test clicks; fix what breaks.
4. **Release:** deploy, compare numbers with Keitaro where traffic overlaps, note anything odd.
5. **Review:** what worked, what didn't, what changes in the backlog for next sprint.

### Definition of done (every release)

- Deployed to the production server, not just running locally.
- The release's demo passes end to end with a real click from a phone.
- No errors in the postback, S2S or system logs during the demo.
- Database migrations run cleanly and the previous release's data still works.
- Where traffic runs through both trackers, clicks and conversions are within about 2% of Keitaro.

### Out of scope for now

- TikTok and Google Ads integrations (later, same pattern as Facebook)
- RevShare and per-click affiliate payouts (only CPL and CPA are supported)
- Redirect types beyond 302 (meta, JS, iframe, CURL)
- Multioffers and offer values
- Custom metrics and custom conversion types beyond lead/sale/rejected/trash
- KClient-style integration for pages hosted on other servers
- ClickHouse (only if Postgres reports become slow)

## Open questions

Settled: a CPL lead later marked trash is not paid, a rejected one is; affiliates are paid only on CPL or CPA. These three are deferred and do not block the build:

- **Exchange-rate source:** which API supplies daily rates.
- **Server provider:** which VPS host and region (India or nearby for low latency).
- **Facebook access:** settled — the admin sets up the Meta app and system user, and connects ad accounts from the panel whenever they are bought; any number can be added at any time.
