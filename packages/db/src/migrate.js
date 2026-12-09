// Runs the numbered SQL migrations in packages/db/migrations.
//   node src/migrate.js up            apply all pending
//   node src/migrate.js down [count]  roll back (default 1)
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runner } from 'node-pg-migrate';
import { loadConfig } from '@tracker/config';

const here = path.dirname(fileURLToPath(import.meta.url));
export const MIGRATIONS_DIR = path.resolve(here, '../migrations');

/**
 * @param {object} opts
 * @param {string} opts.databaseUrl
 * @param {'up'|'down'} [opts.direction]
 * @param {number} [opts.count]
 * @param {boolean} [opts.quiet]
 */
export async function migrate({ databaseUrl, direction = 'up', count, quiet = false }) {
  return runner({
    databaseUrl,
    dir: MIGRATIONS_DIR,
    direction,
    count: count ?? (direction === 'up' ? Infinity : 1),
    migrationsTable: 'pgmigrations',
    checkOrder: true,
    singleTransaction: true,
    log: quiet ? () => {} : (msg) => console.log(msg),
  });
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const direction = process.argv[2] === 'down' ? 'down' : 'up';
  const count = process.argv[3] ? Number(process.argv[3]) : undefined;
  const cfg = loadConfig({ exitOnError: true, env: undefined });
  migrate({ databaseUrl: cfg.DATABASE_URL, direction, count })
    .then((ran) => {
      console.log(ran.length ? `Done: ${ran.map((m) => m.name).join(', ')}` : 'Nothing to migrate.');
      process.exit(0);
    })
    .catch((err) => {
      console.error(err);
      process.exit(1);
    });
}
