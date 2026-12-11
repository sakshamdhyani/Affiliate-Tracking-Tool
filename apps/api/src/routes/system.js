// Dashboard, health and exchange rates (release plan v0.4).
import fs from 'node:fs/promises';
import express from 'express';
import { z } from 'zod';
import { QUEUE_ALERT_LENGTH } from '@tracker/queue';
import { currency as currencyRates, dashboard, facebook, rerateCosts } from '@tracker/db';
import { adminOnly } from '../auth.js';
import { notFound, parse } from '../lib/http.js';
import { currency, date } from '../lib/schemas.js';

const rateSchema = z.object({
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD'),
  currency: currency.refine((c) => c !== 'INR', 'INR is the base currency'),
  rate_to_inr: z.number().positive().max(1e9),
});

/** Queue lengths, worker heartbeat, disk use and the latest postback errors. */
async function health({ pool, kv, clickQueue, outQueue, diskPath }) {
  // A part that cannot be read (Redis down) shows as unknown instead of failing the page.
  const safely = async (fn) => {
    try {
      return await fn();
    } catch {
      return null;
    }
  };
  const heartbeat = kv ? await safely(() => kv.get('worker:heartbeat')) : null;
  const disk = await safely(async () => {
    const s = await fs.statfs(diskPath);
    return Math.round((1 - s.bavail / s.blocks) * 100);
  });
  const queued = clickQueue ? await safely(() => clickQueue.clicks.length()) : null;
  const errors = await pool.query(
    `SELECT received_at, error FROM postback_in_log
      WHERE outcome = 'error' AND received_at > now() - interval '24 hours' ORDER BY received_at DESC LIMIT 5`,
  );
  const failedOut = await pool.query(
    `SELECT count(*)::int AS n FROM postback_out_log WHERE NOT ok AND NOT will_retry AND sent_at > now() - interval '24 hours'`,
  );
  const workerAlive = Boolean(heartbeat) && Date.now() - Date.parse(heartbeat) < 60_000;
  const warnings = [];
  if (!workerAlive) warnings.push('The worker is not running: queued clicks are not being stored');
  if (queued > QUEUE_ALERT_LENGTH) warnings.push(`${queued} clicks are waiting to be written`);
  if (disk > 80) warnings.push(`Disk is ${disk}% full`);
  const [backup] = await facebook.listBackups(pool, 1);
  if (backup?.finished_at && !backup.ok) warnings.push(`The last backup failed: ${backup.error}`);
  if (backup?.restore_error) warnings.push(`The restore check failed: ${backup.restore_error}`);
  return {
    click_queue: queued,
    landing_queue: clickQueue ? await safely(() => clickQueue.lp.length()) : null,
    postback_queue: outQueue?.getJobCountByTypes ? await safely(() => outQueue.getJobCountByTypes('waiting', 'delayed')) : null,
    worker_heartbeat: heartbeat,
    worker_alive: workerAlive,
    disk_used_percent: disk,
    postback_errors: errors.rows,
    outgoing_failed_24h: failedOut.rows[0].n,
    last_backup: backup ? { at: backup.started_at, ok: backup.ok, restore_checked_at: backup.restore_checked_at } : null,
    warnings,
  };
}

export function systemRouter(deps) {
  const router = express.Router();
  const { pool } = deps;

  router.get('/health', adminOnly, async (req, res) => res.json(await health(deps)));

  router.get('/dashboard', async (req, res) => {
    // Server health is the admin's business.
    res.json({ ...(await dashboard.get(pool, req.scope)), health: req.scope.role === 'admin' ? await health(deps) : null });
  });

  router.get('/currency-rates', adminOnly, async (req, res) => {
    const q = parse(z.object({ date }), req.query);
    res.json({ items: await currencyRates.list(pool, q), missing: await currencyRates.missing(pool) });
  });

  router.put('/currency-rates', adminOnly, async (req, res) => {
    const r = parse(rateSchema, req.body ?? {});
    const updated = await currencyRates.set(pool, { date: r.date, currency: r.currency, rate: r.rate_to_inr });
    await rerateCosts(pool); // Facebook spend in that currency too
    res.json({ conversions_updated: updated, items: await currencyRates.list(pool), missing: await currencyRates.missing(pool) });
  });

  router.delete('/currency-rates/:date/:currency', adminOnly, async (req, res) => {
    const r = parse(rateSchema.omit({ rate_to_inr: true }), req.params);
    if (!(await currencyRates.remove(pool, r))) throw notFound('Rate not found');
    await rerateCosts(pool);
    res.status(204).end();
  });

  return router;
}
