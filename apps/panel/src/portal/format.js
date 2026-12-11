/** Payout stays in the currency of the deal: {INR: 400, USD: 3} → "400 INR + 3 USD". */
export const money = (byCurrency) =>
  Object.entries(byCurrency ?? {})
    .map(([currency, amount]) => `${Number(amount).toLocaleString('en-IN', { maximumFractionDigits: 2 })} ${currency}`)
    .join(' + ') || '0';

export const percent = (v) => (v === null || v === undefined ? '—' : `${(v * 100).toFixed(1)}%`);
