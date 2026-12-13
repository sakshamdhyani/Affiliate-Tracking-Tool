# Affiliate Tracking Tool

A self-hosted click tracker that replaces Keitaro for our affiliate traffic: it routes clicks, records them, matches
conversions from the CRM and shows everything in an admin panel.

**Current release: v1.0 — Facebook.** Each campaign has a cost mode (affiliate payout, Facebook ad spend, or manual), spend is imported by ad set and spread over the clicks, leads and sales can be sent back through the Conversions API, and the database is backed up every night. A Facebook account is only needed for the spend import and the Conversions API. **The Facebook parts have not been tried against a real account yet.**

v0.5 — Team: admins, media buyers and affiliates have their own logins and the API gives each only their own data. Affiliates get a portal (overview, stats, conversions, links, their own postback). Also: audit log, Telegram alerts and page monitoring that can turn a broken flow off.

v0.4 — Ready for full traffic: clicks served from memory and queued in Redis, a worker that writes them in batches, a report builder and dashboard on hourly summaries (and, for long date ranges, a daily roll-up the worker keeps up to date, v1.2), many domains with on-demand SSL, daily conversion caps, exchange rates to INR (typed in by hand), 2-month raw click retention. Flows, filters, landings, bots and the simulator come from v0.3; geo needs the optional GeoLite2 files (`GEOIP_CITY_PATH`, `GEOIP_ASN_PATH`).

v0.2 — Affiliate-ready, on top of v0.1 (tracking link → page or redirect with a real `subid`, CRM
postback → lead/sale): sources (affiliates) with parameter mapping, the affiliate's click ID saved on every click,
statuses lead / sale / rejected / trash with allowed transitions and `tid` for repeat orders, CPL/CPA payout rules with
the `payable` flag, outgoing postbacks to the affiliate and per campaign with retries and a resend button, a daily
report and CSV import. The last release (v1.1, polish) is **not** built yet; see
[`docs/release-plan.md`](docs/release-plan.md), [`docs/spec.md`](docs/spec.md) and [`docs/STATUS.md`](docs/STATUS.md) for where we are.

## How it fits together

```
 visitor ──► Caddy ──► click app  (:3001, PM2 cluster)  ──► PostgreSQL
                          GET /:alias            click → page or 302
                          GET /p/:offerId/*      static files of local pages
                          GET|POST /:key/postback   postback from the CRM (→ queues outgoing postbacks)

 admin  ──► Caddy ──► api app    (:3002)  ──► PostgreSQL, Redis (sessions)
                          /api/*                 JSON API
                          /                      built React panel (apps/panel/dist)

 worker  (apps/worker)  ◄── BullMQ queue "postback-out" (Redis) ──► affiliate / Telegram / webhook URLs
                          1 attempt now, then retries after 1 min, 5 min, 30 min, 2 h, 6 h; every attempt logged

 CRM (separate MERN server) ──HTTP──► /<key>/postback?subid=…&status=lead|sale|rejected|trash[&tid=][&payout=][&currency=]
```

| Path | What it is |
| --- | --- |
| `apps/click` | Public click server (Express). Campaign lookup is cached in-process for 30 s. |
| `apps/api` | Private API + serves the panel (Express, sessions in Redis). Also the `admin:create` / `domain:add` scripts. |
| `apps/worker` | Sends outgoing postbacks from the Redis queue (BullMQ): retries, logging. |
| `apps/panel` | Admin panel: React + Vite + Tailwind + TanStack Query, mobile-first. |
| `packages/core` | Shared logic: placeholders, parameter mapping, subid, status rules, payout rules, page rendering. |
| `packages/queue` | BullMQ queue setup shared by click server, API and worker (job options, retry delays). |
| `packages/db` | `pg` pool, SQL queries, the conversion service (one transaction per postback) and the numbered SQL migrations (`node-pg-migrate`). |
| `packages/config` | `.env` loading and validation (zod). The apps refuse to start if a value is missing. |
| `deploy/` | Caddyfile, PM2 file, `setup-server.sh`, `deploy.sh`. |
| `tests/` | Supertest API tests (`tests/api`) and the end-to-end `smoke.mjs`. Unit tests live next to `packages/core`. |

## Stack

Node.js 22 LTS · Express 5 · PostgreSQL 16 · Redis 7 · React 19 + Vite + Tailwind 4 · Caddy 2 · PM2 · Vitest + Supertest.

## Run locally

Prerequisites: Node 22 (see `.nvmrc`), and PostgreSQL 16 + Redis 7 — easiest with Docker.

```powershell
docker compose up -d                 # Postgres (db "tracker" and "tracker_test") + Redis
copy .env.example .env               # then set SESSION_SECRET to 32+ random characters
npm install
npm run migrate
npm run admin:create -- you@example.com     # prompts for a password (min 10 characters)
npm run domain:add -- track.localhost       # a tracking domain; *.localhost resolves to 127.0.0.1
```

Start the processes (one terminal each; since v0.4 the worker is needed: it writes the clicks to the database):

```powershell
npm run dev:click      # http://track.localhost:3001/<alias>
npm run dev:api        # API on :3002
npm run dev:worker     # click writer, outgoing postbacks, scheduled jobs
npm run dev:panel      # panel on http://localhost:5173 (proxies /api to :3002)
```

Campaigns can be cloned, archived (the link stops, data stays; restore brings it back paused) and deleted while they have no clicks.

Then in the panel: **Offers → New offer**, **Campaigns → New campaign**, open the tracking link, and send a postback
with the key from **Settings**.

Affiliate flow: **Sources → New source** (mapping `click_id` → `external_id`, postback URL), **Payout rules → New rule**, pick the
source in the campaign. `npm run smoke:v02 -- --host track.localhost` runs the whole flow against a local stand-in for the
affiliate's server (click server and worker must be running).

Without Docker, install PostgreSQL and Redis yourself, create a role and the databases `tracker` and `tracker_test`,
and put the connection strings in `.env` (`DATABASE_URL`, optionally `TEST_DATABASE_URL`).

### Environment variables

| Variable | Default | Meaning |
| --- | --- | --- |
| `DATABASE_URL` | — (required) | PostgreSQL connection string |
| `REDIS_URL` | — (required) | Redis, used for login sessions |
| `SESSION_SECRET` | — (required, 32+ chars) | Signs the session cookie |
| `CLICK_PORT` / `API_PORT` | 3001 / 3002 | Listen ports (bound to 127.0.0.1; Caddy proxies to them) |
| `PAGES_DIR` | `./data/pages` | Where uploaded ZIP pages are unpacked (server: `/var/tracker/pages`) |
| `REPORT_TZ` | `Asia/Kolkata` | Time zone for the log date filters |
| `LOGIN_MAX_ATTEMPTS` / `LOGIN_WINDOW_MINUTES` | 10 / 15 | Login rate limit per IP |
| `APP_KEY` | — (32+ chars) | Encrypts the Telegram bot token and Facebook tokens; keep it safe, a restored backup needs the same key |
| `ALLOW_PRIVATE_URLS` | false | In production, postbacks and page checks to private addresses are refused unless true |
| `BACKUP_S3_ENDPOINT` / `_BUCKET` / `_REGION` / `_KEY_ID` / `_SECRET` | — | S3-compatible storage for the nightly backup |
| `BACKUP_DIR` | — | A local folder instead of S3 (for trying it out; not off the server) |
| `BACKUP_CHECK_DATABASE_URL` | — | Scratch database for the weekly restore check; the name must end in `_restore` and it is **wiped** each time |
| `PG_BIN_DIR` | — | Folder of `pg_dump` / `pg_restore`. If unset, the tools matching the database's major version are used when found (Homebrew, `/usr/lib/postgresql/N/bin`), else the PATH |
| `PUBLIC_SCHEME` / `PUBLIC_PORT` | https / — | Used to build the tracking links shown in the panel (locally: `http` and `3001`) |

## Team, alerts and page monitoring

- **Users** (admin): create a login, choose its role, and give the temporary password to the person privately. They must change it at first login. A media buyer sees only their own campaigns (set the owner in the campaign form) and sees revenue and profit only if you switch it on. An affiliate is linked to one source and gets the portal.
- **Alerts** (admin): set `APP_KEY` in `.env`, create a bot with @BotFather in Telegram, add it to your chat, then paste the token and chat ID in the panel and press **Test**.
- **Page monitors**: watch a flow's or offer's page. Two failures in a row alert, turn the flow off or switch to the alternative offer. Nothing is turned back on by itself.
- The **worker** must run for page checks and alerts; the API itself warns when the worker stops.

## Cost, Facebook and backups

**Cost mode** (campaign form): *payout* — the cost is the payable payout of its conversions; *Facebook* — imported ad spend, spread over the clicks of each ad set and day; *manual* — a fixed cost per click, or `cost=` in the link. Changing the mode affects new data only. **Profit = confirmed revenue − cost.**

**Facebook spend** (only if you run Facebook ads):

1. In Meta Business settings create a system user, give it the ad account and generate a token with `ads_read`.
2. Set `APP_KEY` in `.env`, then **Facebook → Connect ad account**, or, for many accounts, **Connect from a token**: paste one system user token, tick the ad accounts it lists, and add them together. A new account imports its last 7 days on the next run; after that spend is imported every 20 minutes.
3. **Sources → New Facebook source** and paste the shown string into each ad's *URL parameters*.
4. In the campaign choose cost mode *Facebook ad spend* and the account.

**Saved pixels** (Facebook → Saved pixels): enter each Conversions API pixel and token once; a campaign then picks it from a list, and replacing a token there changes every campaign that uses it. Reports have a **CPL** column (cost ÷ leads that came in, also those that became sales or were rejected, not trash).

Spend that matches no clicks is listed under **Facebook → Unattributed spend**. If an account bills in another currency, enter exchange rates in Settings.

**Conversions API**: in the campaign, fill pixel ID, token and a test event code, press **Send test event**, check Events Manager → Test events, then remove the test code. Only clicks that arrived with `fbclid` are sent, up to 7 days after the click. If the CRM adds `ph=` or `em=` to its postback they are hashed at once and never stored in plain text. Results are under **Facebook events**.

**Backups**: set `BACKUP_S3_*` (or `BACKUP_DIR`) and the worker backs up after 03:00 every day, keeping 14 daily and 8 weekly copies. Raw clicks are not included (summaries and conversions are). With `BACKUP_CHECK_DATABASE_URL` set, one backup a week is restored there and the row counts are compared (the database user must be allowed to create that database, or own it already). Redis is not backed up. To restore by hand: `pg_restore --clean --if-exists --no-owner -d <database> <file>`.

## Tests

```powershell
npm test             # everything
npm run test:unit    # packages/core (placeholders, page rendering, statuses, subid)
npm run test:api     # Supertest against the tracker_test database
```

The API tests drop and re-create the schema of `tracker_test` on every run (the name must end in `_test`) and use an
in-memory session store, so they need PostgreSQL but not Redis. They cover test cases **T-0101 to T-0113**, **T-0201 to T-0212**, **T-0301 to T-0312**, **T-0401 to T-0411** (the ones that need no server) **T-0501 to T-0511** and **T-1001 to T-1010** (T-1002 needs a real ad account; Facebook is a stand-in) of the
release plan. Test names carry the case ID.

`npm run smoke -- --host track.example.com --alias smoke --setup` makes a real click and real postbacks against a
running server and checks the database and logs (use it after every deploy). `npm run smoke:v03 -- --host track.localhost` checks bots, device flows, click limits and uniqueness through real Redis (click server running).

## Use it with the CRM

1. **Landing page** — upload a Vite build (`base: './'`) as a ZIP. In `index.html` put
   `<script>window.KT={subid:"{subid}"}</script>`; the tracker replaces `{subid}` with the click's 12-character id.
   Placeholders: `{subid}`, `{campaign_id}`, `{offer_id}` and any URL parameter by name (`{click_id}`);
   `{_name}` inserts the raw value, `{name}` URL-encodes it. An unknown placeholder becomes an empty string.
2. **Form** — the page posts `window.KT.subid` to the CRM together with the lead; the CRM stores it on the lead.
3. **Postback** — on every status change the CRM calls the URL shown in **Settings**:
   `https://<tracking domain>/<key>/postback?subid=<subid>&status=lead|sale&payout=700&currency=INR&tid=<optional>`.
   GET or POST; answers `OK`. A lead can become a sale; a sale never goes back to a lead. Every request, good or bad,
   is in **Postback log** with its reason.

> **Inline scripts:** the placeholder engine replaces any `{name}` in `index.html`. A minified *inline* script that
> contains something like `{x}` would be emptied. Vite builds keep their JavaScript in separate files, which are never
> touched; only inline `<script>` blocks matter.

> **Login limit:** the release plan says 10 tries per 15 minutes, test T-0113 expects a block after 6 wrong tries. The
> limit is configurable (`LOGIN_MAX_ATTEMPTS`, default 10); the test sets it to 6.

## When something goes wrong

[`docs/runbook.md`](docs/runbook.md) has one page per problem: click queue, worker, database, disk, SSL, missing postbacks, Facebook import, restore, leaked postback key.

## Deploy (Ubuntu 24.04 VPS)

1. Point two A records at the server: the tracking domain (e.g. `track.example.com`) and a **separate** admin domain
   (e.g. `panel.example.com`). Do this first: Let's Encrypt limits failed attempts.
2. As root: `TRACK_DOMAIN=… ADMIN_DOMAIN=… ACME_EMAIL=… REPO_URL=… bash deploy/setup-server.sh`
   (installs Node 22, PostgreSQL 16, Redis 7, Caddy, PM2; firewall 22/80/443 only; creates the `tracker` user, the
   database and `.env`).
3. Follow the printed "next" commands as the `tracker` user (build, migrate, create the admin, register both domains,
   start PM2, run the smoke test).
4. Later releases: tag in git (`git tag v0.1.0 && git push --tags`), then on the server
   `SMOKE_HOST=track.example.com bash deploy/deploy.sh v0.1.0` (backup → checkout → build → migrate → `pm2 reload` → smoke).

## Conventions

IDs are integers (subid: 12 chars, `[a-z0-9]`). Times are `timestamptz` in UTC, shown in Asia/Kolkata. Money is
`numeric(14,4)`. Every error carries a request ID (`X-Request-Id`). Secrets live in `.env` only and are validated at
start-up. `clicks` is partitioned by month from day one (current + next 3 months are created by the migration; the
partition job arrives in v0.4).

## Roadmap

v0.1 Walking skeleton → v0.2 Affiliate-ready → v0.3 Smart routing → v0.4 Ready for full traffic → v0.5 Team →
v1.0 Facebook → v1.1 Polish → v1.2 Roll-up → v1.3 Housekeeping → v1.4 Facebook at scale → v1.5 Keitaro-style panel, part 1 → v1.6 part 2: pop-up forms → v1.7 part 3: networks, groups, Trends (this). One release at a time; nothing from a later release is built early.
