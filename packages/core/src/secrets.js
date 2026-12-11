// Secrets kept in the database (the Telegram bot token) are encrypted with APP_KEY from .env.
import crypto from 'node:crypto';

const keyOf = (appKey) => {
  if (!appKey) throw new Error('APP_KEY is not set in .env');
  return crypto.createHash('sha256').update(appKey).digest();
};

export function encryptSecret(text, appKey) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', keyOf(appKey), iv);
  const data = Buffer.concat([cipher.update(text, 'utf8'), cipher.final()]);
  return `v1.${Buffer.concat([iv, cipher.getAuthTag(), data]).toString('base64')}`;
}

export function decryptSecret(stored, appKey) {
  const raw = Buffer.from(String(stored).replace(/^v1\./, ''), 'base64');
  const decipher = crypto.createDecipheriv('aes-256-gcm', keyOf(appKey), raw.subarray(0, 12));
  decipher.setAuthTag(raw.subarray(12, 28));
  return Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]).toString('utf8');
}

/** A temporary password that can be read out: no look-alike characters. */
export function temporaryPassword(length = 14) {
  const alphabet = 'abcdefghjkmnpqrstuvwxyzABCDEFGHJKMNPQRSTUVWXYZ23456789';
  return Array.from({ length }, () => alphabet[crypto.randomInt(alphabet.length)]).join('');
}
