import express from 'express';
import bcrypt from 'bcrypt';
import session from 'express-session';
import { rateLimit } from 'express-rate-limit';
import { z } from 'zod';
import { scopeOf, stripRevenue } from '@tracker/core';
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

/**
 * Requires a logged-in user; attaches req.user and req.scope. The user is read on every request,
 * so a deactivated user (or an old session after a password change) is out at once.
 */
export function requireAuth(pool) {
  return async (req, res, next) => {
    const id = req.session?.userId;
    if (!id) return next(new HttpError(401, 'Not logged in'));
    const user = await users.findById(pool, id);
    if (!user || !user.active || (req.session.version ?? 0) !== user.session_version) {
      req.session.destroy(() => {});
      return next(new HttpError(401, 'Not logged in'));
    }
    req.user = user;
    req.scope = scopeOf(user);
    next();
  };
}

export const requireRole = (...roles) => (req, res, next) =>
  next(roles.includes(req.user?.role) ? undefined : new HttpError(403, 'You do not have access to this'));

export const adminOnly = requireRole('admin');
/** For routes everyone on staff may read but only the admin may change. */
export const adminWrites = (req, res, next) => (req.method === 'GET' ? next() : adminOnly(req, res, next));

/** A temporary password opens nothing until it is changed. */
export function passwordGate(req, res, next) {
  next(req.user.must_change_password ? new HttpError(403, 'Change your temporary password first') : undefined);
}

/** Removes revenue and profit from every JSON answer to someone who may not see them. */
export function maskRevenue(req, res, next) {
  if (!req.scope.canSeeRevenue) {
    const json = res.json.bind(res);
    res.json = (body) => json(stripRevenue(JSON.parse(JSON.stringify(body ?? null))));
  }
  next();
}

export const publicUser = (u) => ({
  id: u.id,
  email: u.email,
  role: u.role,
  // Revenue is not even mentioned to an affiliate.
  ...(u.role !== 'affiliate' && { can_see_revenue: scopeOf(u).canSeeRevenue }),
  // Only present when true: the panel then shows nothing but the change-password screen.
  ...(u.must_change_password && { must_change_password: true }),
});

const save = (req) => new Promise((resolve, reject) => req.session.save((err) => (err ? reject(err) : resolve())));

/** Keeps the current session alive after its owner changed their password. */
export async function keepSession(req, user) {
  req.session.version = user.session_version;
  await save(req);
}

const loginSchema = z.object({
  email: z.string().trim().email().max(254),
  password: z.string().min(1).max(200),
});

export const newPassword = z.string().min(10, 'Password must be at least 10 characters').max(200);

// Compared against when the email is unknown, so timing doesn't reveal which emails exist.
const DUMMY_HASH = bcrypt.hashSync('dummy-password-for-timing', BCRYPT_COST);

const limiter = (cfg, message) =>
  rateLimit({
    windowMs: cfg.LOGIN_WINDOW_MINUTES * 60 * 1000,
    limit: cfg.LOGIN_MAX_ATTEMPTS,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    handler: (req, res) => res.status(429).json({ error: `${message} Try again in ${cfg.LOGIN_WINDOW_MINUTES} minutes.` }),
  });

export function authRouter({ pool, cfg }) {
  const router = express.Router();

  // 10 tries per 15 minutes per IP (configurable), counted on every attempt.
  router.post('/login', limiter(cfg, 'Too many login attempts.'), async (req, res) => {
    const { email, password } = parse(loginSchema, req.body ?? {});
    const user = await users.findByEmail(pool, email);
    const ok = await bcrypt.compare(password, user?.password_hash ?? DUMMY_HASH);
    if (!user || !ok || !user.active) throw new HttpError(401, 'Wrong email or password');

    await new Promise((resolve, reject) => req.session.regenerate((err) => (err ? reject(err) : resolve())));
    req.session.userId = user.id;
    req.session.version = user.session_version;
    await save(req);
    await users.recordLogin(pool, user.id);
    res.json({ user: publicUser(user) });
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

/** GET /me and POST /me/password: open to every role, also with a temporary password. */
export function meRouter({ pool, cfg }) {
  const router = express.Router();
  const schema = z.object({ current_password: z.string().min(1).max(200), new_password: newPassword });

  router.get('/', (req, res) => res.json({ user: publicUser(req.user) }));

  router.post('/password', limiter(cfg, 'Too many password attempts.'), async (req, res) => {
    const data = parse(schema, req.body ?? {});
    if (!(await bcrypt.compare(data.current_password, await users.passwordHash(pool, req.user.id)))) {
      throw new HttpError(403, 'Current password is wrong');
    }
    if (data.new_password === data.current_password) throw new HttpError(400, 'Choose a password you have not used just now');
    const user = await users.updatePassword(pool, req.user.id, await bcrypt.hash(data.new_password, BCRYPT_COST));
    await keepSession(req, user);
    res.json({ user: publicUser(user) });
  });

  return router;
}
