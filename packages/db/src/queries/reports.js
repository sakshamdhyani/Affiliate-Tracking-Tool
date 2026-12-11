import { dateRangeSql } from '../helpers.js';
import { trafficWhere } from '../scope.js';

const GROUPS = {
  campaign: { column: 'campaign_id', table: 'campaigns' },
  source: { column: 'source_id', table: 'sources' },
};

const MONEY_KEYS = ['revenue_hold', 'revenue_confirmed', 'revenue_rejected', 'payout', 'profit'];
const emptyMoney = () => Object.fromEntries(MONEY_KEYS.map((k) => [k, 0]));
const round = (n) => Math.round(n * 10000) / 10000;

function addMoney(target, currency, patch) {
  const m = (target[currency] ??= emptyMoney());
  for (const [k, v] of Object.entries(patch)) m[k] += v;
}

/**
 * Daily report (release plan v0.2): plain SQL over clicks and conversions.
 * Money is totalled per currency until v0.4 converts to INR.
 *  revenue_*  = the CRM's revenue by status bucket (hold = lead, confirmed = sale, rejected)
 *  payout     = payable affiliate payout only
 *  profit     = revenue_confirmed − payout, in the same currency
 * Conversions are counted on the day they were first recorded, by their current status.
 */
export async function daily(db, scope, { from, to, tz, group = 'campaign' }) {
  const g = GROUPS[group];
  if (!g) throw new Error(`unknown group "${group}"`);

  const clickWhere = [];
  const clickParams = [];
  dateRangeSql('k.created_at', { from, to, tz }, clickWhere, clickParams);
  const convWhere = [];
  const convParams = [];
  dateRangeSql('v.created_at', { from, to, tz }, convWhere, convParams);
  for (const [alias, where, params] of [['k', clickWhere, clickParams], ['v', convWhere, convParams]]) {
    const own = trafficWhere(scope, alias, params);
    if (own) where.push(own);
  }
  const tzIdx = (params) => params.push(tz);
  const clickTz = tzIdx(clickParams);
  const convTz = tzIdx(convParams);
  const whereSql = (w) => (w.length ? `WHERE ${w.join(' AND ')}` : '');
  const day = (col, idx) => `to_char((${col} AT TIME ZONE $${idx})::date, 'YYYY-MM-DD')`;

  const [clickRes, countRes, revenueRes, payoutRes] = await Promise.all([
    db.query(
      `SELECT ${day('k.created_at', clickTz)} AS day, k.${g.column} AS key,
              count(*)::int AS clicks, count(DISTINCT (k.ip, k.user_agent))::int AS unique_clicks
         FROM clicks k ${whereSql(clickWhere)} GROUP BY 1, 2`,
      clickParams,
    ),
    db.query(
      `SELECT ${day('v.created_at', convTz)} AS day, v.${g.column} AS key,
              count(*) FILTER (WHERE v.status = 'lead')::int AS leads,
              count(*) FILTER (WHERE v.status = 'sale')::int AS sales,
              count(*) FILTER (WHERE v.status = 'rejected')::int AS rejected,
              count(*) FILTER (WHERE v.status = 'trash')::int AS trash
         FROM conversions v ${whereSql(convWhere)} GROUP BY 1, 2`,
      convParams,
    ),
    db.query(
      `SELECT ${day('v.created_at', convTz)} AS day, v.${g.column} AS key, v.revenue_currency AS currency,
              COALESCE(sum(v.revenue) FILTER (WHERE t.revenue_bucket = 'hold'), 0)::float AS revenue_hold,
              COALESCE(sum(v.revenue) FILTER (WHERE t.revenue_bucket = 'confirmed'), 0)::float AS revenue_confirmed,
              COALESCE(sum(v.revenue) FILTER (WHERE t.revenue_bucket = 'rejected'), 0)::float AS revenue_rejected
         FROM conversions v JOIN conversion_types t ON t.status = v.status
         ${whereSql([...convWhere, 'v.revenue IS NOT NULL'])} GROUP BY 1, 2, 3`,
      convParams,
    ),
    db.query(
      `SELECT ${day('v.created_at', convTz)} AS day, v.${g.column} AS key, v.payout_currency AS currency,
              COALESCE(sum(v.payout), 0)::float AS payout
         FROM conversions v
         ${whereSql([...convWhere, 'v.payable', 'v.payout IS NOT NULL'])} GROUP BY 1, 2, 3`,
      convParams,
    ),
  ]);

  const rows = new Map();
  const row = (dayKey, key) => {
    const id = `${dayKey}|${key ?? ''}`;
    if (!rows.has(id)) {
      rows.set(id, { date: dayKey, key_id: key, clicks: 0, unique_clicks: 0, leads: 0, sales: 0, rejected: 0, trash: 0, money: {} });
    }
    return rows.get(id);
  };
  for (const r of clickRes.rows) Object.assign(row(r.day, r.key), { clicks: r.clicks, unique_clicks: r.unique_clicks });
  for (const r of countRes.rows) Object.assign(row(r.day, r.key), { leads: r.leads, sales: r.sales, rejected: r.rejected, trash: r.trash });
  for (const r of revenueRes.rows) {
    addMoney(row(r.day, r.key).money, r.currency ?? '—', {
      revenue_hold: r.revenue_hold,
      revenue_confirmed: r.revenue_confirmed,
      revenue_rejected: r.revenue_rejected,
      profit: r.revenue_confirmed,
    });
  }
  for (const r of payoutRes.rows) addMoney(row(r.day, r.key).money, r.currency ?? '—', { payout: r.payout, profit: -r.payout });

  const keyIds = [...new Set([...rows.values()].map((r) => r.key_id).filter((k) => k !== null))];
  const names = new Map();
  if (keyIds.length) {
    const { rows: nameRows } = await db.query(`SELECT id, name FROM ${g.table} WHERE id = ANY($1::int[])`, [keyIds]);
    for (const n of nameRows) names.set(n.id, n.name);
  }

  const items = [...rows.values()]
    .map((r) => ({ ...r, key_name: r.key_id === null ? (group === 'source' ? 'No source' : 'No campaign') : (names.get(r.key_id) ?? `#${r.key_id}`) }))
    .sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : a.key_name.localeCompare(b.key_name)));
  for (const it of items) for (const m of Object.values(it.money)) for (const k of MONEY_KEYS) m[k] = round(m[k]);

  const totals = { clicks: 0, unique_clicks: 0, leads: 0, sales: 0, rejected: 0, trash: 0, money: {} };
  for (const it of items) {
    for (const k of ['clicks', 'unique_clicks', 'leads', 'sales', 'rejected', 'trash']) totals[k] += it[k];
    for (const [cur, m] of Object.entries(it.money)) addMoney(totals.money, cur, m);
  }
  for (const m of Object.values(totals.money)) for (const k of MONEY_KEYS) m[k] = round(m[k]);
  return { group, items, totals };
}
