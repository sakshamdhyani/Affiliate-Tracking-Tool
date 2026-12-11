import { TRACKING_FIELDS } from '@tracker/core';
import { pageArgs, pageResult, dateRangeSql } from '../helpers.js';

// What we learn about the visitor (release plan v0.3) and how the click was routed.
const ENRICH = [
  'country', 'region', 'city', 'isp', 'asn', 'device_type', 'device_vendor', 'device_model', 'os', 'os_version',
  'browser', 'browser_version', 'language', 'is_bot', 'bot_reason',
];
const ROUTE = ['flow_id', 'landing_id', 'is_unique_campaign', 'is_unique_flow', 'is_unique_global', 'route_reason'];
const BASE = ['subid', 'campaign_id', 'offer_id', 'source_id', 'ip', 'user_agent', 'referrer', 'params', 'extra_params', 'unresolved_params'];
const COLUMNS = [...BASE, ...ENRICH, ...ROUTE, ...TRACKING_FIELDS];

/**
 * @param {object} click  { subid, campaignId, offerId, sourceId, ip, userAgent, referrer, params,
 *                          fields: {external_id, sub_id_1 …}, extra: {…}, unresolved: [],
 *                          visitor: {country, device_type, is_bot …}, flowId, landingId, unique, routeReason }
 */
export async function insert(db, click) {
  const values = [
    click.subid,
    click.campaignId,
    click.offerId ?? null,
    click.sourceId ?? null,
    click.ip,
    click.userAgent,
    click.referrer,
    JSON.stringify(click.params ?? {}),
    JSON.stringify(click.extra ?? {}),
    click.unresolved ?? [],
    ...ENRICH.map((c) => (c === 'is_bot' ? Boolean(click.visitor?.is_bot) : (click.visitor?.[c] ?? null))),
    click.flowId ?? null,
    click.landingId ?? null,
    click.unique?.is_unique_campaign ?? null,
    click.unique?.is_unique_flow ?? null,
    click.unique?.is_unique_global ?? null,
    click.routeReason ?? null,
    ...TRACKING_FIELDS.map((f) => click.fields?.[f] || null),
  ];
  const marks = values.map((_, i) => `$${i + 1}`).join(', ');
  await db.query(`INSERT INTO clicks (${COLUMNS.join(', ')}) VALUES (${marks})`, values);
}

/** Full click row; `ip_text` is the address as text. */
export async function findBySubid(db, subid) {
  const { rows } = await db.query(
    `SELECT k.*, host(k.ip) AS ip_text FROM clicks k WHERE k.subid = $1 ORDER BY k.created_at DESC LIMIT 1`,
    [subid],
  );
  return rows[0] ?? null;
}

/** Landing → offer: records the LP click and the offer that was shown (only the first LP click keeps its time). */
export async function markLandingClick(db, subid, offerId) {
  await db.query(`UPDATE clicks SET lp_clicked_at = COALESCE(lp_clicked_at, now()), offer_id = $2 WHERE subid = $1`, [subid, offerId]);
}

const LIST_COLS = [
  'subid', 'created_at', 'campaign_id', 'offer_id', 'source_id', 'user_agent', 'referrer', 'params', 'extra_params',
  'unresolved_params', ...ENRICH, ...ROUTE, 'lp_clicked_at', ...TRACKING_FIELDS,
]
  .map((c) => `k.${c}`)
  .join(', ');

/** Click log: 50 per page, newest first. */
export async function list(db, { campaignId, from, to, tz, page, country, deviceType, isBot, flowId, landingId, isUnique }) {
  const where = [];
  const params = [];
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
