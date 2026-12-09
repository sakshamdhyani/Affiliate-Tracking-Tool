// Placeholder engine, first version (release plan v0.1).
//
//   {name}   value URL-encoded
//   {_name}  value inserted raw (no encoding)
//
// Lookup order: the click's own fields (subid, campaign_id, offer_id), then the
// click's URL parameters. Unknown tokens become an empty string.

const TOKEN = /\{(_?)([A-Za-z0-9_]+)\}/g;

/** Fields that belong to the click itself and win over URL parameters. */
const CLICK_FIELDS = ['subid', 'campaign_id', 'offer_id'];

/**
 * Builds the lookup context for a click.
 * @param {{subid?:string, campaign_id?:number|string, offer_id?:number|string, params?:object}} click
 */
export function buildPlaceholderContext(click) {
  const fields = {};
  for (const key of CLICK_FIELDS) {
    if (click[key] !== undefined && click[key] !== null) fields[key] = String(click[key]);
  }
  return { fields, params: click.params ?? {} };
}

function lookup(ctx, name) {
  if (Object.prototype.hasOwnProperty.call(ctx.fields, name)) return ctx.fields[name];
  if (Object.prototype.hasOwnProperty.call(ctx.params, name)) {
    const v = ctx.params[name];
    if (Array.isArray(v)) return v.length ? String(v[0]) : '';
    if (v === null || v === undefined) return '';
    if (typeof v === 'object') return '';
    return String(v);
  }
  return '';
}

/**
 * Replaces every {name} / {_name} token in `template`.
 * @param {string} template
 * @param {{fields:object, params:object}} ctx  from buildPlaceholderContext
 */
export function fillPlaceholders(template, ctx) {
  if (!template) return '';
  return template.replace(TOKEN, (_m, raw, name) => {
    const value = lookup(ctx, name);
    return raw ? value : encodeURIComponent(value);
  });
}
