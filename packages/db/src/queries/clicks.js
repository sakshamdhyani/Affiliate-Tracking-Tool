import { TRACKING_FIELDS } from '@tracker/core';
import { pageArgs, pageResult, dateRangeSql } from '../helpers.js';

const BASE = ['subid', 'campaign_id', 'offer_id', 'source_id', 'ip', 'user_agent', 'referrer', 'params', 'extra_params', 'unresolved_params'];
const COLUMNS = [...BASE, ...TRACKING_FIELDS];

/**
 * @param {object} click  { subid, campaignId, offerId, sourceId, ip, userAgent, referrer,
 *                          params, fields: {external_id, sub_id_1 …}, extra: {…}, unresolved: [] }
 */
export async function insert(db, click) {
  const values = [
    click.subid,
    click.campaignId,
    click.offerId,
    click.sourceId ?? null,
    click.ip,
    click.userAgent,
    click.referrer,
    JSON.stringify(click.params ?? {}),
    JSON.stringify(click.extra ?? {}),
    click.unresolved ?? [],
    ...TRACKING_FIELDS.map((f) => click.fields?.[f] || null),
  ];
  const marks = values.map((_, i) => `$${i + 1}`).join(', ');
  await db.query(`INSERT INTO clicks (${COLUMNS.join(', ')}) VALUES (${marks})`, values);
}

/** Full click row; `ip` comes back as text. */
export async function findBySubid(db, subid) {
  const { rows } = await db.query(
    `SELECT k.*, host(k.ip) AS ip_text FROM clicks k WHERE k.subid = $1 ORDER BY k.created_at DESC LIMIT 1`,
    [subid],
  );
  return rows[0] ?? null;
}

const LIST_COLS = ['subid', 'created_at', 'campaign_id', 'offer_id', 'source_id', 'user_agent', 'referrer', 'params', 'extra_params', 'unresolved_params', ...TRACKING_FIELDS]
  .map((c) => `k.${c}`)
  .join(', ');

/** Click log: 50 per page, newest first. */
export async function list(db, { campaignId, from, to, tz, page }) {
  const where = [];
  const params = [];
  if (campaignId) {
    params.push(campaignId);
    where.push(`k.campaign_id = $${params.length}`);
  }
  dateRangeSql('k.created_at', { from, to, tz }, where, params);
  const pa = pageArgs(page);
  params.push(pa.limit, pa.offset);
  const { rows } = await db.query(
    `SELECT ${LIST_COLS}, c.name AS campaign_name, s.name AS source_name, host(k.ip) AS ip
       FROM clicks k
       LEFT JOIN campaigns c ON c.id = k.campaign_id
       LEFT JOIN sources s ON s.id = k.source_id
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
