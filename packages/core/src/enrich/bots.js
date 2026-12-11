// Bot detection (release plan v0.3). First hit wins and its reason is stored:
//   1 ua_known_bot  isbot() knows the user agent
//   2 ua_empty      empty user agent (when the setting is on)
//   3 ip_list       IP inside a listed range
//   4 ua_custom     user agent contains one of our own patterns
import ipaddr from 'ipaddr.js';
import { isbot } from 'isbot';

export function parseIp(ip) {
  if (!ip) return null;
  try {
    const a = ipaddr.parse(ip);
    return a.kind() === 'ipv6' && a.isIPv4MappedAddress() ? a.toIPv4Address() : a;
  } catch {
    return null;
  }
}

/** Range or single address ("1.2.3.4", "10.0.0.0/8", "2001:db8::/32") → [address, bits], or null. */
export function parseRange(text) {
  try {
    const t = String(text).trim();
    if (t.includes('/')) return ipaddr.parseCIDR(t);
    const a = ipaddr.parse(t);
    return [a, a.kind() === 'ipv4' ? 32 : 128];
  } catch {
    return null;
  }
}

/** True when `ip` (string) lies in `range` ([address, bits]). */
export function inRange(ip, range) {
  const a = parseIp(ip);
  if (!a || !range || a.kind() !== range[0].kind()) return false;
  return a.match(range);
}

/**
 * @param {{ranges?:string[], patterns?:string[], emptyUaIsBot?:boolean}} lists
 * ponytail: linear scan over the ranges — fine for a few thousand; use a prefix tree if the list grows past ~50k.
 */
export function createBotChecker({ ranges = [], patterns = [], emptyUaIsBot = true } = {}) {
  const parsed = ranges.map(parseRange).filter(Boolean);
  const lower = patterns.map((p) => p.toLowerCase()).filter(Boolean);
  return {
    /** @returns {{is_bot:boolean, bot_reason:string|null}} */
    check(ip, userAgent) {
      const ua = userAgent ?? '';
      if (ua && isbot(ua)) return { is_bot: true, bot_reason: 'ua_known_bot' };
      if (!ua.trim() && emptyUaIsBot) return { is_bot: true, bot_reason: 'ua_empty' };
      if (parsed.length) {
        const a = parseIp(ip);
        if (a && parsed.some((r) => a.kind() === r[0].kind() && a.match(r))) return { is_bot: true, bot_reason: 'ip_list' };
      }
      const low = ua.toLowerCase();
      if (lower.some((p) => low.includes(p))) return { is_bot: true, bot_reason: 'ua_custom' };
      return { is_bot: false, bot_reason: null };
    },
  };
}
