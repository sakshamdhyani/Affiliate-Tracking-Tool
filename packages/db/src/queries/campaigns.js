const SELECT = `
  SELECT c.id, c.name, c.domain_id, d.host AS domain_host, c.alias, c.offer_id,
         o.name AS offer_name, o.type AS offer_type, c.source_id, s.name AS source_name,
         c.mapping, c.status, c.created_at, c.updated_at
    FROM campaigns c
    JOIN domains d ON d.id = c.domain_id
    JOIN offers  o ON o.id = c.offer_id
    LEFT JOIN sources s ON s.id = c.source_id`;

export async function list(db) {
  const { rows } = await db.query(`${SELECT} ORDER BY c.id DESC`);
  return rows;
}

export async function get(db, id) {
  const { rows } = await db.query(`${SELECT} WHERE c.id = $1`, [id]);
  return rows[0] ?? null;
}

export async function create(db, { name, domainId, alias, offerId, sourceId, mapping, status = 'active' }) {
  const { rows } = await db.query(
    `INSERT INTO campaigns (name, domain_id, alias, offer_id, source_id, mapping, status)
     VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`,
    [name, domainId, alias, offerId, sourceId, JSON.stringify(mapping), status],
  );
  return get(db, rows[0].id);
}

export async function update(db, id, { name, domainId, alias, offerId, sourceId, mapping, status }) {
  const { rowCount } = await db.query(
    `UPDATE campaigns
        SET name = $2, domain_id = $3, alias = $4, offer_id = $5, source_id = $6, mapping = $7,
            status = $8, updated_at = now()
      WHERE id = $1`,
    [id, name, domainId, alias, offerId, sourceId, JSON.stringify(mapping), status],
  );
  return rowCount ? get(db, id) : null;
}

/**
 * Click path lookup: campaign by host + alias, with what is needed to serve
 * its offer and to map parameters. Returns paused campaigns too; the caller decides.
 */
export async function findForClick(db, host, alias) {
  const { rows } = await db.query(
    `SELECT c.id, c.name, c.status, c.offer_id, o.name AS offer_name, o.type AS offer_type,
            o.url AS offer_url, o.folder AS offer_folder,
            c.source_id, s.name AS source_name, s.mapping AS source_mapping, c.mapping AS campaign_mapping
       FROM campaigns c
       JOIN domains d ON d.id = c.domain_id
       JOIN offers  o ON o.id = c.offer_id
       LEFT JOIN sources s ON s.id = c.source_id
      WHERE d.host = lower($1) AND c.alias = $2`,
    [host, alias],
  );
  return rows[0] ?? null;
}
