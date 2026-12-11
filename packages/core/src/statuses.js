// Status rules (release plan v0.2). The table `conversion_types` is the source of
// truth at runtime; this file holds the seed defaults and the pure checks.

export const STATUSES = Object.freeze(['lead', 'sale', 'rejected', 'trash']);

/** Same as the seeded rows of migration 0002. */
export const DEFAULT_TYPES = Object.freeze({
  lead: { counts_conversion: true, revenue_bucket: 'hold', next_statuses: ['sale', 'rejected', 'trash'] },
  sale: { counts_conversion: true, revenue_bucket: 'confirmed', next_statuses: ['rejected'] },
  rejected: { counts_conversion: false, revenue_bucket: 'rejected', next_statuses: ['sale'] },
  trash: { counts_conversion: false, revenue_bucket: 'none', next_statuses: [] },
});

/** @param {Record<string, {next_statuses:string[]}>} types  status → type row */
export function isKnownStatus(types, status) {
  return Object.prototype.hasOwnProperty.call(types, status);
}

/**
 * @param {Record<string, {next_statuses:string[]}>} types
 * @returns {'same'|'allowed'|'refused'}
 */
export function checkTransition(types, from, to) {
  if (from === to) return 'same';
  return (types[from]?.next_statuses ?? []).includes(to) ? 'allowed' : 'refused';
}
