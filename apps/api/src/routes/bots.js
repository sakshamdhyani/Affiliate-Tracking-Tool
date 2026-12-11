// Bot lists (release plan v0.3): own IPs/ranges, user-agent patterns, and the empty-UA switch.
import express from 'express';
import { z } from 'zod';
import { parseRange } from '@tracker/core';
import { bots, settings } from '@tracker/db';
import { HttpError, notFound, parse, parseId } from '../lib/http.js';

const MAX_BULK = 5000;

/** "1.2.3.4" → "1.2.3.4/32", validates ranges; returns null when invalid. */
function normaliseRange(text) {
  const r = parseRange(text);
  if (!r) return null;
  return String(text).includes('/') ? String(text).trim() : `${String(text).trim()}/${r[1]}`;
}

const ipSchema = z.object({ range: z.string().trim().min(1).max(64), note: z.string().trim().max(200).optional() });
const uaSchema = z.object({ pattern: z.string().trim().min(2, 'At least 2 characters').max(200), note: z.string().trim().max(200).optional() });

export function botsRouter({ pool }) {
  const router = express.Router();

  router.get('/ips', async (req, res) => res.json({ items: await bots.listIps(pool) }));

  router.post('/ips', async (req, res) => {
    const d = parse(ipSchema, req.body ?? {});
    const range = normaliseRange(d.range);
    if (!range) throw new HttpError(400, 'range: not a valid IP address or CIDR range');
    const added = await bots.addIps(pool, [{ range, note: d.note }]);
    if (!added) throw new HttpError(409, 'This range is already in the list');
    res.status(201).json({ items: await bots.listIps(pool) });
  });

  // One range or address per line; "# note" after the range is kept as the note.
  router.post('/ips/bulk', async (req, res) => {
    const { text } = parse(z.object({ text: z.string().max(500_000) }), req.body ?? {});
    const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    if (lines.length > MAX_BULK) throw new HttpError(400, `Too many lines (max ${MAX_BULK})`);
    const items = [];
    const invalid = [];
    for (const [i, line] of lines.entries()) {
      const [rangePart, ...note] = line.split('#');
      const range = normaliseRange(rangePart.trim());
      if (range) items.push({ range, note: note.join('#').trim() || null });
      else invalid.push({ line: i + 1, text: line.slice(0, 80) });
    }
    const added = await bots.addIps(pool, items);
    res.json({ added, duplicates: items.length - added, invalid });
  });

  router.delete('/ips/:id', async (req, res) => {
    if (!(await bots.removeIp(pool, parseId(req.params.id)))) throw notFound('Entry not found');
    res.status(204).end();
  });

  router.get('/user-agents', async (req, res) => res.json({ items: await bots.listUserAgents(pool) }));

  router.post('/user-agents', async (req, res) => {
    const created = await bots.addUserAgent(pool, parse(uaSchema, req.body ?? {}));
    if (!created) throw new HttpError(409, 'This pattern is already in the list');
    res.status(201).json(created);
  });

  router.delete('/user-agents/:id', async (req, res) => {
    if (!(await bots.removeUserAgent(pool, parseId(req.params.id)))) throw notFound('Entry not found');
    res.status(204).end();
  });

  router.get('/settings', async (req, res) => {
    res.json({ empty_ua_is_bot: (await settings.get(pool, 'empty_ua_is_bot')) !== 'false' });
  });

  router.put('/settings', async (req, res) => {
    const d = parse(z.object({ empty_ua_is_bot: z.boolean() }), req.body ?? {});
    await settings.set(pool, 'empty_ua_is_bot', String(d.empty_ua_is_bot));
    res.json({ empty_ua_is_bot: d.empty_ua_is_bot });
  });

  return router;
}
