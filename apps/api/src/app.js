// API app — private, behind the admin domain.
//   /api/auth/*  login, logout        /api/me   current user
//   everything else under /api needs a session.
import express from 'express';
import { outboundFetch, sendOnce } from '@tracker/core';
import {
  adminOnly, adminWrites, authRouter, maskRevenue, meRouter, passwordGate, requireAuth, requireRole, sessionMiddleware,
} from './auth.js';
import { auditLog } from './lib/audit.js';
import { portalRouter } from './routes/portal.js';
import { backupsRouter, capiRouter, facebookRouter } from './routes/facebook.js';
import { alertsRouter, auditRouter, monitorsRouter, usersRouter } from './routes/team.js';
import { HttpError, errorHandler, requestId } from './lib/http.js';
import { groupsRouter, networksRouter } from './routes/networks.js';
import { offersRouter } from './routes/offers.js';
import { campaignsRouter } from './routes/campaigns.js';
import { clicksRouter, conversionsRouter, postbacksRouter, reportsRouter } from './routes/logs.js';
import { settingsRouter } from './routes/settings.js';
import { domainAllowed, domainsRouter } from './routes/domains.js';
import { reportBuilderRouter } from './routes/reportBuilder.js';
import { systemRouter } from './routes/system.js';
import { flowsRouter } from './routes/flows.js';
import { landingsRouter } from './routes/landings.js';
import { botsRouter } from './routes/bots.js';
import { metaRouter } from './routes/meta.js';
import { sourcesRouter } from './routes/sources.js';
import { payoutRulesRouter } from './routes/payoutRules.js';
import { conversionTypesRouter } from './routes/conversionTypes.js';

const ENTITIES = {
  campaigns: 'campaign', flows: 'flow', offers: 'offer', landings: 'landing', sources: 'source',
  domains: 'domain', bots: 'bots', settings: 'settings', portal: 'source', networks: 'network',
};

/** After a successful change, tells the click servers (before the answer goes out). */
function announceChanges(bus) {
  return (req, res, next) => {
    const [, root, id, action] = req.path.split('/');
    const entity = ENTITIES[root];
    // In the portal only the postback settings change what the click servers use.
    const relevant = root !== 'portal' || req.method === 'PUT';
    if (entity && relevant && req.method !== 'GET' && action !== 'simulate') {
      const end = res.end;
      res.end = function announce(...args) {
        res.end = end;
        if (res.statusCode < 300) bus.publish({ entity, id: Number(id) || null });
        return end.apply(this, args);
      };
    }
    next();
  };
}

/**
 * @param {object} opts
 * @param {import('pg').Pool} opts.pool
 * @param {object} opts.cfg                validated config
 * @param {object} [opts.store]            express-session store (Redis in production; memory if omitted)
 * @param {string} [opts.panelDir]         built panel to serve (apps/panel/dist)
 * @param {import('bullmq').Queue|null} [opts.queue]  outgoing postback queue (resend, CSV import)
 * @param {object} [opts.kv]               uniqueness / sticky / click-limit store, read by the simulator
 * @param {{lookup:Function}} [opts.geo]   GeoLite2 reader for the simulator
 * @param {Function} [opts.send]           HTTP sender for test postbacks (tests replace it)
 * @param {{publish:Function}} [opts.bus]  tells the click servers what changed
 * @param {object} [opts.clickQueue]       {clicks, lp} — read by the health check
 * @param {Function} [opts.inspect]        DNS/SSL check (tests replace it)
 * @param {Function} [opts.telegram]       Telegram sender for the alert test (tests replace it)
 * @param {Function} [opts.fbFetch]        fetch used for Facebook's API (tests replace it)
 */
export function createApiApp({
  pool, cfg, store, panelDir, queue = null, send, kv, geo, bus = null, clickQueue = null, inspect, telegram, fbFetch, alert = null,
}) {
  // Test postbacks go to addresses that buyers and affiliates typed in.
  const sendOut = send ?? ((req) => sendOnce({ ...req, fetchImpl: outboundFetch(cfg) }));
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);
  app.use(requestId);
  app.use(express.json({ limit: '100kb' }));
  app.use(sessionMiddleware({ cfg, store }));

  // Caddy's on-demand SSL question. Caddy itself must not expose /internal (see deploy/Caddyfile).
  app.get('/internal/domain-allowed', domainAllowed({ pool }));

  const api = express.Router();
  if (bus) api.use(announceChanges(bus));
  api.use('/auth', authRouter({ pool, cfg }));

  // Everything below needs a login. Order matters: each line narrows who gets further.
  api.use(requireAuth(pool));
  api.use(auditLog(pool));
  api.use('/me', meRouter({ pool, cfg }));
  api.use(passwordGate);
  api.use('/portal', requireRole('affiliate'), portalRouter({ pool, cfg, send: sendOut }));

  // The panel's own routes: admins and media buyers. Affiliates stop here with 403.
  api.use(requireRole('admin', 'buyer'), maskRevenue);
  api.use('/offers', offersRouter({ pool, cfg, kv }));
  api.use('/campaigns', campaignsRouter({ pool, cfg }));
  api.use('/clicks', clicksRouter({ pool, cfg }));
  api.use('/conversions', conversionsRouter({ pool, cfg, queue, kv }));
  api.use('/postbacks', postbacksRouter({ pool, queue }));
  api.use('/landings', landingsRouter({ pool, cfg }));
  api.use('/bots', adminOnly, botsRouter({ pool }));
  api.use('/meta', metaRouter());
  api.use('/', flowsRouter({ pool, kv, geo })); // /campaigns/:id/flows, /flows/:id, /campaigns/:id/simulate
  api.use('/networks', adminWrites, networksRouter({ pool }));
  api.use('/groups', adminWrites, groupsRouter({ pool }));
  api.use('/sources', adminWrites, sourcesRouter({ pool, send: sendOut }));
  api.use('/payout-rules', adminWrites, payoutRulesRouter({ pool }));
  api.use('/conversion-types', adminWrites, conversionTypesRouter({ pool }));
  api.use('/reports', reportsRouter({ pool, cfg }), reportBuilderRouter({ pool }));
  api.use('/settings', adminOnly, settingsRouter({ pool, cfg }));
  api.use('/domains', adminWrites, domainsRouter({ pool, cfg, inspect }));
  api.use('/users', adminOnly, usersRouter({ pool }));
  api.use('/audit', adminOnly, auditRouter({ pool, cfg }));
  api.use('/alerts', adminOnly, alertsRouter({ pool, cfg, telegram }));
  api.use('/monitors', monitorsRouter({ pool }));
  api.use('/fb', facebookRouter({ pool, cfg, fbFetch, alert }));
  api.use('/', capiRouter({ pool, cfg, fbFetch })); // /campaigns/:id/capi, /capi/log
  api.use('/backups', adminOnly, backupsRouter({ pool, cfg }));
  api.use('/', systemRouter({ pool, kv, clickQueue, outQueue: queue, diskPath: cfg.PAGES_DIR }));
  api.use((req, res, next) => next(new HttpError(404, 'Not found')));
  app.use('/api', api);

  if (panelDir) {
    app.use(express.static(panelDir, { index: false, maxAge: '1h' }));
    // Single-page app: every other GET serves the panel shell.
    app.get(/^(?!\/api\/).*/, (req, res, next) => {
      res.sendFile('index.html', { root: panelDir }, (err) => err && next());
    });
  }

  app.use((req, res) => res.status(404).json({ error: 'Not found' }));
  app.use(errorHandler);
  return app;
}
