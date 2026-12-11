// API app — private, behind the admin domain.
//   /api/auth/*  login, logout        /api/me   current user
//   everything else under /api needs a session.
import express from 'express';
import { authRouter, requireAuth, sessionMiddleware } from './auth.js';
import { HttpError, errorHandler, requestId } from './lib/http.js';
import { offersRouter } from './routes/offers.js';
import { campaignsRouter } from './routes/campaigns.js';
import { clicksRouter, conversionsRouter, postbacksRouter, reportsRouter } from './routes/logs.js';
import { domainsRouter, settingsRouter } from './routes/settings.js';
import { flowsRouter } from './routes/flows.js';
import { landingsRouter } from './routes/landings.js';
import { botsRouter } from './routes/bots.js';
import { metaRouter } from './routes/meta.js';
import { sourcesRouter } from './routes/sources.js';
import { payoutRulesRouter } from './routes/payoutRules.js';
import { conversionTypesRouter } from './routes/conversionTypes.js';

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
 */
export function createApiApp({ pool, cfg, store, panelDir, queue = null, send, kv, geo }) {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);
  app.use(requestId);
  app.use(express.json({ limit: '100kb' }));
  app.use(sessionMiddleware({ cfg, store }));

  const api = express.Router();
  api.use('/auth', authRouter({ pool, cfg }));

  const auth = requireAuth(pool);
  api.get('/me', auth, (req, res) => res.json({ user: { id: req.user.id, email: req.user.email, role: req.user.role } }));
  api.use('/offers', auth, offersRouter({ pool, cfg }));
  api.use('/campaigns', auth, campaignsRouter({ pool, cfg }));
  api.use('/clicks', auth, clicksRouter({ pool, cfg }));
  api.use('/conversions', auth, conversionsRouter({ pool, cfg, queue }));
  api.use('/postbacks', auth, postbacksRouter({ pool, queue }));
  api.use('/landings', auth, landingsRouter({ pool, cfg }));
  api.use('/bots', auth, botsRouter({ pool }));
  api.use('/meta', auth, metaRouter());
  api.use('/', auth, flowsRouter({ pool, kv, geo })); // /campaigns/:id/flows, /flows/:id, /campaigns/:id/simulate
  api.use('/sources', auth, sourcesRouter({ pool, send }));
  api.use('/payout-rules', auth, payoutRulesRouter({ pool }));
  api.use('/conversion-types', auth, conversionTypesRouter({ pool }));
  api.use('/reports', auth, reportsRouter({ pool, cfg }));
  api.use('/settings', auth, settingsRouter({ pool, cfg }));
  api.use('/domains', auth, domainsRouter({ pool }));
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
