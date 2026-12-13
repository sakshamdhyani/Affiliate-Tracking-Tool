# Admin guide

For the owner or admin of the tracker. The admin sees everything and is the only role that can change domains, users,
settings, bot lists, alerts and statuses. Media buyers have their own short guide, [`media-buyer-guide.md`](media-buyer-guide.md);
server problems are in [`runbook.md`](runbook.md); deploying is in the README ("Deploy").

Written from the code and the spec. Several screens (Facebook, Telegram, backups, the affiliate portal) have never been
used against real accounts or on the live server: where this guide says "check", it means it.

## 1. The pieces

| Piece | What it does | If it stops |
| --- | --- | --- |
| **Click server** (`tracker-click`) | Answers every tracking link, redirects, records the click in Redis | Links stop working. **The most important one.** |
| **API + panel** (`tracker-api`) | The panel you log into, and the API | Panel is down; tracking still works |
| **Worker** (`tracker-worker`) | Writes clicks to the database, sends postbacks out, imports Facebook spend, runs backups, alerts, page checks, daily roll-up | Clicks queue up in Redis (safe for a while), nothing new appears in reports, postbacks are late |
| **Caddy** | HTTPS for all domains, certificates issued on demand | No SSL on any domain |
| **PostgreSQL / Redis** | The database / the click queue and sessions | Everything stops |

Dashboard → **Health** (admin only) shows the worker, queued clicks and postbacks, disk use, the last backup and recent
postback errors. Look at it every day.

## 2. First setup, in this order

1. **Log in** with the admin you created (`npm run admin:create`). Change your password and email under **Settings → Admin account**.
2. **Domains → New domain.** Add the tracking domain (and more later). At your DNS provider create an **A record** for it
   pointing at the server IP shown on that page. The certificate is created on the first visit; status is checked every
   10 minutes. **Index campaign** (optional): what opens when someone visits the bare domain.
   The panel's own domain is registered with `npm run domain:add -- <host> --admin` and is never used for tracking links.
3. **Settings → Postback URL for the CRM.** Copy it. This is the URL your CRM (or each network) calls when a lead or sale
   happens: `https://<tracking domain>/<key>/postback?subid=…&status=lead|sale|rejected|trash[&payout=][&currency=][&tid=]`.
   The key is a secret. If it leaks, rotate it (runbook: "Rotating a leaked postback key").
4. **Settings → Reporting and retention.** Raw clicks and postback logs older than the chosen months are deleted nightly
   (default 2 months). Conversions and summaries are kept for ever. Reports use India time (`REPORT_TZ`).
5. **Statuses.** Set which status changes are allowed (for example whether a `sale` may go back to `lead`). The defaults
   are fine to start.
6. **Alerts** (Telegram): needs `APP_KEY` in `.env`. Create a bot with @BotFather, add it to your chat or group, paste the
   token and the chat ID (a group ID starts with `-`), press **Test**. Alerts cover a stopped worker, queue growth, disk,
   failed backups, SSL errors and page monitors.
7. **Backups.** Set `BACKUP_S3_*` in `.env` (any S3-compatible storage), and `BACKUP_CHECK_DATABASE_URL` for the weekly
   restore check. Then reload the apps. Check Health the next morning for a last-backup time. Do one test restore from
   the runbook before you trust it.
8. **Bot lists** (optional): your own IP ranges and user-agent words. Known crawlers are always detected. To see bots,
   use a forced flow with the filter "Is a bot".

## 3. People

**Users → New user.** Choose a role:

| Role | Gets | Notes |
| --- | --- | --- |
| **Admin** | Everything | Keep few. |
| **Media buyer** | Own campaigns and their traffic | "Can see revenue" switch off by default. Optional Facebook ad account link. |
| **Affiliate** | Portal only: own traffic, own payouts, postback settings | Linked to exactly one **source**; sees nothing else. Never sees revenue. |

The panel shows a **temporary password** once. Give it to the person privately (not in a group chat). They must change it
at first login. **New password** on a user's row resets it and logs them out at once. Set a user inactive to cut access
without deleting history.

Every create, change and delete is in **Audit log**: who, from which IP, before and after. Check it when "someone changed
my campaign".

## 4. Offers, landings, sources, payouts

- **Offers:** the destination. Types: redirect URL (with `{subid}` and other placeholders) or an uploaded page (ZIP).
  Daily conversion caps and an **alternative offer** when the cap is reached are set here. Buyers can use any offer but
  edit only their own.
- **Landings:** pages shown before the offer (URL or ZIP). They are chosen in a campaign's flow.
- **Page monitors:** watch an offer or flow page. Two failed checks in a row alert you, turn the flow off, or switch to the
  alternative offer. Nothing is switched back on by itself.
- **Sources:** where traffic comes from (affiliate, network, Facebook). A source holds the **parameter mapping** (for
  example `click_id` → `external_id`, `sub1` → `sub_id_1`) and, for affiliates, the **postback URL** that is called on
  their conversions and which statuses it is sent for. Media buyers only view sources, so build the mapping for them.
- **Payout rules:** what you pay an affiliate. **CPA** pays on sale only; **CPL** pays per lead (also if it later becomes a
  sale or is rejected, not if trash). Filter by source, offer, country and a start date. For the same click, the more
  specific rule wins. Without a rule the payout is 0 — add rules **before** the affiliate sends traffic.

### Adding an affiliate, step by step

1. Sources → New source: name, type affiliate, mapping (their click ID → `external_id`), their postback URL with
   placeholders like `{external_id}` and `{status}` and `{payout}`, and the statuses to send.
2. Payout rules → New rule for that source.
3. Users → New user, role affiliate, link the source. Give them the temporary password.
4. Create (or let the buyer create) a campaign with that source. Give the affiliate the tracking link with their parameters.
5. Test: click, post back, and check the affiliate sees the conversion in their portal.

## 5. Facebook

**Many accounts at once:** Facebook → **Connect from a token**. Paste a **system user token** with `ads_read`, press
*Find ad accounts*, tick the ones to add (already connected ones are greyed out), optionally choose the media buyer for all of
them, and add. The token is stored encrypted (once per account); the first 7-day import runs within 20 minutes, or press
*Import now* on an account. An account the token cannot read is listed as skipped. One token covers all ad accounts assigned to its
system user in one Business Manager, so you need one token per Business Manager or agency.

**One account:** Facebook → **Connect an ad account**: ad account ID, a **system user token** with `ads_read` (stored
encrypted, never shown again), and optionally the media buyer who owns it. `APP_KEY` must be set first. Spend is imported by ad set and
day, then spread over that ad set's clicks. A campaign uses it by choosing cost mode *Facebook ad spend*, the account, and
mapping a URL parameter to `adset_id`. Spend is imported every 20 minutes. **Facebook events** is the log of Conversions API sends.

**Conversions API pixels:** Facebook → **Saved pixels**: enter each pixel (name, pixel ID, Conversions API token) once. In a
campaign's Conversions API block choose it from *Saved pixel*. Replacing a token there changes every campaign using the
pixel; a pixel in use cannot be deleted. Event names and the test code stay per campaign.

**CPL:** Reports have a CPL column: cost ÷ every lead that came in (leads, sales that were leads, and rejected; not trash).
CPA is cost ÷ (leads + sales). **None of this has been
tried against a real Facebook account yet**: test with one small campaign and compare with Ads Manager before relying on it.

## 6. Importing conversions

**Import CSV** loads conversions in bulk (for example a CRM export, or old data from Keitaro). Run a small file first and
read the result: how many applied and which rows failed and why. Duplicates are skipped.

## 7. Every day, every week

**Daily (2 minutes):** Dashboard Health: worker up, queue near zero, disk not filling, last backup recent, no postback
errors. Open **Incoming postbacks** and **Outgoing postbacks** if anyone says a sale is missing.

**Weekly:** the weekly restore check result (Health / alerts), disk use, the Audit log, the SSL status on **Domains**,
and the list of users (remove people who left).

**Monthly:** update the server (`apt upgrade`), check the exchange rates (Settings / currency rates, typed by hand), and
review the backup bucket size.

## 8. Releases and server work

Run these on the server as the `tracker` user (not root; git refuses root in that folder):

```bash
sudo -iu tracker bash -c 'cd /opt/tracker && SMOKE_HOST=<tracking domain> bash deploy/deploy.sh <tag>'
```

It backs up the database, checks out the tag, installs, builds, migrates, reloads PM2 and runs the smoke test. If the
smoke test fails, read the output and the logs (`pm2 logs`) before sending traffic.

- Logs: `pm2 logs`, `journalctl -u caddy`.
- Status: `pm2 status`.
- Backups taken by the deploy script: `/var/tracker/backups`.
- Problems by name: [`runbook.md`](runbook.md) (queue growing, worker down, Postgres slow, disk full, SSL error, missing
  postbacks, Facebook import, restoring a backup, leaked key).
- `.env` holds all secrets: keep it `chmod 600`, never commit it, never paste it into a chat.

## 9. Security checklist

- SSH by key only; the firewall opens 22, 80 and 443 only.
- A long unique admin password; one login per person.
- Give buyers revenue visibility only if needed; affiliates never see it.
- Rotate the postback key if it is ever shared by mistake.
- Keep `APP_KEY` safe: changing it means entering the Telegram and Facebook tokens again.
- Backups are off the server (S3) and a restore has been tested.

## 10. Before you move traffic from Keitaro

Per the plan: run both for about 14 days on a small share and compare clicks, conversions and revenue each day; write
down every difference. Import old data with Import CSV if you want history. Move buyers over last, once Facebook cost
import and the Conversions API match what Keitaro shows. Keep Keitaro until the numbers agree, and keep its export.
