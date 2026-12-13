// /api/networks and /api/groups (release plan v1.7). Everyone in the panel reads; only admins write (adminWrites).
import express from 'express';
import { z } from 'zod';
import { networks } from '@tracker/db';
import { HttpError, notFound, parse, parseId } from '../lib/http.js';

const networkSchema = z.object({
  name: z.string().trim().min(1, 'Name is required').max(200),
  offer_parameters: z.string().trim().max(1000).regex(/^[^\s#]*$/, 'No spaces or # in the parameters').optional().default(''),
  notes: z.string().max(2000).optional().default(''),
});
const groupSchema = z.object({ name: z.string().trim().max(100).default('') });

export function networksRouter({ pool }) {
  const router = express.Router();
  const unique = (err) => {
    if (err.code === '23505') throw new HttpError(409, 'A network with this name already exists');
    throw err;
  };

  router.get('/', async (_req, res) => res.json({ items: await networks.list(pool) }));

  router.post('/', async (req, res) => {
    const data = parse(networkSchema, req.body ?? {});
    res.status(201).json(await networks.create(pool, data).catch(unique));
  });

  router.put('/:id', async (req, res) => {
    const row = await networks.update(pool, parseId(req.params.id), parse(networkSchema, req.body ?? {})).catch(unique);
    if (!row) throw notFound('Network not found');
    res.json(row);
  });

  router.delete('/:id', async (req, res) => {
    if (!(await networks.remove(pool, parseId(req.params.id)))) throw notFound('Network not found');
    res.json({ ok: true });
  });

  return router;
}

export function groupsRouter({ pool }) {
  const router = express.Router();
  router.get('/', async (_req, res) => res.json({ items: await networks.listGroups(pool) }));
  router.put('/:entity/:id', async (req, res) => {
    const { entity } = req.params;
    if (!networks.GROUP_ENTITIES.includes(entity)) throw notFound('Unknown kind of record');
    const id = parseId(req.params.id);
    const { name } = parse(groupSchema, req.body ?? {});
    if (!(await networks.exists(pool, entity, id))) throw notFound('Record not found');
    res.json({ name: await networks.setGroup(pool, entity, id, name) });
  });
  return router;
}
