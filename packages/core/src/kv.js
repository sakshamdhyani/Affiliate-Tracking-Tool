// Small key-value store used for uniqueness, sticky visitors and click limits.
// Redis in production (packages/queue createRedisKv), this in-memory one for tests and simulation.
//   exists(key)            → boolean
//   setNx(key, ttlSec)     → true if the key was newly set
//   get(key) / set(key, value, ttlSec)   (values are JSON)
//   incr(key, expireAtMs)  → new count; the expiry is set when the counter is created
export function createMemoryKv({ now = () => Date.now() } = {}) {
  const map = new Map(); // key → { value, expires|null }
  const live = (key) => {
    const e = map.get(key);
    if (!e) return null;
    if (e.expires !== null && e.expires <= now()) {
      map.delete(key);
      return null;
    }
    return e;
  };
  return {
    async exists(key) {
      return live(key) !== null;
    },
    async setNx(key, ttlSec) {
      if (live(key)) return false;
      map.set(key, { value: '1', expires: now() + ttlSec * 1000 });
      return true;
    },
    async get(key) {
      const e = live(key);
      return e ? e.value : null;
    },
    async set(key, value, ttlSec) {
      map.set(key, { value, expires: ttlSec ? now() + ttlSec * 1000 : null });
    },
    async incr(key, expireAtMs = null) {
      const e = live(key);
      if (!e) {
        map.set(key, { value: 1, expires: expireAtMs });
        return 1;
      }
      e.value = Number(e.value) + 1;
      return e.value;
    },
    async count(key) {
      const e = live(key);
      return e ? Number(e.value) : 0;
    },
    clear: () => map.clear(),
  };
}
