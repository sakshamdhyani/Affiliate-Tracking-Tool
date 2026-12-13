#!/usr/bin/env bash
# One-time server setup for Ubuntu 24.04 LTS (run as root on a fresh VPS).
#
#   sudo TRACK_DOMAIN=track.example.com ADMIN_DOMAIN=panel.example.com \
#        ACME_EMAIL=you@example.com REPO_URL=https://github.com/<you>/Affiliate-Tracking-Tool.git \
#        bash deploy/setup-server.sh
#
# Installs Node 22, PostgreSQL 16, Redis 7, Caddy 2 and PM2; opens only ports 22, 80 and 443;
# creates the non-root "tracker" user, the database, /var/tracker/pages and a ready .env.
# Safe to run again: every step checks before it changes anything.
set -euo pipefail

: "${TRACK_DOMAIN:?Set TRACK_DOMAIN (e.g. track.example.com)}"
: "${ADMIN_DOMAIN:?Set ADMIN_DOMAIN (e.g. panel.example.com)}"
: "${ACME_EMAIL:?Set ACME_EMAIL (Let us Encrypt contact email)}"
: "${REPO_URL:?Set REPO_URL (git clone URL of this repository)}"
APP_DIR="${APP_DIR:-/opt/tracker}"
PAGES_DIR="/var/tracker/pages"
BACKUP_DIR="/var/tracker/backups"

if [[ $EUID -ne 0 ]]; then echo "Run as root (sudo)."; exit 1; fi
export DEBIAN_FRONTEND=noninteractive

echo "==> Packages"
apt-get update -y
apt-get install -y curl ca-certificates gnupg git ufw build-essential debian-keyring debian-archive-keyring apt-transport-https \
  postgresql postgresql-client redis-server

echo "==> Node.js 22"
if ! command -v node >/dev/null || [[ "$(node -v)" != v22.* ]]; then
  curl -fsSL https://deb.nodesource.com/setup_22.x | bash -
  apt-get install -y nodejs
fi
command -v pm2 >/dev/null || npm install -g pm2

echo "==> Caddy 2"
if ! command -v caddy >/dev/null; then
  curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/gpg.key' | gpg --dearmor -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
  curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt' > /etc/apt/sources.list.d/caddy-stable.list
  apt-get update -y
  apt-get install -y caddy
fi

echo "==> Firewall (22, 80, 443 only)"
ufw allow 22/tcp
ufw allow 80/tcp
ufw allow 443/tcp
ufw --force enable

echo "==> User and folders"
id tracker >/dev/null 2>&1 || useradd --system --create-home --shell /bin/bash tracker
mkdir -p "$PAGES_DIR" "$BACKUP_DIR" /var/log/caddy
chown -R tracker:tracker /var/tracker

echo "==> Redis: local only, with persistence"
sed -i 's/^# *bind .*/bind 127.0.0.1 -::1/' /etc/redis/redis.conf || true
# Queued clicks must survive a restart.
sed -i 's/^appendonly .*/appendonly yes/; s/^# *appendfsync everysec/appendfsync everysec/' /etc/redis/redis.conf
systemctl enable --now redis-server

echo "==> PostgreSQL database"
systemctl enable --now postgresql
if ! sudo -u postgres psql -tAc "SELECT 1 FROM pg_roles WHERE rolname='tracker'" | grep -q 1; then
  DB_PASS="$(openssl rand -hex 16)"
  sudo -u postgres psql -c "CREATE ROLE tracker LOGIN PASSWORD '${DB_PASS}'"
  sudo -u postgres createdb -O tracker tracker
  echo "$DB_PASS" > /root/.tracker-db-pass && chmod 600 /root/.tracker-db-pass
fi

echo "==> Code"
if [[ ! -d "$APP_DIR/.git" ]]; then
  git clone "$REPO_URL" "$APP_DIR"
fi
chown -R tracker:tracker "$APP_DIR"

echo "==> .env"
if [[ ! -f "$APP_DIR/.env" ]]; then
  DB_PASS="$(cat /root/.tracker-db-pass)"
  cat > "$APP_DIR/.env" <<EOF
NODE_ENV=production
DATABASE_URL=postgres://tracker:${DB_PASS}@127.0.0.1:5432/tracker
REDIS_URL=redis://127.0.0.1:6379/0
SESSION_SECRET=$(openssl rand -hex 32)
APP_KEY=$(openssl rand -hex 32)
CLICK_PORT=3001
API_PORT=3002
PAGES_DIR=${PAGES_DIR}
REPORT_TZ=Asia/Kolkata
LOGIN_MAX_ATTEMPTS=10
LOGIN_WINDOW_MINUTES=15
PUBLIC_SCHEME=https
PUBLIC_PORT=
EOF
  chown tracker:tracker "$APP_DIR/.env"
  chmod 600 "$APP_DIR/.env"
fi

echo "==> Caddy config"
cat > /etc/caddy/env <<EOF
TRACK_DOMAIN=${TRACK_DOMAIN}
ADMIN_DOMAIN=${ADMIN_DOMAIN}
ACME_EMAIL=${ACME_EMAIL}
EOF
mkdir -p /etc/systemd/system/caddy.service.d
cat > /etc/systemd/system/caddy.service.d/env.conf <<EOF
[Service]
EnvironmentFile=/etc/caddy/env
EOF
cp "$APP_DIR/deploy/Caddyfile" /etc/caddy/Caddyfile
mkdir -p /var/log/caddy && chown caddy:caddy /var/log/caddy
systemctl daemon-reload
systemctl enable caddy
systemctl restart caddy

echo "==> PM2 starts on boot (as tracker)"
env PATH="$PATH:/usr/bin" pm2 startup systemd -u tracker --hp /home/tracker >/dev/null

cat <<EOF

Server is ready. Next, as the tracker user:
  sudo -iu tracker
  cd ${APP_DIR}
  npm ci && npm run build
  npm run migrate
  npm run admin:create -- you@example.com
  npm run domain:add -- ${TRACK_DOMAIN}
  npm run domain:add -- ${ADMIN_DOMAIN} --admin
  pm2 start deploy/ecosystem.config.cjs && pm2 save
  npm run smoke -- --host ${TRACK_DOMAIN} --alias smoke --setup

DNS: A records for ${TRACK_DOMAIN} and ${ADMIN_DOMAIN} must point at this server's IP
before Caddy can get certificates (check: journalctl -u caddy -n 50).
EOF
