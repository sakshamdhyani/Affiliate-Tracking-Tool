// Flows of a campaign, reorder, and the traffic simulator (release plan v0.3).
import express from 'express';
import { z } from 'zod';
import { FILTER_TYPES, createBotChecker, createMemoryKv, decideRoute, enrichRequest, mapParams, mergeMappings, noGeo, visitorHashOf, resolveCap } from '@tracker/core';
import { SYSTEM, bots, campaigns, flows, landings, offers } from '@tracker/db';
import { HttpError, notFound, parse, parseId } from '../lib/http.js';
import { urlTemplate } from '../lib/schemas.js';

const HHMM = /^([01]\d|2[0-3]):[0-5]\d$|^24:00$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

const filterSchema = z
  .object({
    type: z.enum(FILTER_TYPES),
    mode: z.enum(['is', 'is_not']).default('is'),
    values: z.array(z.string().trim().min(1).max(500)).max(1000).optional(),
    name: z.string().trim().max(100).optional(),
    op: z.enum(['equals', 'contains', 'empty']).optional(),
    min_version: z.string().trim().max(30).optional(),
    max_version: z.string().trim().max(30).optional(),
    days: z.array(z.number().int().min(0).max(6)).max(7).optional(),
    from: z.string().optional(),
    to: z.string().optional(),
    period: z.enum(['hour', 'day', 'total']).optional(),
    max: z.number().int().min(1).max(1_000_000_000).optional(),
  })
  .superRefine((f, ctx) => {
    const bad = (path, message) => ctx.addIssue({ code: 'custom', path: [path], message });
    const needsValues = ['country', 'region', 'city', 'isp', 'ip', 'device_type', 'os', 'browser', 'model', 'language', 'user_agent', 'referrer', 'keyword', 'creative_id', 'ad_campaign_id'];
    if (needsValues.includes(f.type) && !f.values?.length) bad('values', 'Add at least one value');
    if (f.type === 'param' || f.type === 'sub_id') {
      if (!f.name) bad('name', 'Parameter name is required');
      if (f.type === 'sub_id' && !/^sub_id_([1-9]|[12]\d|30)$/.test(f.name ?? '')) bad('name', 'Use sub_id_1 … sub_id_30');
      if (!f.op) bad('op', 'Choose equals, contains or empty');
      if (f.op && f.op !== 'empty' && !f.values?.length) bad('values', 'Add at least one value');
    }
    if (f.type === 'schedule') {
      if (f.from && !HHMM.test(f.from)) bad('from', 'Use HH:MM');
      if (f.to && !HHMM.test(f.to)) bad('to', 'Use HH:MM');
    }
    if (f.type === 'date_between') {
      if (!f.from && !f.to) bad('from', 'Give a start or an end date');
      if ((f.from && !DATE.test(f.from)) || (f.to && !DATE.test(f.to))) bad('from', 'Use YYYY-MM-DD');
    }
    if (f.type === 'click_limit' && (!f.period || !f.max)) bad('max', 'Choose a period and a limit');
  });

const targetSchema = z
  .object({
    landing_id: z.coerce.number().int().positive().nullable().optional(),
    offer_id: z.coerce.number().int().positive().nullable().optional(),
    weight: z.coerce.number().int().min(0).max(100000).default(100),
  })
  .refine((t) => Boolean(t.landing_id) !== Boolean(t.offer_id), 'A target is either a landing or an offer');

const actionSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('404') }),
  z.object({ type: z.literal('text'), text: z.string().max(10000) }),
  z.object({ type: z.literal('html'), html: z.string().max(100000) }),
  z.object({ type: z.literal('campaign'), campaign_id: z.coerce.number().int().positive() }),
]);

const flowSchema = z
  .object({
    name: z.string().trim().min(1, 'Name is required').max(200),
    type: z.enum(['forced', 'regular', 'default']),
    position: z.coerce.number().int().min(0).max(100000).optional(),
    weight: z.coerce.number().int().min(0).max(100000).default(100),
    match_all: z.boolean().default(true),
    filters: z.array(filterSchema).max(30).default([]),
    schema: z.enum(['targets', 'redirect', 'action']).default('targets'),
    targets: z.array(targetSchema).max(50).default([]),
    redirect_url: urlTemplate.nullable().optional(),
    action: actionSchema.nullable().optional(),
    active: z.boolean().default(true),
  })
  .superRefine((f, ctx) => {
    const bad = (path, message) => ctx.addIssue({ code: 'custom', path: [path], message });
    if (f.schema === 'targets' && !f.targets.length) bad('targets', 'Add at least one landing or offer');
    if (f.schema === 'redirect' && !f.redirect_url) bad('redirect_url', 'URL is required');
    if (f.schema === 'action' && !f.action) bad('action', 'Choose an action');
  });

async function checkRefs(pool, scope, campaignId, f) {
  for (const t of f.targets) {
    if (t.offer_id && !(await offers.get(pool, scope, t.offer_id))) throw new HttpError(400, `targets: offer ${t.offer_id} not found`);
    if (t.landing_id && !(await landings.get(pool, scope, t.landing_id))) throw new HttpError(400, `targets: landing ${t.landing_id} not found`);
  }
  if (f.action?.type === 'campaign') {
    if (f.action.campaign_id === campaignId) throw new HttpError(400, 'action: a campaign cannot send traffic to itself');
    if (!(await campaigns.get(pool, scope, f.action.campaign_id))) throw new HttpError(400, 'action: campaign not found');
  }
}

const toDb = (f) => ({
  ...f,
  filters: f.type === 'default' ? [] : f.filters, // a default flow catches everything else
  redirect_url: f.schema === 'redirect' ? f.redirect_url : null,
  action: f.schema === 'action' ? f.action : null,
});

const simulateSchema = z.object({
  ip: z.string().trim().max(64).optional().default(''),
  user_agent: z.string().max(1000).optional().default(''),
  language: z.string().max(100).optional().default(''), // Accept-Language value, e.g. "hi-IN,hi;q=0.9"
  referrer: z.string().max(2000).optional().default(''),
  params: z.record(z.string().max(100), z.string().max(2000)).optional().default({}),
  time: z.string().datetime({ offset: true }).optional(),
  // Overrides, to test a country or ISP without a matching IP address.
  country: z.string().trim().toUpperCase().max(2).optional(),
  region: z.string().trim().max(100).optional(),
  city: z.string().trim().max(100).optional(),
  isp: z.string().trim().max(200).optional(),
});

export function flowsRouter({ pool, kv = createMemoryKv(), geo = noGeo }) {
  const router = express.Router();

  async function ownCampaign(req) {
    const id = parseId(req.params.id);
    if (!(await campaigns.get(pool, req.scope, id))) throw notFound('Campaign not found');
    return id;
  }

  /** A flow belongs to its campaign: whoever cannot see the campaign cannot see the flow. */
  async function ownFlow(req) {
    const flow = await flows.get(pool, parseId(req.params.id));
    if (!flow || !(await campaigns.get(pool, req.scope, flow.campaign_id))) throw notFound('Flow not found');
    return flow;
  }

  // Buyers pick offers and landings by name; the addresses behind them are not theirs to read.
  const view = (req, flow) =>
    req.scope.role === 'admin'
      ? flow
      : {
          ...flow,
          targets: flow.targets.map((t) => ({
            ...t,
            offer: t.offer && { ...t.offer, url: null },
            landing: t.landing && { ...t.landing, url: null },
          })),
        };

  router.get('/campaigns/:id/flows', async (req, res) => {
    res.json({ items: (await flows.listForCampaign(pool, await ownCampaign(req))).map((f) => view(req, f)) });
  });

  router.post('/campaigns/:id/flows', async (req, res) => {
    const cid = await ownCampaign(req);
    const f = parse(flowSchema, req.body ?? {});
    await checkRefs(pool, req.scope, cid, f);
    const existing = await flows.listForCampaign(pool, cid);
    if (f.type === 'default' && existing.some((x) => x.type === 'default')) {
      throw new HttpError(409, 'This campaign already has a default flow');
    }
    const position = f.position ?? existing.reduce((m, x) => Math.max(m, x.position), -1) + 1;
    res.status(201).json(view(req, await flows.create(pool, cid, toDb({ ...f, position }))));
  });

  // Reorder: { ids: [flow ids in the new order] }
  router.put('/campaigns/:id/flows/order', async (req, res) => {
    const cid = await ownCampaign(req);
    const { ids } = parse(z.object({ ids: z.array(z.coerce.number().int().positive()).max(200) }), req.body ?? {});
    if (!(await flows.reorder(pool, cid, ids))) throw new HttpError(400, 'ids: every id must be a flow of this campaign');
    res.json({ items: (await flows.listForCampaign(pool, cid)).map((f) => view(req, f)) });
  });

  router.put('/flows/:id', async (req, res) => {
    const current = await ownFlow(req);
    const { id } = current;
    const f = parse(flowSchema, req.body ?? {});
    await checkRefs(pool, req.scope, current.campaign_id, f);
    if (f.type === 'default' && current.type !== 'default') {
      const others = await flows.listForCampaign(pool, current.campaign_id);
      if (others.some((x) => x.type === 'default')) throw new HttpError(409, 'This campaign already has a default flow');
    }
    res.json(view(req, await flows.update(pool, id, toDb({ ...f, position: f.position ?? current.position }))));
  });

  router.delete('/flows/:id', async (req, res) => {
    await flows.remove(pool, (await ownFlow(req)).id);
    res.status(204).end();
  });

  // Same enrichment and engine as a real click; nothing is written (no click, no counters).
  router.post('/campaigns/:id/simulate', async (req, res) => {
    const id = await ownCampaign(req);
    const s = parse(simulateSchema, req.body ?? {});
    const campaign = await campaigns.loadForRouting(pool, { id });
    const checker = createBotChecker(await bots.loadLists(pool));
    const enriched = enrichRequest({ ip: s.ip || null, userAgent: s.user_agent, acceptLanguage: s.language }, { geo, bots: checker });
    for (const k of ['country', 'region', 'city', 'isp']) if (s[k]) enriched[k] = s[k];
    const mapped = mapParams(s.params, mergeMappings(campaign.source_mapping, campaign.campaign_mapping));
    const visitor = { ...enriched, ip: s.ip || null, user_agent: s.user_agent, referrer: s.referrer, params: s.params, fields: mapped.fields };
    const now = s.time ? new Date(s.time) : new Date();
    const route = await decideRoute({
      campaign,
      loadCampaign: async (cid) => ((await campaigns.get(pool, req.scope, cid)) ? campaigns.loadForRouting(pool, { id: cid }) : null),
      visitor, kv, visitorHash: visitorHashOf(s.ip, s.user_agent), now,
      resolveOffer: (offer) => resolveCap(offer, { getOffer: (oid) => offers.get(pool, SYSTEM, oid), kv, now }),
    });
    const named = (x) => (x ? { id: x.id, name: x.name, type: x.type } : null);
    const hideUrl = route.offer && !(await offers.get(pool, req.scope, route.offer.id))?.editable;
    res.json({
      visitor: enriched,
      result: {
        kind: route.kind,
        reason: route.reason,
        campaign: { id: route.campaign.id, name: route.campaign.name },
        flow: route.flow ? { id: route.flow.id, name: route.flow.name, type: route.flow.type, schema: route.flow.schema } : null,
        landing: named(route.landing),
        offer: named(route.offer),
        url: hideUrl ? null : (route.url ?? null),
        hops: route.hops,
      },
      trace: route.trace,
    });
  });

  return router;
}
