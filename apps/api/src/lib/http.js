import crypto from 'node:crypto';
import { z } from 'zod';

export class HttpError extends Error {
  constructor(status, message, details) {
    super(message);
    this.status = status;
    this.details = details;
  }
}

export const notFound = (what = 'Not found') => new HttpError(404, what);

/** Parses `data` with a zod schema or throws a 400 with readable details. */
export function parse(schema, data) {
  const result = schema.safeParse(data);
  if (!result.success) {
    const details = result.error.issues.map((i) => ({
      field: i.path.join('.'),
      message: i.message,
    }));
    throw new HttpError(400, details.map((d) => (d.field ? `${d.field}: ${d.message}` : d.message)).join('; '), details);
  }
  return result.data;
}

export const idParam = z.coerce.number().int().positive();

export function parseId(value) {
  const r = idParam.safeParse(value);
  if (!r.success) throw notFound();
  return r.data;
}

export function requestId(req, res, next) {
  req.id = crypto.randomUUID();
  res.setHeader('X-Request-Id', req.id);
  next();
}

/** Final error handler: JSON errors, no stack traces in responses. */
// eslint-disable-next-line no-unused-vars
export function errorHandler(err, req, res, next) {
  if (res.headersSent) return;
  if (err instanceof HttpError) {
    return res.status(err.status).json({ error: err.message, details: err.details });
  }
  // Errors from body parsers / multer carry a status or a code.
  if (err.code === 'LIMIT_FILE_SIZE') {
    return res.status(413).json({ error: 'ZIP is larger than 50 MB' });
  }
  if (err.type === 'entity.parse.failed') {
    return res.status(400).json({ error: 'Request body is not valid JSON' });
  }
  if (err.code === '23505') {
    return res.status(409).json({ error: 'Already exists', details: err.detail });
  }
  if (err.code === '23503') {
    return res.status(409).json({ error: 'Referenced record does not exist or is in use', details: err.detail });
  }
  console.error(`[api] ${req.id} ${req.method} ${req.originalUrl}`, err);
  res.status(500).json({ error: `Server error (request ${req.id})` });
}
