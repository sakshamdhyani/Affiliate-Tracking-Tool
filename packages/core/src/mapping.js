// Parameter mapping (release plan v0.2).
// A mapping is a list of { param, field }. A source holds the default, a campaign overrides it.

export const NAMED_FIELDS = Object.freeze([
  'external_id', 'keyword', 'creative_id', 'ad_campaign_id', 'adset_id', 'source',
  'fbclid', 'ttclid', 'gclid',
  'utm_source', 'utm_medium', 'utm_campaign', 'utm_content', 'utm_term',
]);
export const SUB_ID_FIELDS = Object.freeze(Array.from({ length: 30 }, (_, i) => `sub_id_${i + 1}`));
/** Every field a URL parameter can be mapped to; also the click's tracking columns. */
export const TRACKING_FIELDS = Object.freeze([...NAMED_FIELDS, ...SUB_ID_FIELDS]);
const FIELD_SET = new Set(TRACKING_FIELDS);

export const MAX_VALUE_LENGTH = 255;
/** A value that is still a raw macro: "{clickid}", "{{click_id}}" or "[clickid]". */
const RAW_MACRO = /^(\{\{?[^{}]*\}\}?|\[\[?[^[\]]*\]\]?)$/;

export function isTrackingField(name) {
  return FIELD_SET.has(name);
}

/** Campaign rows win over source rows for the same parameter name. */
export function mergeMappings(sourceMapping, campaignMapping) {
  const byParam = new Map();
  for (const row of [...(sourceMapping ?? []), ...(campaignMapping ?? [])]) {
    if (row && typeof row.param === 'string' && isTrackingField(row.field)) byParam.set(row.param, row.field);
  }
  return [...byParam].map(([param, field]) => ({ param, field }));
}

/**
 * Splits URL parameters into tracking fields, extras and unresolved macros.
 *  - an explicitly mapped parameter goes to its field;
 *  - a parameter named exactly like a field (utm_campaign, sub_id_3 …) maps to itself;
 *  - everything else lands in `extra`.
 * @param {Record<string, string|string[]>} query
 * @param {{param:string, field:string}[]} mapping  already merged
 * @returns {{fields: Record<string,string>, extra: Record<string,string>, unresolved: string[]}}
 */
export function mapParams(query, mapping = []) {
  const explicit = new Map(mapping.map((m) => [m.param, m.field]));
  const fields = {};
  const extra = {};
  const unresolved = [];
  for (const [name, rawValue] of Object.entries(query ?? {})) {
    const first = Array.isArray(rawValue) ? rawValue[0] : rawValue;
    let value = typeof first === 'string' ? first.trim().slice(0, MAX_VALUE_LENGTH) : '';
    if (value && RAW_MACRO.test(value)) {
      unresolved.push(name);
      value = '';
    }
    const field = explicit.get(name) ?? (isTrackingField(name) ? name : null);
    if (field) {
      if (fields[field] === undefined || (fields[field] === '' && value !== '')) fields[field] = value;
    } else {
      extra[name.slice(0, 100)] = value;
    }
  }
  return { fields, extra, unresolved };
}
