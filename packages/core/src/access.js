// Roles (release plan v0.5): what each login may see. The database queries narrow rows by
// scope (packages/db/src/scope.js); this file removes money fields a login must not see.

export const ROLES = Object.freeze(['admin', 'buyer', 'affiliate']);

/** The scope of a logged-in user, built on the server from the user record only. */
export function scopeOf(user) {
  return Object.freeze({
    role: user.role,
    userId: user.id,
    sourceId: user.role === 'affiliate' ? user.source_id : null,
    canSeeRevenue: user.role === 'admin' || (user.role === 'buyer' && Boolean(user.can_see_revenue)),
  });
}

// Revenue, profit, ROI and EPC (which is revenue per click), wherever they appear in a name.
const REVENUE_KEY = /revenue|profit|^roi$|^epc$/i;

export const isRevenueKey = (key) => REVENUE_KEY.test(key);

/** A copy of a JSON value without any revenue or profit field. Dates and other objects pass through. */
export function stripRevenue(value) {
  if (Array.isArray(value)) return value.map(stripRevenue);
  if (!value || typeof value !== 'object' || Object.getPrototypeOf(value) !== Object.prototype) return value;
  return Object.fromEntries(
    Object.entries(value)
      .filter(([key]) => !isRevenueKey(key))
      .map(([key, v]) => [key, stripRevenue(v)]),
  );
}

/** Placeholders that would put revenue into a postback URL. */
export const usesRevenue = (template) => /\{\s*(revenue|revenue_currency|profit)\b[^{}]*\}/i.test(String(template ?? ''));
