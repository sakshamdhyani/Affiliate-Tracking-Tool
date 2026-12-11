// The click server's copy of the configuration (release plan v0.4): domains, campaigns with
// their flows, offers and bot lists, all in memory so a click makes no database query.
// The API announces changes; a timer in server.js reloads everything every 5 minutes as a safety net.
import { createBotChecker } from '@tracker/core';
import { bots, campaigns, domains, offers } from '@tracker/db';

const MAX_WAIT_MS = 500;
const routeKey = (host, alias) => `${host}\n${alias}`;

async function loadAll(pool) {
  const [domainRows, campaignRows, offerRows, botLists] = [
    await domains.list(pool),
    await campaigns.loadAllForRouting(pool),
    await offers.listForRouting(pool),
    await bots.loadLists(pool),
  ];
  return {
    domains: new Map(domainRows.map((d) => [d.host, d])),
    byRoute: new Map(campaignRows.map((c) => [routeKey(c.domain_host, c.alias), c])),
    byId: new Map(campaignRows.map((c) => [c.id, c])),
    offers: new Map(offerRows.map((o) => [o.id, o])),
    botChecker: createBotChecker(botLists),
  };
}

/** Replaces one campaign in the snapshot. */
async function reloadCampaign(pool, snap, id) {
  const old = snap.byId.get(id);
  const fresh = await campaigns.loadForRouting(pool, { id });
  if (old) {
    snap.byId.delete(id);
    snap.byRoute.delete(routeKey(old.domain_host, old.alias));
  }
  if (fresh) {
    snap.byId.set(id, fresh);
    snap.byRoute.set(routeKey(fresh.domain_host, fresh.alias), fresh);
  }
  return snap;
}

/**
 * @param {import('pg').Pool} pool
 * @param {object} [opts]
 * @param {number} [opts.maxAgeMs]  reload on request when older than this (0 in tests; never in production)
 */
export function createConfigCache(pool, { maxAgeMs = Infinity, log = console } = {}) {
  let snap = null;
  let loadedAt = 0;
  let pending = null;

  // Reloads run one after another, so a slow one never overwrites a newer one.
  function queue(work) {
    const run = (pending ?? Promise.resolve()).then(async () => {
      try {
        snap = await work();
        loadedAt = Date.now();
      } catch (err) {
        // Keep serving the old copy while the database is away.
        if (!snap) throw err;
        log.error(`[config] reload failed: ${err.message}`);
      }
    });
    const tracked = run.catch(() => {}).finally(() => {
      if (pending === tracked) pending = null;
    });
    pending = tracked;
    return run;
  }

  const reload = () => queue(() => loadAll(pool));

  return {
    reload,
    /** The current snapshot. A reload under way is waited for briefly, so a hanging database delays no click for long. */
    async current() {
      if (pending) await (snap ? Promise.race([pending, new Promise((r) => setTimeout(r, MAX_WAIT_MS).unref())]) : pending);
      if (!snap || Date.now() - loadedAt >= maxAgeMs) await reload();
      return snap;
    },
    /** A change announced by the API: {entity, id}. */
    invalidate({ entity, id } = {}) {
      const one = entity === 'campaign' && id && snap;
      queue(() => (one ? reloadCampaign(pool, snap, id) : loadAll(pool))).catch((err) => log.error(`[config] ${err.message}`));
    },
  };
}
