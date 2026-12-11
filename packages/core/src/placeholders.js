// Placeholder engine (release plan v0.1 + v0.2 full list).
//
//   {name}          value URL-encoded          {_name}  value inserted raw
//   {date:Y-m-d}    current UTC date/time       {conversion_time:U}  conversion time
//   {status:lead=1 sale=2 rejected=3 trash=4}   status mapped to the receiver's codes
//
// Lookup order for {name}: the context's own fields (subid, external_id, sub_id_N,
// campaign_name, status, payout …), then extra/URL parameters by name.
// Unknown tokens become an empty string. A "{x:y}" with any other name is left untouched
// so inline CSS/JS such as `a{color:red}` in a landing page survives.

const TOKEN = /\{(_?)(date|conversion_time|status):([^{}]*)\}|\{(_?)([A-Za-z0-9_]+)\}/g;

/**
 * Builds the lookup context.
 * @param {object} input  flat fields (subid, external_id, …) plus optional `params` (object)
 *                        and `now` / `conversion_time` (Date).
 */
export function buildPlaceholderContext(input = {}) {
  const { params, now, conversion_time: conversionTime, ...rest } = input;
  const fields = {};
  for (const [k, v] of Object.entries(rest)) {
    if (v !== undefined && v !== null) fields[k] = String(v);
  }
  return { fields, params: params ?? {}, now: now ?? new Date(), conversionTime: conversionTime ?? null };
}

function lookup(ctx, name) {
  if (Object.prototype.hasOwnProperty.call(ctx.fields, name)) return ctx.fields[name];
  if (Object.prototype.hasOwnProperty.call(ctx.params, name)) {
    const v = ctx.params[name];
    if (Array.isArray(v)) return v.length ? String(v[0]) : '';
    if (v === null || v === undefined || typeof v === 'object') return '';
    return String(v);
  }
  return '';
}

const pad = (n, w = 2) => String(n).padStart(w, '0');

/** PHP-style subset: Y m d H i s U (everything else is copied as is). UTC. */
export function formatDate(date, format) {
  const map = {
    Y: date.getUTCFullYear(),
    m: pad(date.getUTCMonth() + 1),
    d: pad(date.getUTCDate()),
    H: pad(date.getUTCHours()),
    i: pad(date.getUTCMinutes()),
    s: pad(date.getUTCSeconds()),
    U: Math.floor(date.getTime() / 1000),
  };
  return [...format].map((ch) => (ch in map ? String(map[ch]) : ch)).join('');
}

function mapStatus(status, arg) {
  for (const pair of arg.split(/\s+/)) {
    const eq = pair.indexOf('=');
    if (eq > 0 && pair.slice(0, eq) === status) return pair.slice(eq + 1);
  }
  return status;
}

/**
 * Replaces every placeholder in `template`.
 * @param {string} template
 * @param {ReturnType<typeof buildPlaceholderContext>} ctx
 */
export function fillPlaceholders(template, ctx) {
  if (!template) return '';
  return template.replace(TOKEN, (_m, raw1, special, arg, raw2, name) => {
    let value;
    if (special === 'date') value = formatDate(ctx.now, arg || 'Y-m-d');
    else if (special === 'conversion_time') value = formatDate(ctx.conversionTime ?? ctx.now, arg || 'U');
    else if (special === 'status') value = mapStatus(lookup(ctx, 'status'), arg);
    else value = lookup(ctx, name);
    // {offer} is a ready-made link (/_lp?s=…&h=…), so it is never URL-encoded.
    return raw1 || raw2 || name === 'offer' ? value : encodeURIComponent(value);
  });
}
