import { pageArgs, pageResult, dateRangeSql } from '../helpers.js';
import { trafficWhere } from '../scope.js';

/** Locks and returns the conversion for (subid, tid), or null. Use inside a transaction. */
export async function getForUpdate(client, subid, tid) {
  const { rows } = await client.query(
    `SELECT id, subid, tid, status, revenue, revenue_currency, payout, payout_currency, payout_model,
            payable, campaign_id, offer_id, source_id, created_at, updated_at
       FROM conversions WHERE subid = $1 AND tid = $2 FOR UPDATE`,
    [subid, tid],
  );
  return rows[0] ?? null;
}

/**
 * Inserts a new conversion. Returns the row, or null if a concurrent request
 * inserted the same (subid, tid) first.
 */
export async function insertIfAbsent(client, c) {
  const { rows } = await client.query(
    `INSERT INTO conversions
       (subid, tid, status, revenue, revenue_currency, campaign_id, offer_id, source_id, external_id,
        sub_id_1, sub_id_2, sub_id_3, sub_id_4, sub_id_5,
        payout, payout_currency, payout_model, payable, payout_rule_id, country,
        flow_id, landing_id, device_type, click_bucket)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20,
             $21, $22, $23, stats_bucket($24::timestamptz))
     ON CONFLICT (subid, tid) DO NOTHING
     RETURNING id, status, revenue, revenue_currency, payout, payout_currency, payout_model, payable, created_at, updated_at`,
    [
      c.subid, c.tid, c.status, c.revenue, c.revenueCurrency, c.campaignId, c.offerId, c.sourceId, c.externalId,
      c.sub1, c.sub2, c.sub3, c.sub4, c.sub5,
      c.payout, c.payoutCurrency, c.payoutModel, c.payable, c.payoutRuleId, c.country,
      c.flowId, c.landingId, c.deviceType, c.clickAt,
    ],
  );
  return rows[0] ?? null;
}

/** Status change: the payout amount is never touched, only `payable`. */
export async function setStatus(client, id, { status, payable, revenue, revenueCurrency }) {
  const { rows } = await client.query(
    `UPDATE conversions
        SET status = $2, payable = $3,
            revenue = COALESCE($4, revenue),
            revenue_currency = COALESCE($5, revenue_currency),
            updated_at = now()
      WHERE id = $1
      RETURNING id, status, revenue, revenue_currency, payout, payout_currency, payout_model, payable, created_at, updated_at`,
    [id, status, payable, revenue, revenueCurrency],
  );
  return rows[0];
}

/** Same status, new revenue value. */
export async function setRevenue(client, id, { revenue, revenueCurrency }) {
  await client.query(
    `UPDATE conversions SET revenue = COALESCE($2, revenue), revenue_currency = COALESCE($3, revenue_currency), updated_at = now()
      WHERE id = $1`,
    [id, revenue, revenueCurrency],
  );
}

export async function addHistory(client, { conversionId, from, to, via }) {
  await client.query(
    `INSERT INTO conversion_history (conversion_id, from_status, to_status, via) VALUES ($1, $2, $3, $4)`,
    [conversionId, from, to, via],
  );
}

export async function history(db, conversionId) {
  const { rows } = await db.query(
    `SELECT id, from_status, to_status, at, via FROM conversion_history WHERE conversion_id = $1 ORDER BY at, id`,
    [conversionId],
  );
  return rows;
}

const LIST_COLS = `v.id, v.subid, v.tid, v.status, v.revenue::float AS revenue, v.revenue_currency,
  v.payout::float AS payout, v.payout_currency, v.payout_model, v.payable, v.external_id,
  v.revenue_inr::float AS revenue_inr, v.payout_inr::float AS payout_inr, v.fx_rate::float AS fx_rate,
  v.campaign_id, c.name AS campaign_name, v.source_id, s.name AS source_name, v.offer_id,
  v.created_at, v.updated_at`;

export async function list(db, scope, { campaignId, sourceId, status, from, to, tz, page }) {
  const where = [];
  const params = [];
  const own = trafficWhere(scope, 'v', params);
  if (own) where.push(own);
  if (campaignId) {
    params.push(campaignId);
    where.push(`v.campaign_id = $${params.length}`);
  }
  if (sourceId) {
    params.push(sourceId);
    where.push(`v.source_id = $${params.length}`);
  }
  if (status) {
    params.push(status);
    where.push(`v.status = $${params.length}`);
  }
  dateRangeSql('v.created_at', { from, to, tz }, where, params);
  const pa = pageArgs(page);
  params.push(pa.limit, pa.offset);
  const { rows } = await db.query(
    `SELECT ${LIST_COLS}
       FROM conversions v
       LEFT JOIN campaigns c ON c.id = v.campaign_id
       LEFT JOIN sources s ON s.id = v.source_id
      ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
      ORDER BY v.created_at DESC, v.id DESC
      LIMIT $${params.length - 1} OFFSET $${params.length}`,
    params,
  );
  return pageResult(rows, pa.page);
}

/** One conversion with the rule that set its payout. */
export async function get(db, scope, id) {
  const params = [id];
  const own = trafficWhere(scope, 'v', params);
  const { rows } = await db.query(
    `SELECT ${LIST_COLS}, v.sub_id_1, v.sub_id_2, v.sub_id_3, v.sub_id_4, v.sub_id_5, v.payout_rule_id,
            r.model AS rule_model, r.amount::float AS rule_amount, r.currency AS rule_currency
       FROM conversions v
       LEFT JOIN campaigns c ON c.id = v.campaign_id
       LEFT JOIN sources s ON s.id = v.source_id
       LEFT JOIN payout_rules r ON r.id = v.payout_rule_id
      WHERE v.id = $1 ${own ? `AND ${own}` : ''}`,
    params,
  );
  return rows[0] ?? null;
}
