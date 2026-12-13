import { withTransaction } from '../helpers.js';
import * as flows from './flows.js';
import { campaignWhere } from '../scope.js';

const SELECT = `
  SELECT c.id, c.name, c.domain_id, d.host AS domain_host, c.alias, c.offer_id,
         o.name AS offer_name, o.type AS offer_type, c.source_id, s.name AS source_name,
         c.mapping, c.rotation, c.sticky, c.uniqueness_method, c.uniqueness_hours, c.timezone,
         c.status, c.created_at, c.updated_at, c.owner_user_id,
         c.cost_mode, c.manual_cpc::float AS manual_cpc, c.manual_cpc_currency, c.fb_account_id,
         (c.fb_pixel_id IS NOT NULL OR (c.capi_pixel_id IS NOT NULL AND c.capi_token_encrypted IS NOT NULL)) AS capi_on,
         (SELECT count(*)::int FROM flows f WHERE f.campaign_id = c.id) AS flow_count
    FROM campaigns c
    JOIN domains d ON d.id = c.domain_id
    LEFT JOIN offers o ON o.id = c.offer_id
    LEFT JOIN sources s ON s.id = c.source_id`;

export async function list(db, scope, { archived = false } = {}) {
  const params = [];
  const own = campaignWhere(scope, 'c', params);
  const where = [own, archived ? null : "c.status <> 'archived'"].filter(Boolean).join(' AND ');
  const { rows } = await db.query(`${SELECT} ${where ? `WHERE ${where}` : ''} ORDER BY c.id DESC`, params);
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

/** Archive sets 'archived'; restore goes back to 'paused', so a campaign never starts taking traffic by itself. */
export async function setStatus(db, scope, id, status) {
  if (!(await get(db, scope, id))) return null;
  await db.query('UPDATE campaigns SET status = $2, updated_at = now() WHERE id = $1', [id, status]);
  return get(db, scope, id);
}

/** Why a campaign cannot be deleted, or null when it is empty. */
export async function trafficReason(db, id) {
  const { rows } = await db.query(
    `SELECT EXISTS (SELECT 1 FROM clicks WHERE campaign_id = $1) AS clicks,
            EXISTS (SELECT 1 FROM conversions WHERE campaign_id = $1) AS conversions,
            EXISTS (SELECT 1 FROM stats_hourly WHERE campaign_id = $1) AS stats`,
    [id],
  );
  const r = rows[0];
  return r.clicks || r.conversions || r.stats ? 'it has clicks or conversions (archive it instead)' : null;
}

/** Deletes an empty campaign; flows, targets and extra postbacks go with it (cascade). */
export async function remove(db, scope, id) {
  if (!(await get(db, scope, id))) return false;
  await db.query('DELETE FROM campaigns WHERE id = $1', [id]);
  return true;
}

/**
 * A paused copy: same settings, mapping, flows (with targets and filters) and extra postbacks.
 * Not copied: the Facebook CAPI pixel and token. The alias becomes <alias>-copy, -copy2, ...
 */
export async function clone(db, scope, id) {
  const src = await get(db, scope, id);
  if (!src) return null;
  const newId = await withTransaction(db, async (tx) => {
    const base = src.alias.slice(0, 55);
    const taken = new Set(
      (await tx.query('SELECT alias FROM campaigns WHERE domain_id = $1 AND alias LIKE $2', [src.domain_id, `${base}-copy%`])).rows.map((r) => r.alias),
    );
    let alias = `${base}-copy`;
    for (let n = 2; taken.has(alias); n++) alias = `${base}-copy${n}`;
    const ownerId = scope.role === 'buyer' ? scope.userId : src.owner_user_id;
    const { rows } = await tx.query(
      `INSERT INTO campaigns (name, domain_id, alias, offer_id, source_id, mapping, status, rotation, sticky,
                              uniqueness_method, uniqueness_hours, timezone, owner_user_id,
                              cost_mode, manual_cpc, manual_cpc_currency, fb_account_id)
       SELECT left(name, 190) || ' (copy)', domain_id, $2, offer_id, source_id, mapping, 'paused', rotation, sticky,
              uniqueness_method, uniqueness_hours, timezone, $3,
              cost_mode, manual_cpc, manual_cpc_currency, fb_account_id
         FROM campaigns WHERE id = $1 RETURNING id`,
      [id, alias, ownerId],
    );
    const copyId = rows[0].id;
    const flows = await tx.query('SELECT * FROM flows WHERE campaign_id = $1 ORDER BY id', [id]);
    for (const f of flows.rows) {
      const nf = await tx.query(
        `INSERT INTO flows (campaign_id, name, type, position, weight, match_all, filters, schema, redirect_url, action, active)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) RETURNING id`,
        [copyId, f.name, f.type, f.position, f.weight, f.match_all, JSON.stringify(f.filters), f.schema, f.redirect_url,
          f.action === null ? null : JSON.stringify(f.action), f.active],
      );
      await tx.query(
        `INSERT INTO flow_targets (flow_id, landing_id, offer_id, weight)
         SELECT $1, landing_id, offer_id, weight FROM flow_targets WHERE flow_id = $2 ORDER BY id`,
        [nf.rows[0].id, f.id],
      );
    }
    await tx.query(
      `INSERT INTO campaign_postbacks (campaign_id, url, method, statuses, active)
       SELECT $1, url, method, statuses, active FROM campaign_postbacks WHERE campaign_id = $2 ORDER BY id`,
      [copyId, id],
    );
    return copyId;
  });
  return get(db, scope, newId);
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
