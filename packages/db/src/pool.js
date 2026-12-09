import pg from 'pg';

/**
 * One pool per process. `max` stays small: the click app runs several
 * processes and each only needs a few connections in v0.1.
 */
export function createPool(databaseUrl, { max = 10 } = {}) {
  const pool = new pg.Pool({
    connectionString: databaseUrl,
    max,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 5_000,
  });
  pool.on('error', (err) => {
    // An idle client lost its connection; the pool replaces it.
    console.error('[db] idle client error:', err.message);
  });
  return pool;
}
