import net from 'node:net';
import crypto from 'node:crypto';

/** Normalises req.ip to a value Postgres `inet` accepts, or null. */
export function normaliseIp(ip) {
  if (!ip) return null;
  let v = String(ip).trim();
  if (v.startsWith('::ffff:') && net.isIPv4(v.slice(7))) v = v.slice(7);
  return net.isIP(v) ? v : null;
}

/** Takes the first value if a parameter was repeated, trims strings. */
export function firstString(value) {
  if (Array.isArray(value)) value = value[0];
  if (value === undefined || value === null) return '';
  if (typeof value === 'object') return '';
  return String(value).trim();
}

export function requestId(req, res, next) {
  req.id = crypto.randomUUID();
  res.setHeader('X-Request-Id', req.id);
  next();
}

/** Constant-time string comparison. */
export function safeEqual(a, b) {
  const ba = Buffer.from(String(a));
  const bb = Buffer.from(String(b));
  if (ba.length !== bb.length) return false;
  return crypto.timingSafeEqual(ba, bb);
}
