// The affiliate portal (release plan v0.5). Affiliates call only these routes. The scope comes
// from the login, so any source or campaign ID sent in a request is ignored.
import express from 'express';
import { rateLimit } from 'express-rate-limit';
import { z } from 'zod';
import { STATUSES, buildPlaceholderContext, fillPlaceholders, mergeMappings, sendOnce, usesRevenue } from '@tracker/core';
import { payoutRules, portal, postbackOut, sources } from '@tracker/db';
import { HttpError, notFound, parse } from '../lib/http.js';
import { date, method, page, statusList, urlTemplate } from '../lib/schemas.js';
import { trackingUrl } from '../lib/urls.js';

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD').refine((d) => !Number.isNaN(Date.parse(d)), 'Not a date');
const field = z.enum(portal.PORTAL_FIELDS, { error: 'This field is not available' });

const reportSchema = z
  .object({
    from: day,
    to: day,
    group_by: z.array(field).max(3, 'Group by at most 3 fields').default([]),
    filters: z.array(z.object({ field, values: z.array(z.union([z.string().max(500), z.number()])).min(1).max(200) })).max(20).default([]),
  })
  .refine((d) => d.from <= d.to, { path: ['to'], message: 'End date is before the start date' })
  .refine((d) => new Set(d.group_by).size === d.group_by.length, { path: ['group_by'], message: 'Each field once' });

const conversionsSchema = z.object({
  click_id: z.string().trim().max(500).optional(),
  status: z.enum(STATUSES).optional().or(z.literal('').transform(() => undefined)),
  from: date, to: date, page,
});

const postbackSchema = z.object({
  postback_url: urlTemplate.nullable().optional().or(z.literal('').transform(() => null)),
  postback_method: method,
  postback_statuses: statusList,
});

/** `click_id={YOUR_CLICK_MACRO}&sub1=` from the campaign's parameter mapping. */
export function linkTemplate(base, mapping) {
  const params = mapping
    .filter((m) => m.field === 'external_id' || /^sub_id_\d+$/.test(m.field))
    .sort((a, b) => Number(b.field === 'external_id') - Number(a.field === 'external_id'))
    .map((m) => `${encodeURIComponent(m.param)}=${m.field === 'external_id' ? '{YOUR_CLICK_MACRO}' : ''}`);
  return params.length ? `${base}?${params.join('&')}` : base;
}

const csvCell = (value) => {
  if (value === null || value === undefined) return '';
  let text = String(value);
  if (typeof value === 'string' && /^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
};

/**
 * The rates that count now, plus changes already entered for later. Of two rules for the same
 * offer and country, the one with the newest start date pays (as in pickPayoutRule).
 */
export function currentRates(rules, now = new Date()) {
  const newestFirst = rules.filter((r) => r.active).sort((a, b) => new Date(b.valid_from) - new Date(a.valid_from));
  const seen = new Set();
  const items = [];
  for (const r of newestFirst) {
    const upcoming = new Date(r.valid_from) > now;
    const key = `${r.offer_id ?? ''}:${r.country ?? ''}`;
    if (!upcoming && seen.has(key)) continue;
    if (!upcoming) seen.add(key);
    items.push({ offer_name: r.offer_name, country: r.country, model: r.model, amount: r.amount, currency: r.currency, valid_from: r.valid_from, upcoming });
  }
  const order = (r) => `${r.offer_name ?? ''}|${r.country ?? ''}|${new Date(r.valid_from).toISOString()}`;
  return items.sort((a, b) => order(a).localeCompare(order(b)));
}

export function portalRouter({ pool, cfg, send = sendOnce }) {
  const router = express.Router();
  // The portal is the part strangers can reach: a generous limit per login.
  router.use(
    rateLimit({
      windowMs: 60_000,
      limit: 240,
      keyGenerator: (req) => `user:${req.user.id}`,
      standardHeaders: 'draft-8',
      legacyHeaders: false,
      handler: (req, res) => res.status(429).json({ error: 'Too many requests. Wait a minute.' }),
    }),
  );

  const localDay = (offset = 0) =>
    new Intl.DateTimeFormat('en-CA', { timeZone: cfg.REPORT_TZ }).format(new Date(Date.now() - offset * 86_400_000));

  router.get('/overview', async (req, res) => {
    const totals = async (from, to) => (await portal.report(pool, req.scope, { from, to })).totals;
    const today = localDay();
    res.json({
      today: await totals(today, today),
      yesterday: await totals(localDay(1), localDay(1)),
      month: await totals(`${today.slice(0, 7)}-01`, today),
    });
  });

  router.post('/reports/query', async (req, res) => {
    res.json(await portal.report(pool, req.scope, parse(reportSchema, req.body ?? {})));
  });

  router.post('/reports/export', async (req, res) => {
    const def = parse(reportSchema, req.body ?? {});
    const result = await portal.report(pool, req.scope, def);
    const rows = def.group_by.length ? result.items : [{ names: [], ...result.totals }];
    const currencies = Object.keys(result.totals.payout).sort();
    const metrics = ['clicks', 'unique_clicks', 'leads', 'sales', 'rejected', 'trash', 'cr'];
    const header = [
      ...def.group_by.map((g) => (g === 'campaign_id' ? 'link' : g === 'offer_id' ? 'offer' : g)),
      ...metrics,
      ...currencies.map((c) => `payout_${c}`),
      ...currencies.map((c) => `payout_per_click_${c}`),
    ];
    const lines = rows.map((r) =>
      [...r.names, ...metrics.map((m) => r[m]), ...currencies.map((c) => r.payout[c] ?? 0), ...currencies.map((c) => r.payout_per_click[c] ?? 0)]
        .map(csvCell)
        .join(','),
    );
    res.type('text/csv').set('Content-Disposition', `attachment; filename="stats-${def.from}-${def.to}.csv"`);
    res.send(`${[header.join(','), ...lines].join('\n')}\n`);
  });

  router.get('/conversions', async (req, res) => {
    const q = parse(conversionsSchema, req.query);
    res.json(await portal.conversions(pool, req.scope, { clickId: q.click_id || undefined, status: q.status, from: q.from, to: q.to, tz: cfg.REPORT_TZ, page: q.page }));
  });

  router.get('/links', async (req, res) => {
    const items = (await portal.links(pool, req.scope)).map((c) => ({
      link: c.alias,
      template: linkTemplate(trackingUrl(cfg, c.domain_host, c.alias), mergeMappings(c.source_mapping, c.campaign_mapping)),
    }));
    res.json({ items });
  });

  router.get('/rates', async (req, res) => {
    res.json({ items: currentRates(await payoutRules.list(pool, req.scope)) });
  });

  async function own(req) {
    const source = await sources.get(pool, req.scope, req.scope.sourceId);
    if (!source) throw notFound('Source not found');
    return source;
  }
  const view = (s) => ({ postback_url: s.postback_url, postback_method: s.postback_method, postback_statuses: s.postback_statuses });

  router.get('/postback', async (req, res) => res.json(view(await own(req))));

  router.put('/postback', async (req, res) => {
    const d = parse(postbackSchema, req.body ?? {});
    if (usesRevenue(d.postback_url)) throw new HttpError(400, 'postback_url: {revenue} is not available; use {payout}');
    const updated = await sources.updatePostback(pool, req.scope, {
      url: d.postback_url ?? null, method: d.postback_method, statuses: d.postback_statuses,
    });
    res.json(view(updated));
  });

  router.post('/postback/test', async (req, res) => {
    const source = await own(req);
    if (!source.postback_url) throw new HttpError(400, 'Save a postback URL first');
    const { status } = parse(z.object({ status: z.enum(STATUSES).default('lead') }), req.body ?? {});
    const url = fillPlaceholders(source.postback_url, buildPlaceholderContext({
      subid: 'testsubid000', external_id: 'TEST123', sub_id_1: 'sub1', campaign_id: 0, campaign_name: 'Test campaign',
      offer_id: 0, offer_name: 'Test offer', source_name: source.name, status, tid: '', payout: 100, payout_currency: 'INR',
      revenue: '', revenue_currency: '', ip: '127.0.0.1',
    }));
    const result = await send({ url, method: source.postback_method });
    await postbackOut.insertAttempt(pool, {
      conversionId: null, status, targetType: 'test', targetId: source.id, url, method: source.postback_method,
      attempt: 1, httpStatus: result.httpStatus, response: result.response, error: result.error, ok: result.ok, willRetry: false,
    });
    res.json({ url, method: source.postback_method, ...result });
  });

  router.get('/postback/log', async (req, res) => {
    const q = parse(z.object({ page }), req.query);
    res.json(await portal.postbackLog(pool, req.scope, { page: q.page }));
  });

  return router;
}
