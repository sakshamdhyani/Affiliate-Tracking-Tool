// Users, audit log, Telegram alerts and page monitors (release plan v0.5).
import express from 'express';
import bcrypt from 'bcrypt';
import { z } from 'zod';
import { encryptSecret, decryptSecret, temporaryPassword, ROLES } from '@tracker/core';
import {
  ALERT_TYPES, SYSTEM, audit, campaigns, flows, getAlertSettings, monitors, offers, saveAlertSettings,
  sendTelegram, sources, users,
} from '@tracker/db';
import { BCRYPT_COST } from '../auth.js';
import { HttpError, notFound, parse, parseId } from '../lib/http.js';
import { date, optionalId, page } from '../lib/schemas.js';

// ── Users (admin) ──────────────────────────────────────────────

const userSchema = z.object({
  email: z.string().trim().email().max(254),
  role: z.enum(ROLES),
  source_id: z.coerce.number().int().positive().nullable().optional(),
  can_see_revenue: z.boolean().default(false),
  active: z.boolean().default(true),
});

export function usersRouter({ pool }) {
  const router = express.Router();

  async function values(body) {
    const d = parse(userSchema, body ?? {});
    if (d.role === 'affiliate') {
      if (!d.source_id) throw new HttpError(400, 'source_id: choose the source this affiliate sees');
      if (!(await sources.get(pool, SYSTEM, d.source_id))) throw new HttpError(400, 'source_id: source not found');
    }
    return {
      email: d.email,
      role: d.role,
      sourceId: d.role === 'affiliate' ? d.source_id : null,
      canSeeRevenue: d.role === 'buyer' && d.can_see_revenue,
      active: d.active,
    };
  }

  async function existing(req) {
    const user = await users.findById(pool, parseId(req.params.id));
    if (!user) throw notFound('User not found');
    return user;
  }

  const view = ({ session_version, ...u }) => u;
  const temporary = async () => {
    const password = temporaryPassword();
    return { password, hash: await bcrypt.hash(password, BCRYPT_COST) };
  };

  router.get('/', async (req, res) => res.json({ items: await users.list(pool) }));

  // The temporary password is shown once; the user must change it at first login.
  router.post('/', async (req, res) => {
    const data = await values(req.body);
    if (await users.findByEmail(pool, data.email)) throw new HttpError(409, 'email: already used');
    const { password, hash } = await temporary();
    const user = await users.create(pool, { ...data, passwordHash: hash, mustChangePassword: true });
    res.status(201).json({ user: view(user), temporary_password: password });
  });

  router.put('/:id', async (req, res) => {
    const user = await existing(req);
    const data = await values(req.body);
    if (user.id === req.user.id && (!data.active || data.role !== 'admin')) {
      throw new HttpError(400, 'You cannot deactivate or demote your own account');
    }
    res.json(view(await users.update(pool, user.id, data)));
  });

  router.post('/:id/reset-password', async (req, res) => {
    const user = await existing(req);
    if (user.id === req.user.id) throw new HttpError(400, 'Change your own password under Settings');
    const { password, hash } = await temporary();
    await users.updatePassword(pool, user.id, hash, { mustChange: true });
    res.json({ temporary_password: password });
  });

  return router;
}

// ── Audit log (admin) ──────────────────────────────────────────

export function auditRouter({ pool, cfg }) {
  const router = express.Router();
  const query = z.object({ user_id: optionalId, entity: z.string().max(40).optional(), from: date, to: date, page });
  router.get('/', async (req, res) => {
    const q = parse(query, req.query);
    res.json(await audit.list(pool, { userId: q.user_id, entity: q.entity || undefined, from: q.from, to: q.to, tz: cfg.REPORT_TZ, page: q.page }));
  });
  return router;
}

// ── Telegram alerts (admin) ────────────────────────────────────

const alertSchema = z.object({
  // Left out = keep the stored token; null or "" = remove it.
  telegram_bot_token: z.string().trim().regex(/^(\d+:[A-Za-z0-9_-]{20,})?$/, 'This does not look like a bot token').nullable().optional(),
  chat_ids: z.array(z.string().trim().regex(/^(-?\d+|@[A-Za-z0-9_]{5,})$/, 'Use a numeric chat ID or @channelname')).max(20).default([]),
  enabled: z.partialRecord(z.enum(ALERT_TYPES), z.boolean()).default({}),
});

export function alertsRouter({ pool, cfg, telegram = sendTelegram }) {
  const router = express.Router();

  async function view() {
    const s = await getAlertSettings(pool);
    return { has_token: Boolean(s.telegram_bot_token), chat_ids: s.chat_ids, enabled: s.enabled, types: ALERT_TYPES, app_key_set: Boolean(cfg.APP_KEY) };
  }

  router.get('/settings', async (req, res) => res.json(await view()));

  router.put('/settings', async (req, res) => {
    const d = parse(alertSchema, req.body ?? {});
    if (d.telegram_bot_token && !cfg.APP_KEY) throw new HttpError(400, 'Set APP_KEY in .env first: it encrypts the bot token');
    let token;
    if (d.telegram_bot_token !== undefined) token = d.telegram_bot_token ? encryptSecret(d.telegram_bot_token, cfg.APP_KEY) : null;
    await saveAlertSettings(pool, { token, chatIds: d.chat_ids, enabled: d.enabled });
    res.json(await view());
  });

  // Sends a test message of one alert type to every chat, ignoring the 15-minute rule.
  router.post('/test', async (req, res) => {
    const { type } = parse(z.object({ type: z.enum(ALERT_TYPES).default('worker_down') }), req.body ?? {});
    const s = await getAlertSettings(pool);
    if (!s.telegram_bot_token || !s.chat_ids.length) throw new HttpError(400, 'Save a bot token and at least one chat ID first');
    let token;
    try {
      token = decryptSecret(s.telegram_bot_token, cfg.APP_KEY);
    } catch {
      throw new HttpError(400, 'The stored token cannot be read (APP_KEY changed). Enter it again.');
    }
    const results = [];
    for (const chatId of s.chat_ids) {
      results.push({ chat_id: chatId, ...(await telegram({ token, chatId, text: `Test alert from the tracker (${type.replaceAll('_', ' ')})` })) });
    }
    res.json({ results });
  });

  return router;
}

// ── Page monitors (admin; buyers for their own flows and offers) ─

const httpUrl = z.string().trim().max(2000).regex(/^https?:\/\/\S+$/i, 'Must start with http:// or https://');

const monitorSchema = z
  .object({
    flow_id: z.coerce.number().int().positive().nullable().optional(),
    offer_id: z.coerce.number().int().positive().nullable().optional(),
    url: httpUrl,
    check_type: z.enum(['status_200', 'contains', 'not_contains']),
    check_value: z.string().max(500).nullable().optional(),
    interval_min: z.union([z.literal(5), z.literal(15), z.literal(60)]).default(5),
    action: z.enum(['alert', 'flow_off', 'switch_offer']).default('alert'),
    webhook_url: httpUrl.nullable().optional().or(z.literal('').transform(() => null)),
    active: z.boolean().default(true),
  })
  .superRefine((m, ctx) => {
    const bad = (path, message) => ctx.addIssue({ code: 'custom', path: [path], message });
    if (Boolean(m.flow_id) === Boolean(m.offer_id)) bad('flow_id', 'Choose either a flow or an offer');
    if (m.check_type !== 'status_200' && !m.check_value) bad('check_value', 'Enter the text to look for');
    if (m.action === 'flow_off' && !m.flow_id) bad('action', 'Only a flow monitor can turn a flow off');
    if (m.action === 'switch_offer' && !m.offer_id) bad('action', 'Only an offer monitor can switch offers');
  });

export function monitorsRouter({ pool }) {
  const router = express.Router();

  /** The monitored flow or offer must be one the person may change. */
  async function checkTarget(scope, m) {
    if (m.flow_id) {
      const flow = await flows.get(pool, m.flow_id);
      if (!flow || !(await campaigns.get(pool, scope, flow.campaign_id))) throw new HttpError(400, 'flow_id: flow not found');
      return;
    }
    const offer = await offers.get(pool, scope, m.offer_id);
    if (!offer?.editable) throw new HttpError(400, 'offer_id: offer not found');
    if (m.action === 'switch_offer' && !offer.alt_offer_id) {
      throw new HttpError(400, 'action: give the offer an alternative offer first');
    }
  }

  async function existing(req) {
    const monitor = await monitors.get(pool, req.scope, parseId(req.params.id));
    if (!monitor) throw notFound('Monitor not found');
    return monitor;
  }

  router.get('/', async (req, res) => res.json({ items: await monitors.list(pool, req.scope) }));

  router.post('/', async (req, res) => {
    const data = parse(monitorSchema, req.body ?? {});
    await checkTarget(req.scope, data);
    res.status(201).json(await monitors.get(pool, req.scope, await monitors.create(pool, data)));
  });

  router.put('/:id', async (req, res) => {
    const monitor = await existing(req);
    const data = parse(monitorSchema, req.body ?? {});
    await checkTarget(req.scope, data);
    await monitors.update(pool, monitor.id, data);
    res.json(await monitors.get(pool, SYSTEM, monitor.id));
  });

  router.delete('/:id', async (req, res) => {
    await monitors.remove(pool, (await existing(req)).id);
    res.status(204).end();
  });

  router.get('/:id/results', async (req, res) => {
    res.json({ items: await monitors.results(pool, (await existing(req)).id) });
  });

  return router;
}
