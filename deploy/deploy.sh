#!/usr/bin/env bash
# Deploy a tagged release (run as the "tracker" user in the app folder):
#
#   bash deploy/deploy.sh v0.1.0
#
# Steps (release plan, "Deploy steps"): back up the database (without clicks) →
# fetch + check out the tag → install dependencies → build the panel → run migrations →
# pm2 reload (zero downtime for the click server) → smoke test.
# SMOKE_HOST must be set to the tracking domain to run the smoke test.
set -euo pipefail

TAG="${1:?Usage: deploy.sh <git tag, e.g. v0.1.0>}"
APP_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
BACKUP_DIR="${BACKUP_DIR:-/var/tracker/backups}"
cd "$APP_DIR"

if [[ ! -f .env ]]; then echo ".env missing in $APP_DIR"; exit 1; fi
set -a; source .env; set +a

echo "==> 1/6 Backup (all tables except clicks data)"
mkdir -p "$BACKUP_DIR"
STAMP="$(date +%Y%m%d-%H%M%S)"
pg_dump --exclude-table-data='clicks*' --format=custom --file "$BACKUP_DIR/tracker-before-${TAG}-${STAMP}.dump" "$DATABASE_URL"
ls -1t "$BACKUP_DIR"/tracker-before-*.dump | tail -n +15 | xargs -r rm -f   # keep the last 14

echo "==> 2/6 Fetch and check out ${TAG}"
git fetch --tags --force origin
git checkout --detach "refs/tags/${TAG}"

echo "==> 3/6 Install dependencies and build the panel"
# .env sets NODE_ENV=production, which would make npm skip the dev dependencies (Vite) the panel build needs.
npm ci --include=dev
npm run build

echo "==> 4/6 Migrations"
npm run migrate

echo "==> 5/6 Reload"
if pm2 describe tracker-click >/dev/null 2>&1; then
  pm2 reload deploy/ecosystem.config.cjs --update-env
else
  pm2 start deploy/ecosystem.config.cjs
fi
pm2 save

echo "==> 6/6 Smoke test"
if [[ -n "${SMOKE_HOST:-}" ]]; then
  sleep 3
  npm run smoke -- --host "$SMOKE_HOST" --alias "${SMOKE_ALIAS:-smoke}" --setup
else
  echo "SMOKE_HOST not set: skipped. Run: npm run smoke -- --host <tracking domain> --alias smoke --setup"
fi

echo "Deployed ${TAG}."
