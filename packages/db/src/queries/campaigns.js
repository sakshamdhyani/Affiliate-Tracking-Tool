const SELECT = `
  SELECT c.id, c.name, c.domain_id, d.host AS domain_host, c.alias, c.offer_id,
         o.name AS offer_name, o.type AS offer_type, c.status, c.created_at, c.updated_at
    FROM campaigns c
    JOIN domains d ON d.id = c.domain_id
    JOIN offers  o ON o.id = c.offer_id`;

export async function list(db) {
  const { rows } = await db.query(`${SELECT} ORDER BY c.id DESC`);
  return rows;
}

export async function get(db, id) {
  const { rows } = await db.query(`${SELECT} WHERE c.id = $1`, [id]);
  return rows[0] ?? null;
}

export async function create(db, { name, domainId, alias, offerId, status = 'active' }) {
  const { rows } = await db.query(
    `INSERT INTO campaigns (name, domain_id, alias, offer_id, status)
     VALUES ($1, $2, $3, $4, $5) RETURNING id`,
    [name, domainId, alias, offerId, status],
  );
  return get(db, rows[0].id);
}

export async function update(db, id, { name, domainId, alias, offerId, status }) {
  const { rowCount } = await db.query(
    `UPDATE campaigns
        SET name = $2, domain_id = $3, alias = $4, offer_id = $5, status = $6, updated_at = now()
      WHERE id = $1`,
    [id, name, domainId, alias, offerId, status],
  );
  return rowCount ? get(db, id) : null;
}

/**
 * Click path lookup: campaign by host + alias, with what is needed to serve
 * its offer. Returns paused campaigns too; the caller decides.
 */
export async function findForClick(db, host, alias) {
  const { rows } = await db.query(
    `SELECT c.id, c.status, c.offer_id, o.type AS offer_type, o.url AS offer_url,
            o.folder AS offer_folder
       FROM campaigns c
       JOIN domains d ON d.id = c.domain_id
       JOIN offers  o ON o.id = c.offer_id
      WHERE d.host = lower($1) AND c.alias = $2`,
    [host, alias],
  );
  return rows[0] ?? null;
}
