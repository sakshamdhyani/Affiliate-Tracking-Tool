// The four calls backups need from S3-compatible storage (put, get, list, delete), signed with
// AWS Signature Version 4. Path-style addresses, which every S3-compatible provider accepts.
import { createHash, createHmac } from 'node:crypto';

const sha256 = (data) => createHash('sha256').update(data).digest('hex');
const hmac = (key, data) => createHmac('sha256', key).update(data).digest();
const encode = (text) => encodeURIComponent(text).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);

/** Headers (with Authorization) for one request. `url` is a URL object with an already encoded path. */
export function signV4({ method, url, headers = {}, bodyHash, accessKeyId, secretAccessKey, region, service = 's3', now = new Date() }) {
  const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, '');
  const day = amzDate.slice(0, 8);
  const all = { ...headers, host: url.host, 'x-amz-content-sha256': bodyHash, 'x-amz-date': amzDate };
  const names = Object.keys(all).map((n) => n.toLowerCase()).sort();
  const lower = Object.fromEntries(Object.entries(all).map(([k, v]) => [k.toLowerCase(), String(v).trim()]));
  const query = [...url.searchParams]
    .map(([k, v]) => `${encode(k)}=${encode(v)}`)
    .sort()
    .join('&');
  const canonical = [method, url.pathname, query, ...names.map((n) => `${n}:${lower[n]}`), '', names.join(';'), bodyHash].join('\n');
  const scope = `${day}/${region}/${service}/aws4_request`;
  const toSign = ['AWS4-HMAC-SHA256', amzDate, scope, sha256(canonical)].join('\n');
  const key = hmac(hmac(hmac(hmac(`AWS4${secretAccessKey}`, day), region), service), 'aws4_request');
  const signature = createHmac('sha256', key).update(toSign).digest('hex');
  return { ...all, Authorization: `AWS4-HMAC-SHA256 Credential=${accessKeyId}/${scope}, SignedHeaders=${names.join(';')}, Signature=${signature}` };
}

export function createS3({ endpoint, bucket, region = 'auto', accessKeyId, secretAccessKey, fetchImpl = fetch }) {
  const base = `${endpoint.replace(/\/+$/, '')}/${encode(bucket)}`;
  const urlOf = (key) => new URL(`${base}/${key.split('/').map(encode).join('/')}`);

  async function call(method, url, body = null) {
    const headers = signV4({ method, url, bodyHash: sha256(body ?? ''), accessKeyId, secretAccessKey, region });
    delete headers.host; // fetch sets it itself
    const res = await fetchImpl(url, { method, headers, body, signal: AbortSignal.timeout(600_000) });
    if (!res.ok) throw new Error(`storage answered HTTP ${res.status} to ${method} ${url.pathname}`);
    return res;
  }

  return {
    location: (key) => `s3://${bucket}/${key}`,
    put: async (key, body) => {
      await call('PUT', urlOf(key), body);
    },
    get: async (key) => Buffer.from(await (await call('GET', urlOf(key))).arrayBuffer()),
    remove: async (key) => {
      await call('DELETE', urlOf(key));
    },
    async list(prefix) {
      const url = new URL(base);
      url.searchParams.set('list-type', '2');
      url.searchParams.set('prefix', prefix);
      const xml = await (await call('GET', url)).text();
      return [...xml.matchAll(/<Key>([^<]+)<\/Key>/g)].map((m) => m[1]).sort();
    },
  };
}
