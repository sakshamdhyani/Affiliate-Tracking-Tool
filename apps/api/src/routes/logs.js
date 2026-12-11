// Log and report endpoints: clicks, conversions (+ detail, CSV import), incoming and
// outgoing postbacks (+ resend), daily report.
import express from 'express';
import { z } from 'zod';
import { STATUSES, countCapConversion, parseConversionCsv } from '@tracker/core';
import { applyConversion, ConversionError, clicks, conversions, outbox, postbackLog, postbackOut, reports } from '@tracker/db';
import { enqueueJobs, jobOptions } from '@tracker/queue';
import { adminOnly } from '../auth.js';
import { HttpError, notFound, parse, parseId } from '../lib/http.js';
import { date, optionalId, page } from '../lib/schemas.js';

const emptyToUndefined = (schema) => schema.optional().or(z.literal('').transform(() => undefined));

const bool = z.preprocess((v) => (v === '' || v === undefined ? undefined : v === 'true' || v === '1'), z.boolean().optional());
const clicksQuery = z.object({
  campaign_id: optionalId, from: date, to: date, page,
  country: emptyToUndefined(z.string().trim().toUpperCase().max(2)),
  device_type: emptyToUndefined(z.string().max(30)),
  is_bot: bool, flow_id: optionalId, landing_id: optionalId, is_unique: bool,
});
const conversionsQuery = z.object({
  campaign_id: optionalId,
  source_id: optionalId,
  status: emptyToUndefined(z.enum(STATUSES)),
  from: date,
  to: date,
  page,
});
const postbackQuery = z.object({ outcome: emptyToUndefined(z.string().max(40)), page });
const outQuery = z.object({
  state: emptyToUndefined(z.enum(['sent', 'pending', 'failed'])),
  target: emptyToUndefined(z.enum(['source', 'campaign', 'test'])),
  conversion_id: optionalId,
  page,
});
const reportQuery = z.object({ group: z.enum(['campaign', 'source']).default('campaign'), from: date, to: date });

const MAX_IMPORT_LINES = 5000;

/**
 * A filled postback URL can hold revenue or an affiliate's secrets. A buyer sees it in full only
 * for their own campaign's postbacks, and only with the revenue switch; otherwise just the host.
 */
function redactOut(scope, row) {
  if (scope.role === 'admin' || (scope.canSeeRevenue && row.target_type === 'campaign')) return row;
  let url = '';
  try {
    url = `${new URL(row.url).origin}/…`;
  } catch {
    /* not a URL */
  }
  return { ...row, url, response: null };
}

/** In the CRM's postback `payout=` is our revenue. */
function redactIn(scope, row) {
  if (scope.canSeeRevenue) return row;
  const strip = (data) => (data && typeof data === 'object' ? Object.fromEntries(Object.entries(data).filter(([k]) => !/^(payout|revenue|profit|sum|amount)$/i.test(k))) : data);
  return { ...row, query: strip(row.query), body: strip(row.body), error: row.error };
}

export function clicksRouter({ pool, cfg }) {
  const router = express.Router();
  router.get('/', async (req, res) => {
    const q = parse(clicksQuery, req.query);
    res.json(
      await clicks.list(pool, req.scope, {
        campaignId: q.campaign_id, from: q.from, to: q.to, tz: cfg.REPORT_TZ, page: q.page,
        country: q.country, deviceType: q.device_type, isBot: q.is_bot, flowId: q.flow_id, landingId: q.landing_id, isUnique: q.is_unique,
      }),
    );
  });
  return router;
}

/** One CSV line → the same input a live postback produces. */
function csvInput(values) {
  const revenueRaw = values.revenue ?? values.payout ?? '';
  let revenue = null;
  if (revenueRaw !== '') {
    revenue = Number(revenueRaw.replace(',', '.'));
    if (!Number.isFinite(revenue) || revenue < 0) throw new ConversionError(400, 'revenue is not a valid number');
  }
  if (!values.subid) throw new ConversionError(400, 'subid missing');
  if (!values.status) throw new ConversionError(400, 'status missing');
  return {
    subid: values.subid.slice(0, 64),
    status: values.status.toLowerCase(),
    revenue,
    currency: values.currency ? values.currency.toUpperCase().slice(0, 10) : null,
    tid: (values.tid ?? '').slice(0, 255),
  };
}

export function conversionsRouter({ pool, cfg, queue, kv }) {
  const router = express.Router();

  router.get('/', async (req, res) => {
    const q = parse(conversionsQuery, req.query);
    res.json(
      await conversions.list(pool, req.scope, {
        campaignId: q.campaign_id, sourceId: q.source_id, status: q.status,
        from: q.from, to: q.to, tz: cfg.REPORT_TZ, page: q.page,
      }),
    );
  });

  // CSV text (Content-Type text/csv) or JSON { csv }. Columns: subid,status,revenue,currency,tid
  router.post('/import', adminOnly, express.text({ type: ['text/csv', 'text/plain'], limit: '2mb' }), async (req, res) => {
    const text = typeof req.body === 'string' ? req.body : req.body?.csv;
    if (typeof text !== 'string' || !text.trim()) throw new HttpError(400, 'Send the CSV as text/csv or as { "csv": "…" }');
    let lines;
    try {
      lines = parseConversionCsv(text);
    } catch (err) {
      throw new HttpError(400, err.message);
    }
    if (lines.length > MAX_IMPORT_LINES) throw new HttpError(400, `Too many lines (max ${MAX_IMPORT_LINES})`);

    const results = [];
    for (const { line, values } of lines) {
      try {
        const input = csvInput(values);
        const r = await applyConversion(pool, input, { via: 'import' });
        await outbox.remove(pool, await enqueueJobs(queue, r.jobs));
        if (r.capOffer && kv) await countCapConversion(kv, r.capOffer);
        results.push({ line, subid: input.subid, ok: true, outcome: r.outcome });
      } catch (err) {
        if (!(err instanceof ConversionError)) throw err;
        results.push({ line, subid: values.subid ?? '', ok: false, error: err.message });
      }
    }
    res.json({
      total: results.length,
      applied: results.filter((r) => r.ok).length,
      failed: results.filter((r) => !r.ok).length,
      results,
    });
  });

  router.get('/:id', async (req, res) => {
    const id = parseId(req.params.id);
    const conversion = await conversions.get(pool, req.scope, id);
    if (!conversion) throw notFound('Conversion not found');
    res.json({
      conversion,
      history: await conversions.history(pool, id),
      outgoing: (await postbackOut.forConversion(pool, id)).map((r) => redactOut(req.scope, r)),
    });
  });
  return router;
}

export function postbacksRouter({ pool, queue }) {
  const router = express.Router();

  router.get('/in', async (req, res) => {
    const q = parse(postbackQuery, req.query);
    const log = await postbackLog.list(pool, req.scope, { outcome: q.outcome, page: q.page });
    res.json({ ...log, items: log.items.map((r) => redactIn(req.scope, r)) });
  });

  router.get('/out', async (req, res) => {
    const q = parse(outQuery, req.query);
    const log = await postbackOut.list(pool, req.scope, { state: q.state, target: q.target, conversionId: q.conversion_id, page: q.page });
    res.json({ ...log, items: log.items.map((r) => redactOut(req.scope, r)) });
  });

  // Sends the logged URL again as a new job (new job id), so the "never twice" id of the original is untouched.
  router.post('/out/:logId/resend', async (req, res) => {
    const row = await postbackOut.get(pool, req.scope, parseId(req.params.logId));
    if (!row) throw notFound('Log entry not found');
    if (!queue) throw new HttpError(503, 'The outgoing queue is not available');
    const jobId = `resend-${row.id}-${Date.now()}`;
    await queue.add('postback-out', {
      conversionId: row.conversion_id === null ? null : Number(row.conversion_id),
      status: row.status,
      targetType: row.target_type,
      targetId: row.target_id,
      url: row.url,
      method: row.method,
    }, { ...jobOptions, jobId });
    res.status(202).json({ queued: true, job_id: jobId });
  });
  return router;
}

export function reportsRouter({ pool, cfg }) {
  const router = express.Router();
  router.get('/daily', async (req, res) => {
    const q = parse(reportQuery, req.query);
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: cfg.REPORT_TZ }).format(new Date()); // YYYY-MM-DD
    const weekAgo = new Intl.DateTimeFormat('en-CA', { timeZone: cfg.REPORT_TZ }).format(new Date(Date.now() - 6 * 86_400_000));
    res.json(await reports.daily(pool, req.scope, { from: q.from ?? weekAgo, to: q.to ?? today, tz: cfg.REPORT_TZ, group: q.group }));
  });
  return router;
}
