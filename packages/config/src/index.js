// Loads .env from the repository root and validates it with zod.
// Every app imports `loadConfig()`; if a required value is missing or invalid
// the process prints the problems and exits before listening on a port.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import { z } from 'zod';

const here = path.dirname(fileURLToPath(import.meta.url));
export const ROOT_DIR = path.resolve(here, '../../..');

const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  DATABASE_URL: z.string().min(1, 'DATABASE_URL is required'),
  REDIS_URL: z.string().min(1, 'REDIS_URL is required'),
  SESSION_SECRET: z.string().min(32, 'SESSION_SECRET must be at least 32 characters'),
  CLICK_PORT: z.coerce.number().int().positive().default(3001),
  API_PORT: z.coerce.number().int().positive().default(3002),
  PAGES_DIR: z.string().min(1).default('./data/pages'),
  REPORT_TZ: z.string().min(1).default('Asia/Kolkata'),
  // MaxMind GeoLite2 files (free account needed). Without them geo and ISP fields stay empty.
  GEOIP_CITY_PATH: z.preprocess((v) => (v === '' ? undefined : v), z.string().optional()),
  GEOIP_ASN_PATH: z.preprocess((v) => (v === '' ? undefined : v), z.string().optional()),
  LOGIN_MAX_ATTEMPTS: z.coerce.number().int().positive().default(10),
  LOGIN_WINDOW_MINUTES: z.coerce.number().int().positive().default(15),
  // Public IP of the server: shown in the DNS instructions and used by the domain check.
  // Encrypts secrets kept in the database (the Telegram bot token). Needed to save one.
  APP_KEY: z.preprocess((v) => v || undefined, z.string().min(32, 'APP_KEY must be at least 32 characters').optional()),
  // In production, postback and monitor URLs must be public addresses unless this is "true".
  ALLOW_PRIVATE_URLS: z.preprocess((v) => v === 'true', z.boolean()),
  // Nightly backups: S3-compatible storage, or a folder (for trying it out; not off the server).
  BACKUP_S3_ENDPOINT: z.preprocess((v) => v || undefined, z.url().optional()),
  BACKUP_S3_BUCKET: z.preprocess((v) => v || undefined, z.string().optional()),
  BACKUP_S3_REGION: z.preprocess((v) => v || undefined, z.string().default('auto')),
  BACKUP_S3_KEY_ID: z.preprocess((v) => v || undefined, z.string().optional()),
  BACKUP_S3_SECRET: z.preprocess((v) => v || undefined, z.string().optional()),
  BACKUP_DIR: z.preprocess((v) => v || undefined, z.string().optional()),
  // Scratch database for the weekly restore check; its name must end in "_restore" (it is wiped).
  BACKUP_CHECK_DATABASE_URL: z.preprocess((v) => v || undefined, z.string().regex(/_restore(\?.*)?$/, 'the database name must end in _restore').optional()),
  // Folder of pg_dump and pg_restore, if they are not on the PATH.
  PG_BIN_DIR: z.preprocess((v) => v || undefined, z.string().optional()),
  SERVER_IP: z.preprocess((v) => (v === '' ? undefined : v), z.ipv4().optional()),
  PUBLIC_SCHEME: z.enum(['http', 'https']).default('https'),
  // Only for local development: port added to tracking links (empty on the server).
  PUBLIC_PORT: z.preprocess(
    (v) => (v === '' || v === undefined ? undefined : v),
    z.coerce.number().int().positive().optional(),
  ),
});

let cached;

/**
 * @param {object} [opts]
 * @param {Record<string,string|undefined>} [opts.env]  override source (tests)
 * @param {boolean} [opts.exitOnError=true]
 */
export function loadConfig({ env, exitOnError = true } = {}) {
  if (cached && !env) return cached;
  if (!env) dotenv.config({ path: path.join(ROOT_DIR, '.env'), quiet: true });
  const source = env ?? process.env;
  const parsed = schema.safeParse(source);
  if (!parsed.success) {
    const lines = parsed.error.issues.map((i) => `  - ${i.path.join('.') || 'env'}: ${i.message}`);
    const message = `Invalid configuration:\n${lines.join('\n')}`;
    if (exitOnError) {
      console.error(message);
      process.exit(1);
    }
    throw new Error(message);
  }
  const cfg = {
    ...parsed.data,
    PAGES_DIR: path.resolve(ROOT_DIR, parsed.data.PAGES_DIR),
    GEOIP_CITY_PATH: parsed.data.GEOIP_CITY_PATH && path.resolve(ROOT_DIR, parsed.data.GEOIP_CITY_PATH),
    GEOIP_ASN_PATH: parsed.data.GEOIP_ASN_PATH && path.resolve(ROOT_DIR, parsed.data.GEOIP_ASN_PATH),
  };
  if (!env) cached = cfg;
  return cfg;
}
