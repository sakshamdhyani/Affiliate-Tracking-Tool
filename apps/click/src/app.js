// Click app — public, fast path.
//   GET      /:alias            click: enrich → bots → flows → landing / offer / redirect / action
//   GET      /                  the domain's index campaign (and unknown paths, with "catch 404")
//   GET      /_lp, /?_lp=1       landing → offer, same subid
//   GET      /p/:offerId/*       static files of local offers      GET /l/:landingId/*  of local landings
//   GET|POST /:key/postback      incoming postback from the CRM
import path from 'node:path';
import crypto from 'node:crypto';
import express from 'express';
import {
  buildPlaceholderContext, clickFields, commitRoute, createMemoryKv, createSubid,
  decideRoute, enrichRequest, fillPlaceholders, mapParams, mergeMappings, noGeo, pickWeighted,
  redirectResponse, renderLocalPage, resolveCap, visitorHashOf, withParams,
} from '@tracker/core';
import { clicks } from '@tracker/db';
import { createClickPipeline } from '@tracker/queue';
import { createConfigCache } from './config.js';
import { createPageCache } from './pageCache.js';
import { createPostbackHandler } from './postback.js';
import { normaliseIp, requestId } from './util.js';

const ID_RE = /^[1-9]\d{0,9}$/;
const MAX_PARAMS = 100;
const MAX_PARAM_LENGTH = 2000;
const DAY = 24 * 3600;

/** Copies query parameters, bounded in count and length. */
function collectParams(query) {
  const out = {};
  let n = 0;
  for (const [k, v] of Object.entries(query ?? {})) {
    if (n++ >= MAX_PARAMS) break;
    const val = Array.isArray(v) ? v.map((x) => String(x).slice(0, MAX_PARAM_LENGTH)) : v;
    out[k.slice(0, 100)] = typeof val === 'string' ? val.slice(0, MAX_PARAM_LENGTH) : val;
  }
  return out;
}

/** Cookies can be set by any script on the domain: a bad "%" must never break a click. */
function safeDecode(value) {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function parseCookies(header) {
  const out = {};
  for (const part of String(header ?? '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = safeDecode(part.slice(i + 1).trim());
  }
  return out;
}

/**
 * @param {object} opts
 * @param {import('pg').Pool} opts.pool
 * @param {string} opts.pagesDir         folder holding offer-<id>/ and landing-<id>/ page folders
 * @param {number} [opts.cacheTtlMs]     reload the configuration on request when older (0 in tests; never in production)
 * @param {{subscribe:Function}} [opts.bus]  "configuration changed" messages from the API
 * @param {object} [opts.clickQueue]     {clicks, lp, cache}: queued write path; null = write each click at once
 * @param {import('bullmq').Queue|null} [opts.queue]  outgoing postback queue (null = nothing is sent)
 * @param {object} [opts.kv]             uniqueness / sticky / click-limit store (Redis in production)
 * @param {{lookup:Function}} [opts.geo] GeoLite2 reader
 * @param {string} [opts.secret]         signs the landing → offer link
 */
export function createClickApp({
  pool, pagesDir, cacheTtlMs = Infinity, queue = null, kv = createMemoryKv(), geo = noGeo,
  secret = 'dev-only-secret-change-me', bus = null, clickQueue = null,
}) {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1); // Caddy in front: req.ip = visitor's real IP
  app.use(requestId);

  const config = createConfigCache(pool, { maxAgeMs: cacheTtlMs });
  bus?.subscribe((message) => config.invalidate(message));
  const pipeline = createClickPipeline({ pool, queue: clickQueue });
  const pageCache = createPageCache();
  app.locals.config = config;
  const lpKey = crypto.createHash('sha256').update(`lp:${secret}`).digest();
  const sign = (subid) => crypto.createHmac('sha256', lpKey).update(subid).digest('hex').slice(0, 8);

  // ── Static files for local offers (/p) and landings (/l) ────────────────
  function staticMount(prefix, folderPrefix) {
    const byId = new Map();
    app.use(`/${prefix}/:id`, (req, res, next) => {
      const { id } = req.params;
      if (!ID_RE.test(id)) return res.status(404).end();
      // index.html is a template with {subid}; only the click route serves it.
      if (req.path === '/' || /\/index\.html?$/i.test(req.path)) return res.status(404).end();
      let serve = byId.get(id);
      if (!serve) {
        serve = express.static(path.join(pagesDir, `${folderPrefix}-${id}`), { index: false, dotfiles: 'ignore', maxAge: '7d', fallthrough: true });
        byId.set(id, serve);
      }
      return serve(req, res, next);
    });
  }
  staticMount('p', 'offer');
  staticMount('l', 'landing');

  // ── Incoming postback ───────────────────────────────────────────────────
  const postback = createPostbackHandler(pool, { queue, kv, findClick: pipeline.find });
  const parseBody = [express.urlencoded({ extended: false, limit: '20kb' }), express.json({ limit: '20kb' })];
  app.get('/:key/postback', postback);
  app.post('/:key/postback', ...parseBody, postback);

  /** index.html of a local offer or landing, or null when no ZIP was uploaded. */
  const loadPage = (item) =>
    item.type === 'local' && item.folder ? pageCache.get(path.join(pagesDir, item.folder, 'index.html')) : Promise.resolve(null);

  const namesOf = (campaign, offer) => ({
    campaignName: campaign.name,
    offerName: offer?.name ?? '',
    sourceName: campaign.source_name ?? '',
  });

  function respondOffer(res, offer, html, ctx) {
    if (offer.type === 'redirect') {
      const r = redirectResponse(offer.redirect_type, fillPlaceholders(withParams(offer.url, offer.network_parameters), ctx));
      if (r.location) return res.redirect(r.status, r.location);
      return res.status(r.status).type('html').send(r.body);
    }
    return res.status(200).type('html').send(renderLocalPage(html, ctx, `/p/${offer.id}/`));
  }

  // ── Landing → offer ─────────────────────────────────────────────────────
  async function landingToOffer(req, res) {
    const { s, h } = req.query;
    const cookieSubid = parseCookies(req.get('cookie'))._s;
    // A tampered or missing signature falls back to the cookie.
    // The hex check keeps both buffers the same length, which timingSafeEqual requires.
    const signedOk = typeof s === 'string' && typeof h === 'string' && /^[0-9a-f]{8}$/.test(h) && crypto.timingSafeEqual(Buffer.from(h), Buffer.from(sign(s)));
    const subid = signedOk ? s : cookieSubid;
    const click = subid ? ((await pipeline.find(subid)) ?? (await clicks.findBySubid(pool, subid))) : null;
    if (!click) return res.status(404).type('text/plain').send('Not found');

    const snap = await config.current();
    const campaign = snap.byId.get(click.campaign_id);
    const flow = campaign?.flows.find((f) => f.id === click.flow_id);
    const offers = (flow?.targets ?? []).filter((t) => t.offer);
    if (!offers.length) return res.status(404).type('text/plain').send('Not found');

    const wanted = Number(req.query.offer_id);
    const chosen =
      offers.find((t) => t.offer.id === wanted) ?? offers.find((t) => t.offer.id === click.offer_id) ?? pickWeighted(offers);
    const offer = await resolveCap(chosen.offer, { getOffer: (id) => snap.offers.get(id), kv });
    if (!offer) return res.status(404).type('text/plain').send('Not found');
    let html = null;
    if (offer.type === 'local') {
      html = await loadPage(offer);
      if (html === null) return res.status(503).type('text/plain').send('Page not available');
    }
    await pipeline.landingClick(click, offer.id);

    const fields = { ...click, ip_text: click.ip_text };
    const ctx = buildPlaceholderContext({
      ...clickFields(fields, namesOf(campaign, offer)),
      offer_id: offer.id,
      params: { ...click.params, ...click.extra_params },
    });
    res.set('Cache-Control', 'no-store');
    return respondOffer(res, offer, html, ctx);
  }
  app.get('/_lp', landingToOffer);

  // ── Click ───────────────────────────────────────────────────────────────
  const hostOf = (req) => String(req.hostname ?? '').toLowerCase();
  const notFound = (res) => res.status(404).type('text/plain').send('Not found');

  /** The domain's index campaign, if it has an active one. */
  function indexCampaign(snap, domain) {
    const campaign = domain?.index_campaign_id ? snap.byId.get(domain.index_campaign_id) : null;
    return campaign?.status === 'active' ? campaign : null;
  }

  app.get('/', async (req, res) => {
    if (req.query._lp === '1') return landingToOffer(req, res);
    const snap = await config.current();
    const campaign = indexCampaign(snap, snap.domains.get(hostOf(req)));
    return campaign ? serveClick(req, res, snap, campaign) : notFound(res);
  });

  // An unknown path of a domain with "catch 404" goes to its index campaign.
  async function unknownPath(req, res) {
    // Missing page assets and browser housekeeping requests are not visitors.
    if (/^\/(p|l)\/|^\/(favicon\.ico|robots\.txt)$/.test(req.path)) return notFound(res);
    const snap = await config.current();
    const domain = snap.domains.get(hostOf(req));
    const campaign = domain?.catch_404 ? indexCampaign(snap, domain) : null;
    return campaign ? serveClick(req, res, snap, campaign) : notFound(res);
  }

  app.get('/:alias', async (req, res) => {
    const snap = await config.current();
    const campaign = snap.byRoute.get(`${hostOf(req)}\n${req.params.alias}`);
    if (!campaign) return unknownPath(req, res);
    if (campaign.status !== 'active') return notFound(res);
    return serveClick(req, res, snap, campaign);
  });

  async function serveClick(req, res, snap, campaign) {
    // The visitor: what the request tells us, plus bot check.
    const cookies = parseCookies(req.get('cookie'));
    const ip = normaliseIp(req.ip);
    const userAgent = (req.get('user-agent') ?? '').slice(0, 1000);
    const params = collectParams(req.query);
    const enriched = enrichRequest({ ip, userAgent, acceptLanguage: req.get('accept-language') }, { geo, bots: snap.botChecker });
    const firstMapping = mapParams(req.query, mergeMappings(campaign.source_mapping, campaign.campaign_mapping));

    // Uniqueness identity: IP + user agent, or a visitor cookie.
    let visitorHash = visitorHashOf(ip, userAgent);
    if (campaign.uniqueness_method === 'cookie') {
      let vid = cookies._v;
      if (!vid) {
        vid = crypto.randomUUID();
        res.append('Set-Cookie', `_v=${vid}; Path=/; Max-Age=${365 * DAY}; SameSite=Lax; HttpOnly`);
      }
      visitorHash = crypto.createHash('sha1').update(`v|${vid}`).digest('hex');
    }

    const visitor = {
      ...enriched, ip, user_agent: userAgent, referrer: req.get('referer') ?? '', params, fields: firstMapping.fields,
    };
    const route = await decideRoute({
      campaign, loadCampaign: (id) => snap.byId.get(id), visitor, kv, visitorHash,
      resolveOffer: (offer) => resolveCap(offer, { getOffer: (id) => snap.offers.get(id), kv }),
    });
    const target = route.campaign; // may differ from `campaign` after "send to campaign"

    // Load the page(s) before recording the click, so a missing upload doesn't create clicks.
    let landingHtml = null;
    let offerHtml = null;
    if (route.kind === 'page') {
      if (route.landing?.type === 'local') landingHtml = await loadPage(route.landing);
      if (route.offer?.type === 'local') offerHtml = await loadPage(route.offer);
      const missing = (route.landing?.type === 'local' && landingHtml === null) || (!route.landing && route.offer?.type === 'local' && offerHtml === null);
      if (missing) {
        console.error(`[click] ${req.id} campaign ${target.id}: page has no uploaded files`);
        return res.status(503).type('text/plain').send('Page not available');
      }
    }

    // Parameter mapping of the campaign that finally serves the click.
    const mapped = target.id === campaign.id ? firstMapping : mapParams(req.query, mergeMappings(target.source_mapping, target.campaign_mapping));
    const unique = await commitRoute({ route, kv, visitorHash });
    const click = {
      subid: createSubid(),
      campaignId: target.id,
      offerId: route.offer?.id ?? null,
      sourceId: target.source_id,
      ip,
      userAgent: userAgent || null,
      referrer: (req.get('referer') ?? '').slice(0, 2000) || null,
      params,
      fields: mapped.fields,
      extra: mapped.extra,
      unresolved: mapped.unresolved,
      visitor: enriched,
      flowId: route.flow?.id ?? null,
      landingId: route.landing?.id ?? null,
      unique,
      routeReason: route.trail.length > 1 ? `${route.reason} via ${route.trail.join('>')}` : route.reason,
    };
    await pipeline.record(clicks.toRow(click));

    const base = clickFields({ ...click, ip_text: ip }, namesOf(target, route.offer));
    const ctxFor = (extra = {}) => buildPlaceholderContext({ ...base, ...extra, params: { ...params, ...click.extra } });
    res.set('Cache-Control', 'no-store');

    switch (route.kind) {
      case 'redirect':
        return res.redirect(302, fillPlaceholders(route.url, ctxFor()));
      case 'text':
        return res.status(200).type('text/plain').send(route.text);
      case 'html':
        return res.status(200).type('html').send(route.html);
      case 'page': {
        if (!route.landing) return respondOffer(res, route.offer, offerHtml, ctxFor());
        res.append('Set-Cookie', `_s=${click.subid}; Path=/; Max-Age=${DAY}; SameSite=Lax; HttpOnly`);
        const rel = `/_lp?s=${click.subid}&h=${sign(click.subid)}`;
        const ctx = ctxFor({ offer: route.landing.type === 'local' ? rel : `${req.protocol}://${req.get('host')}${rel}` });
        if (route.landing.type === 'redirect') return res.redirect(302, fillPlaceholders(route.landing.url, ctx));
        return res.status(200).type('html').send(renderLocalPage(landingHtml, ctx, `/l/${route.landing.id}/`));
      }
      default:
        return notFound(res);
    }
  }

  app.use((req, res) => (req.method === 'GET' ? unknownPath(req, res) : notFound(res)));

  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, next) => {
    console.error(`[click] ${req.id} ${req.method} ${req.originalUrl}`, err);
    if (res.headersSent) return;
    res.status(err.status && err.status < 500 ? err.status : 500).type('text/plain').send('Server error');
  });

  return app;
}
