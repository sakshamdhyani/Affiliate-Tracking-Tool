// Calls to Meta's Graph API (release plan v1.0): ad account details, spend by ad set and day, and
// Conversions API events. The token travels in a header, so it never ends up in a logged address.
import { createHash } from 'node:crypto';

export const GRAPH_URL = 'https://graph.facebook.com';
export const USAGE_LIMIT_PERCENT = 75;
const MAX_PAGES = 200;

export class FacebookError extends Error {
  constructor(message, { code = null, httpStatus = null } = {}) {
    super(message);
    this.code = code;
    this.httpStatus = httpStatus;
  }

  /** The token was revoked or expired, or lost the permission it needs. */
  get isAuth() {
    return this.code === 190 || this.code === 102 || this.code === 10 || (this.code >= 200 && this.code < 300);
  }
}

/** The highest "percent of the limit used" that Meta reports in its usage headers. */
export function usagePercent(headers) {
  let max = 0;
  const walk = (value) => {
    if (Array.isArray(value)) return value.forEach(walk);
    if (!value || typeof value !== 'object') return undefined;
    for (const [key, v] of Object.entries(value)) {
      if (typeof v === 'number' && /(_pct|call_count|total_cputime|total_time)$/.test(key)) max = Math.max(max, v);
      else walk(v);
    }
    return undefined;
  };
  for (const name of ['x-fb-ads-insights-throttle', 'x-business-use-case-usage', 'x-ad-account-usage', 'x-app-usage']) {
    try {
      walk(JSON.parse(headers?.get?.(name) ?? 'null'));
    } catch {
      /* not JSON */
    }
  }
  return max;
}

async function request(url, { token, method = 'GET', body, fetchImpl = fetch, timeoutMs = 30_000 }) {
  let res;
  try {
    res = await fetchImpl(url, {
      method,
      headers: { Authorization: `Bearer ${token}`, ...(body && { 'Content-Type': 'application/json' }) },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (err) {
    throw new FacebookError(`Facebook could not be reached (${err.name === 'TimeoutError' ? 'timeout' : (err.cause?.code ?? err.message)})`);
  }
  const text = await res.text();
  let data = null;
  try {
    data = JSON.parse(text);
  } catch {
    /* handled below */
  }
  if (res.status >= 400 || data?.error || !data) {
    throw new FacebookError(data?.error?.message ?? `Facebook answered HTTP ${res.status}`, { code: data?.error?.code ?? null, httpStatus: res.status });
  }
  return { data, headers: res.headers, status: res.status, text };
}

export const cleanAccountId = (id) => String(id ?? '').trim().replace(/^act_/i, '');

export async function fetchAccount({ accountId, token, version, fetchImpl }) {
  const url = `${GRAPH_URL}/${version}/act_${cleanAccountId(accountId)}?fields=name,currency,timezone_name`;
  const { data } = await request(url, { token, fetchImpl });
  return { name: data.name, currency: data.currency, timezone: data.timezone_name };
}

/** Every ad account the token can read (several pages). Used to pick which ones to connect. */
export async function listAdAccounts({ token, version, fetchImpl }) {
  const query = new URLSearchParams({ fields: 'account_id,name,currency,timezone_name,account_status', limit: '200' });
  let url = `${GRAPH_URL}/${version}/me/adaccounts?${query}`;
  const items = [];
  for (let page = 0; url; page++) {
    if (page >= MAX_PAGES) throw new FacebookError('Facebook returned too many pages');
    const { data } = await request(url, { token, fetchImpl });
    for (const a of data.data ?? []) {
      items.push({
        adAccountId: cleanAccountId(a.account_id ?? a.id),
        name: a.name ?? '',
        currency: a.currency ?? null,
        timezone: a.timezone_name ?? null,
        accountStatus: a.account_status ?? null,
      });
    }
    const next = data.paging?.next;
    url = next && next.startsWith(`${GRAPH_URL}/`) ? next : null;
  }
  return items;
}

/** One row per ad set and day. Slows down when Meta says more than 75% of the limit is used. */
export async function fetchInsights({
  accountId, token, version, since, until, fetchImpl, sleep = (ms) => new Promise((r) => setTimeout(r, ms)),
}) {
  const query = new URLSearchParams({
    level: 'adset',
    fields: 'adset_id,adset_name,campaign_id,campaign_name,spend,impressions,clicks',
    time_range: JSON.stringify({ since, until }),
    time_increment: '1',
    limit: '500',
  });
  let url = `${GRAPH_URL}/${version}/act_${cleanAccountId(accountId)}/insights?${query}`;
  const rows = [];
  for (let page = 0; url; page++) {
    if (page >= MAX_PAGES) throw new FacebookError('Facebook returned too many pages');
    const { data, headers } = await request(url, { token, fetchImpl });
    for (const r of data.data ?? []) {
      rows.push({
        adsetId: String(r.adset_id),
        adsetName: r.adset_name ?? null,
        fbCampaignId: r.campaign_id ? String(r.campaign_id) : null,
        fbCampaignName: r.campaign_name ?? null,
        date: r.date_start,
        spend: Number(r.spend ?? 0),
        impressions: Number(r.impressions ?? 0),
        clicks: Number(r.clicks ?? 0),
      });
    }
    const next = data.paging?.next;
    // The next page must be on Facebook too: the token is sent with it.
    url = next && next.startsWith(`${GRAPH_URL}/`) ? next : null;
    if (usagePercent(headers) > USAGE_LIMIT_PERCENT) await sleep(60_000);
  }
  return rows;
}

// ── Conversions API ─────────────────────────────────────────────

export const CAPI_MAX_AGE_DAYS = 7;
const sha256 = (text) => createHash('sha256').update(text).digest('hex');
const isHash = (text) => /^[a-f0-9]{64}$/.test(text);

/** SHA-256 of the normalised e-mail, or null. */
export function hashEmail(value) {
  const text = String(value ?? '').trim().toLowerCase();
  if (isHash(text)) return text;
  return text.includes('@') ? sha256(text) : null;
}

/** SHA-256 of the phone number as digits with country code. A bare 10-digit number is taken as Indian. */
export function hashPhone(value) {
  const text = String(value ?? '').trim().toLowerCase();
  if (isHash(text)) return text;
  let digits = text.replace(/\D/g, '').replace(/^0+/, '');
  if (digits.length === 10) digits = `91${digits}`;
  return digits.length >= 8 ? sha256(digits) : null;
}

export function capiEvent({ eventName, status, subid, time, clickAt, fbclid, ip, userAgent, sourceUrl, ph, em, value, currency }) {
  return {
    event_name: eventName,
    event_time: Math.floor(new Date(time).getTime() / 1000),
    event_id: `${subid}:${status}`, // Facebook drops a second event with the same id
    action_source: 'website',
    ...(sourceUrl && { event_source_url: sourceUrl }),
    user_data: {
      ...(fbclid && { fbc: `fb.1.${new Date(clickAt).getTime()}.${fbclid}` }),
      ...(ip && { client_ip_address: ip }),
      ...(userAgent && { client_user_agent: userAgent }),
      ...(ph && { ph: [ph] }),
      ...(em && { em: [em] }),
    },
    ...(eventName === 'Purchase' && { custom_data: { value: Number(value ?? 0), currency: currency || 'INR' } }),
  };
}

/** @returns {Promise<{ok:boolean, httpStatus:number|null, response:string|null, error:string|null}>} never throws */
export async function sendCapiEvents({ pixelId, token, version, events, testCode = null, fetchImpl }) {
  const body = { data: events, ...(testCode && { test_event_code: testCode }) };
  try {
    const res = await request(`${GRAPH_URL}/${version}/${pixelId}/events`, { token, method: 'POST', body, fetchImpl, timeoutMs: 15_000 });
    return { ok: true, httpStatus: res.status, response: res.text.slice(0, 1000), error: null };
  } catch (err) {
    return { ok: false, httpStatus: err.httpStatus ?? null, response: null, error: String(err.message).slice(0, 500) };
  }
}
