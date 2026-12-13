// POST /api/reports/query, /export; GET/POST/PUT/DELETE /api/reports/saved (release plan v0.4).
import express from 'express';
import { z } from 'zod';
import { isRevenueKey } from '@tracker/core';
import { reportBuilder, savedReports } from '@tracker/db';
import { notFound, parse, parseId } from '../lib/http.js';

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD').refine((d) => !Number.isNaN(Date.parse(d)), 'Not a date');
const field = z.enum(reportBuilder.REPORT_FIELDS, { error: 'Unknown field' });

const definitionSchema = z
  .object({
    from: day,
    to: day,
    group_by: z.array(field).max(3, 'Group by at most 3 fields').default([]),
    filters: z.array(z.object({ field, values: z.array(z.union([z.string().max(500), z.number()])).min(1).max(200) })).max(20).default([]),
    date_basis: z.enum(['click', 'conversion']).default('click'),
    source: z.enum(['auto', 'raw']).default('auto'),
    metrics: z.array(z.string().max(40)).max(30).optional(), // columns the screen shows
  })
  .refine((d) => d.from <= d.to, { path: ['to'], message: 'End date is before the start date' })
  .refine((d) => new Set(d.group_by).size === d.group_by.length, { path: ['group_by'], message: 'Each field once' });

const savedSchema = z.object({ name: z.string().trim().min(1, 'Name is required').max(100), definition: definitionSchema });

const CSV_METRICS = [
  'clicks', 'unique_clicks', 'bots', 'lp_clicks', 'leads', 'sales', 'rejected', 'trash', 'conversions',
  'revenue_hold_inr', 'revenue_confirmed_inr', 'revenue_rejected_inr', 'payout_inr', 'cost_inr', 'profit_inr',
  'cr', 'epc', 'roi', 'cpa', 'cpl',
];

/** Quotes a CSV cell; text that a spreadsheet would run as a formula is prefixed with '. */
function csvCell(value) {
  if (value === null || value === undefined) return '';
  let text = String(value);
  if (typeof value === 'string' && /^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

/** Waits when the download is slower than the database. */
async function writeSlowly(res, text) {
  if (res.destroyed) throw new Error('download cancelled');
  if (res.write(text)) return;
  await new Promise((resolve) => {
    const done = () => {
      res.off('drain', done);
      res.off('close', done);
      resolve();
    };
    res.on('drain', done);
    res.on('close', done);
  });
}

export function reportBuilderRouter({ pool }) {
  const router = express.Router();

  router.post('/query', async (req, res) => {
    res.json(await reportBuilder.query(pool, req.scope, parse(definitionSchema, req.body ?? {})));
  });

  router.post('/export', async (req, res) => {
    const def = parse(definitionSchema, req.body ?? {});
    const metrics = req.scope.canSeeRevenue ? CSV_METRICS : CSV_METRICS.filter((m) => !isRevenueKey(m));
    let started = false;
    const header = () => {
      if (started) return '';
      started = true;
      res.type('text/csv').set('Content-Disposition', `attachment; filename="report-${def.from}-${def.to}.csv"`);
      return `${[...def.group_by, ...metrics].join(',')}\n`;
    };
    try {
      await reportBuilder.stream(pool, req.scope, def, async (items) => {
        const lines = items.map((it) => [...it.names, ...metrics.map((m) => it[m])].map(csvCell).join(','));
        await writeSlowly(res, `${header()}${lines.join('\n')}\n`);
      });
    } catch (err) {
      if (!started) throw err;
      console.error(`[api] ${req.id} export stopped: ${err.message}`);
      return res.destroy(); // a cut-off file must not look complete
    }
    res.end(header());
  });

  router.get('/saved', async (req, res) => res.json({ items: await savedReports.list(pool, req.user.id) }));

  router.post('/saved', async (req, res) => {
    res.status(201).json(await savedReports.create(pool, req.user.id, parse(savedSchema, req.body ?? {})));
  });

  router.put('/saved/:id', async (req, res) => {
    const saved = await savedReports.update(pool, req.user.id, parseId(req.params.id), parse(savedSchema, req.body ?? {}));
    if (!saved) throw notFound('Saved report not found');
    res.json(saved);
  });

  router.delete('/saved/:id', async (req, res) => {
    if (!(await savedReports.remove(pool, req.user.id, parseId(req.params.id)))) throw notFound('Saved report not found');
    res.status(204).end();
  });

  return router;
}
