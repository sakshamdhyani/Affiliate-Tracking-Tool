// Mirrors packages/core/src/mapping.js and statuses.js (the panel does not import server code).
export const NAMED_FIELDS = [
  'external_id', 'keyword', 'creative_id', 'ad_campaign_id', 'adset_id', 'source',
  'fbclid', 'ttclid', 'gclid', 'utm_source', 'utm_medium', 'utm_campaign', 'utm_content', 'utm_term',
];
export const FIELDS = [...NAMED_FIELDS, ...Array.from({ length: 30 }, (_, i) => `sub_id_${i + 1}`)];
export const STATUSES = ['lead', 'sale', 'rejected', 'trash'];
export const PLACEHOLDER_HELP =
  '{external_id} {subid} {status} {payout} {payout_currency} {revenue} {revenue_currency} {tid} {campaign_name} {offer_name} {source_name} {sub_id_1} {utm_campaign} {date:Y-m-d} {conversion_time:U} {status:lead=1 sale=2 rejected=3 trash=4}';
