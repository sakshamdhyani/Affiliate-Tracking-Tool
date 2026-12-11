// Recomputes hourly summaries from raw clicks and conversions:
//   npm run stats:rebuild -- 2026-12-01 2026-12-07     (days in the reporting time zone)
import { loadConfig } from '@tracker/config';
import { createPool } from './pool.js';
import * as stats from './queries/stats.js';

const [from, to = from] = process.argv.slice(2);
const isDay = (d) => /^\d{4}-\d{2}-\d{2}$/.test(d ?? '');
if (!isDay(from) || !isDay(to)) {
  console.error('Usage: npm run stats:rebuild -- <from YYYY-MM-DD> [to YYYY-MM-DD]');
  process.exit(1);
}

const pool = createPool(loadConfig().DATABASE_URL, { max: 1 });
try {
  const rows = await stats.rebuild(pool, { from, to });
  console.log(`Rebuilt ${from} to ${to}: ${rows} summary rows.`);
} catch (err) {
  console.error(err.message);
  process.exitCode = 1;
} finally {
  await pool.end();
}
