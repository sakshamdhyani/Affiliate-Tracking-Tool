// Facebook ad accounts, spend, Conversions API settings and log, backup history (release plan v1.0).
// The admin connects and changes; a media buyer reads their own accounts and campaigns.
import express from 'express';
import { z } from 'zod';
import {
  STATUSES, FacebookError, capiEvent, cleanAccountId, decryptSecret, encryptSecret, fetchAccount, sendCapiEvents,
} from '@tracker/core';
import { FIRST_IMPORT_DAYS, IMPORT_DAYS, SYSTEM, campaigns, facebook, importAccount, settings, users } from '@tracker/db';
import { adminOnly } from '../auth.js';
import { HttpError, notFound, parse, parseId } from '../lib/http.js';
import { date, optionalId, page } from '../lib/schemas.js';

const accessToken = z.string().trim().min(20, 'This does not look like an access token').max(1000).regex(/^[A-Za-z0-9_|.-]+$/, 'This does not look like an access token');
const owner = z.coerce.number().int().positive().nullable().optional().default(null);

const createSchema = z.object({
  ad_account_id: z.string().transform(cleanAccountId).pipe(z.string().regex(/^\d{5,25}$/, 'The ad account ID is a number (with or without act_)')),
  token: accessToken,
  owner_user_id: owner,
});
const updateSchema = z.object({
  // Left out or empty: keep the stored one.
  token: accessToken.optional().or(z.literal('').transform(() => undefined)),
  owner_user_id: owner,
  active: z.boolean().default(true),
});
const spendQuery = z.object({ account: optionalId, from: date, to: date });

const needKey = (cfg) => {
  if (!cfg.APP_KEY) throw new HttpError(400, 'Set APP_KEY in .env first: it encrypts the Facebook token');
};

export function facebookRouter({ pool, cfg, fbFetch, alert = null }) {
  const router = express.Router();
  const version = async () => (await settings.get(pool, 'fb_api_version')) ?? 'v26.0';

  /** Facebook's own message, as a 400. */
  async function details(accountId, token) {
    try {
      return await fetchAccount({ accountId, token, version: await version(), fetchImpl: fbFetch });
    } catch (err) {
      if (err instanceof FacebookError) throw new HttpError(400, `Facebook: ${err.message}`);
      throw err;
    }
  }

  async function checkOwner(id) {
    if (!id) return;
    const user = await users.findById(pool, id);
    if (!user || user.role === 'affiliate') throw new HttpError(400, 'owner_user_id: choose an admin or media buyer');
  }

  async function existing(req) {
    const account = await facebook.getAccount(pool, req.scope, parseId(req.params.id));
    if (!account) throw notFound('Ad account not found');
    return account;
  }

  const runImport = async (id, days) =>
    importAccount(pool, await facebook.accountWithToken(pool, id), { appKey: cfg.APP_KEY, days, fetchImpl: fbFetch, alert });

  router.get('/accounts', async (req, res) => {
    res.json({
      items: await facebook.listAccounts(pool, req.scope),
      log: await facebook.syncLog(pool, req.scope),
      api_version: await version(),
      app_key_set: Boolean(cfg.APP_KEY),
      report_timezone: cfg.REPORT_TZ,
    });
  });

  // A valid token shows the account's name, currency and time zone; then 7 days are imported.
  router.post('/accounts', adminOnly, async (req, res) => {
    needKey(cfg);
    const d = parse(createSchema, req.body ?? {});
    await checkOwner(d.owner_user_id);
    const info = await details(d.ad_account_id, d.token);
    const id = await facebook
      .createAccount(pool, { adAccountId: d.ad_account_id, ...info, tokenEncrypted: encryptSecret(d.token, cfg.APP_KEY), ownerUserId: d.owner_user_id })
      .catch((err) => {
        throw err.code === '23505' ? new HttpError(409, 'ad_account_id: already connected') : err;
      });
    const imported = await runImport(id, FIRST_IMPORT_DAYS);
    res.status(201).json({ ...(await facebook.getAccount(pool, SYSTEM, id)), import: imported });
  });

  router.put('/accounts/:id', adminOnly, async (req, res) => {
    const account = await existing(req);
    const d = parse(updateSchema, req.body ?? {});
    await checkOwner(d.owner_user_id);
    if (d.token) needKey(cfg);
    const info = d.token ? await details(account.ad_account_id, d.token) : account;
    await facebook.updateAccount(pool, account.id, {
      name: info.name, currency: info.currency, timezone: info.timezone,
      tokenEncrypted: d.token ? encryptSecret(d.token, cfg.APP_KEY) : null,
      ownerUserId: d.owner_user_id, active: d.active,
    });
    res.json(await facebook.getAccount(pool, SYSTEM, account.id));
  });

  router.delete('/accounts/:id', adminOnly, async (req, res) => {
    const account = await existing(req);
    if (await facebook.campaignsUsing(pool, account.id)) {
      throw new HttpError(400, 'Campaigns still use this account for their cost. Change their cost mode or account first.');
    }
    await facebook.removeAccount(pool, account.id);
    res.status(204).end();
  });

  router.post('/accounts/:id/test', adminOnly, async (req, res) => {
    const account = await facebook.accountWithToken(pool, (await existing(req)).id);
    let token;
    try {
      token = decryptSecret(account.token_encrypted, cfg.APP_KEY);
    } catch {
      throw new HttpError(400, 'The stored token cannot be read (APP_KEY changed?). Enter it again.');
    }
    res.json({ ok: true, ...(await details(account.ad_account_id, token)) });
  });

  router.post('/accounts/:id/import', adminOnly, async (req, res) => {
    const { days } = parse(z.object({ days: z.coerce.number().int().min(1).max(FIRST_IMPORT_DAYS).default(IMPORT_DAYS) }), req.body ?? {});
    res.json(await runImport((await existing(req)).id, days));
  });

  router.get('/costs', async (req, res) => res.json({ items: await facebook.costs(pool, req.scope, parse(spendQuery, req.query)) }));
  router.get('/unattributed', async (req, res) => res.json({ items: await facebook.unattributed(pool, req.scope, parse(spendQuery, req.query)) }));

  router.put('/settings', adminOnly, async (req, res) => {
    const { api_version: value } = parse(z.object({ api_version: z.string().trim().regex(/^v\d{1,2}\.\d$/, 'For example v26.0') }), req.body ?? {});
    await settings.set(pool, 'fb_api_version', value);
    res.json({ api_version: value });
  });

  return router;
}

// ── Conversions API per campaign ───────────────────────────────

const eventName = z.string().trim().max(50).regex(/^[A-Za-z0-9_ ]*$/, 'Letters, digits, spaces and "_" only');
const capiSchema = z.object({
  pixel_id: z.string().trim().regex(/^\d{5,25}$/, 'The pixel ID is a number').nullable().optional().or(z.literal('').transform(() => null)),
  // Left out or "": keep the stored token. null: remove it.
  token: accessToken.nullable().optional().or(z.literal('').transform(() => undefined)),
  event_map: z.partialRecord(z.enum(STATUSES), eventName).default({ lead: 'Lead', sale: 'Purchase' }),
  test_code: z.string().trim().max(50).regex(/^[A-Za-z0-9]*$/).nullable().optional().or(z.literal('').transform(() => null)),
});

export function capiRouter({ pool, cfg, fbFetch }) {
  const router = express.Router();

  async function campaign(req) {
    const c = await campaigns.get(pool, req.scope, parseId(req.params.id));
    if (!c) throw notFound('Campaign not found');
    return c;
  }
  const view = async (id) => {
    const s = await facebook.capiSettings(pool, id);
    return { pixel_id: s.capi_pixel_id, has_token: Boolean(s.capi_token_encrypted), event_map: s.capi_event_map, test_code: s.capi_test_code };
  };

  router.get('/campaigns/:id/capi', async (req, res) => res.json(await view((await campaign(req)).id)));

  // Admin only: events carry revenue to the pixel's owner.
  router.put('/campaigns/:id/capi', adminOnly, async (req, res) => {
    const { id } = await campaign(req);
    const d = parse(capiSchema, req.body ?? {});
    if (d.token) needKey(cfg);
    const current = await facebook.capiSettings(pool, id);
    let tokenEncrypted = current.capi_token_encrypted;
    if (d.token !== undefined) tokenEncrypted = d.token ? encryptSecret(d.token, cfg.APP_KEY) : null;
    const eventMap = Object.fromEntries(Object.entries(d.event_map).filter(([, name]) => name));
    await facebook.saveCapiSettings(pool, id, { pixelId: d.pixel_id ?? null, tokenEncrypted, eventMap, testCode: d.test_code ?? null });
    res.json(await view(id));
  });

  // A made-up Lead sent with the test event code, so it only shows in Events Manager's test view.
  router.post('/campaigns/:id/capi/test', adminOnly, async (req, res) => {
    const c = await campaign(req);
    const s = await facebook.capiSettings(pool, c.id);
    if (!s.capi_pixel_id || !s.capi_token_encrypted) throw new HttpError(400, 'Save a pixel ID and token first');
    if (!s.capi_test_code) throw new HttpError(400, 'Save a test event code first (Events Manager → Test events)');
    let token;
    try {
      token = decryptSecret(s.capi_token_encrypted, cfg.APP_KEY);
    } catch {
      throw new HttpError(400, 'The stored token cannot be read (APP_KEY changed?). Enter it again.');
    }
    const now = new Date();
    const event = capiEvent({
      eventName: 'Lead', status: 'test', subid: `test${now.getTime()}`, time: now, clickAt: now, fbclid: null,
      ip: req.ip, userAgent: req.get('user-agent') ?? 'tracker-test', sourceUrl: `https://${c.domain_host}/${c.alias}`,
    });
    const result = await sendCapiEvents({
      pixelId: s.capi_pixel_id, token, version: (await settings.get(pool, 'fb_api_version')) ?? 'v26.0',
      events: [event], testCode: s.capi_test_code, fetchImpl: fbFetch,
    });
    await facebook.logCapi(pool, {
      campaignId: c.id, eventName: 'Lead', eventId: event.event_id, ...result,
      request: { pixel_id: s.capi_pixel_id, data: [event], test_event_code: s.capi_test_code },
    });
    res.json(result);
  });

  router.get('/capi/log', async (req, res) => {
    const q = parse(z.object({ campaign_id: optionalId, from: date, to: date, page }), req.query);
    const log = await facebook.capiLog(pool, req.scope, { campaignId: q.campaign_id, from: q.from, to: q.to, tz: cfg.REPORT_TZ, page: q.page });
    if (req.scope.canSeeRevenue) return res.json(log);
    // The value of a Purchase is our revenue.
    const strip = (r) => r.request && { ...r.request, data: r.request.data.map(({ custom_data, ...event }) => event) };
    return res.json({ ...log, items: log.items.map((r) => ({ ...r, request: strip(r) })) });
  });

  return router;
}

export function backupsRouter({ pool, cfg }) {
  const router = express.Router();
  router.get('/', async (req, res) => {
    const s3 = Boolean(cfg.BACKUP_S3_ENDPOINT && cfg.BACKUP_S3_BUCKET && cfg.BACKUP_S3_KEY_ID && cfg.BACKUP_S3_SECRET);
    res.json({
      items: await facebook.listBackups(pool),
      storage: s3 ? 's3' : cfg.BACKUP_DIR ? 'folder' : null,
      restore_check: Boolean(cfg.BACKUP_CHECK_DATABASE_URL),
    });
  });
  return router;
}
