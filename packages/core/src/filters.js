// Flow filters (release plan v0.3). Each filter is { type, mode: "is"|"is_not", ...params };
// a flow says whether ALL or ANY filters must match. Evaluation never writes anything:
// uniqueness and click limits are only read here and counted when the flow is finally chosen.
import { inRange, parseRange } from './enrich/bots.js';

export const FILTER_TYPES = Object.freeze([
  // quality
  'bot', 'unique_campaign', 'unique_flow', 'unique_global',
  // geo
  'country', 'region', 'city', 'isp', 'ip',
  // device
  'device_type', 'os', 'browser', 'model', 'language', 'user_agent',
  // request
  'param', 'sub_id', 'referrer', 'empty_referrer', 'keyword', 'creative_id', 'ad_campaign_id',
  // time
  'schedule', 'date_between', 'click_limit',
]);

const lc = (v) => String(v ?? '').toLowerCase();
const list = (f) => (Array.isArray(f.values) ? f.values.map(lc) : []);

/** Dotted numeric compare: "13.1" vs "13" → 1. */
export function compareVersions(a, b) {
  const pa = String(a).split('.').map((n) => Number.parseInt(n, 10) || 0);
  const pb = String(b).split('.').map((n) => Number.parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d) return d < 0 ? -1 : 1;
  }
  return 0;
}

function versionOk(version, f) {
  if (!f.min_version && !f.max_version) return true;
  if (!version) return false;
  if (f.min_version && compareVersions(version, f.min_version) < 0) return false;
  if (f.max_version && compareVersions(version, f.max_version) > 0) return false;
  return true;
}

/** Local weekday (0 = Sunday), "HH:MM", "YYYY-MM-DD" of `date` in time zone `tz`. */
export function localParts(date, tz) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-US', {
      timeZone: tz, weekday: 'short', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
    }).formatToParts(date).map((p) => [p.type, p.value]),
  );
  const day = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(parts.weekday);
  return { day, time: `${parts.hour}:${parts.minute}`, date: `${parts.year}-${parts.month}-${parts.day}` };
}

/** End of the current hour / day (in tz) / never, as epoch ms; null = no expiry. */
export function periodEnd(period, now, tz) {
  if (period === 'total') return null;
  if (period === 'hour') return Math.floor(now.getTime() / 3_600_000) * 3_600_000 + 3_600_000;
  const { time } = localParts(now, tz);
  const [h, m] = time.split(':').map(Number);
  return now.getTime() + ((24 * 60 - (h * 60 + m)) * 60 - now.getUTCSeconds()) * 1000;
}

export const limitKey = (flowId, period) => `lim:${flowId}:${period}`;

/** Is the value (case-insensitive) in the filter's list? */
const oneOf = (value, f) => value !== null && value !== undefined && value !== '' && list(f).includes(lc(value));

function textOp(value, f) {
  const v = lc(value);
  if (f.op === 'empty') return v === '';
  const values = list(f);
  if (f.op === 'contains') return v !== '' && values.some((x) => x && v.includes(x));
  return v !== '' && values.includes(v); // equals
}

/**
 * @param {object} f      the filter
 * @param {object} ctx    { visitor fields…, params, fields, now, tz, kv, visitorHash, campaignId }
 * @param {object} flow   the flow being tested (for unique_flow, click_limit)
 * @returns {Promise<{matched:boolean, detail:string}>}  matched already reflects mode is / is_not
 */
export async function evaluateFilter(f, ctx, flow) {
  let raw;
  let detail = '';
  switch (f.type) {
    case 'bot':
      raw = ctx.is_bot;
      detail = ctx.is_bot ? `bot (${ctx.bot_reason})` : 'not a bot';
      break;
    case 'unique_campaign':
      raw = !(await ctx.kv.exists(`u:c:${ctx.campaignId}:${ctx.visitorHash}`));
      detail = raw ? 'first visit in campaign' : 'seen in campaign';
      break;
    case 'unique_flow':
      raw = !(await ctx.kv.exists(`u:f:${flow.id}:${ctx.visitorHash}`));
      detail = raw ? 'first visit in flow' : 'seen in flow';
      break;
    case 'unique_global':
      raw = !(await ctx.kv.exists(`u:g:${ctx.visitorHash}`));
      detail = raw ? 'first visit anywhere' : 'seen before';
      break;
    case 'country': raw = oneOf(ctx.country, f); detail = `country=${ctx.country ?? '—'}`; break;
    case 'region': raw = oneOf(ctx.region, f); detail = `region=${ctx.region ?? '—'}`; break;
    case 'city': raw = oneOf(ctx.city, f); detail = `city=${ctx.city ?? '—'}`; break;
    case 'isp': {
      const isp = lc(ctx.isp);
      raw = isp !== '' && list(f).some((x) => x && isp.includes(x));
      detail = `isp=${ctx.isp ?? '—'}`;
      break;
    }
    case 'ip': {
      const ranges = (f.values ?? []).map(parseRange).filter(Boolean);
      raw = ranges.some((r) => inRange(ctx.ip, r));
      detail = `ip=${ctx.ip ?? '—'}`;
      break;
    }
    case 'device_type': raw = oneOf(ctx.device_type, f); detail = `device=${ctx.device_type ?? '—'}`; break;
    case 'os': raw = oneOf(ctx.os, f) && versionOk(ctx.os_version, f); detail = `os=${ctx.os ?? '—'} ${ctx.os_version ?? ''}`.trim(); break;
    case 'browser': raw = oneOf(ctx.browser, f) && versionOk(ctx.browser_version, f); detail = `browser=${ctx.browser ?? '—'} ${ctx.browser_version ?? ''}`.trim(); break;
    case 'model': raw = oneOf(ctx.device_model, f); detail = `model=${ctx.device_model ?? '—'}`; break;
    case 'language': raw = oneOf(ctx.language, f); detail = `language=${ctx.language ?? '—'}`; break;
    case 'user_agent': {
      const ua = lc(ctx.user_agent);
      raw = ua !== '' && list(f).some((x) => x && ua.includes(x));
      detail = 'user agent';
      break;
    }
    case 'param': {
      const v = ctx.params?.[f.name];
      raw = textOp(Array.isArray(v) ? v[0] : v, f);
      detail = `${f.name}=${Array.isArray(v) ? v[0] : (v ?? '—')}`;
      break;
    }
    case 'sub_id': raw = textOp(ctx.fields?.[f.name], f); detail = `${f.name}=${ctx.fields?.[f.name] ?? '—'}`; break;
    case 'referrer': {
      const r = lc(ctx.referrer);
      raw = r !== '' && list(f).some((x) => x && r.includes(x));
      detail = `referrer=${ctx.referrer ?? '—'}`;
      break;
    }
    case 'empty_referrer': raw = !ctx.referrer; detail = ctx.referrer ? 'has referrer' : 'no referrer'; break;
    case 'keyword': case 'creative_id': case 'ad_campaign_id':
      raw = oneOf(ctx.fields?.[f.type], f);
      detail = `${f.type}=${ctx.fields?.[f.type] ?? '—'}`;
      break;
    case 'schedule': {
      const { day, time } = localParts(ctx.now, ctx.tz);
      const days = Array.isArray(f.days) && f.days.length ? f.days : [0, 1, 2, 3, 4, 5, 6];
      const from = f.from ?? '00:00';
      const to = f.to ?? '24:00';
      const inTime = from <= to ? time >= from && time < to : time >= from || time < to; // overnight window
      raw = days.includes(day) && inTime;
      detail = `local ${time}, day ${day}`;
      break;
    }
    case 'date_between': {
      const { date } = localParts(ctx.now, ctx.tz);
      raw = (!f.from || date >= f.from) && (!f.to || date <= f.to);
      detail = `local date ${date}`;
      break;
    }
    case 'click_limit': {
      const n = await ctx.kv.count(limitKey(flow.id, f.period));
      raw = n < Number(f.max);
      detail = `${n}/${f.max} this ${f.period}`;
      break;
    }
    default:
      raw = false;
      detail = `unknown filter "${f.type}"`;
  }
  const matched = f.mode === 'is_not' ? !raw : Boolean(raw);
  return { matched, detail };
}

/**
 * Tests all filters of a flow.
 * @returns {Promise<{matched:boolean, filters:{type:string, mode:string, matched:boolean, detail:string}[]}>}
 */
export async function matchFlow(flow, ctx) {
  const results = [];
  for (const f of flow.filters ?? []) {
    const r = await evaluateFilter(f, ctx, flow);
    results.push({ type: f.type, mode: f.mode ?? 'is', ...r });
  }
  const matched = results.length === 0 ? true : flow.match_all === false ? results.some((r) => r.matched) : results.every((r) => r.matched);
  return { matched, filters: results };
}
