// Scheduled work of release v0.4: partitions and retention, summary check, domain checks.
import { inspectDomain, localParts, setCapCounter } from '@tracker/core';
import { enqueueJobs } from '@tracker/queue';
import { audit, domains, facebook, monitors, offers, outbox, stats } from '@tracker/db';

export async function maintain(pool, { now = new Date(), log = console } = {}) {
  const changes = await stats.maintainPartitions(pool, { now });
  for (const c of changes) log.log(`[maintenance] ${c.action} ${c.partition}`);
  await audit.prune(pool); // the audit log is kept 12 months
  await monitors.prune(pool);
  await facebook.prune(pool); // Facebook send and import logs: 2 months
  return changes;
}

/** Compares yesterday's summaries with the raw data; a difference means a bug, so it is only reported. */
export async function checkSummaries(pool, { tz = 'Asia/Kolkata', now = new Date(), log = console } = {}) {
  const day = localParts(new Date(now.getTime() - 24 * 3_600_000), tz).date;
  const diff = await stats.differences(pool, { from: day, to: day });
  if (diff.length) log.error(`[summaries] ${day}: ${diff.length} summary rows differ from raw data; run: npm run stats:rebuild -- ${day}`);
  // v1.2: the daily roll-up must equal the hourly summaries; a difference means a bug, so it is only reported.
  const rolled = await stats.rollupDifferences(pool);
  if (rolled.length) log.error(`[summaries] daily roll-up differs from the hourly rows on ${rolled.length} day(s), first ${rolled[0].day}; run: npm run stats:rebuild -- ${rolled[0].day}`);
  return { day, differences: diff.length, rollup_differences: rolled.length };
}

export async function rebuildCapCounters(pool, kv, { now = new Date() } = {}) {
  for (const offer of await offers.capUsage(pool)) await setCapCounter(kv, offer, now);
}

export async function checkDomains(pool, opts = {}) {
  for (const domain of await domains.list(pool)) {
    await domains.setStatus(pool, domain.id, await inspectDomain(domain.host, opts));
  }
}

/** Queues the postbacks and events whose request could not (Redis was away). */
export async function sendOutbox(pool, queue, { seconds = 30, log = console } = {}) {
  const jobs = await outbox.waiting(pool, { seconds });
  const queued = await enqueueJobs(queue, jobs, log);
  await outbox.remove(pool, queued);
  return queued.length;
}
