// What an affiliate sees (release plan v0.5). Every function takes the affiliate's scope, which
// the server builds from the login; nothing here selects revenue, and payout stays in the deal's currency.
import { pageArgs, pageResult, dateRangeSql } from '../helpers.js';
import { requireScope } from '../scope.js';
import { buildReport, column, MAX_ROWS } from './reportBuilder.js';
import { IN_RANGE, oldestRawDay, timeZoneLiteral } from './stats.js';

export const PORTAL_FIELDS = Object.freeze([
  'day', 'campaign_id', 'offer_id', 'country', 'device_type',
  ...Array.from({ length: 30 }, (_, i) => `sub_id_${i + 1}`),
]);
const IN_SUMMARY = new Set(['day', 'campaign_id', 'offer_id', 'country', 'device_type', 'sub_id_1']);
const COUNTS = ['clicks', 'unique_clicks', 'leads', 'sales', 'rejected', 'trash'];

function affiliate(scope) {
  if (requireScope(scope).role !== 'affiliate' || !scope.sourceId) throw new Error('an affiliate scope is required');
  return scope;
}

/** Payable payout per group and currency, from the conversions of the same clicks. */
async function payouts(db, scope, def, tz) {
  const { from, to, group_by: groups = [], filters = [] } = def;
  const fields = [...groups, ...filters.map((f) => f.field)];
  const params = [from, to, ...filters.map((f) => f.values.map(String)), scope.sourceId];
  const keys = groups.map((g, i) => `(${column(g, 'conversion', 'click', tz)})::text AS g${i}`);
  const where = filters
    .map((f, i) => ` AND COALESCE((${column(f.field, 'conversion', 'click', tz)})::text, '') = ANY($${3 + i}::text[])`)
    .join('');
  const needsClick = fields.some((f) => !IN_SUMMARY.has(f));
  const { rows } = await db.query(
    `SELECT ${[...keys, 'COALESCE(v.payout_currency, \'INR\') AS currency', 'sum(v.payout)::float AS payout'].join(', ')}
       FROM conversions v
       ${needsClick ? 'LEFT JOIN LATERAL (SELECT * FROM clicks c WHERE c.subid = v.subid ORDER BY c.created_at DESC LIMIT 1) k ON true' : ''}
      WHERE ${IN_RANGE('v.click_bucket', tz)} AND v.source_id = $${params.length} AND v.payable AND v.payout IS NOT NULL${where}
      GROUP BY ${[...groups.map((_, i) => i + 1), groups.length + 1].join(', ')}`,
    params,
  );
  return rows;
}

const round = (n) => Math.round(n * 10_000) / 10_000;

/** Only the fields an affiliate may see, built by hand so nothing slips through. */
function item(row, money) {
  const conversions = row.leads + row.sales;
  const out = Object.fromEntries(COUNTS.map((c) => [c, row[c]]));
  out.cr = row.unique_clicks ? round(conversions / row.unique_clicks) : null;
  out.payout = money;
  out.payout_per_click = Object.fromEntries(row.clicks ? Object.entries(money).map(([cur, v]) => [cur, round(v / row.clicks)]) : []);
  return out;
}

/** The affiliate's campaigns shown by their link (alias), not by our internal name. */
async function aliases(db, scope) {
  const { rows } = await db.query('SELECT id, alias FROM campaigns WHERE source_id = $1', [scope.sourceId]);
  return new Map(rows.map((r) => [String(r.id), r.alias]));
}

/** @param {{from:string, to:string, group_by?:string[], filters?:{field:string, values:any[]}[]}} definition */
export async function report(db, scope, definition) {
  affiliate(scope);
  let def = { group_by: [], filters: [], ...definition, date_basis: 'click' };
  for (const f of [...def.group_by, ...def.filters.map((x) => x.field)]) {
    if (!PORTAL_FIELDS.includes(f)) throw new Error(`field "${f}" is not available`);
  }
  let limitedFrom = null;
  if (buildReport(scope, def).source === 'raw') {
    const oldest = await oldestRawDay(db);
    if (def.from < oldest) {
      def = { ...def, from: oldest };
      limitedFrom = oldest;
    }
  }
  const tz = await timeZoneLiteral(db);
  const { sql, params, groups } = buildReport(scope, def, tz);
  const { rows } = await db.query(`${sql} LIMIT ${MAX_ROWS}`, params);
  const money = new Map();
  const totalMoney = {};
  for (const r of await payouts(db, scope, def, tz)) {
    const key = JSON.stringify(groups.map((_, i) => r[`g${i}`]));
    const m = money.get(key) ?? {};
    m[r.currency] = round((m[r.currency] ?? 0) + r.payout);
    money.set(key, m);
    totalMoney[r.currency] = round((totalMoney[r.currency] ?? 0) + r.payout);
  }
  const campaigns = groups.includes('campaign_id') ? await aliases(db, scope) : null;

  const totals = Object.fromEntries(COUNTS.map((c) => [c, 0]));
  const items = [];
  for (const row of rows) {
    for (const c of COUNTS) totals[c] += row[c];
    if (!groups.length) continue;
    const keys = groups.map((_, i) => row[`g${i}`]);
    const names = groups.map((g, i) => {
      if (g === 'campaign_id') return campaigns.get(row[`g${i}`]) ?? '';
      if (g === 'offer_id') return row[`n${i}`] ?? '';
      return row[`g${i}`] ?? '';
    });
    items.push({ keys, names, ...item(row, money.get(JSON.stringify(keys)) ?? {}) });
  }
  return { group_by: groups, limited_from: limitedFrom, items, totals: item(totals, totalMoney) };
}

export async function conversions(db, scope, { clickId, status, from, to, tz, page }) {
  const params = [affiliate(scope).sourceId];
  const where = ['v.source_id = $1'];
  if (clickId) {
    params.push(clickId);
    where.push(`v.external_id = $${params.length}`);
  }
  if (status) {
    params.push(status);
    where.push(`v.status = $${params.length}`);
  }
  dateRangeSql('v.created_at', { from, to, tz }, where, params);
  const pa = pageArgs(page);
  params.push(pa.limit, pa.offset);
  const { rows } = await db.query(
    `SELECT v.created_at, v.updated_at, v.external_id AS click_id, v.status,
            (CASE WHEN v.payable THEN COALESCE(v.payout, 0) ELSE 0 END)::float AS payout, v.payout_currency,
            c.alias AS link, o.name AS offer_name, v.country, v.sub_id_1, v.sub_id_2, v.sub_id_3, v.sub_id_4, v.sub_id_5
       FROM conversions v
       LEFT JOIN campaigns c ON c.id = v.campaign_id
       LEFT JOIN offers o ON o.id = v.offer_id
      WHERE ${where.join(' AND ')}
      ORDER BY v.created_at DESC, v.id DESC
      LIMIT $${params.length - 1} OFFSET $${params.length}`,
    params,
  );
  return pageResult(rows, pa.page);
}

/** The active campaigns of the affiliate's source, with what is needed to write each link. */
export async function links(db, scope) {
  const { rows } = await db.query(
    `SELECT c.alias, d.host AS domain_host, s.mapping AS source_mapping, c.mapping AS campaign_mapping
       FROM campaigns c JOIN domains d ON d.id = c.domain_id JOIN sources s ON s.id = c.source_id
      WHERE c.source_id = $1 AND c.status = 'active' ORDER BY c.alias`,
    [affiliate(scope).sourceId],
  );
  return rows;
}

export async function postbackLog(db, scope, { page }) {
  const pa = pageArgs(page);
  const { rows } = await db.query(
    `SELECT l.sent_at, l.target_type, l.status, l.url, l.method, l.attempt, l.http_status, l.response, l.error, l.ok,
            l.will_retry, v.external_id AS click_id
       FROM postback_out_log l LEFT JOIN conversions v ON v.id = l.conversion_id
      WHERE l.target_type IN ('source', 'test') AND l.target_id = $1
      ORDER BY l.sent_at DESC, l.id DESC LIMIT $2 OFFSET $3`,
    [affiliate(scope).sourceId, pa.limit, pa.offset],
  );
  return pageResult(rows, pa.page);
}
