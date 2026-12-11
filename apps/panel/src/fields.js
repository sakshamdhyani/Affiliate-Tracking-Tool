// Mirrors packages/core/src/mapping.js and statuses.js (the panel does not import server code).
export const NAMED_FIELDS = [
  'external_id', 'keyword', 'creative_id', 'ad_campaign_id', 'adset_id', 'source',
  'fbclid', 'ttclid', 'gclid', 'utm_source', 'utm_medium', 'utm_campaign', 'utm_content', 'utm_term',
];
export const FIELDS = [...NAMED_FIELDS, ...Array.from({ length: 30 }, (_, i) => `sub_id_${i + 1}`)];
export const STATUSES = ['lead', 'sale', 'rejected', 'trash'];
export const PLACEHOLDER_HELP =
  '{external_id} {subid} {status} {payout} {payout_currency} {revenue} {revenue_currency} {tid} {campaign_name} {offer_name} {source_name} {sub_id_1} {utm_campaign} {date:Y-m-d} {conversion_time:U} {status:lead=1 sale=2 rejected=3 trash=4}';

// Mirrors packages/core/src/filters.js. kind: how the value editor looks.
export const FILTER_DEFS = {
  bot: { label: 'Is a bot', kind: 'none' },
  unique_campaign: { label: 'Unique in campaign', kind: 'none' },
  unique_flow: { label: 'Unique in flow', kind: 'none' },
  unique_global: { label: 'Unique globally', kind: 'none' },
  country: { label: 'Country', kind: 'values', hint: 'Two-letter codes: IN, NP' },
  region: { label: 'Region / state', kind: 'values' },
  city: { label: 'City', kind: 'values' },
  isp: { label: 'ISP (contains)', kind: 'values' },
  ip: { label: 'IP / range', kind: 'values', hint: '1.2.3.4 or 10.0.0.0/8' },
  device_type: { label: 'Device type', kind: 'values', hint: 'mobile, tablet, desktop …' },
  os: { label: 'OS', kind: 'values', versions: true },
  browser: { label: 'Browser', kind: 'values', versions: true },
  model: { label: 'Device model', kind: 'values' },
  language: { label: 'Language', kind: 'values', hint: 'hi, en …' },
  user_agent: { label: 'User agent contains', kind: 'values' },
  param: { label: 'URL parameter', kind: 'param' },
  sub_id: { label: 'Sub ID', kind: 'param', sub: true },
  referrer: { label: 'Referrer contains', kind: 'values' },
  empty_referrer: { label: 'Empty referrer', kind: 'none' },
  keyword: { label: 'Keyword', kind: 'values' },
  creative_id: { label: 'Creative ID', kind: 'values' },
  ad_campaign_id: { label: 'Ad campaign ID', kind: 'values' },
  schedule: { label: 'Schedule (campaign time zone)', kind: 'schedule' },
  date_between: { label: 'Date between', kind: 'dates' },
  click_limit: { label: 'Click limit', kind: 'limit' },
};
