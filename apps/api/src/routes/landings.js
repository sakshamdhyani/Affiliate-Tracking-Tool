import os from 'node:os';
import fs from 'node:fs/promises';
import path from 'node:path';
import express from 'express';
import multer from 'multer';
import { z } from 'zod';
import { buildPlaceholderContext, fillPlaceholders, renderLocalPage } from '@tracker/core';
import { domains, landings } from '@tracker/db';
import { HttpError, notFound, parse, parseId } from '../lib/http.js';
import { extractLandingZip, removeLandingFolder, ZipError } from '../lib/zip.js';
import { origin } from '../lib/urls.js';

const MAX_ZIP_BYTES = 50 * 1024 * 1024;
const PREVIEW_SUBID = 'previewsubid';

const landingSchema = z
  .object({
    name: z.string().trim().min(1, 'Name is required').max(200),
    type: z.enum(['local', 'redirect']),
    url: z.string().trim().max(2000).optional().nullable(),
  })
  .superRefine((v, ctx) => {
    if (v.type === 'redirect') {
      if (!v.url) return ctx.addIssue({ code: 'custom', path: ['url'], message: 'URL is required for a redirect landing' });
      if (!/^https?:\/\/\S+$/i.test(v.url)) ctx.addIssue({ code: 'custom', path: ['url'], message: 'URL must start with http:// or https://' });
    }
  });

export function landingsRouter({ pool, cfg }) {
  const router = express.Router();
  const upload = multer({ dest: path.join(os.tmpdir(), 'tracker-uploads'), limits: { fileSize: MAX_ZIP_BYTES, files: 1 } });

  async function visible(req) {
    const landing = await landings.get(pool, req.scope, parseId(req.params.id));
    if (!landing) throw notFound('Landing not found');
    return landing;
  }

  async function editable(req) {
    const landing = await visible(req);
    if (!landing.editable) throw new HttpError(403, 'You can only change landings you created');
    return landing;
  }

  router.get('/', async (req, res) => res.json({ items: await landings.list(pool, req.scope) }));

  router.post('/', async (req, res) => {
    res.status(201).json(await landings.create(pool, req.scope, parse(landingSchema, req.body ?? {})));
  });

  router.get('/:id', async (req, res) => res.json(await visible(req)));

  router.put('/:id', async (req, res) => {
    const data = parse(landingSchema, req.body ?? {});
    const before = await editable(req);
    const { id } = before;
    const updated = await landings.update(pool, id, data);
    if (before.type === 'local' && data.type === 'redirect') await removeLandingFolder(cfg.PAGES_DIR, id);
    res.json(updated);
  });

  router.delete('/:id', async (req, res) => {
    const { id } = await editable(req);
    // flow_targets references the landing: the database refuses (409) while a flow uses it.
    await landings.remove(pool, id);
    await removeLandingFolder(cfg.PAGES_DIR, id);
    res.json({ ok: true });
  });

  router.post('/:id/upload', upload.single('file'), async (req, res) => {
    const id = parseId(req.params.id);
    const file = req.file;
    try {
      const landing = await editable(req);
      if (landing.type !== 'local') throw new HttpError(400, 'Only local landings take a ZIP upload');
      if (!file) throw new HttpError(400, 'Attach the ZIP as form field "file"');
      let result;
      try {
        result = await extractLandingZip(file.path, cfg.PAGES_DIR, id);
      } catch (err) {
        if (err instanceof ZipError) throw new HttpError(400, err.message);
        throw err;
      }
      res.json({ landing: await landings.setFolder(pool, id, result.folder), files: result.files, warnings: result.warnings });
    } finally {
      if (file) await fs.rm(file.path, { force: true });
    }
  });

  // Opens the page as a visitor would see it; {offer} points nowhere real.
  router.get('/:id/preview', async (req, res) => {
    const landing = await visible(req);
    if (landing.type === 'redirect' && !landing.editable) throw new HttpError(403, 'The URL of another person\'s landing is not shown');
    const ctx = buildPlaceholderContext({ subid: PREVIEW_SUBID, campaign_id: 0, offer: '#offer-link', params: req.query });
    if (landing.type === 'redirect') return res.redirect(302, fillPlaceholders(landing.url, ctx));
    if (!landing.folder) throw new HttpError(404, 'No ZIP uploaded for this landing yet');
    let html;
    try {
      html = await fs.readFile(path.join(cfg.PAGES_DIR, landing.folder, 'index.html'), 'utf8');
    } catch {
      throw new HttpError(404, 'Page files are missing; upload the ZIP again');
    }
    const tracking = await domains.firstTracking(pool);
    const base = tracking ? `${origin(cfg, tracking.host)}/l/${landing.id}/` : `/l/${landing.id}/`;
    res
      .set('Content-Security-Policy', 'sandbox allow-scripts allow-forms allow-popups')
      .set('Cache-Control', 'no-store')
      .type('html')
      .send(renderLocalPage(html, ctx, base));
  });

  return router;
}
