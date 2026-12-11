// Registers a tracking domain (or the admin domain) in the database.
//   npm run domain:add -- track.example.com
//   npm run domain:add -- panel.example.com --admin
// Tracking domains can also be added in the panel (Domains). The admin domain goes in the Caddyfile.
import { loadConfig } from '@tracker/config';
import { createPool, domains } from '@tracker/db';
import { createFastRedis, createRedisBus } from '@tracker/queue';

const args = process.argv.slice(2);
const isAdmin = args.includes('--admin');
const host = args.find((a) => !a.startsWith('--'))?.trim().toLowerCase();
if (!host || !/^[a-z0-9]([a-z0-9.-]*[a-z0-9])?(:\d+)?$/.test(host)) {
  console.error('Usage: npm run domain:add -- <host> [--admin]');
  process.exit(1);
}

const cfg = loadConfig();
const pool = createPool(cfg.DATABASE_URL, { max: 1 });
try {
  const d = await domains.upsert(pool, { host, isAdmin });
  console.log(`${d.is_admin ? 'Admin' : 'Tracking'} domain saved: ${d.host} (id ${d.id}).`);
} finally {
  await pool.end();
}

// Running click servers pick the domain up at once (without Redis: within 5 minutes).
const redis = createFastRedis(cfg.REDIS_URL);
redis.on('error', () => {});
redis.once('ready', () => {
  createRedisBus({ publisher: redis }).publish({ entity: 'all' });
  redis.quit();
});
setTimeout(() => redis.disconnect(), 2000).unref();
