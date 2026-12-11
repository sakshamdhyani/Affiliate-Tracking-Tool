// Release v1.1: the runbook page "Rotating a leaked postback key", step by step.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestEnv, POSTBACK_KEY, seedCampaign, TRACK_HOST } from './helpers.js';

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/130.0 Safari/537.36';

describe('v1.1 runbook', () => {
  let env;
  beforeAll(async () => {
    env = await createTestEnv();
    await env.reset();
  });
  afterAll(() => env.close());

  it('after regenerating the key the old one is refused and the new one works', async () => {
    const admin = await env.loggedInAgent();
    await seedCampaign(env, admin, { alias: 'key' });
    const res = await env.click().get('/key').set('Host', TRACK_HOST).set('User-Agent', UA).expect(302);
    const subid = new URL(res.headers.location).searchParams.get('s');
    const postback = (key) => env.click().get(`/${key}/postback`).set('Host', TRACK_HOST).query({ subid, status: 'lead' });

    const fresh = (await admin.put('/api/settings').send({ regenerate_postback_key: true }).expect(200)).body.postback_key;
    expect(fresh === POSTBACK_KEY).toBe(false);
    expect((await postback(POSTBACK_KEY).expect(403)).text).toBe('Incorrect postback key');
    await postback(fresh).expect(200);
    const log = (await admin.get('/api/postbacks/in').expect(200)).body.items;
    expect(log.map((l) => l.error)).toContain('incorrect postback key');
  });
});
