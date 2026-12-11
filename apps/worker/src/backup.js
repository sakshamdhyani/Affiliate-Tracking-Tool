// Nightly backups and the weekly restore check (release plan v1.0).
//   - pg_dump of everything except the rows of `clicks` (their tables are included), compressed;
//   - 14 daily and 8 weekly copies in S3-compatible storage;
//   - once a week the newest copy is restored into a scratch database and the row counts compared.
import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createS3, localParts } from '@tracker/core';
import { createPool } from '@tracker/db';

export const KEEP_DAILY = 14;
export const KEEP_WEEKLY = 8;
export const BACKUP_HOUR = 3;

/** Storage from the configuration, or null when backups are not set up. */
export function createStorage(cfg) {
  if (cfg.BACKUP_S3_ENDPOINT && cfg.BACKUP_S3_BUCKET && cfg.BACKUP_S3_KEY_ID && cfg.BACKUP_S3_SECRET) {
    return createS3({
      endpoint: cfg.BACKUP_S3_ENDPOINT, bucket: cfg.BACKUP_S3_BUCKET, region: cfg.BACKUP_S3_REGION,
      accessKeyId: cfg.BACKUP_S3_KEY_ID, secretAccessKey: cfg.BACKUP_S3_SECRET,
    });
  }
  return cfg.BACKUP_DIR ? createFolderStorage(path.resolve(cfg.BACKUP_DIR)) : null;
}

export function createFolderStorage(root) {
  const file = (key) => path.join(root, ...key.split('/'));
  return {
    location: (key) => file(key),
    async put(key, body) {
      await fs.mkdir(path.dirname(file(key)), { recursive: true });
      await fs.writeFile(file(key), body);
    },
    get: (key) => fs.readFile(file(key)),
    remove: (key) => fs.rm(file(key), { force: true }),
    async list(prefix) {
      const names = await fs.readdir(path.join(root, ...prefix.split('/').filter(Boolean))).catch(() => []);
      return names.sort().map((n) => `${prefix}${n}`);
    },
  };
}

/** Connection settings for the PostgreSQL tools. The password goes in the environment, not the command line. */
function toolArgs(databaseUrl) {
  const url = new URL(databaseUrl);
  const args = ['-h', url.hostname || 'localhost', '-p', url.port || '5432'];
  if (url.username) args.push('-U', decodeURIComponent(url.username));
  const env = { ...process.env, ...(url.password && { PGPASSWORD: decodeURIComponent(url.password) }) };
  return { args, env, database: decodeURIComponent(url.pathname.slice(1)) };
}

/**
 * Folder of the client tools that match the server's major version. A dump from a newer pg_dump
 * does not restore into an older server (e.g. 17 → 16), so with PG_BIN_DIR unset we look for the
 * versioned install (Homebrew, Debian/Ubuntu) and otherwise fall back to the PATH.
 */
export async function findPgBin(major, explicit) {
  if (explicit) return explicit;
  const dirs = [`/opt/homebrew/opt/postgresql@${major}/bin`, `/usr/local/opt/postgresql@${major}/bin`, `/usr/lib/postgresql/${major}/bin`];
  for (const dir of dirs) if (await fs.access(path.join(dir, 'pg_dump')).then(() => true, () => false)) return dir;
  return undefined;
}

const serverMajor = (db) => db.query('SHOW server_version_num').then((r) => Math.floor(Number(r.rows[0].server_version_num) / 10000));

function run(tool, args, env, binDir) {
  return new Promise((resolve, reject) => {
    const child = spawn(binDir ? path.join(binDir, tool) : tool, args, { env, stdio: ['ignore', 'ignore', 'pipe'] });
    let errors = '';
    child.stderr.on('data', (d) => (errors = (errors + d).slice(-2000)));
    child.on('error', (err) => reject(new Error(`${tool} could not start (${err.code}); install the PostgreSQL client tools or set PG_BIN_DIR`)));
    child.on('close', (code) => (code === 0 ? resolve() : reject(new Error(`${tool} failed: ${errors.trim()}`))));
  });
}

/** Rows per table, leaving out clicks (not backed up). */
async function countRows(db) {
  const { rows: tables } = await db.query(
    `SELECT c.relname AS name FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public' AND c.relkind = 'r' AND NOT c.relispartition ORDER BY 1`,
  );
  const counts = {};
  for (const { name } of tables) counts[name] = (await db.query(`SELECT count(*)::float AS n FROM "${name}"`)).rows[0].n;
  return counts;
}

const weekday = (date) => new Date(`${date}T00:00:00Z`).getUTCDay();

async function prune(storage, prefix, keep) {
  const keys = await storage.list(prefix);
  for (const key of keys.slice(0, Math.max(0, keys.length - keep))) await storage.remove(key);
}

/** One backup: dump, upload, remove old copies. Records the outcome in `backups`. */
export async function runBackup({ pool, cfg, storage, now = new Date() }) {
  const { rows } = await pool.query('INSERT INTO backups (started_at) VALUES ($1) RETURNING id', [now]);
  const { id } = rows[0];
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'tracker-backup-'));
  try {
    const file = path.join(dir, 'tracker.dump');
    const { args, env, database } = toolArgs(cfg.DATABASE_URL);
    const binDir = await findPgBin(await serverMajor(pool), cfg.PG_BIN_DIR);
    // The dump and the counts see the same moment, so a restore must match exactly.
    const client = await pool.connect();
    let counts;
    try {
      await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
      const snapshot = (await client.query('SELECT pg_export_snapshot() AS s')).rows[0].s;
      counts = await countRows(client);
      await run('pg_dump', [...args, '-d', database, '-Fc', '-f', file, `--snapshot=${snapshot}`,
        '--exclude-table-data=public.clicks', '--exclude-table-data=public.clicks_*'], env, binDir);
    } finally {
      await client.query('COMMIT').catch(() => {});
      client.release();
    }
    const body = await fs.readFile(file);
    const { date } = localParts(now, cfg.REPORT_TZ);
    const key = `daily/tracker-${date}.dump`;
    await storage.put(key, body);
    if (weekday(date) === 0) await storage.put(`weekly/tracker-${date}.dump`, body);
    await prune(storage, 'daily/', KEEP_DAILY);
    await prune(storage, 'weekly/', KEEP_WEEKLY);
    await pool.query(
      'UPDATE backups SET finished_at = now(), size_bytes = $2, location = $3, row_counts = $4, ok = true WHERE id = $1',
      [id, body.length, key, JSON.stringify(counts)],
    );
    return { ok: true, id, key, size: body.length };
  } catch (err) {
    await pool.query('UPDATE backups SET finished_at = now(), error = $2 WHERE id = $1', [id, String(err.message).slice(0, 500)]);
    return { ok: false, id, error: err.message };
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
}

async function withDatabase(url, work) {
  const db = createPool(url, { max: 1 });
  try {
    return await work(db);
  } finally {
    await db.end();
  }
}

/** Creates the scratch database if it is missing and empties it. */
async function emptyScratch(databaseUrl) {
  const url = new URL(databaseUrl);
  const name = decodeURIComponent(url.pathname.slice(1));
  // This wipes a database: only one that is plainly meant for it.
  if (!/^[A-Za-z0-9_]+_restore$/.test(name)) throw new Error('the scratch database name must end in _restore');
  const admin = new URL(databaseUrl);
  admin.pathname = '/postgres';
  await withDatabase(admin.toString(), async (db) => {
    const { rowCount } = await db.query('SELECT 1 FROM pg_database WHERE datname = $1', [name]);
    if (!rowCount) await db.query(`CREATE DATABASE "${name}"`);
  });
  await withDatabase(databaseUrl, (db) => db.query('DROP SCHEMA IF EXISTS public CASCADE; CREATE SCHEMA public'));
}

/** Restores the newest good backup into the scratch database and compares the row counts. */
export async function checkRestore({ pool, cfg, storage, now = new Date() }) {
  const { rows } = await pool.query('SELECT id, location, row_counts FROM backups WHERE ok ORDER BY started_at DESC, id DESC LIMIT 1');
  const backup = rows[0];
  if (!backup) return { ok: false, error: 'there is no backup to check yet' };
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'tracker-restore-'));
  let error = null;
  try {
    const file = path.join(dir, 'tracker.dump');
    await fs.writeFile(file, await storage.get(backup.location));
    await emptyScratch(cfg.BACKUP_CHECK_DATABASE_URL);
    const { args, env, database } = toolArgs(cfg.BACKUP_CHECK_DATABASE_URL);
    const binDir = await findPgBin(await withDatabase(cfg.BACKUP_CHECK_DATABASE_URL, serverMajor), cfg.PG_BIN_DIR);
    await run('pg_restore', [...args, '-d', database, '--no-owner', '--no-privileges', '--exit-on-error', file], env, binDir);
    const counts = await withDatabase(cfg.BACKUP_CHECK_DATABASE_URL, countRows);
    const wrong = Object.entries(backup.row_counts).filter(([table, n]) => counts[table] !== n);
    if (wrong.length) error = `row counts differ: ${wrong.map(([t, n]) => `${t} ${counts[t] ?? 'missing'} of ${n}`).join(', ')}`;
  } catch (err) {
    error = String(err.message).slice(0, 500);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
  await pool.query('UPDATE backups SET restore_checked_at = $2, restore_error = $3 WHERE id = $1', [backup.id, now, error]);
  return { ok: !error, error };
}

/**
 * Called every few minutes: backs up once a day from 03:00, checks a restore once a week, and
 * alerts when a backup is missing or a restore fails. Does nothing without storage.
 */
export async function backupTick({ pool, cfg, storage, alert, now = new Date() }) {
  if (!storage) return null;
  const { date, time } = localParts(now, cfg.REPORT_TZ);
  const done = await pool.query(
    'SELECT 1 FROM backups WHERE (started_at AT TIME ZONE $1)::date = $2::date AND (ok OR started_at > $3::timestamptz - interval \'1 hour\') LIMIT 1',
    [cfg.REPORT_TZ, date, now],
  );
  if (Number(time.slice(0, 2)) >= BACKUP_HOUR && !done.rowCount) {
    const result = await runBackup({ pool, cfg, storage, now });
    if (!result.ok) await alert('backup', 'failed', `Backup failed: ${result.error}`);
    const checked = await pool.query("SELECT 1 FROM backups WHERE restore_checked_at > $1::timestamptz - interval '7 days' AND restore_error IS NULL LIMIT 1", [now]);
    if (result.ok && cfg.BACKUP_CHECK_DATABASE_URL && !checked.rowCount) {
      const restore = await checkRestore({ pool, cfg, storage, now });
      if (!restore.ok) await alert('backup', 'restore', `Restore check failed: ${restore.error}`);
    }
  }
  const latest = (await pool.query('SELECT max(started_at) FILTER (WHERE ok) AS good, min(started_at) AS first FROM backups')).rows[0];
  const since = latest.good ?? latest.first;
  if (since && now - new Date(since) > 26 * 3600_000) await alert('backup', 'missing', 'No successful backup in the last 26 hours.');
  return true;
}
