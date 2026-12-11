// Who is asking (release plan v0.5). Every query that lists or fetches records for a request
// takes a scope and narrows the rows here, so a forgotten check cannot leak another person's data.
//   admin      everything
//   buyer      campaigns they own, and the traffic of those campaigns
//   affiliate  the traffic of their own source, nothing else
//   system     the tracker's own processes (worker, scripts): everything

export const SYSTEM = Object.freeze({ role: 'system', userId: null, sourceId: null, canSeeRevenue: true });

export function requireScope(scope) {
  if (!['admin', 'buyer', 'affiliate', 'system'].includes(scope?.role)) throw new Error('a scope is required');
  return scope;
}

export const seesAll = (scope) => ['admin', 'system'].includes(requireScope(scope).role);

const bind = (params, value) => {
  params.push(value);
  return `$${params.length}`;
};

/**
 * Condition for rows that carry campaign_id and source_id (clicks, conversions, summaries).
 * Binds its value once; the returned function writes the condition for any table alias,
 * or null when every row may be seen.
 */
export function trafficFilter(scope, params) {
  if (seesAll(scope)) return () => null;
  if (scope.role === 'buyer') {
    const p = bind(params, scope.userId);
    return (alias) => `${alias}.campaign_id IN (SELECT id FROM campaigns WHERE owner_user_id = ${p})`;
  }
  const p = bind(params, scope.sourceId);
  return (alias) => `${alias}.source_id = ${p}`;
}

export const trafficWhere = (scope, alias, params) => trafficFilter(scope, params)(alias);

/** Condition on the campaigns table itself. */
export function campaignWhere(scope, alias, params) {
  if (seesAll(scope)) return null;
  const column = scope.role === 'buyer' ? 'owner_user_id' : 'source_id';
  return `${alias}.${column} = ${bind(params, scope.role === 'buyer' ? scope.userId : scope.sourceId)}`;
}

/** Offers and landings: staff use all of them, a buyer edits only those they created. */
export function canEdit(scope, createdBy) {
  return seesAll(scope) || (scope.role === 'buyer' && createdBy === scope.userId);
}
