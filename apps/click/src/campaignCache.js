import { campaigns } from '@tracker/db';

/**
 * Small in-process cache for the click path: campaign by host + alias,
 * 30-second expiry (release plan v0.1). Misses are cached too, so bots
 * scanning random paths don't hit the database on every request.
 */
export function createCampaignCache(pool, { ttlMs = 30_000, maxEntries = 10_000 } = {}) {
  const map = new Map();

  async function get(host, alias) {
    const key = `${host}\n${alias}`;
    const now = Date.now();
    const hit = map.get(key);
    if (hit && hit.expires > now) return hit.value;
    const value = await campaigns.findForClick(pool, host, alias);
    if (map.size >= maxEntries) map.clear();
    map.set(key, { value, expires: now + ttlMs });
    return value;
  }

  return { get, clear: () => map.clear() };
}
