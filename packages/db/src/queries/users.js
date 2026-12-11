const PUBLIC = `id, email, role, source_id, can_see_revenue, must_change_password, timezone, active, last_login_at,
  session_version, created_at`;

export async function findByEmail(db, email) {
  const { rows } = await db.query(`SELECT ${PUBLIC}, password_hash FROM users WHERE lower(email) = lower($1)`, [email]);
  return rows[0] ?? null;
}

export async function findById(db, id) {
  const { rows } = await db.query(`SELECT ${PUBLIC} FROM users WHERE id = $1`, [id]);
  return rows[0] ?? null;
}

export async function passwordHash(db, id) {
  const { rows } = await db.query('SELECT password_hash FROM users WHERE id = $1', [id]);
  return rows[0]?.password_hash ?? null;
}

export async function list(db) {
  const { rows } = await db.query(
    `SELECT u.id, u.email, u.role, u.source_id, s.name AS source_name, u.can_see_revenue, u.must_change_password,
            u.timezone, u.active, u.last_login_at, u.created_at
       FROM users u LEFT JOIN sources s ON s.id = u.source_id ORDER BY u.id`,
  );
  return rows;
}

export async function create(db, { email, passwordHash: hash, role = 'admin', sourceId = null, canSeeRevenue = false, mustChangePassword = false }) {
  const { rows } = await db.query(
    `INSERT INTO users (email, password_hash, role, source_id, can_see_revenue, must_change_password)
     VALUES ($1, $2, $3, $4, $5, $6) RETURNING ${PUBLIC}`,
    [email, hash, role, sourceId, canSeeRevenue, mustChangePassword],
  );
  return rows[0];
}

/** Deactivating ends every session of the user. */
export async function update(db, id, { email, role, sourceId, canSeeRevenue, active }) {
  const { rows } = await db.query(
    `UPDATE users SET email = $2, role = $3, source_id = $4, can_see_revenue = $5, active = $6,
            session_version = session_version + CASE WHEN active AND NOT $6 THEN 1 ELSE 0 END
      WHERE id = $1 RETURNING ${PUBLIC}`,
    [id, email, role, sourceId, canSeeRevenue, active],
  );
  return rows[0] ?? null;
}

/** A new password ends every earlier session. */
export async function updatePassword(db, id, hash, { mustChange = false } = {}) {
  const { rows } = await db.query(
    `UPDATE users SET password_hash = $2, must_change_password = $3, session_version = session_version + 1
      WHERE id = $1 RETURNING ${PUBLIC}`,
    [id, hash, mustChange],
  );
  return rows[0] ?? null;
}

export async function updateEmail(db, id, email) {
  const { rows } = await db.query(`UPDATE users SET email = $2 WHERE id = $1 RETURNING ${PUBLIC}`, [id, email]);
  return rows[0] ?? null;
}

export async function recordLogin(db, id) {
  await db.query('UPDATE users SET last_login_at = now() WHERE id = $1', [id]);
}
