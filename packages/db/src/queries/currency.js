// Manual exchange rates (release plan v0.4 fallback until a provider is chosen).
import { withTransaction } from '../helpers.js';

/** Rates in force on `date` (the latest entry of each currency on or before it), or every entry. */
export async function list(db, { date } = {}) {
  const { rows } = date
    ? await db.query(
        `SELECT DISTINCT ON (currency) to_char(date, 'YYYY-MM-DD') AS date, currency, rate_to_inr::float AS rate_to_inr
           FROM currency_rates WHERE date <= $1 ORDER BY currency, currency_rates.date DESC`,
        [date],
      )
    : await db.query(
        `SELECT to_char(date, 'YYYY-MM-DD') AS date, currency, rate_to_inr::float AS rate_to_inr
           FROM currency_rates ORDER BY currency_rates.date DESC, currency LIMIT 500`,
      );
  return rows;
}

/** Conversions that cannot be shown in INR because no rate covers them. */
export async function missing(db) {
  const { rows } = await db.query(
    `SELECT currency, count(*)::int AS conversions, to_char(min(day), 'YYYY-MM-DD') AS since
       FROM (
         SELECT revenue_currency AS currency, (created_at AT TIME ZONE report_tz())::date AS day
           FROM conversions WHERE revenue IS NOT NULL AND revenue_inr IS NULL
         UNION ALL
         SELECT payout_currency, (created_at AT TIME ZONE report_tz())::date
           FROM conversions WHERE payout IS NOT NULL AND payout_inr IS NULL
       ) m GROUP BY currency ORDER BY currency`,
  );
  return rows;
}

// Clearing the INR amounts makes the database trigger convert them again (and fix the summaries).
// A rate covers its own date up to the next entry of that currency.
async function rerate(tx, date, currency) {
  const { rowCount } = await tx.query(
    `WITH next AS (SELECT min(date) AS date FROM currency_rates WHERE currency = $2 AND date > $1::date)
     UPDATE conversions v SET revenue_inr = NULL, payout_inr = NULL
       FROM next
      WHERE (upper(v.revenue_currency) = $2 OR upper(v.payout_currency) = $2)
        AND (v.created_at AT TIME ZONE report_tz())::date >= $1::date
        AND (next.date IS NULL OR (v.created_at AT TIME ZONE report_tz())::date < next.date)`,
    [date, currency],
  );
  return rowCount;
}

export async function set(db, { date, currency, rate }) {
  return withTransaction(db, async (tx) => {
    await tx.query(
      `INSERT INTO currency_rates (date, currency, rate_to_inr) VALUES ($1, $2, $3)
       ON CONFLICT (date, currency) DO UPDATE SET rate_to_inr = EXCLUDED.rate_to_inr`,
      [date, currency, rate],
    );
    return rerate(tx, date, currency);
  });
}

export async function remove(db, { date, currency }) {
  return withTransaction(db, async (tx) => {
    const { rowCount } = await tx.query('DELETE FROM currency_rates WHERE date = $1 AND currency = $2', [date, currency]);
    if (rowCount) await rerate(tx, date, currency);
    return rowCount > 0;
  });
}
