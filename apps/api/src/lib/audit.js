// Records every create, update and delete: who, from where, what, and before → after (release plan v0.5).
import { audit } from '@tracker/db';

const N = '(\\d+)';
const rx = (path) => new RegExp(`^${path.replaceAll(':n', N)}/?$`);

// [methods, path, entity, action, where the record id comes from]
//   'new' = id of the answer, 1 / 2 = path group, 'me' / 'source' = the user or their source
const RULES = [
  ['POST', '/campaigns', 'campaign', 'create', 'new'],
  ['PUT', '/campaigns/:n', 'campaign', 'update', 1],
  ['POST', '/campaigns/:n/archive', 'campaign', 'archive', 1],
  ['POST', '/campaigns/:n/restore', 'campaign', 'restore', 1],
  ['POST', '/campaigns/:n/clone', 'campaign', 'clone', 'new'],
  ['DELETE', '/campaigns/:n', 'campaign', 'delete', 1],
  ['POST', '/campaigns/:n/postbacks', 'campaign_postback', 'create', 'new'],
  ['PUT', '/campaigns/:n/postbacks/:n', 'campaign_postback', 'update', 2],
  ['DELETE', '/campaigns/:n/postbacks/:n', 'campaign_postback', 'delete', 2],
  ['POST', '/campaigns/:n/flows', 'flow', 'create', 'new'],
  ['PUT', '/campaigns/:n/flows/order', 'flow_order', 'update', 1],
  ['PUT', '/flows/:n', 'flow', 'update', 1],
  ['DELETE', '/flows/:n', 'flow', 'delete', 1],
  ...['offers:offer', 'networks:network', 'landings:landing', 'sources:source', 'payout-rules:payout_rule', 'domains:domain', 'monitors:monitor', 'reports/saved:saved_report']
    .flatMap((pair) => {
      const [path, entity] = pair.split(':');
      return [
        ['POST', `/${path}`, entity, 'create', 'new'],
        ['PUT', `/${path}/:n`, entity, 'update', 1],
        ['DELETE', `/${path}/:n`, entity, 'delete', 1],
      ];
    }),
  ['PUT', '/groups/(?:campaign|offer|landing|source)/:n', 'group', 'update', 1],
  ['POST', '/offers/:n/upload', 'offer', 'upload', 1],
  ['POST', '/offers/:n/restore', 'offer', 'update', 1],
  ['POST', '/landings/:n/upload', 'landing', 'upload', 1],
  ['POST', '/users', 'user', 'create', 'new'],
  ['PUT', '/users/:n', 'user', 'update', 1],
  ['POST', '/users/:n/reset-password', 'user', 'reset password', 1],
  ['POST', '/me/password', 'user', 'change password', 'me'],
  ['POST', '/bots/ips', 'bot_ip', 'create', null],
  ['POST', '/bots/ips/bulk', 'bot_ip', 'import', null],
  ['DELETE', '/bots/ips/:n', 'bot_ip', 'delete', 1],
  ['POST', '/bots/user-agents', 'bot_user_agent', 'create', 'new'],
  ['DELETE', '/bots/user-agents/:n', 'bot_user_agent', 'delete', 1],
  ['PUT', '/bots/settings', 'settings', 'update', null],
  ['PUT', '/settings', 'settings', 'update', null],
  ['PUT', '/currency-rates', 'currency_rates', 'update', null],
  ['DELETE', '/currency-rates/[0-9-]+/[A-Z]+', 'currency_rates', 'delete', null],
  ['PUT', '/conversion-types', 'conversion_types', 'update', null],
  ['PUT', '/alerts/settings', 'alert_settings', 'update', null],
  ['POST', '/conversions/import', 'conversion', 'import', null],
  ['PUT', '/portal/postback', 'source', 'update', 'source'],
  ['POST', '/fb/accounts', 'fb_account', 'create', 'new'],
  ['PUT', '/fb/accounts/:n', 'fb_account', 'update', 1],
  ['POST', '/fb/accounts/bulk', 'fb_account', 'import', null],
  ['POST', '/fb/pixels', 'fb_pixel', 'create', 'new'],
  ['PUT', '/fb/pixels/:n', 'fb_pixel', 'update', 1],
  ['DELETE', '/fb/pixels/:n', 'fb_pixel', 'delete', 1],
  ['DELETE', '/fb/accounts/:n', 'fb_account', 'delete', 1],
  ['PUT', '/fb/settings', 'fb_settings', 'update', null],
  ['PUT', '/campaigns/:n/capi', 'campaign', 'update', 1],
].map(([method, path, entity, action, id]) => ({ method, path: rx(path), entity, action, id }));

const SECRET = /password|telegram_bot_token|token_encrypted|^postback_key$/i;
const IGNORE = new Set(['updated_at', 'session_version', 'last_login_at']);
const SINGLE_MAP = new Set(['settings', 'rates', 'next_statuses']);

/** Telegram bot tokens inside URLs are secrets too. */
const maskText = (v) => (typeof v === 'string' ? v.replace(/\/bot\d+:[A-Za-z0-9_-]+/g, '/bot***') : v);
const masked = (key, v) => (v !== null && v !== undefined && SECRET.test(key) ? '***' : maskText(v));

/** {field: [before, after]} for every field that differs. */
export function diffOf(before, after) {
  const open = (row) => {
    const keys = Object.keys(row ?? {});
    return keys.length === 1 && SINGLE_MAP.has(keys[0]) ? (row[keys[0]] ?? {}) : (row ?? {});
  };
  const a = open(before);
  const b = open(after);
  const out = {};
  for (const key of new Set([...Object.keys(a), ...Object.keys(b)])) {
    if (IGNORE.has(key)) continue;
    const was = a[key] ?? null;
    const now = b[key] ?? null;
    if (JSON.stringify(was) !== JSON.stringify(now)) out[key] = [masked(key, was), masked(key, now)];
  }
  return out;
}

export function auditLog(pool, { log = console } = {}) {
  return async (req, res, next) => {
    const rule = RULES.find((r) => r.method === req.method && r.path.test(req.path));
    if (!rule) return next();
    const match = rule.path.exec(req.path);
    const fixedId = rule.id === 'me' ? req.user.id : rule.id === 'source' ? req.scope.sourceId : typeof rule.id === 'number' ? Number(match[rule.id]) : null;
    let before = null;
    try {
      if (rule.action !== 'create') before = await audit.snapshot(pool, rule.entity, fixedId);
    } catch (err) {
      log.error(`[audit] ${err.message}`);
    }

    let body = null;
    const json = res.json.bind(res);
    res.json = (value) => {
      body = value;
      return json(value);
    };
    const end = res.end;
    res.end = function record(...args) {
      res.end = end;
      if (res.statusCode >= 300) return end.apply(this, args);
      (async () => {
        const id = rule.id === 'new' ? (body?.id ?? body?.user?.id ?? null) : fixedId;
        const after = rule.action === 'delete' && fixedId ? null : await audit.snapshot(pool, rule.entity, id);
        let diff = diffOf(before, after);
        if (rule.action === 'import') diff = { total: [null, body?.total ?? body?.added ?? null], applied: [null, body?.applied ?? body?.added ?? null] };
        await audit.insert(pool, {
          userId: req.user.id, email: req.user.email, ip: req.ip ?? null,
          entity: rule.entity, entityId: id, action: rule.action, diff,
        });
      })()
        .catch((err) => log.error(`[audit] ${err.message}`))
        .finally(() => end.apply(this, args));
      return this;
    };
    next();
  };
}
