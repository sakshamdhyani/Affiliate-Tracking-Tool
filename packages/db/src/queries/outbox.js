// Outgoing jobs that are not in the queue yet (release plan v1.1, lost-postback fix).

export async function add(db, jobs) {
  for (const job of jobs) {
    await db.query(
      `INSERT INTO postback_outbox (job_id, data) VALUES ($1, $2)
       ON CONFLICT (job_id) DO UPDATE SET data = EXCLUDED.data, created_at = now()`,
      [job.jobId, JSON.stringify(job.data)],
    );
  }
}

export async function remove(db, jobIds) {
  if (jobIds.length) await db.query('DELETE FROM postback_outbox WHERE job_id = ANY($1)', [jobIds]);
}

/** Jobs still waiting after `seconds`: the request that made them should have queued them by then. */
export async function waiting(db, { seconds = 30, limit = 500 } = {}) {
  const { rows } = await db.query(
    `SELECT job_id AS "jobId", data FROM postback_outbox
      WHERE created_at <= now() - make_interval(secs => $1) ORDER BY created_at LIMIT $2`,
    [seconds, limit],
  );
  return rows;
}
