import express from 'express';
import { z } from 'zod';
import { STATUSES } from '@tracker/core';
import { conversionTypes, withTransaction } from '@tracker/db';
import { parse } from '../lib/http.js';

// PUT body: { lead: ["sale","rejected","trash"], sale: ["rejected"], ... } — allowed next statuses.
const schema = z.object(Object.fromEntries(STATUSES.map((s) => [s, z.array(z.enum(STATUSES)).optional()])));

export function conversionTypesRouter({ pool }) {
  const router = express.Router();

  router.get('/', async (req, res) => res.json({ items: await conversionTypes.list(pool) }));

  router.put('/', async (req, res) => {
    const body = parse(schema, req.body ?? {});
    await withTransaction(pool, async (tx) => {
      for (const [status, next] of Object.entries(body)) {
        if (next) await conversionTypes.setNextStatuses(tx, status, [...new Set(next.filter((n) => n !== status))]);
      }
    });
    res.json({ items: await conversionTypes.list(pool) });
  });

  return router;
}
