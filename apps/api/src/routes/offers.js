import os from 'node:os';
import fs from 'node:fs/promises';
import path from 'node:path';
import express from 'express';
import multer from 'multer';
import { z } from 'zod';
import { offers, domains } from '@tracker/db';
import { buildPlaceholderContext, fillPlaceholders, renderLocalPage, setCapCounter } from '@tracker/core';
import { HttpError, notFound, parse, parseId } from '../lib/http.js';
import { extractOfferZip, removeOfferFolder, ZipError } from '../lib/zip.js';
import { origin } from '../lib/urls.js';
import { currency } from '../lib/schemas.js';

const MAX_ZIP_BYTES = 50 * 1024 * 1024;
const PREVIEW_SUBID = 'previewsubid'; // 12 characters, like a real subid

function isTimeZone(tz) {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

const offerSchema = z
  .object({
    name: z.string().trim().min(1, 'Name is required').max(200),
    type: z.enum(['local', 'redirect']),
    url: z.string().trim().max(2000).optional().nullable(),
    default_revenue: z.number().min(0).max(1e9).nullable().optional(),
    default_revenue_currency: currency.nullable().optional(),
    cap_daily: z.number().int().positive().max(1e9).nullable().optional(),
    cap_timezone: z.string().max(64).refine(isTimeZone, 'Unknown time zone').optional(),
    alt_offer_id: z.number().int().positive().nullable().optional(),
  })
  .superRefine((v, ctx) => {
    if (v.type === 'redirect') {
      if (!v.url) return ctx.addIssue({ code: 'custom', path: ['url'], message: 'URL is required for a redirect offer' });
      if (!/^https?:\/\/\S+$/i.test(v.url)) {
        ctx.addIssue({ code: 'custom', path: ['url'], message: 'URL must start with http:// or https://' });
      }
    }
  });

export function offersRouter({ pool, cfg, kv }) {
  const router = express.Router();

  async function checkAlternative(data, id) {
    if (!data.alt_offer_id) return;
    if (data.alt_offer_id === id) throw new HttpError(400, 'alt_offer_id: an offer cannot be its own alternative');
    if (!(await offers.get(pool, data.alt_offer_id))) throw new HttpError(400, 'alt_offer_id: unknown offer');
  }

  // A cap set during the day must count the conversions already received.
  async function syncCap(id) {
    for (const offer of await offers.capUsage(pool, id)) if (kv) await setCapCounter(kv, offer);
  }
  const upload = multer({
    dest: path.join(os.tmpdir(), 'tracker-uploads'),
    limits: { fileSize: MAX_ZIP_BYTES, files: 1 },
  });

  router.get('/', async (req, res) => {
    res.json({ items: await offers.list(pool) });
  });

  router.post('/', async (req, res) => {
    const data = parse(offerSchema, req.body ?? {});
    await checkAlternative(data, null);
    res.status(201).json(await offers.create(pool, data));
  });

  router.get('/:id', async (req, res) => {
    const offer = await offers.get(pool, parseId(req.params.id));
    if (!offer) throw notFound('Offer not found');
    res.json(offer);
  });

  router.put('/:id', async (req, res) => {
    const id = parseId(req.params.id);
    const data = parse(offerSchema, req.body ?? {});
    const before = await offers.get(pool, id);
    if (!before) throw notFound('Offer not found');
    await checkAlternative(data, id);
    const offer = await offers.update(pool, id, data);
    await syncCap(id);
    if (before.type === 'local' && data.type === 'redirect') await removeOfferFolder(cfg.PAGES_DIR, id);
    res.json(offer);
  });

  router.delete('/:id', async (req, res) => {
    const id = parseId(req.params.id);
    if (!(await offers.get(pool, id))) throw notFound('Offer not found');
    const used = await offers.countCampaigns(pool, id);
    if (used) throw new HttpError(409, `Offer is used by ${used} campaign(s); change them first`);
    await offers.remove(pool, id);
    await removeOfferFolder(cfg.PAGES_DIR, id);
    res.json({ ok: true });
  });

  router.post('/:id/upload', upload.single('file'), async (req, res) => {
    const id = parseId(req.params.id);
    const file = req.file;
    try {
      const offer = await offers.get(pool, id);
      if (!offer) throw notFound('Offer not found');
      if (offer.type !== 'local') throw new HttpError(400, 'Only local offers take a ZIP upload');
      if (!file) throw new HttpError(400, 'Attach the ZIP as form field "file"');
      let result;
      try {
        result = await extractOfferZip(file.path, cfg.PAGES_DIR, id);
      } catch (err) {
        if (err instanceof ZipError) throw new HttpError(400, err.message);
        throw err;
      }
      const updated = await offers.setFolder(pool, id, result.folder);
      res.json({ offer: updated, files: result.files, warnings: result.warnings });
    } finally {
      if (file) await fs.rm(file.path, { force: true });
    }
  });

  // Opens the page as a visitor would see it, with a sample subid.
  router.get('/:id/preview', async (req, res) => {
    const offer = await offers.get(pool, parseId(req.params.id));
    if (!offer) throw notFound('Offer not found');
    const ctx = buildPlaceholderContext({ subid: PREVIEW_SUBID, campaign_id: 0, offer_id: offer.id, params: req.query });
    if (offer.type === 'redirect') return res.redirect(302, fillPlaceholders(offer.url, ctx));

    if (!offer.folder) throw new HttpError(404, 'No ZIP uploaded for this offer yet');
    let html;
    try {
      html = await fs.readFile(path.join(cfg.PAGES_DIR, offer.folder, 'index.html'), 'utf8');
    } catch {
      throw new HttpError(404, 'Page files are missing; upload the ZIP again');
    }
    const tracking = await domains.firstTracking(pool);
    const base = tracking ? `${origin(cfg, tracking.host)}/p/${offer.id}/` : `/p/${offer.id}/`;
    // Sandboxed: the page's scripts cannot reach the panel's cookies or API.
    res
      .set('Content-Security-Policy', 'sandbox allow-scripts allow-forms allow-popups')
      .set('Cache-Control', 'no-store')
      .type('html')
      .send(renderLocalPage(html, ctx, base));
  });

  return router;
}
