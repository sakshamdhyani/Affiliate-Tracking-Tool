import { withTransaction } from '../helpers.js';
import * as flows from './flows.js';
import { campaignWhere } from '../scope.js';

const SELECT = `
  SELECT c.id, c.name, c.domain_id, d.host AS domain_host, c.alias, c.offer_id,
         o.name AS offer_name, o.type AS offer_type, c.source_id, s.name AS source_name,
         c.mapping, c.rotation, c.sticky, c.uniqueness_method, c.uniqueness_hours, c.timezone,
         c.status, c.created_at, c.updated_at, c.owner_user_id,
         c.cost_mode, c.manual_cpc::float AS manual_cpc, c.manual_cpc_currency, c.fb_account_id,
         (c.capi_pixel_id IS NOT NULL AND c.capi_token_encrypted IS NOT NULL) AS capi_on,
         (SELECT count(*)::int FROM flows f WHERE f.campaign_id = c.id) AS flow_count
    FROM campaigns c
    JOIN domains d ON d.id = c.domain_id
    LEFT JOIN offers o ON o.id = c.offer_id
    LEFT JOIN sources s ON s.id = c.source_id`;

export async function list(db, scope) {
  const params = [];
  const own = campaignWhere(scope, 'c', params);
  const { rows } = await db.query(`${SELECT} ${own ? `WHERE ${own}` : ''} ORDER BY c.id DESC`, params);
  return rows;
}

export async function get(db, scope, id) {
  const params = [id];
  const own = campaignWhere(scope, 'c', params);
  const { rows } = await db.query(`${SELECT} WHERE c.id = $1 ${own ? `AND ${own}` : ''}`, params);
  return rows[0] ?? null;
}

const settingsCols = (c) => [
  c.rotation ?? 'position',
  c.sticky ?? false,
  c.uniquenessMethod ?? 'ip_ua',
  c.uniquenessHours ?? 24,
  c.timezone ?? 'Asia/Kolkata',
];

/** Creates the campaign; with offerId it also gets its default flow, so the link works at once. */
const costCols = (c, current = {}) => [
  c.costMode ?? current.cost_mode ?? 'payout',
  c.manualCpc !== undefined ? c.manualCpc : (current.manual_cpc ?? null),
  c.manualCpcCurrency !== undefined ? c.manualCpcCurrency : (current.manual_cpc_currency ?? null),
  c.fbAccountId !== undefined ? c.fbAccountId : (current.fb_account_id ?? null),
];

export async function create(db, scope, c) {
  const ownerId = scope.role === 'buyer' ? scope.userId : (c.ownerUserId ?? scope.userId);
  const { name, domainId, alias, offerId = null, sourceId = null, mapping = [], status = 'active' } = c;
  const id = await withTransaction(db, async (tx) => {
    const { rows } = await tx.query(
      `INSERT INTO campaigns (name, domain_id, alias, offer_id, source_id, mapping, status,
                              rotation, sticky, uniqueness_method, uniqueness_hours, timezone, owner_user_id,
                              cost_mode, manual_cpc, manual_cpc_currency, fb_account_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17) RETURNING id`,
      [name, domainId, alias, offerId, sourceId, JSON.stringify(mapping), status, ...settingsCols(c), ownerId, ...costCols(c)],
    );
    if (offerId) {
      const flow = await tx.query(
        `INSERT INTO flows (campaign_id, name, type, position, schema) VALUES ($1, 'Default', 'default', 0, 'targets') RETURNING id`,
        [rows[0].id],
      );
      await tx.query('INSERT INTO flow_targets (flow_id, offer_id, weight) VALUES ($1, $2, 100)', [flow.rows[0].id, offerId]);
    }
    return rows[0].id;
  });
  return get(db, scope, id);
}

export async function update(db, scope, id, c) {
  const current = await get(db, scope, id);
  if (!current) return null;
  // Only an admin hands a campaign to someone else.
  const ownerId = scope.role === 'buyer' || c.ownerUserId === undefined ? current.owner_user_id : c.ownerUserId;
  const { rowCount } = await db.query(
    `UPDATE campaigns
        SET name = $2, domain_id = $3, alias = $4, source_id = $5, mapping = $6, status = $7,
            rotation = $8, sticky = $9, uniqueness_method = $10, uniqueness_hours = $11, timezone = $12,
            owner_user_id = $13, cost_mode = $14, manual_cpc = $15, manual_cpc_currency = $16, fb_account_id = $17,
            updated_at = now()
      WHERE id = $1`,
    [id, c.name, c.domainId, c.alias, c.sourceId, JSON.stringify(c.mapping), c.status, ...settingsCols(c), ownerId, ...costCols(c, current)],
  );
  return rowCount ? get(db, scope, id) : null;
}

const ROUTING_SELECT = `
  SELECT c.id, c.name, c.status, c.alias, d.host AS domain_host, c.source_id, s.name AS source_name,
         s.mapping AS source_mapping, c.mapping AS campaign_mapping,
         c.rotation, c.sticky, c.uniqueness_method, c.uniqueness_hours, c.timezone
    FROM campaigns c
    JOIN domains d ON d.id = c.domain_id
    LEFT JOIN sources s ON s.id = c.source_id`;

/**
 * Click path: the campaign with its flows and their targets (offers and landings),
 * by host + alias or by id. Returns paused campaigns too; the caller decides.
 */
export async function loadForRouting(db, { host, alias, id }) {
  const { rows } =
    id !== undefined
      ? await db.query(`${ROUTING_SELECT} WHERE c.id = $1`, [id])
      : await db.query(`${ROUTING_SELECT} WHERE d.host = lower($1) AND c.alias = $2`, [host, alias]);
  if (!rows[0]) return null;
  return { ...rows[0], flows: await flows.listForCampaign(db, rows[0].id) };
}

/** All campaigns with their flows, for the click server's snapshot. */
export async function loadAllForRouting(db) {
  const { rows } = await db.query(ROUTING_SELECT);
  const all = await flows.listAll(db);
  return rows.map((c) => ({ ...c, flows: all.filter((f) => f.campaign_id === c.id) }));
}
