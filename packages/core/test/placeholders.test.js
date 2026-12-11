import { describe, it, expect } from 'vitest';
import { fillPlaceholders, buildPlaceholderContext } from '../src/placeholders.js';

const ctx = buildPlaceholderContext({
  subid: 'abc123def456',
  campaign_id: 7,
  offer_id: 3,
  params: {
    click_id: 'X Y&Z',
    utm_source: 'fb',
    subid: 'FROM_URL',
    multi: ['first', 'second'],
    empty: '',
    nested: { a: 1 },
  },
});

describe('fillPlaceholders', () => {
  it('replaces the click fields', () => {
    expect(fillPlaceholders('{subid}|{campaign_id}|{offer_id}', ctx)).toBe('abc123def456|7|3');
  });

  it('click fields win over URL parameters with the same name', () => {
    expect(fillPlaceholders('{subid}', ctx)).toBe('abc123def456');
  });

  it('falls back to URL parameters', () => {
    expect(fillPlaceholders('s={utm_source}', ctx)).toBe('s=fb');
  });

  it('URL-encodes {name}', () => {
    expect(fillPlaceholders('{click_id}', ctx)).toBe('X%20Y%26Z');
  });

  it('inserts {_name} raw', () => {
    expect(fillPlaceholders('{_click_id}', ctx)).toBe('X Y&Z');
  });

  it('turns unknown tokens into empty strings', () => {
    expect(fillPlaceholders('a{nope}b{_nope2}c', ctx)).toBe('abc');
  });

  it('uses the first value of a repeated parameter', () => {
    expect(fillPlaceholders('{multi}', ctx)).toBe('first');
  });

  it('handles empty and object values', () => {
    expect(fillPlaceholders('[{empty}][{nested}]', ctx)).toBe('[][]');
  });

  it('leaves text that is not a token alone', () => {
    const tpl = 'body { color: red } {not a token} {a-b}';
    expect(fillPlaceholders(tpl, ctx)).toBe(tpl);
  });

  it('fills a full redirect URL', () => {
    const url = 'https://offer.example/?s={subid}&c={campaign_id}&cid={click_id}';
    expect(fillPlaceholders(url, ctx)).toBe(
      'https://offer.example/?s=abc123def456&c=7&cid=X%20Y%26Z',
    );
  });

  it('does not resolve prototype properties', () => {
    expect(fillPlaceholders('{constructor}{toString}', ctx)).toBe('');
  });

  it('returns empty string for empty template', () => {
    expect(fillPlaceholders('', ctx)).toBe('');
    expect(fillPlaceholders(null, ctx)).toBe('');
  });
});

describe('v0.2 placeholders', () => {
  const now = new Date('2026-03-04T05:06:07Z');
  const c = buildPlaceholderContext({
    subid: 's1', external_id: 'TEST 1', status: 'sale', payout: 0, now,
    conversion_time: new Date('2026-03-04T05:00:00Z'),
    params: { placement: 'reels' },
  });

  it('{date:format}, with a default format', () => {
    expect(fillPlaceholders('{date:Y-m-d}', c)).toBe('2026-03-04');
    expect(fillPlaceholders('{date:Y-m-d H:i:s}', c)).toBe('2026-03-04%2005%3A06%3A07');
    expect(fillPlaceholders('{_date:H:i}', c)).toBe('05:06');
    expect(fillPlaceholders('{date:}', c)).toBe('2026-03-04');
  });

  it('{conversion_time:U} is unix seconds of the conversion', () => {
    expect(fillPlaceholders('{conversion_time:U}', c)).toBe(String(Date.UTC(2026, 2, 4, 5, 0, 0) / 1000));
  });

  it('{status:…} maps statuses, leaves unmapped ones as they are', () => {
    expect(fillPlaceholders('{status:lead=1 sale=2 rejected=3 trash=4}', c)).toBe('2');
    expect(fillPlaceholders('{status:lead=1}', c)).toBe('sale');
  });

  it('keeps zero values and extra params; inline CSS/JS like a{color:red} is untouched', () => {
    expect(fillPlaceholders('{payout}|{placement}|{external_id}|{_external_id}', c)).toBe('0|reels|TEST%201|TEST 1');
    expect(fillPlaceholders('a{color:red}b', c)).toBe('a{color:red}b');
  });
});
