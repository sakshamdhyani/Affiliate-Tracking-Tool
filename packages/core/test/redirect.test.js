// Release v1.7 — network parameters and redirect types (T-1701, T-1702).
import { describe, expect, it } from 'vitest';
import { redirectResponse, withParams } from '../src/redirect.js';

describe('v1.7 redirects', () => {
  it('T-1701: withParams appends with ? or &, keeps the #fragment last, leaves the URL alone when empty', () => {
    expect(withParams('https://a.example/o', 'subid={subid}')).toBe('https://a.example/o?subid={subid}');
    expect(withParams('https://a.example/o?x=1', 'subid={subid}')).toBe('https://a.example/o?x=1&subid={subid}');
    expect(withParams('https://a.example/o?', 'a=1')).toBe('https://a.example/o?a=1');
    expect(withParams('https://a.example/o?x=1&', '&a=1')).toBe('https://a.example/o?x=1&a=1');
    expect(withParams('https://a.example/o#top', '?a=1&b=2')).toBe('https://a.example/o?a=1&b=2#top');
    expect(withParams('https://a.example/o?x=1#top', 'a=1')).toBe('https://a.example/o?x=1&a=1#top');
    for (const empty of ['', '  ', null, undefined, '?', '&']) expect(withParams('https://a.example/o', empty)).toBe('https://a.example/o');
  });

  it('T-1702: 302 and 301 give a Location, meta and js give a page that cannot be broken out of', () => {
    expect(redirectResponse('302', 'https://a.example/')).toEqual({ status: 302, location: 'https://a.example/' });
    expect(redirectResponse(undefined, 'https://a.example/')).toEqual({ status: 302, location: 'https://a.example/' });
    expect(redirectResponse('301', 'https://a.example/')).toEqual({ status: 301, location: 'https://a.example/' });
    const hostile = 'https://a.example/?q="><script>alert(1)</script>&x=\'</script><b>';
    const meta = redirectResponse('meta', hostile);
    expect(meta.status).toBe(200);
    expect(meta.body).toContain('http-equiv="refresh"');
    expect(meta.body).not.toContain('<script>');
    expect(meta.body).not.toMatch(/content="[^"]*"[^>]*>[^<]*<script/);
    const js = redirectResponse('js', hostile);
    expect(js.status).toBe(200);
    expect(js.body.match(/<\/script>/g)).toHaveLength(1); // only our own closing tag
    expect(js.body).toContain('location.replace(');
    expect(js.body).not.toContain('alert(1)</script>');
    // Nothing but http(s) is ever sent.
    for (const type of ['302', '301', 'meta', 'js']) expect(redirectResponse(type, 'javascript:alert(1)').status).toBe(404);
  });
});
