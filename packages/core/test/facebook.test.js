import { describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { capiEvent, fetchInsights, hashEmail, hashPhone, usagePercent } from '../src/facebook.js';
import { signV4 } from '../src/s3.js';

const sha = (t) => createHash('sha256').update(t).digest('hex');

describe('facebook helpers (v1.0)', () => {
  it('normalises e-mail and phone before hashing', () => {
    expect(hashEmail('  Some.One@Example.COM ')).toBe(sha('some.one@example.com'));
    expect(hashPhone('098765 43210')).toBe(sha('919876543210'));
    expect(hashPhone('+91-98765-43210')).toBe(sha('919876543210'));
    expect(hashPhone(sha('already'))).toBe(sha('already'));
    expect(hashEmail('not an email')).toBe(null);
    expect(hashPhone('')).toBe(null);
  });

  it('builds an event with the id Facebook uses to drop repeats', () => {
    const e = capiEvent({
      eventName: 'Purchase', status: 'sale', subid: 'abc123abc123', time: '2026-03-01T10:00:00Z', clickAt: '2026-03-01T09:00:00Z',
      fbclid: 'F', value: '12.5', currency: 'USD',
    });
    expect(e.event_id).toBe('abc123abc123:sale');
    expect(e.event_time).toBe(1772359200);
    expect(e.user_data.fbc).toBe('fb.1.1772355600000.F');
    expect(e.custom_data).toEqual({ value: 12.5, currency: 'USD' });
  });

  it('slows down above 75% of the limit', async () => {
    const headers = new Headers({ 'x-fb-ads-insights-throttle': '{"app_id_util_pct":10,"acc_id_util_pct":80}' });
    expect(usagePercent(headers)).toBe(80);
    const waits = [];
    const fetchImpl = async () => new Response('{"data":[]}', { headers });
    await fetchInsights({ accountId: '1', token: 't', version: 'v26.0', since: 'a', until: 'b', fetchImpl, sleep: async (ms) => waits.push(ms) });
    expect(waits).toEqual([60_000]);
  });

  it('does not follow a next page outside Facebook', async () => {
    let calls = 0;
    const fetchImpl = async () => {
      calls++;
      return new Response('{"data":[],"paging":{"next":"https://elsewhere.example.com/x"}}');
    };
    await fetchInsights({ accountId: '1', token: 't', version: 'v26.0', since: 'a', until: 'b', fetchImpl });
    expect(calls).toBe(1);
  });

  it('signs storage requests like the AWS documented example', () => {
    const headers = signV4({
      method: 'GET', url: new URL('https://examplebucket.s3.amazonaws.com/test.txt'), headers: { range: 'bytes=0-9' },
      bodyHash: sha(''), accessKeyId: 'AKIAIOSFODNN7EXAMPLE', secretAccessKey: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY',
      region: 'us-east-1', now: new Date('2013-05-24T00:00:00Z'),
    });
    expect(headers.Authorization).toBe(
      'AWS4-HMAC-SHA256 Credential=AKIAIOSFODNN7EXAMPLE/20130524/us-east-1/s3/aws4_request, '
        + 'SignedHeaders=host;range;x-amz-content-sha256;x-amz-date, '
        + 'Signature=f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41',
    );
  });
});
