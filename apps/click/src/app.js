// Click app — public, fast path.
//   GET      /:alias            click: record + serve the campaign's offer
//   GET      /p/:offerId/*       static files of local pages
//   GET|POST /:key/postback      incoming postback from the CRM
import path from 'node:path';
import express from 'express';
import {
  createSubid, buildPlaceholderContext, fillPlaceholders, renderLocalPage,
  clickFields, mapParams, mergeMappings,
} from '@tracker/core';
import { clicks } from '@tracker/db';
import { createCampaignCache } from './campaignCache.js';
import { createPageCache } from './pageCache.js';
import { createPostbackHandler } from './postback.js';
import { normaliseIp, requestId } from './util.js';

const OFFER_ID_RE = /^[1-9]\d{0,9}$/;
const MAX_PARAMS = 100;
const MAX_PARAM_LENGTH = 2000;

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

/**
 * @param {object} opts
 * @param {import('pg').Pool} opts.pool
 * @param {string} opts.pagesDir         folder holding offer-<id>/ page folders
 * @param {number} [opts.cacheTtlMs]     campaign cache expiry
 * @param {import('bullmq').Queue|null} [opts.queue]  outgoing postback queue (null = nothing is sent)
 */
export function createClickApp({ pool, pagesDir, cacheTtlMs = 30_000, queue = null }) {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1); // Caddy in front: req.ip = visitor's real IP
  app.use(requestId);

  const campaignCache = createCampaignCache(pool, { ttlMs: cacheTtlMs });
  const pageCache = createPageCache();
  app.locals.campaignCache = campaignCache;

  // ── Static files for local pages ────────────────────────────────────────
  const staticByOffer = new Map();
  app.use('/p/:offerId', (req, res, next) => {
    const { offerId } = req.params;
    if (!OFFER_ID_RE.test(offerId)) return res.status(404).end();
    // index.html is a template with {subid}; only the click route serves it.
    if (req.path === '/' || /\/index\.html?$/i.test(req.path)) return res.status(404).end();
    let serve = staticByOffer.get(offerId);
    if (!serve) {
      serve = express.static(path.join(pagesDir, `offer-${offerId}`), {
        index: false,
        dotfiles: 'ignore',
        maxAge: '7d',
        fallthrough: true,
      });
      staticByOffer.set(offerId, serve);
    }
    return serve(req, res, next);
  });

  // ── Incoming postback ───────────────────────────────────────────────────
  const postback = createPostbackHandler(pool, { queue });
  const parseBody = [express.urlencoded({ extended: false, limit: '20kb' }), express.json({ limit: '20kb' })];
  app.get('/:key/postback', postback);
  app.post('/:key/postback', ...parseBody, postback);

  // ── Click ───────────────────────────────────────────────────────────────
  app.get('/:alias', async (req, res) => {
    const host = req.hostname;
    const campaign = host ? await campaignCache.get(host, req.params.alias) : null;
    if (!campaign || campaign.status !== 'active') return res.status(404).type('text/plain').send('Not found');

    // Load the page before recording the click, so a missing upload doesn't create clicks.
    let html = null;
    if (campaign.offer_type === 'local') {
      if (campaign.offer_folder) {
        html = await pageCache.get(path.join(pagesDir, campaign.offer_folder, 'index.html'));
      }
      if (html === null) {
        console.error(`[click] ${req.id} offer ${campaign.offer_id} has no uploaded page`);
        return res.status(503).type('text/plain').send('Page not available');
      }
    }

    // Parameter mapping: source default, campaign override (release plan v0.2).
    const mapping = mergeMappings(campaign.source_mapping, campaign.campaign_mapping);
    const mapped = mapParams(req.query, mapping);
    const click = {
      subid: createSubid(),
      campaignId: campaign.id,
      offerId: campaign.offer_id,
      sourceId: campaign.source_id,
      ip: normaliseIp(req.ip),
      userAgent: (req.get('user-agent') ?? '').slice(0, 1000) || null,
      referrer: (req.get('referer') ?? '').slice(0, 2000) || null,
      params: collectParams(req.query),
      fields: mapped.fields,
      extra: mapped.extra,
      unresolved: mapped.unresolved,
    };
    await clicks.insert(pool, click);

    const ctx = buildPlaceholderContext({
      ...clickFields(click, {
        campaignName: campaign.name,
        offerName: campaign.offer_name,
        sourceName: campaign.source_name ?? '',
      }),
      params: { ...click.params, ...click.extra },
    });

    res.set('Cache-Control', 'no-store');
    if (campaign.offer_type === 'redirect') {
      return res.redirect(302, fillPlaceholders(campaign.offer_url, ctx));
    }
    return res
      .status(200)
      .type('html')
      .send(renderLocalPage(html, ctx, `/p/${campaign.offer_id}/`));
  });

  app.use((req, res) => res.status(404).type('text/plain').send('Not found'));

  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, next) => {
    console.error(`[click] ${req.id} ${req.method} ${req.originalUrl}`, err);
    if (res.headersSent) return;
    res.status(err.status && err.status < 500 ? err.status : 500).type('text/plain').send('Server error');
  });

  return app;
}
