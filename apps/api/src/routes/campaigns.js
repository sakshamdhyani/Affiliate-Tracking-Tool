import express from 'express';
import { z } from 'zod';
import { mergeMappings, usesRevenue } from '@tracker/core';
import { campaignPostbacks, campaigns, domains, facebook, offers, sources, users } from '@tracker/db';
import { HttpError, notFound, parse, parseId } from '../lib/http.js';
import { trackingUrl } from '../lib/urls.js';
import { currency, mappingSchema, method, statusList, urlTemplate } from '../lib/schemas.js';

const RESERVED_ALIASES = new Set(['p', 'l', '_lp', 'api', 'internal', 'robots', 'favicon']);

const campaignSchema = z.object({
  name: z.string().trim().min(1, 'Name is required').max(200),
  domain_id: z.coerce.number().int().positive(),
  alias: z
    .string()
    .trim()
    .min(1, 'Alias is required')
    .max(64)
    .regex(/^[A-Za-z0-9][A-Za-z0-9_-]*$/, 'Use letters, digits, "-" and "_" only')
    .refine((a) => !RESERVED_ALIASES.has(a.toLowerCase()), 'This alias is reserved'),
  // Optional: with an offer the campaign gets a default flow pointing at it. Later changes happen in the flows.
  offer_id: z.coerce.number().int().positive().nullable().optional().default(null),
  rotation: z.enum(['position', 'weight']).default('position'),
  sticky: z.boolean().default(false),
  uniqueness_method: z.enum(['ip_ua', 'cookie']).default('ip_ua'),
  uniqueness_hours: z.coerce.number().int().min(1).max(8760).default(24),
  timezone: z.string().trim().min(1).max(64).default('Asia/Kolkata').refine((tz) => {
    try {
      new Intl.DateTimeFormat('en', { timeZone: tz });
      return true;
    } catch {
      return false;
    }
  }, 'Unknown time zone'),
  source_id: z.coerce.number().int().positive().nullable().optional().default(null),
  // Admin only: the media buyer (or admin) whose campaign it is.
  owner_user_id: z.coerce.number().int().positive().nullable().optional(),
  mapping: mappingSchema,
  status: z.enum(['active', 'paused']).default('active'),
  // Left out: a new campaign pays by affiliate payouts, an existing one keeps what it has.
  cost_mode: z.enum(['payout', 'facebook', 'manual']).optional(),
  manual_cpc: z.coerce.number().min(0).max(1e6).nullable().optional(),
  manual_cpc_currency: currency.nullable().optional().or(z.literal('').transform(() => null)),
  fb_account_id: z.coerce.number().int().positive().nullable().optional(),
});

const postbackSchema = z.object({
  url: urlTemplate,
  method,
  statuses: statusList,
  active: z.boolean().default(true),
});

function withLink(cfg, c) {
  return c ? { ...c, tracking_url: trackingUrl(cfg, c.domain_host, c.alias) } : c;
}

/** A "facebook" campaign needs an ad account and a parameter that brings the ad set ID. */
async function checkCost(pool, scope, data, current) {
  const mode = data.cost_mode ?? current?.cost_mode ?? 'payout';
  const accountId = data.fb_account_id !== undefined ? data.fb_account_id : current?.fb_account_id;
  if (data.fb_account_id && !(await facebook.getAccount(pool, scope, data.fb_account_id))) {
    // A buyer may keep the account an admin chose for them, but only pick their own.
    if (data.fb_account_id !== current?.fb_account_id) throw new HttpError(400, 'fb_account_id: ad account not found');
  }
  if (mode !== 'facebook') return;
  if (!accountId) throw new HttpError(400, 'fb_account_id: choose the Facebook ad account of this campaign');
  const source = data.source_id ? await sources.get(pool, scope, data.source_id) : null;
  if (!mergeMappings(source?.mapping, data.mapping).some((m) => m.field === 'adset_id')) {
    throw new HttpError(400, 'mapping: map a URL parameter to adset_id (in the source or here), or spend cannot be matched');
  }
}

async function checkRefs(pool, scope, data) {
  const domain = await domains.get(pool, data.domain_id);
  if (!domain) throw new HttpError(400, 'domain_id: domain not found');
  if (domain.is_admin) throw new HttpError(400, 'domain_id: the admin domain cannot be used for tracking links');
  if (data.offer_id && !(await offers.get(pool, scope, data.offer_id))) throw new HttpError(400, 'offer_id: offer not found');
  if (data.source_id && !(await sources.get(pool, scope, data.source_id))) throw new HttpError(400, 'source_id: source not found');
  if (data.owner_user_id && scope.role === 'admin') {
    const owner = await users.findById(pool, data.owner_user_id);
    if (!owner || owner.role === 'affiliate') throw new HttpError(400, 'owner_user_id: choose an admin or media buyer');
  }
}

function toDb(data) {
  return {
    name: data.name,
    domainId: data.domain_id,
    alias: data.alias,
    offerId: data.offer_id,
    rotation: data.rotation,
    sticky: data.sticky,
    uniquenessMethod: data.uniqueness_method,
    uniquenessHours: data.uniqueness_hours,
    timezone: data.timezone,
    sourceId: data.source_id,
    mapping: data.mapping,
    status: data.status,
    ownerUserId: data.owner_user_id,
    costMode: data.cost_mode,
    manualCpc: data.manual_cpc,
    manualCpcCurrency: data.manual_cpc_currency,
    fbAccountId: data.fb_account_id,
  };
}

function aliasTaken(err) {
  if (err.code === '23505') return new HttpError(409, 'alias: already used on this domain');
  return err;
}

export function campaignsRouter({ pool, cfg }) {
  const router = express.Router();

  router.get('/', async (req, res) => {
    const archived = req.query.archived === '1';
    res.json({ items: (await campaigns.list(pool, req.scope, { archived })).map((c) => withLink(cfg, c)) });
  });

  router.post('/', async (req, res) => {
    const data = parse(campaignSchema, req.body ?? {});
    await checkRefs(pool, req.scope, data);
    await checkCost(pool, req.scope, data, null);
    const created = await campaigns.create(pool, req.scope, toDb(data)).catch((e) => {
      throw aliasTaken(e);
    });
    res.status(201).json(withLink(cfg, created));
  });

  router.get('/:id', async (req, res) => {
    const c = await campaigns.get(pool, req.scope, parseId(req.params.id));
    if (!c) throw notFound('Campaign not found');
    res.json(withLink(cfg, c));
  });

  router.put('/:id', async (req, res) => {
    const id = parseId(req.params.id);
    const data = parse(campaignSchema, req.body ?? {});
    const current = await campaigns.get(pool, req.scope, id);
    if (!current) throw notFound('Campaign not found');
    await checkRefs(pool, req.scope, data);
    await checkCost(pool, req.scope, data, current);
    const updated = await campaigns.update(pool, req.scope, id, toDb(data)).catch((e) => {
      throw aliasTaken(e);
    });
    if (!updated) throw notFound('Campaign not found');
    res.json(withLink(cfg, updated));
  });

  // ── Archive, restore, clone, delete ─────────────────────────────────────
  const setStatus = (status) => async (req, res) => {
    const c = await campaigns.setStatus(pool, req.scope, parseId(req.params.id), status);
    if (!c) throw notFound('Campaign not found');
    res.json(withLink(cfg, c));
  };
  router.post('/:id/archive', setStatus('archived'));
  router.post('/:id/restore', setStatus('paused'));

  router.post('/:id/clone', async (req, res) => {
    const copy = await campaigns.clone(pool, req.scope, parseId(req.params.id));
    if (!copy) throw notFound('Campaign not found');
    res.status(201).json(withLink(cfg, copy));
  });

  router.delete('/:id', async (req, res) => {
    const id = parseId(req.params.id);
    if (!(await campaigns.get(pool, req.scope, id))) throw notFound('Campaign not found');
    const reason = await campaigns.trafficReason(pool, id);
    if (reason) throw new HttpError(409, `Cannot delete: ${reason}`);
    await campaigns.remove(pool, req.scope, id);
    res.json({ ok: true });
  });

  // ── Extra postbacks of a campaign (Telegram, CRM webhook …) ─────────────
  async function ownCampaign(req) {
    const id = parseId(req.params.id);
    if (!(await campaigns.get(pool, req.scope, id))) throw notFound('Campaign not found');
    return id;
  }

  /** Without the revenue switch, a postback may not carry revenue out. */
  function postback(req) {
    const pb = parse(postbackSchema, req.body ?? {});
    if (!req.scope.canSeeRevenue && usesRevenue(pb.url)) throw new HttpError(400, 'url: {revenue} is not available to your login');
    return pb;
  }

  router.get('/:id/postbacks', async (req, res) => {
    res.json({ items: await campaignPostbacks.list(pool, await ownCampaign(req)) });
  });

  router.post('/:id/postbacks', async (req, res) => {
    const id = await ownCampaign(req);
    res.status(201).json(await campaignPostbacks.create(pool, id, postback(req)));
  });

  router.put('/:id/postbacks/:pbId', async (req, res) => {
    const id = await ownCampaign(req);
    const pb = await campaignPostbacks.update(pool, id, parseId(req.params.pbId), postback(req));
    if (!pb) throw notFound('Postback not found');
    res.json(pb);
  });

  router.delete('/:id/postbacks/:pbId', async (req, res) => {
    const id = await ownCampaign(req);
    if (!(await campaignPostbacks.remove(pool, id, parseId(req.params.pbId)))) throw notFound('Postback not found');
    res.status(204).end();
  });

  return router;
}
