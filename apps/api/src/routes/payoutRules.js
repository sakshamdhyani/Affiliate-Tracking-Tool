import express from 'express';
import { z } from 'zod';
import { SYSTEM, offers, payoutRules, sources } from '@tracker/db';
import { HttpError, notFound, parse, parseId } from '../lib/http.js';
import { currency, optionalId } from '../lib/schemas.js';

const ruleSchema = z.object({
  source_id: z.coerce.number().int().positive(),
  offer_id: z.coerce.number().int().positive().nullable().optional().default(null),
  country: z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^[A-Z]{2}$/, 'Use a 2-letter country code')
    .nullable()
    .optional()
    .or(z.literal('').transform(() => null))
    .default(null),
  model: z.enum(['CPL', 'CPA']),
  amount: z.coerce.number().min(0, 'Amount cannot be negative').max(9_999_999_999),
  currency,
  valid_from: z.string().datetime({ offset: true }).or(z.string().regex(/^\d{4}-\d{2}-\d{2}$/)).nullable().optional().default(null),
  active: z.boolean().default(true),
});

async function checkRefs(pool, d) {
  if (!(await sources.get(pool, SYSTEM, d.source_id))) throw new HttpError(400, 'source_id: source not found');
  if (d.offer_id && !(await offers.get(pool, SYSTEM, d.offer_id))) throw new HttpError(400, 'offer_id: offer not found');
}

const toDb = (d) => ({
  sourceId: d.source_id, offerId: d.offer_id, country: d.country, model: d.model,
  amount: d.amount, currency: d.currency, validFrom: d.valid_from, active: d.active,
});

/**
 * Rules only affect conversions recorded after the change: a conversion keeps the amount
 * it was created with (release plan v0.2), so editing or deleting a rule is always safe.
 */
export function payoutRulesRouter({ pool }) {
  const router = express.Router();

  router.get('/', async (req, res) => {
    const q = parse(z.object({ source_id: optionalId }), req.query);
    res.json({ items: await payoutRules.list(pool, req.scope, { sourceId: q.source_id }) });
  });

  router.post('/', async (req, res) => {
    const d = parse(ruleSchema, req.body ?? {});
    await checkRefs(pool, d);
    res.status(201).json(await payoutRules.create(pool, toDb(d)));
  });

  router.put('/:id', async (req, res) => {
    const d = parse(ruleSchema, req.body ?? {});
    await checkRefs(pool, d);
    const r = await payoutRules.update(pool, parseId(req.params.id), toDb(d));
    if (!r) throw notFound('Payout rule not found');
    res.json(r);
  });

  router.delete('/:id', async (req, res) => {
    if (!(await payoutRules.remove(pool, parseId(req.params.id)))) throw notFound('Payout rule not found');
    res.status(204).end();
  });

  return router;
}
