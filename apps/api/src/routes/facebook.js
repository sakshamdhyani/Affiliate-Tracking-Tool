// Facebook ad accounts, spend, Conversions API settings and log, backup history (release plan v1.0).
// The admin connects and changes; a media buyer reads their own accounts and campaigns.
import express from 'express';
import { z } from 'zod';
import {
  STATUSES, FacebookError, capiEvent, cleanAccountId, decryptSecret, encryptSecret, fetchAccount, listAdAccounts, sendCapiEvents,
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
const accountIdText = z.string().transform(cleanAccountId).pipe(z.string().regex(/^\d{5,25}$/, 'The ad account ID is a number (with or without act_)'));
const discoverSchema = z.object({ token: accessToken });
const bulkSchema = z.object({
  token: accessToken,
  ad_account_ids: z.array(accountIdText).min(1, 'Tick at least one account').max(500),
  owner_user_id: owner,
});
const pixelSchema = z.object({
  name: z.string().trim().min(1, 'Name is required').max(100),
  pixel_id: z.string().trim().regex(/^\d{5,25}$/, 'The pixel ID is a number'),
  token: accessToken.optional().or(z.literal('').transform(() => undefined)),
});
const spendQuery = z.object({ account: optionalId, from: date, to: date });

const needKey = (cfg) => {
  if (!cfg.APP_KEY) throw new HttpError(400, 'Set APP_KEY in .env first: it encrypts the Facebook token');
};

export function facebookRouter({ pool, cfg, fbFetch, alert = null }) {
  const router = express.Router();
  const version = async () => (await settings.get(pool, 'fb_api_version')) ?? 'v26.0';

  /** The ad accounts a token can read, Facebook's own message as a 400. */
  async function readableAccounts(token) {
    try {
      return await listAdAccounts({ token, version: await version(), fetchImpl: fbFetch });
    } catch (err) {
      if (err instanceof FacebookError) throw new HttpError(400, `Facebook: ${err.message}`);
      throw err;
    }
  }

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

  // The accounts one token can read, with the ones already connected marked. Nothing is stored.
  router.post('/discover', adminOnly, async (req, res) => {
    const { token } = parse(discoverSchema, req.body ?? {});
    const connected = await facebook.connectedAccountIds(pool);
    const items = (await readableAccounts(token)).map((a) => ({
      ad_account_id: a.adAccountId, name: a.name, currency: a.currency, timezone: a.timezone,
      account_status: a.accountStatus, connected: connected.has(a.adAccountId),
    }));
    res.json({ items });
  });

  // Adds the ticked accounts with one token. Imports are not done here (too slow for many accounts):
  // the worker's next run pulls the first days of each new account.
  router.post('/accounts/bulk', adminOnly, async (req, res) => {
    needKey(cfg);
    const d = parse(bulkSchema, req.body ?? {});
    await checkOwner(d.owner_user_id);
    const readable = new Map((await readableAccounts(d.token)).map((a) => [a.adAccountId, a]));
    const tokenEncrypted = encryptSecret(d.token, cfg.APP_KEY);
    const created = [];
    const skipped = [];
    for (const adAccountId of new Set(d.ad_account_ids)) {
      const info = readable.get(adAccountId);
      if (!info) {
        skipped.push({ ad_account_id: adAccountId, reason: 'this token cannot read the account' });
      } else if (!info.currency || !info.timezone) {
        skipped.push({ ad_account_id: adAccountId, reason: 'Facebook did not return its currency or time zone' });
      } else {
        try {
          const id = await facebook.createAccount(pool, {
            adAccountId, name: info.name || `Account ${adAccountId}`, currency: info.currency, timezone: info.timezone,
            tokenEncrypted, ownerUserId: d.owner_user_id,
          });
          created.push({ id, ad_account_id: adAccountId, name: info.name });
        } catch (err) {
          if (err.code !== '23505') throw err;
          skipped.push({ ad_account_id: adAccountId, reason: 'already connected' });
        }
      }
    }
    res.status(201).json({ created, skipped, total: new Set(d.ad_account_ids).size, applied: created.length });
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

  // ── Saved pixels (Conversions API): entered once, picked by campaigns ──
  router.get('/pixels', adminOnly, async (req, res) => res.json({ items: await facebook.listPixels(pool) }));

  router.post('/pixels', adminOnly, async (req, res) => {
    needKey(cfg);
    const d = parse(pixelSchema, req.body ?? {});
    if (!d.token) throw new HttpError(400, 'token: enter the Conversions API token of this pixel');
    const id = await facebook.createPixel(pool, { pixelId: d.pixel_id, name: d.name, tokenEncrypted: encryptSecret(d.token, cfg.APP_KEY) }).catch((err) => {
      throw err.code === '23505' ? new HttpError(409, 'pixel_id: already saved') : err;
    });
    res.status(201).json(await facebook.getPixel(pool, id));
  });

  router.put('/pixels/:id', adminOnly, async (req, res) => {
    const id = parseId(req.params.id);
    if (!(await facebook.getPixel(pool, id))) throw notFound('Pixel not found');
    const d = parse(pixelSchema.omit({ pixel_id: true }), req.body ?? {});
    if (d.token) needKey(cfg);
    await facebook.updatePixel(pool, id, { name: d.name, tokenEncrypted: d.token ? encryptSecret(d.token, cfg.APP_KEY) : null });
    res.json(await facebook.getPixel(pool, id));
  });

  router.delete('/pixels/:id', adminOnly, async (req, res) => {
    const pixel = await facebook.getPixel(pool, parseId(req.params.id));
    if (!pixel) throw notFound('Pixel not found');
    if (pixel.campaigns) throw new HttpError(409, `${pixel.campaigns} campaign(s) use this pixel; change them first`);
    await facebook.removePixel(pool, pixel.id);
    res.status(204).end();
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
  // A saved pixel replaces the campaign's own pixel ID and token.
  saved_pixel_id: z.coerce.number().int().positive().nullable().optional().default(null),
});

const campaignOwnCapi = async (pool, id) =>
  (await pool.query('SELECT capi_pixel_id, capi_token_encrypted FROM campaigns WHERE id = $1', [id])).rows[0];

export function capiRouter({ pool, cfg, fbFetch }) {
  const router = express.Router();

  async function campaign(req) {
    const c = await campaigns.get(pool, req.scope, parseId(req.params.id));
    if (!c) throw notFound('Campaign not found');
    return c;
  }
  const view = async (id) => {
    const s = await facebook.capiSettings(pool, id);
    return {
      pixel_id: s.capi_pixel_id, has_token: Boolean(s.capi_token_encrypted), event_map: s.capi_event_map, test_code: s.capi_test_code,
      saved_pixel_id: s.fb_pixel_id, saved_pixel_name: s.fb_pixel_name,
    };
  };

  router.get('/campaigns/:id/capi', async (req, res) => res.json(await view((await campaign(req)).id)));

  // Admin only: events carry revenue to the pixel's owner.
  router.put('/campaigns/:id/capi', adminOnly, async (req, res) => {
    const { id } = await campaign(req);
    const d = parse(capiSchema, req.body ?? {});
    if (d.token) needKey(cfg);
    const eventMap = Object.fromEntries(Object.entries(d.event_map).filter(([, name]) => name));
    if (d.saved_pixel_id) {
      if (!(await facebook.getPixel(pool, d.saved_pixel_id))) throw new HttpError(400, 'saved_pixel_id: pixel not found');
      // The saved pixel's ID and token are used; the campaign keeps none of its own.
      await facebook.saveCapiSettings(pool, id, { pixelId: null, tokenEncrypted: null, eventMap, testCode: d.test_code ?? null, fbPixelId: d.saved_pixel_id });
      return res.json(await view(id));
    }
    // Own pixel: the campaign's own token (the saved pixel's, if it had one, is not copied).
    const current = await campaignOwnCapi(pool, id);
    let tokenEncrypted = current.capi_token_encrypted;
    if (d.token !== undefined) tokenEncrypted = d.token ? encryptSecret(d.token, cfg.APP_KEY) : null;
    await facebook.saveCapiSettings(pool, id, { pixelId: d.pixel_id ?? null, tokenEncrypted, eventMap, testCode: d.test_code ?? null, fbPixelId: null });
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
