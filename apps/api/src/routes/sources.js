import express from 'express';
import { z } from 'zod';
import { buildPlaceholderContext, fillPlaceholders, sendOnce } from '@tracker/core';
import { postbackOut, sources } from '@tracker/db';
import { HttpError, notFound, parse, parseId } from '../lib/http.js';
import { mappingSchema, method, statusList, urlTemplate } from '../lib/schemas.js';

const sourceSchema = z.object({
  name: z.string().trim().min(1, 'Name is required').max(200),
  type: z.enum(['affiliate', 'network', 'facebook']).default('affiliate'),
  mapping: mappingSchema,
  postback_url: urlTemplate.nullable().optional().or(z.literal('').transform(() => null)),
  postback_method: method,
  postback_statuses: statusList,
  active: z.boolean().default(true),
});

const testSchema = z.object({ status: z.enum(['lead', 'sale', 'rejected', 'trash']).default('lead') });

function toDb(d) {
  return {
    name: d.name,
    type: d.type,
    mapping: d.mapping,
    postbackUrl: d.postback_url ?? null,
    postbackMethod: d.postback_method,
    postbackStatuses: d.postback_statuses,
    active: d.active,
  };
}

/** Sample values for "send test postback"; the affiliate sees TEST123 as their click ID. */
function sampleContext(source, status) {
  return buildPlaceholderContext({
    subid: 'testsubid000',
    external_id: 'TEST123',
    sub_id_1: 'sub1',
    campaign_id: 0,
    campaign_name: 'Test campaign',
    offer_id: 0,
    offer_name: 'Test offer',
    source_name: source.name,
    status,
    tid: '',
    payout: 100,
    payout_currency: 'INR',
    revenue: 150,
    revenue_currency: 'INR',
    ip: '127.0.0.1',
  });
}

export function sourcesRouter({ pool, send = sendOnce }) {
  const router = express.Router();

  router.get('/', async (req, res) => res.json({ items: await sources.list(pool, req.scope) }));

  router.post('/', async (req, res) => {
    res.status(201).json(await sources.create(pool, toDb(parse(sourceSchema, req.body ?? {}))));
  });

  router.get('/:id', async (req, res) => {
    const s = await sources.get(pool, req.scope, parseId(req.params.id));
    if (!s) throw notFound('Source not found');
    res.json(s);
  });

  router.put('/:id', async (req, res) => {
    const s = await sources.update(pool, parseId(req.params.id), toDb(parse(sourceSchema, req.body ?? {})));
    if (!s) throw notFound('Source not found');
    res.json(s);
  });

  router.delete('/:id', async (req, res) => {
    // Campaigns and payout rules point at the source: the database refuses (409) while it is in use.
    if (!(await sources.remove(pool, parseId(req.params.id)))) throw notFound('Source not found');
    res.status(204).end();
  });

  router.post('/:id/test-postback', async (req, res) => {
    const source = await sources.get(pool, req.scope, parseId(req.params.id));
    if (!source) throw notFound('Source not found');
    if (!source.postback_url) throw new HttpError(400, 'This source has no postback URL');
    const { status } = parse(testSchema, req.body ?? {});
    const url = fillPlaceholders(source.postback_url, sampleContext(source, status));
    const result = await send({ url, method: source.postback_method });
    await postbackOut.insertAttempt(pool, {
      conversionId: null, status, targetType: 'test', targetId: source.id, url, method: source.postback_method,
      attempt: 1, httpStatus: result.httpStatus, response: result.response, error: result.error, ok: result.ok, willRetry: false,
    });
    res.json({ url, method: source.postback_method, ...result });
  });

  return router;
}
