import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { ADMIN, createTestEnv } from './helpers.js';

describe('auth', () => {
  let env;
  beforeAll(async () => {
    env = await createTestEnv();
  });
  afterAll(() => env.close());
  beforeEach(async () => {
    await env.reset();
    await env.createAdmin();
  });

  it('US-0101: protected endpoints answer 401 without a session', async () => {
    const paths = ['/api/me', '/api/offers', '/api/campaigns', '/api/clicks', '/api/conversions', '/api/postbacks/in', '/api/settings', '/api/domains'];
    for (const p of paths) {
      const res = await request(env.apiApp).get(p);
      expect(res.status, p).toBe(401);
    }
  });

  it('logs in, returns /api/me, and logs out', async () => {
    const agent = request.agent(env.apiApp);
    const login = await agent.post('/api/auth/login').send(ADMIN).expect(200);
    expect(login.body.user.email).toBe(ADMIN.email);
    expect(login.headers['set-cookie'].join(';')).toMatch(/HttpOnly/i);
    expect(JSON.stringify(login.body)).not.toMatch(/password/i);

    const me = await agent.get('/api/me').expect(200);
    expect(me.body.user.role).toBe('admin');

    await agent.post('/api/auth/logout').expect(200);
    await agent.get('/api/me').expect(401);
  });

  it('rejects a wrong password and an unknown email with the same message', async () => {
    const a = await request(env.apiApp).post('/api/auth/login').send({ email: ADMIN.email, password: 'nope-nope-nope' });
    const b = await request(env.apiApp).post('/api/auth/login').send({ email: 'who@example.com', password: 'nope-nope-nope' });
    expect(a.status).toBe(401);
    expect(b.status).toBe(401);
    expect(a.body.error).toBe(b.body.error);
  });

  it('rejects a malformed login body with 400', async () => {
    await request(env.apiApp).post('/api/auth/login').send({ email: 'not-an-email' }).expect(400);
  });
});

describe('login rate limit', () => {
  let env;
  beforeAll(async () => {
    // T-0113 uses 6 attempts; the production default is 10 (LOGIN_MAX_ATTEMPTS).
    env = await createTestEnv({ loginMaxAttempts: 6 });
  });
  afterAll(() => env.close());

  it('T-0113: 6 wrong logins, then a right one is blocked', async () => {
    await env.reset();
    await env.createAdmin();
    const agent = request.agent(env.apiApp);
    for (let i = 0; i < 6; i += 1) {
      await agent.post('/api/auth/login').send({ email: ADMIN.email, password: 'wrong-password-1' }).expect(401);
    }
    const blocked = await agent.post('/api/auth/login').send(ADMIN);
    expect(blocked.status).toBe(429);
    expect(blocked.body.error).toMatch(/too many/i);
    await agent.get('/api/me').expect(401);
  });
});
