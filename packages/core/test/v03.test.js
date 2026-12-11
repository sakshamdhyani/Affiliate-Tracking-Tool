import { describe, expect, it } from 'vitest';
import {
  compareVersions, createBotChecker, createMemoryKv, parseDevice, parseLanguage, parseRange, periodEnd, pickWeighted, visitorHashOf,
} from '../src/index.js';
import { localParts } from '../src/filters.js';

function mulberry32(a) {
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

describe('v0.3 core', () => {
  it('T-0305: a 50/50 weighted pick over 1,000 draws lands within 450–550', () => {
    const rng = mulberry32(42);
    const items = [{ id: 'a', weight: 50 }, { id: 'b', weight: 50 }];
    const a = Array.from({ length: 1000 }, () => pickWeighted(items, rng)).filter((i) => i.id === 'a').length;
    expect(a).toBeGreaterThanOrEqual(450);
    expect(a).toBeLessThanOrEqual(550);
  });

  it('pickWeighted: zero weights → first, never picks a zero-weight item, empty → null', () => {
    expect(pickWeighted([])).toBeNull();
    expect(pickWeighted([{ id: 1, weight: 0 }, { id: 2, weight: 0 }]).id).toBe(1);
    const rng = mulberry32(1);
    for (let i = 0; i < 200; i++) expect(pickWeighted([{ id: 1, weight: 0 }, { id: 2, weight: 5 }], rng).id).toBe(2);
  });

  it('device and language parsing', () => {
    expect(parseDevice('Mozilla/5.0 (iPhone; CPU iPhone OS 17_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.2 Mobile/15E148 Safari/604.1'))
      .toMatchObject({ device_type: 'mobile', os: 'iOS', browser: 'Mobile Safari' });
    expect(parseDevice('').device_type).toBe('desktop');
    expect(parseLanguage('hi-IN,hi;q=0.9')).toBe('hi');
    expect(parseLanguage('*')).toBeNull();
    expect(parseLanguage(undefined)).toBeNull();
  });

  it('bot checker reasons and their order', () => {
    const bc = createBotChecker({ ranges: ['10.0.0.0/8', '2001:db8::/32'], patterns: ['ZyxQuark'], emptyUaIsBot: true }); const check = (ip, ua) => bc.check(ip, ua);
    const ua = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';
    expect(check('1.1.1.1', ua).is_bot).toBe(false);
    expect(check('1.1.1.1', 'Googlebot/2.1').bot_reason).toBe('ua_known_bot');
    expect(check('1.1.1.1', '').bot_reason).toBe('ua_empty');
    expect(check('10.2.3.4', ua).bot_reason).toBe('ip_list');
    expect(check('2001:db8::1', ua).bot_reason).toBe('ip_list');
    expect(check('1.1.1.1', `${ua} zyxquark`).bot_reason).toBe('ua_custom');
    expect(createBotChecker({ emptyUaIsBot: false }).check('1.1.1.1', '').is_bot).toBe(false);
  });

  it('parseRange accepts addresses and CIDR, rejects junk', () => {
    expect(parseRange('1.2.3.4')).toBeTruthy();
    expect(parseRange('66.249.64.0/19')).toBeTruthy();
    expect(parseRange('1.2.3.4/33')).toBeNull();
    expect(parseRange('hello')).toBeNull();
  });

  it('compareVersions and time helpers', () => {
    expect(compareVersions('13.1', '13')).toBe(1);
    expect(compareVersions('12', '12.0.0')).toBe(0);
    expect(compareVersions('9', '10')).toBe(-1);
    expect(localParts(new Date('2026-12-11T17:30:00Z'), 'Asia/Kolkata')).toEqual({ day: 5, time: '23:00', date: '2026-12-11' });
    const now = new Date('2026-12-11T17:30:00Z'); // 23:00 IST → 1 hour to local midnight
    expect(periodEnd('day', now, 'Asia/Kolkata') - now.getTime()).toBe(3_600_000);
    expect(periodEnd('total', now, 'UTC')).toBeNull();
    expect(periodEnd('hour', now, 'UTC')).toBe(new Date('2026-12-11T18:00:00Z').getTime());
  });

  it('memory kv: setNx, expiry, counters', async () => {
    let t = 1000;
    const kv = createMemoryKv({ now: () => t });
    expect(await kv.setNx('k', 5)).toBe(true);
    expect(await kv.setNx('k', 5)).toBe(false);
    expect(await kv.exists('k')).toBe(true);
    t += 6000;
    expect(await kv.exists('k')).toBe(false);
    await kv.incr('c', t + 1000);
    await kv.incr('c', t + 1000);
    expect(await kv.count('c')).toBe(2);
    t += 2000;
    expect(await kv.count('c')).toBe(0);
  });

  it('visitorHashOf is stable and depends on ip and user agent', () => {
    expect(visitorHashOf('1.1.1.1', 'a')).toBe(visitorHashOf('1.1.1.1', 'a'));
    expect(visitorHashOf('1.1.1.1', 'a')).not.toBe(visitorHashOf('1.1.1.2', 'a'));
  });
});
