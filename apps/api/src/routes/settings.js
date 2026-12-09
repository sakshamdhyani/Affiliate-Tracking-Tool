// GET/PUT /api/settings — postback key and admin details; GET /api/domains.
import express from 'express';
import bcrypt from 'bcrypt';
import { z } from 'zod';
import { createSecretKey } from '@tracker/core';
import { domains, settings, users } from '@tracker/db';
import { BCRYPT_COST } from '../auth.js';
import { HttpError, parse } from '../lib/http.js';
import { postbackUrl } from '../lib/urls.js';

const updateSchema = z
  .object({
    regenerate_postback_key: z.boolean().optional(),
    email: z.string().trim().email().max(254).optional(),
    current_password: z.string().max(200).optional(),
    new_password: z.string().min(10, 'Password must be at least 10 characters').max(200).optional(),
  })
  .superRefine((v, ctx) => {
    if (v.new_password && !v.current_password) {
      ctx.addIssue({ code: 'custom', path: ['current_password'], message: 'Current password is required to set a new one' });
    }
  });

async function view(pool, cfg, user) {
  const key = await settings.get(pool, 'postback_key');
  const tracking = await domains.firstTracking(pool);
  return {
    postback_key: key,
    postback_url: tracking ? postbackUrl(cfg, tracking.host, key) : null,
    admin: { id: user.id, email: user.email },
  };
}

export function settingsRouter({ pool, cfg }) {
  const router = express.Router();

  router.get('/', async (req, res) => {
    res.json(await view(pool, cfg, req.user));
  });

  router.put('/', async (req, res) => {
    const data = parse(updateSchema, req.body ?? {});
    let user = req.user;

    if (data.new_password || data.email) {
      // Changing credentials needs the current password.
      if (data.new_password || (data.email && data.email.toLowerCase() !== user.email.toLowerCase())) {
        const full = await users.findByEmail(pool, user.email);
        const ok = data.current_password && (await bcrypt.compare(data.current_password, full.password_hash));
        if (!ok) throw new HttpError(403, 'Current password is wrong');
      }
      if (data.new_password) {
        await users.updatePassword(pool, user.id, await bcrypt.hash(data.new_password, BCRYPT_COST));
      }
      if (data.email) user = (await users.updateEmail(pool, user.id, data.email)) ?? user;
    }
    if (data.regenerate_postback_key) {
      await settings.set(pool, 'postback_key', createSecretKey(16));
    }
    res.json(await view(pool, cfg, user));
  });

  return router;
}

export function domainsRouter({ pool }) {
  const router = express.Router();
  router.get('/', async (req, res) => {
    res.json({ items: await domains.list(pool) });
  });
  return router;
}
