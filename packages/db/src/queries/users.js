const PUBLIC = 'id, email, role, created_at';

export async function findByEmail(db, email) {
  const { rows } = await db.query(
    `SELECT id, email, role, password_hash, created_at FROM users WHERE lower(email) = lower($1)`,
    [email],
  );
  return rows[0] ?? null;
}

export async function findById(db, id) {
  const { rows } = await db.query(`SELECT ${PUBLIC} FROM users WHERE id = $1`, [id]);
  return rows[0] ?? null;
}

export async function create(db, { email, passwordHash, role = 'admin' }) {
  const { rows } = await db.query(
    `INSERT INTO users (email, password_hash, role) VALUES ($1, $2, $3) RETURNING ${PUBLIC}`,
    [email, passwordHash, role],
  );
  return rows[0];
}

export async function updatePassword(db, id, passwordHash) {
  await db.query(`UPDATE users SET password_hash = $2 WHERE id = $1`, [id, passwordHash]);
}

export async function updateEmail(db, id, email) {
  const { rows } = await db.query(
    `UPDATE users SET email = $2 WHERE id = $1 RETURNING ${PUBLIC}`,
    [id, email],
  );
  return rows[0] ?? null;
}
