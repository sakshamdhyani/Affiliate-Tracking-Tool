// Runs once before the API tests: makes sure the tracker_test database exists
// and is migrated to the latest schema from scratch.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import pg from 'pg';
import { migrate } from '@tracker/db';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

export function testDatabaseUrl() {
  dotenv.config({ path: path.join(root, '.env'), quiet: true });
  const explicit = process.env.TEST_DATABASE_URL;
  if (explicit) return explicit;
  const base = process.env.DATABASE_URL ?? 'postgres://tracker:tracker@localhost:5432/tracker';
  const url = new URL(base);
  url.pathname = '/tracker_test';
  return url.toString();
}

export default async function setup() {
  const url = testDatabaseUrl();
  const dbName = decodeURIComponent(new URL(url).pathname.slice(1));
  if (!dbName.endsWith('_test')) {
    throw new Error(`Refusing to run API tests against "${dbName}": the database name must end in _test`);
  }

  // Create the database if it does not exist yet (needs CREATEDB; docker-compose creates it for you).
  const admin = new URL(url);
  admin.pathname = '/postgres';
  const adminClient = new pg.Client({ connectionString: admin.toString() });
  try {
    await adminClient.connect();
    const { rowCount } = await adminClient.query('SELECT 1 FROM pg_database WHERE datname = $1', [dbName]);
    if (!rowCount) await adminClient.query(`CREATE DATABASE "${dbName}"`);
  } catch (err) {
    console.warn(`[api tests] could not check/create database ${dbName}: ${err.message}`);
  } finally {
    await adminClient.end().catch(() => {});
  }

  // Start from an empty schema so every run tests the migration itself.
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    await client.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
  } finally {
    await client.end();
  }
  await migrate({ databaseUrl: url, direction: 'up', quiet: true });
  // Test workers inherit this, so they use the same database.
  process.env.TEST_DATABASE_URL = url;
}
