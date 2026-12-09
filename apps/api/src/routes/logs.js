// Read-only log endpoints: clicks, conversions, incoming postbacks.
import express from 'express';
import { z } from 'zod';
import { clicks, conversions, postbackLog } from '@tracker/db';
import { parse } from '../lib/http.js';

const date = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD')
  .optional()
  .or(z.literal('').transform(() => undefined));
const optionalId = z.preprocess(
  (v) => (v === '' ? undefined : v),
  z.coerce.number().int().positive().optional(),
);
const page = z.preprocess((v) => (v === '' ? undefined : v), z.coerce.number().int().min(1).max(100000).optional());

const clicksQuery = z.object({ campaign_id: optionalId, from: date, to: date, page });
const conversionsQuery = z.object({
  campaign_id: optionalId,
  status: z.enum(['lead', 'sale']).optional().or(z.literal('').transform(() => undefined)),
  from: date,
  to: date,
  page,
});
const postbackQuery = z.object({
  outcome: z.string().max(40).optional().or(z.literal('').transform(() => undefined)),
  page,
});

export function clicksRouter({ pool, cfg }) {
  const router = express.Router();
  router.get('/', async (req, res) => {
    const q = parse(clicksQuery, req.query);
    res.json(await clicks.list(pool, { campaignId: q.campaign_id, from: q.from, to: q.to, tz: cfg.REPORT_TZ, page: q.page }));
  });
  return router;
}

export function conversionsRouter({ pool, cfg }) {
  const router = express.Router();
  router.get('/', async (req, res) => {
    const q = parse(conversionsQuery, req.query);
    res.json(
      await conversions.list(pool, {
        campaignId: q.campaign_id,
        status: q.status,
        from: q.from,
        to: q.to,
        tz: cfg.REPORT_TZ,
        page: q.page,
      }),
    );
  });
  return router;
}

export function postbacksRouter({ pool }) {
  const router = express.Router();
  router.get('/in', async (req, res) => {
    const q = parse(postbackQuery, req.query);
    res.json(await postbackLog.list(pool, { outcome: q.outcome, page: q.page }));
  });
  return router;
}
