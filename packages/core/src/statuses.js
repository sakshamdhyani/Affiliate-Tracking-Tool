// v0.1 status rules: only `lead` and `sale`.
// A lead can become a sale; a sale is never turned back into a lead.
// (v0.2 replaces this with the editable conversion_types table.)

export const STATUSES = Object.freeze(['lead', 'sale']);

const NEXT = Object.freeze({
  lead: ['sale'],
  sale: [],
});

export function isKnownStatus(status) {
  return STATUSES.includes(status);
}

/**
 * @returns {'same'|'allowed'|'refused'}
 */
export function checkTransition(from, to) {
  if (from === to) return 'same';
  return (NEXT[from] ?? []).includes(to) ? 'allowed' : 'refused';
}
