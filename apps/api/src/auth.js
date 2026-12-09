import express from 'express';
import bcrypt from 'bcrypt';
import session from 'express-session';
import { rateLimit } from 'express-rate-limit';
import { z } from 'zod';
import { users } from '@tracker/db';
import { HttpError, parse } from './lib/http.js';

export const BCRYPT_COST = 12;
const SESSION_DAYS = 7;

export function sessionMiddleware({ cfg, store }) {
  return session({
    name: 'trk.sid',
    store,
    secret: cfg.SESSION_SECRET,
    resave: false,
    saveUninitialized: false,
    rolling: false,
    proxy: true,
    cookie: {
      httpOnly: true,
      secure: cfg.NODE_ENV === 'production',
      sameSite: 'lax',
      maxAge: SESSION_DAYS * 24 * 60 * 60 * 1000,
    },
  });
}

/** Requires a logged-in user; attaches req.user. */
export function requireAuth(pool) {
  return async (req, res, next) => {
    const id = req.session?.userId;
    if (!id) return next(new HttpError(401, 'Not logged in'));
    const user = await users.findById(pool, id);
    if (!user) {
      req.session.destroy(() => {});
      return next(new HttpError(401, 'Not logged in'));
    }
    req.user = user;
    next();
  };
}

const loginSchema = z.object({
  email: z.string().trim().email().max(254),
  password: z.string().min(1).max(200),
});

// Compared against when the email is unknown, so timing doesn't reveal which emails exist.
const DUMMY_HASH = bcrypt.hashSync('dummy-password-for-timing', BCRYPT_COST);

export function authRouter({ pool, cfg }) {
  const router = express.Router();

  // 10 tries per 15 minutes per IP (configurable), counted on every attempt.
  const loginLimiter = rateLimit({
    windowMs: cfg.LOGIN_WINDOW_MINUTES * 60 * 1000,
    limit: cfg.LOGIN_MAX_ATTEMPTS,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    handler: (req, res) =>
      res.status(429).json({ error: `Too many login attempts. Try again in ${cfg.LOGIN_WINDOW_MINUTES} minutes.` }),
  });

  router.post('/login', loginLimiter, async (req, res) => {
    const { email, password } = parse(loginSchema, req.body ?? {});
    const user = await users.findByEmail(pool, email);
    const ok = await bcrypt.compare(password, user?.password_hash ?? DUMMY_HASH);
    if (!user || !ok) throw new HttpError(401, 'Wrong email or password');

    await new Promise((resolve, reject) => req.session.regenerate((err) => (err ? reject(err) : resolve())));
    req.session.userId = user.id;
    await new Promise((resolve, reject) => req.session.save((err) => (err ? reject(err) : resolve())));
    res.json({ user: { id: user.id, email: user.email, role: user.role } });
  });

  router.post('/logout', (req, res, next) => {
    if (!req.session) return res.json({ ok: true });
    req.session.destroy((err) => {
      if (err) return next(err);
      res.clearCookie('trk.sid', { path: '/' });
      res.json({ ok: true });
    });
  });

  return router;
}
