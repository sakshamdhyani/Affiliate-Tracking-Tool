import { TRACKING_FIELDS } from '@tracker/core';
import { pageArgs, pageResult, dateRangeSql } from '../helpers.js';
import { insertClickRows } from './stats.js';
import { trafficWhere } from '../scope.js';

// What we learn about the visitor (release plan v0.3) and how the click was routed.
const ENRICH = [
  'country', 'region', 'city', 'isp', 'asn', 'device_type', 'device_vendor', 'device_model', 'os', 'os_version',
  'browser', 'browser_version', 'language', 'is_bot', 'bot_reason',
];
const ROUTE = ['flow_id', 'landing_id', 'is_unique_campaign', 'is_unique_flow', 'is_unique_global', 'route_reason'];
const BASE = ['subid', 'campaign_id', 'offer_id', 'source_id', 'ip', 'user_agent', 'referrer', 'params', 'extra_params', 'unresolved_params'];
const COLUMNS = [...BASE, ...ENRICH, ...ROUTE, ...TRACKING_FIELDS];

// A NUL byte or half an emoji would make Postgres refuse the whole batch.
const clean = (v) => {
  if (typeof v === 'string') return v.toWellFormed().replaceAll('\u0000', '');
  if (Array.isArray(v)) return v.map(clean);
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [clean(k), clean(x)]));
  return v;
};

/**
 * The click as a database row (keys are column names). This is also what is queued and cached,
 * so it reads the same as findBySubid().
 *
 * @param {object} click  { subid, createdAt, campaignId, offerId, sourceId, ip, userAgent, referrer, params,
 *                          fields: {external_id, sub_id_1 …}, extra: {…}, unresolved: [],
 *                          visitor: {country, device_type, is_bot …}, flowId, landingId, unique, routeReason }
 */
export function toRow(click) {
  const row = {
    subid: click.subid,
    created_at: (click.createdAt ?? new Date()).toISOString(),
    campaign_id: click.campaignId,
    offer_id: click.offerId ?? null,
    source_id: click.sourceId ?? null,
    ip: click.ip ?? null,
    user_agent: click.userAgent ?? null,
    referrer: click.referrer ?? null,
    params: click.params ?? {},
    extra_params: click.extra ?? {},
    unresolved_params: click.unresolved ?? [],
    flow_id: click.flowId ?? null,
    landing_id: click.landingId ?? null,
    is_unique_campaign: click.unique?.is_unique_campaign ?? null,
    is_unique_flow: click.unique?.is_unique_flow ?? null,
    is_unique_global: click.unique?.is_unique_global ?? null,
    route_reason: click.routeReason ?? null,
    lp_clicked_at: null,
  };
  for (const c of ENRICH) row[c] = c === 'is_bot' ? Boolean(click.visitor?.is_bot) : (click.visitor?.[c] ?? null);
  for (const f of TRACKING_FIELDS) row[f] = click.fields?.[f] || null;
  return { ...clean(row), ip_text: click.ip ?? null };
}

/** Writes queued rows (toRow) and counts them in the hourly summaries. */
export const insertRows = (db, rows) => insertClickRows(db, [...COLUMNS, 'created_at', 'lp_clicked_at'], rows);

export const insert = (db, click) => insertRows(db, [toRow(click)]);

/** Full click row; `ip_text` is the address as text. */
export async function findBySubid(db, subid) {
  const { rows } = await db.query(
    `SELECT k.*, host(k.ip) AS ip_text FROM clicks k WHERE k.subid = $1 ORDER BY k.created_at DESC LIMIT 1`,
    [subid],
  );
  return rows[0] ?? null;
}

const LIST_COLS = [
  'subid', 'created_at', 'campaign_id', 'offer_id', 'source_id', 'user_agent', 'referrer', 'params', 'extra_params',
  'unresolved_params', ...ENRICH, ...ROUTE, 'lp_clicked_at', ...TRACKING_FIELDS,
]
  .map((c) => `k.${c}`)
  .join(', ');

/** Click log: 50 per page, newest first. */
export async function list(db, scope, { campaignId, from, to, tz, page, country, deviceType, isBot, flowId, landingId, isUnique }) {
  const where = [];
  const params = [];
  const own = trafficWhere(scope, 'k', params);
  if (own) where.push(own);
  const eq = (col, v) => {
    params.push(v);
    where.push(`${col} = $${params.length}`);
  };
  if (campaignId) eq('k.campaign_id', campaignId);
  if (country) eq('k.country', country);
  if (deviceType) eq('k.device_type', deviceType);
  if (isBot !== undefined) eq('k.is_bot', isBot);
  if (flowId) eq('k.flow_id', flowId);
  if (landingId) eq('k.landing_id', landingId);
  if (isUnique !== undefined) eq('k.is_unique_campaign', isUnique);
  dateRangeSql('k.created_at', { from, to, tz }, where, params);
  const pa = pageArgs(page);
  params.push(pa.limit, pa.offset);
  const { rows } = await db.query(
    `SELECT ${LIST_COLS}, c.name AS campaign_name, s.name AS source_name, fl.name AS flow_name,
            ld.name AS landing_name, host(k.ip) AS ip
       FROM clicks k
       LEFT JOIN campaigns c ON c.id = k.campaign_id
       LEFT JOIN sources s ON s.id = k.source_id
       LEFT JOIN flows fl ON fl.id = k.flow_id
       LEFT JOIN landings ld ON ld.id = k.landing_id
      ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
      ORDER BY k.created_at DESC
      LIMIT $${params.length - 1} OFFSET $${params.length}`,
    params,
  );
  // Keep only the tracking fields that have a value, so the log stays readable.
  const items = rows.map((r) => {
    const fields = {};
    for (const f of TRACKING_FIELDS) {
      if (r[f]) fields[f] = r[f];
      delete r[f];
    }
    return { ...r, fields };
  });
  return pageResult(items, pa.page);
}
