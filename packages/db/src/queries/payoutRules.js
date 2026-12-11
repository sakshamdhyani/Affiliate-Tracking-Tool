import { seesAll } from '../scope.js';

const SELECT = `
  SELECT r.id, r.source_id, s.name AS source_name, r.offer_id, o.name AS offer_name, r.country,
         r.model, r.amount::float AS amount, r.currency, r.valid_from, r.active, r.created_at
    FROM payout_rules r
    JOIN sources s ON s.id = r.source_id
    LEFT JOIN offers o ON o.id = r.offer_id`;

export async function list(db, scope, { sourceId } = {}) {
  const where = [];
  const params = [];
  if (sourceId) {
    params.push(sourceId);
    where.push(`r.source_id = $${params.length}`);
  }
  // A buyer sees the rules of the sources their campaigns use; an affiliate their own rates.
  if (!seesAll(scope)) {
    if (scope.role === 'buyer') {
      params.push(scope.userId);
      where.push(`r.source_id IN (SELECT source_id FROM campaigns WHERE owner_user_id = $${params.length})`);
    } else {
      params.push(scope.sourceId);
      where.push(`r.source_id = $${params.length}`);
    }
  }
  const { rows } = await db.query(
    `${SELECT} ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY r.source_id, r.id DESC`,
    params,
  );
  return rows;
}

export async function get(db, id) {
  const { rows } = await db.query(`${SELECT} WHERE r.id = $1`, [id]);
  return rows[0] ?? null;
}

/** Rules for matching: plain rows, no joins. */
export async function listForSource(db, sourceId) {
  const { rows } = await db.query(
    `SELECT id, source_id, offer_id, country, model, amount, currency, valid_from, active
       FROM payout_rules WHERE source_id = $1 AND active`,
    [sourceId],
  );
  return rows;
}

export async function create(db, r) {
  const { rows } = await db.query(
    `INSERT INTO payout_rules (source_id, offer_id, country, model, amount, currency, valid_from, active)
     VALUES ($1, $2, $3, $4, $5, $6, COALESCE($7::timestamptz, now()), $8) RETURNING id`,
    [r.sourceId, r.offerId, r.country, r.model, r.amount, r.currency, r.validFrom, r.active],
  );
  return get(db, rows[0].id);
}

export async function update(db, id, r) {
  const { rowCount } = await db.query(
    `UPDATE payout_rules SET source_id = $2, offer_id = $3, country = $4, model = $5, amount = $6,
            currency = $7, valid_from = COALESCE($8::timestamptz, valid_from), active = $9
      WHERE id = $1`,
    [id, r.sourceId, r.offerId, r.country, r.model, r.amount, r.currency, r.validFrom, r.active],
  );
  return rowCount ? get(db, id) : null;
}

export async function remove(db, id) {
  const { rowCount } = await db.query('DELETE FROM payout_rules WHERE id = $1', [id]);
  return rowCount > 0;
}
