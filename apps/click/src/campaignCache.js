import { campaigns } from '@tracker/db';

/**
 * Small in-process cache for the click path: a campaign with its flows and targets,
 * by host + alias or by id, 30-second expiry (release plan v0.1; Redis cache comes in v0.4).
 * Misses are cached too, so bots scanning random paths don't hit the database on every request.
 */
export function createCampaignCache(pool, { ttlMs = 30_000, maxEntries = 10_000 } = {}) {
  const map = new Map();

  async function cached(key, load) {
    const now = Date.now();
    const hit = map.get(key);
    if (hit && hit.expires > now) return hit.value;
    const value = await load();
    if (map.size >= maxEntries) map.clear();
    map.set(key, { value, expires: now + ttlMs });
    return value;
  }

  return {
    get: (host, alias) => cached(`h\n${host}\n${alias}`, () => campaigns.loadForRouting(pool, { host, alias })),
    getById: (id) => cached(`i\n${id}`, () => campaigns.loadForRouting(pool, { id })),
    clear: () => map.clear(),
  };
}
