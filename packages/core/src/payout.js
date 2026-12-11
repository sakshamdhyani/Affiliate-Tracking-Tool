// Payout rules and the payable flag (release plan v0.2).

/**
 * Picks the active rule for a new conversion: the source must match; offer and country
 * are optional on the rule. The rule with most matching optional fields wins; ties go to
 * the newest valid_from.
 * @param {Array<{id:number, source_id:number, offer_id:number|null, country:string|null, valid_from:Date|string, active:boolean}>} rules
 * @param {{sourceId:number|null, offerId:number|null, country?:string|null, at?:Date}} ctx
 */
export function pickPayoutRule(rules, { sourceId, offerId, country = null, at = new Date() }) {
  let best = null;
  let bestScore = -1;
  for (const rule of rules) {
    if (!rule.active || rule.source_id !== sourceId) continue;
    if (new Date(rule.valid_from) > at) continue;
    if (rule.offer_id !== null && rule.offer_id !== offerId) continue;
    if (rule.country !== null && (country === null || rule.country.toUpperCase() !== country.toUpperCase())) continue;
    const score = (rule.offer_id !== null ? 1 : 0) + (rule.country !== null ? 1 : 0);
    const newer = best && new Date(rule.valid_from) > new Date(best.valid_from);
    if (score > bestScore || (score === bestScore && newer)) {
      best = rule;
      bestScore = score;
    }
  }
  return best;
}

const PAYABLE = {
  CPL: { lead: true, sale: true, rejected: true, trash: false },
  CPA: { lead: false, sale: true, rejected: false, trash: false },
};

/** Payable only when a deal exists for this conversion. */
export function isPayable(model, status) {
  return Boolean(model && PAYABLE[model]?.[status]);
}
