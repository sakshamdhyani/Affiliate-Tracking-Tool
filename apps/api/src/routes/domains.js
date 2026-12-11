// Domains (release plan v0.4): add, edit, check DNS/SSL, and Caddy's on-demand SSL question.
import express from 'express';
import { z } from 'zod';
import { inspectDomain } from '@tracker/core';
import { SYSTEM, campaigns, domains } from '@tracker/db';
import { HttpError, notFound, parse, parseId } from '../lib/http.js';

const domainSchema = z.object({
  host: z
    .string()
    .trim()
    .toLowerCase()
    .max(253)
    .regex(/^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/, 'Use a host name such as track.example.com'),
  index_campaign_id: z.number().int().positive().nullable().optional(),
  catch_404: z.boolean().default(false),
});

export function domainsRouter({ pool, cfg, inspect = inspectDomain }) {
  const router = express.Router();

  async function values(body) {
    const d = parse(domainSchema, body ?? {});
    if (d.index_campaign_id && !(await campaigns.get(pool, SYSTEM, d.index_campaign_id))) {
      throw new HttpError(400, 'index_campaign_id: unknown campaign');
    }
    if (d.catch_404 && !d.index_campaign_id) throw new HttpError(400, 'catch_404: choose an index campaign first');
    return { host: d.host, indexCampaignId: d.index_campaign_id ?? null, catch404: d.catch_404 };
  }

  async function existing(req) {
    const domain = await domains.get(pool, parseId(req.params.id));
    if (!domain) throw notFound('Domain not found');
    return domain;
  }

  router.get('/', async (req, res) => {
    const items = await domains.list(pool);
    if (req.scope.role !== 'admin') return res.json({ items: items.map(({ id, host, is_admin }) => ({ id, host, is_admin })) });
    res.json({ items, server_ip: cfg.SERVER_IP ?? null });
  });

  router.post('/', async (req, res) => {
    res.status(201).json(await domains.create(pool, await values(req.body)));
  });

  router.put('/:id', async (req, res) => {
    const domain = await existing(req);
    if (domain.is_admin) throw new HttpError(400, 'The admin domain is set up on the server, not here');
    res.json(await domains.update(pool, domain.id, await values(req.body)));
  });

  router.post('/:id/check', async (req, res) => {
    const domain = await existing(req);
    res.json(await domains.setStatus(pool, domain.id, await inspect(domain.host, { serverIp: cfg.SERVER_IP })));
  });

  router.delete('/:id', async (req, res) => {
    const domain = await existing(req);
    if (domain.is_admin) throw new HttpError(400, 'The admin domain cannot be deleted');
    const { rows } = await pool.query('SELECT count(*)::int AS n FROM campaigns WHERE domain_id = $1', [domain.id]);
    if (rows[0].n) throw new HttpError(409, `Domain is used by ${rows[0].n} campaign(s); move them first`);
    await domains.remove(pool, domain.id);
    res.status(204).end();
  });

  return router;
}

/** GET /internal/domain-allowed?domain= — Caddy asks before requesting a certificate. */
export function domainAllowed({ pool }) {
  return async (req, res) => {
    const host = typeof req.query.domain === 'string' ? req.query.domain : '';
    const known = host ? await domains.findByHost(pool, host) : null;
    res.status(known ? 200 : 404).end();
  };
}
