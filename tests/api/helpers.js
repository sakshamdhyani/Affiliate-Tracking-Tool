import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import bcrypt from 'bcrypt';
import session from 'express-session';
import request from 'supertest';
import { createMemoryKv } from '@tracker/core';
import { loadConfig } from '@tracker/config';
import { createPool, users } from '@tracker/db';
import { createApiApp } from '../../apps/api/src/app.js';
import { createClickApp } from '../../apps/click/src/app.js';
import { testDatabaseUrl } from './global-setup.js';

export const ADMIN = { email: 'admin@example.com', password: 'correct-horse-battery' };
export const POSTBACK_KEY = 'testkey1234567890';
export const TRACK_HOST = 'track.test';

/**
 * Builds both apps against the test database, a temp pages folder and an
 * in-memory session store (Redis is not needed for the tests).
 */
export async function createTestEnv({ loginMaxAttempts = 100 } = {}) {
  const databaseUrl = process.env.TEST_DATABASE_URL ?? testDatabaseUrl();
  const pagesDir = await fs.mkdtemp(path.join(os.tmpdir(), 'tracker-pages-'));
  const cfg = loadConfig({
    exitOnError: false,
    env: {
      NODE_ENV: 'test',
      DATABASE_URL: databaseUrl,
      REDIS_URL: 'redis://unused:6379',
      SESSION_SECRET: 'x'.repeat(40),
      PAGES_DIR: pagesDir,
      LOGIN_MAX_ATTEMPTS: String(loginMaxAttempts),
      LOGIN_WINDOW_MINUTES: '15',
      PUBLIC_SCHEME: 'https',
    },
  });
  const pool = createPool(databaseUrl, { max: 5 });
  // Fake BullMQ queue: records the jobs instead of needing Redis.
  const queue = {
    jobs: [],
    async add(name, data, opts) {
      // Same de-duplication BullMQ does for a repeated job id.
      if (opts?.jobId && queue.jobs.some((j) => j.opts.jobId === opts.jobId)) return;
      queue.jobs.push({ name, data, opts });
    },
  };
  // Fake HTTP sender for "send test postback".
  const sent = [];
  const sender = { next: { ok: true, httpStatus: 200, response: 'ok', error: null } };
  const send = async (req) => {
    sent.push(req);
    return sender.next;
  };
  // Fake GeoLite2: tests put the answer for an IP into env.geoMap.
  const geoMap = {};
  const geo = {
    loaded: { city: true, asn: true },
    lookup: (ip) => ({ country: null, region: null, city: null, isp: null, asn: null, ...(geoMap[ip] ?? {}) }),
  };
  const kv = createMemoryKv();
  const apiApp = createApiApp({ pool, cfg, store: new session.MemoryStore(), queue, send, kv, geo });
  const clickApp = createClickApp({ pool, pagesDir: cfg.PAGES_DIR, cacheTtlMs: 0, queue, kv, geo, secret: 'test-secret' });

  const env = {
    pool,
    cfg,
    pagesDir: cfg.PAGES_DIR,
    apiApp,
    clickApp,
    queue,
    kv,
    geoMap,
    sent,
    sender,
    click: () => request(clickApp),
    async reset() {
      await pool.query(
        `TRUNCATE clicks, conversions, conversion_history, postback_in_log, postback_out_log, campaign_postbacks,
                 payout_rules, flows, flow_targets, campaigns, sources, offers, landings, bot_ips, bot_user_agents,
                 domains, users, stats_hourly, stats_daily, stats_dirty_days, saved_reports, currency_rates, audit_log, alert_sent, monitors, monitor_results,
           fb_accounts, fb_pixels, fb_costs, cost_allocations, fb_unattributed, fb_sync_log, capi_log, backups, postback_outbox, networks, entity_groups
         RESTART IDENTITY CASCADE`,
      );
      await pool.query("UPDATE settings SET value = 'v26.0' WHERE key = 'fb_api_version'");
      await pool.query('UPDATE stats_rollup_state SET tz = NULL, through = NULL');
      await pool.query(`UPDATE alert_settings SET telegram_bot_token = NULL, chat_ids = '{}', enabled = '{}'`);
      await pool.query(
        `UPDATE conversion_types SET next_statuses = CASE status
           WHEN 'lead' THEN '{sale,rejected,trash}'::text[] WHEN 'sale' THEN '{rejected}'::text[]
           WHEN 'rejected' THEN '{sale}'::text[] ELSE '{}'::text[] END`,
      );
      await pool.query(`UPDATE settings SET value = 'true' WHERE key = 'empty_ua_is_bot'`);
      await pool.query(`UPDATE settings SET value = '2' WHERE key = 'retention_months'`);
      env.kv.clear();
      for (const k of Object.keys(env.geoMap)) delete env.geoMap[k];
      env.queue.jobs.length = 0;
      env.sent.length = 0;
      env.sender.next = { ok: true, httpStatus: 200, response: 'ok', error: null };
      await pool.query(
        `INSERT INTO settings (key, value) VALUES ('postback_key', $1)
         ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`,
        [POSTBACK_KEY],
      );
      await fs.rm(cfg.PAGES_DIR, { recursive: true, force: true });
      await fs.mkdir(cfg.PAGES_DIR, { recursive: true });
    },
    async createAdmin() {
      const hash = await bcrypt.hash(ADMIN.password, 4); // low cost: tests only
      return users.create(pool, { email: ADMIN.email, passwordHash: hash });
    },
    /** Supertest agent already logged in as the admin (creates the admin if missing). */
    async loggedInAgent() {
      if (!(await users.findByEmail(pool, ADMIN.email))) await env.createAdmin();
      const agent = request.agent(apiApp);
      await agent.post('/api/auth/login').send(ADMIN).expect(200);
      return agent;
    },
    async close() {
      await pool.end();
      await fs.rm(cfg.PAGES_DIR, { recursive: true, force: true });
    },
  };
  return env;
}

/** Creates a tracking domain, an offer and a campaign through the API; returns their rows. */
export async function seedCampaign(env, agent, { type = 'redirect', alias = 'abc', status = 'active', url, sourceId = null, mapping = [] } = {}) {
  const { rows } = await env.pool.query(
    `INSERT INTO domains (host) VALUES ($1) ON CONFLICT (host) DO UPDATE SET host = EXCLUDED.host RETURNING id`,
    [TRACK_HOST],
  );
  const domainId = rows[0].id;
  const offer = (
    await agent
      .post('/api/offers')
      .send({
        name: `Offer ${alias}`,
        type,
        url: type === 'redirect' ? (url ?? 'https://offer.example.com/?s={subid}&c={campaign_id}') : undefined,
      })
      .expect(201)
  ).body;
  const campaign = (
    await agent
      .post('/api/campaigns')
      .send({ name: `Campaign ${alias}`, domain_id: domainId, alias, offer_id: offer.id, status, source_id: sourceId, mapping })
      .expect(201)
  ).body;
  return { domainId, offer, campaign };
}
