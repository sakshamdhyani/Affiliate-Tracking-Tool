export async function listIps(db) {
  const { rows } = await db.query('SELECT id, range::text AS range, note, created_at FROM bot_ips ORDER BY id DESC');
  return rows;
}

/** Adds ranges; returns how many were new. Invalid input must be filtered by the caller. */
export async function addIps(db, items) {
  let added = 0;
  for (const { range, note } of items) {
    const { rowCount } = await db.query(
      'INSERT INTO bot_ips (range, note) VALUES ($1::cidr, $2) ON CONFLICT (range) DO NOTHING',
      [range, note ?? null],
    );
    added += rowCount;
  }
  return added;
}

export async function removeIp(db, id) {
  const { rowCount } = await db.query('DELETE FROM bot_ips WHERE id = $1', [id]);
  return rowCount > 0;
}

export async function listUserAgents(db) {
  const { rows } = await db.query('SELECT id, pattern, note FROM bot_user_agents ORDER BY id DESC');
  return rows;
}

export async function addUserAgent(db, { pattern, note }) {
  const { rows } = await db.query(
    `INSERT INTO bot_user_agents (pattern, note) VALUES ($1, $2) ON CONFLICT (pattern) DO NOTHING RETURNING id, pattern, note`,
    [pattern, note ?? null],
  );
  return rows[0] ?? null;
}

export async function removeUserAgent(db, id) {
  const { rowCount } = await db.query('DELETE FROM bot_user_agents WHERE id = $1', [id]);
  return rowCount > 0;
}

/** Everything the bot checker needs, in one go. */
export async function loadLists(db) {
  const [ips, uas, setting] = await Promise.all([
    db.query('SELECT range::text AS range FROM bot_ips'),
    db.query('SELECT pattern FROM bot_user_agents'),
    db.query(`SELECT value FROM settings WHERE key = 'empty_ua_is_bot'`),
  ]);
  return {
    ranges: ips.rows.map((r) => r.range),
    patterns: uas.rows.map((r) => r.pattern),
    emptyUaIsBot: (setting.rows[0]?.value ?? 'true') === 'true',
  };
}
