# Runbook

One page per problem. Written for the server set up by `deploy/setup-server.sh` (app in `/opt/tracker`, user `tracker`,
PM2 processes `tracker-click`, `tracker-api`, `tracker-worker`). **That server setup has not been tried yet**; check each
command the first time you use it.

Start every session like this:

```bash
sudo -iu tracker
cd /opt/tracker
set -a; source .env; set +a      # gives $DATABASE_URL
pm2 status
```

The panel's **Dashboard → Health** (admin) shows the worker, queued clicks and postbacks, disk use, the last backup and
recent postback errors. Telegram alerts (**Alerts**) point to the pages below.

- [Click queue growing](#click-queue-growing)
- [Worker down](#worker-down)
- [Postgres slow](#postgres-slow)
- [Disk full](#disk-full)
- [Domain SSL error](#domain-ssl-error)
- [Affiliate says postbacks are missing](#affiliate-says-postbacks-are-missing)
- [Facebook import failing](#facebook-import-failing)
- [Restoring from backup](#restoring-from-backup)
- [Rotating a leaked postback key](#rotating-a-leaked-postback-key)

## Click queue growing

**Signs:** "Clicks waiting" keeps rising; alert "clicks waiting". Visitors are not affected: clicks are still answered
and wait in Redis.

1. Is the worker running? `pm2 status`. If not, see [Worker down](#worker-down).
2. `redis-cli llen q:clicks` a few times, a minute apart. Falling means it is catching up: wait.
3. Rising: `pm2 logs tracker-worker --lines 100` and look for `[writer]` errors.
4. A database error there means the database is the problem: see [Postgres slow](#postgres-slow) and [Disk full](#disk-full).
5. `pm2 restart tracker-worker`. Nothing in the queue is lost by a restart.

**Never** run `redis-cli flushall` or delete `q:clicks`: those are real clicks.

## Worker down

**Signs:** Health says the worker is not running; alert "worker silent". Clicks queue up, affiliate postbacks wait,
spend import, page checks and backups stop.

1. `pm2 status`, then `pm2 logs tracker-worker --lines 100` for the reason.
2. `pm2 restart tracker-worker` (if it is missing: `pm2 start deploy/ecosystem.config.cjs --only tracker-worker`).
3. Restarting again and again: usually a wrong value in `.env` (the log names it), or Redis / Postgres not running:
   `systemctl status redis-server postgresql`.
4. Check "Clicks waiting" and "Postbacks waiting" fall back to about 0.

Run exactly **one** worker.

## Postgres slow

**Signs:** the panel or reports hang; the click queue grows. Clicks are still served.

1. What is running now:
   ```bash
   psql "$DATABASE_URL" -c "SELECT pid, now() - query_start AS running, state, left(query, 120) AS query FROM pg_stat_activity WHERE datname = current_database() AND state <> 'idle' ORDER BY running DESC"
   ```
2. A report or export running for minutes can be stopped: `psql "$DATABASE_URL" -c "SELECT pg_cancel_backend(<pid>)"`.
3. Check free memory (`free -h`) and disk (`df -h`).
4. Slow all the time: switch on query statistics once (as root: add `shared_preload_libraries = 'pg_stat_statements'` to
   `postgresql.conf`, `systemctl restart postgresql`, then `sudo -u postgres psql -d tracker -c "CREATE EXTENSION pg_stat_statements"`).
   After a few days of use, list the 10 slowest:
   ```bash
   sudo -u postgres psql -d tracker -c "SELECT calls, round(mean_exec_time) AS avg_ms, left(query, 150) FROM pg_stat_statements ORDER BY total_exec_time DESC LIMIT 10"
   ```

## Disk full

**Signs:** alert "disk more than 80% full".

1. `df -h`, then `sudo du -xsh /var/lib/postgresql /var/lib/redis /var/tracker/* /var/log /home/tracker/.pm2/logs`.
2. Safe to clear: PM2 logs (`pm2 flush`), old system logs (`sudo journalctl --vacuum-time=7d`), old copies in
   `/var/tracker/backups` **if** newer ones exist in storage.
3. Database large: **Settings → retention** (how many months of raw clicks are kept). Summaries and conversions stay.
4. **Never** delete files inside `/var/lib/postgresql` or `/var/lib/redis` by hand.
5. If it keeps filling, get a bigger disk.

## Domain SSL error

**Signs:** Domains shows an error; visitors see a certificate warning.

1. **Panel → Domains**: is the domain listed? Caddy only gets certificates for listed domains.
2. The DNS A record must point to this server: `dig +short <domain>`.
3. Does the app allow it? `curl -s -o /dev/null -w '%{http_code}\n' "http://127.0.0.1:3002/internal/domain-allowed?domain=<domain>"` → `200`.
4. `journalctl -u caddy -n 100` shows why Let's Encrypt refused. After too many failed tries it blocks for about an hour:
   fix DNS first, then wait.
5. `sudo systemctl reload caddy`, then open `https://<domain>/` once.

If the domain is blocked or cannot be fixed, move the campaigns to another domain and give affiliates the new links.

## Affiliate says postbacks are missing

Ask for one **click ID** of theirs.

1. Find the conversion (the panel has no search by click ID yet):
   ```bash
   psql "$DATABASE_URL" -c "SELECT id, subid, status, created_at FROM conversions WHERE external_id = '<click ID>'"
   ```
   Open it as `/conversions/<id>` in the panel. Nothing found → the CRM's postback did not arrive or was refused: look in
   **Incoming postbacks** for errors. Postbacks sent while the database was down are not saved; the CRM must send them again.
2. On that page, its history shows each status, and the outgoing sends show what we called and what they answered.
3. Nothing was sent:
   - the source is not **Active**, has no postback URL, or the status is not ticked under **Sources**;
   - the click has no source (campaign without one when the click happened).
4. Sent but failed: read their answer, fix the URL, press **Resend** (**Outgoing postbacks**).
5. Still queued:
   ```bash
   psql "$DATABASE_URL" -c "SELECT job_id, created_at FROM postback_outbox ORDER BY created_at"
   ```
   Rows older than a minute mean the worker cannot reach Redis, or is not running: [Worker down](#worker-down).
6. A payout of 0 is not a missing postback: it means the payout rule does not pay for that status.

## Facebook import failing

**Signs:** alert from Facebook; **Facebook** screen shows "Last error".

1. Press **Test** on the account.
2. "Error validating access token" or a permission error: create a new system-user token in Meta Business settings
   (with `ads_read`, and the ad account assigned to the system user), then **Edit** the account and paste it.
3. A message about an old API version: **Facebook** screen → change the API version.
4. Press **Import now**. Imports only reach back 7 days from the panel; older days stay as last imported.
5. Spend arrives but shows as **Unattributed**: the ad's URL parameters are missing `adset_id={{adset.id}}`.

## Restoring from backup

A backup holds everything **except the raw clicks**: summaries, conversions, settings and logs come back; the click log
starts empty. Redis is not backed up. Uploaded ZIP pages (`PAGES_DIR`) are not in it either: upload them again if lost.

You need the **same `APP_KEY`** as before, or the stored Telegram and Facebook tokens cannot be read.

1. Get the file: from your storage (`daily/tracker-YYYY-MM-DD.dump`), or `BACKUP_DIR`.
2. Stop the app: `pm2 stop all`.
3. Restore into a **new, empty** database, so nothing is overwritten:
   ```bash
   sudo -u postgres createdb -O tracker tracker_restored
   pg_restore --clean --if-exists --no-owner --no-privileges --exit-on-error -d "${DATABASE_URL%/*}/tracker_restored" tracker.dump
   ```
4. Look before switching:
   ```bash
   psql "${DATABASE_URL%/*}/tracker_restored" -c "SELECT (SELECT count(*) FROM campaigns) AS campaigns, (SELECT count(*) FROM conversions) AS conversions, (SELECT max(created_at) FROM conversions) AS latest"
   ```
5. In `.env`, point `DATABASE_URL` at `tracker_restored`, then `npm run migrate` and `pm2 restart all --update-env`.
6. Run the smoke test: `npm run smoke -- --host <tracking domain> --alias smoke --setup`.

**Do not run `stats:rebuild` for days up to the restore:** their raw clicks are gone, and a rebuild would set their
click counts to zero. For the same reason ignore a "summary rows differ" log line about those days.

## Rotating a leaked postback key

Anyone with the key can create or change conversions, so act at once.

1. Have the CRM's setting open first: from step 2 until step 3, its postbacks are refused and **not saved**.
2. **Settings → Regenerate key**. The old key stops working immediately.
3. Paste the new postback URL (shown in Settings) into the CRM.
4. Send one test status from the CRM and check **Incoming postbacks** shows it as OK.
5. **Incoming postbacks**: ask the CRM to resend anything that failed with "incorrect postback key" after the change.
6. Check **Conversions** since the leak for entries the CRM did not send, and set them to `rejected` or `trash`.
