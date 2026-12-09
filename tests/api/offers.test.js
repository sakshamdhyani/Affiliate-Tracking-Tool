import fs from 'node:fs/promises';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { buildZip, viteDistZip } from './zip-builder.js';
import { createTestEnv } from './helpers.js';

describe('offers', () => {
  let env;
  let agent;
  beforeAll(async () => {
    env = await createTestEnv();
  });
  afterAll(() => env.close());
  beforeEach(async () => {
    await env.reset();
    agent = await env.loggedInAgent();
  });

  const newLocal = async () => (await agent.post('/api/offers').send({ name: 'LP', type: 'local' }).expect(201)).body;

  it('US-0102: creates, lists, reads, updates and deletes a redirect offer', async () => {
    const created = (await agent.post('/api/offers').send({ name: 'Out', type: 'redirect', url: 'https://x.example/?s={subid}' }).expect(201)).body;
    expect(created).toMatchObject({ name: 'Out', type: 'redirect', url: 'https://x.example/?s={subid}' });

    const list = (await agent.get('/api/offers').expect(200)).body;
    expect(list.items.map((o) => o.id)).toContain(created.id);

    await agent.get(`/api/offers/${created.id}`).expect(200);
    const updated = (await agent.put(`/api/offers/${created.id}`).send({ name: 'Out 2', type: 'redirect', url: 'https://y.example/' }).expect(200)).body;
    expect(updated.name).toBe('Out 2');

    await agent.delete(`/api/offers/${created.id}`).expect(200);
    await agent.get(`/api/offers/${created.id}`).expect(404);
  });

  it('validates input: redirect needs an http(s) URL, name is required', async () => {
    await agent.post('/api/offers').send({ name: 'x', type: 'redirect' }).expect(400);
    await agent.post('/api/offers').send({ name: 'x', type: 'redirect', url: 'javascript:alert(1)' }).expect(400);
    await agent.post('/api/offers').send({ name: '', type: 'local' }).expect(400);
    await agent.get('/api/offers/abc').expect(404);
  });

  it('T-0103: accepts a Vite dist ZIP with a single top folder and unpacks it to the page folder', async () => {
    const offer = await newLocal();
    const res = await agent.post(`/api/offers/${offer.id}/upload`).attach('file', viteDistZip(), 'dist.zip').expect(200);
    expect(res.body.offer.folder).toBe(`offer-${offer.id}`);
    expect(res.body.files).toBe(3);

    const dir = path.join(env.pagesDir, `offer-${offer.id}`);
    expect((await fs.readdir(dir)).sort()).toEqual(['assets', 'index.html']);
    expect(await fs.readFile(path.join(dir, 'assets/app.css'), 'utf8')).toBe('body{margin:0}');
  });

  it('also accepts a ZIP with index.html at the top (no folder)', async () => {
    const offer = await newLocal();
    await agent.post(`/api/offers/${offer.id}/upload`).attach('file', viteDistZip({ topFolder: '' }), 'flat.zip').expect(200);
  });

  it('T-0104: rejects a ZIP containing ../evil.js with "unsafe path" and writes nothing', async () => {
    const offer = await newLocal();
    const zip = buildZip({ 'index.html': '<html></html>', '../evil.js': 'alert(1)' });
    const res = await agent.post(`/api/offers/${offer.id}/upload`).attach('file', zip, 'evil.zip').expect(400);
    expect(res.body.error).toMatch(/unsafe path/i);
    await expect(fs.stat(path.join(env.pagesDir, '..', 'evil.js'))).rejects.toThrow();
    await expect(fs.stat(path.join(env.pagesDir, `offer-${offer.id}`))).rejects.toThrow();
  });

  it('rejects a ZIP without index.html with a clear message', async () => {
    const offer = await newLocal();
    const res = await agent.post(`/api/offers/${offer.id}/upload`).attach('file', buildZip({ 'readme.txt': 'hi' }), 'x.zip').expect(400);
    expect(res.body.error).toMatch(/index\.html/);
  });

  it('rejects .php files and non-ZIP uploads', async () => {
    const offer = await newLocal();
    const php = await agent
      .post(`/api/offers/${offer.id}/upload`)
      .attach('file', buildZip({ 'index.html': 'x', 'shell.php': '<?php ?>' }), 'x.zip')
      .expect(400);
    expect(php.body.error).toMatch(/php/i);
    const junk = await agent.post(`/api/offers/${offer.id}/upload`).attach('file', Buffer.from('not a zip'), 'x.zip').expect(400);
    expect(junk.body.error).toMatch(/zip/i);
  });

  it('refuses an upload for a redirect offer and a missing file', async () => {
    const r = (await agent.post('/api/offers').send({ name: 'R', type: 'redirect', url: 'https://x.example/' }).expect(201)).body;
    await agent.post(`/api/offers/${r.id}/upload`).attach('file', viteDistZip(), 'x.zip').expect(400);
    const l = await newLocal();
    await agent.post(`/api/offers/${l.id}/upload`).expect(400);
  });

  it('a second upload replaces the first folder completely', async () => {
    const offer = await newLocal();
    await agent.post(`/api/offers/${offer.id}/upload`).attach('file', viteDistZip(), 'a.zip').expect(200);
    await agent.post(`/api/offers/${offer.id}/upload`).attach('file', buildZip({ 'index.html': '<html>v2</html>' }), 'b.zip').expect(200);
    expect(await fs.readdir(path.join(env.pagesDir, `offer-${offer.id}`))).toEqual(['index.html']);
  });

  it('warns about absolute asset paths in index.html', async () => {
    const offer = await newLocal();
    const zip = buildZip({ 'index.html': '<html><head><script src="/assets/app.js"></script></head></html>' });
    const res = await agent.post(`/api/offers/${offer.id}/upload`).attach('file', zip, 'x.zip').expect(200);
    expect(res.body.warnings.join(' ')).toMatch(/absolute paths/i);
  });

  it('preview fills placeholders with a sample subid in a sandboxed response', async () => {
    const offer = await newLocal();
    await agent.post(`/api/offers/${offer.id}/upload`).attach('file', viteDistZip(), 'a.zip').expect(200);
    const res = await agent.get(`/api/offers/${offer.id}/preview`).expect(200);
    expect(res.text).toContain('value="previewsubid"');
    expect(res.headers['content-security-policy']).toMatch(/sandbox/);
  });

  it('refuses to delete an offer that a campaign uses', async () => {
    const offer = (await agent.post('/api/offers').send({ name: 'R', type: 'redirect', url: 'https://x.example/' }).expect(201)).body;
    const { rows } = await env.pool.query(`INSERT INTO domains (host) VALUES ('d.test') RETURNING id`);
    await agent.post('/api/campaigns').send({ name: 'C', domain_id: rows[0].id, alias: 'c1', offer_id: offer.id }).expect(201);
    await agent.delete(`/api/offers/${offer.id}`).expect(409);
  });
});
