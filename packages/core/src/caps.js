// Daily conversion cap per offer (release plan v0.4). The counter lives in the key-value store
// as cap:<offerId>:<date in the offer's time zone>.
import { localParts, periodEnd } from './filters.js';

export const MAX_CAP_HOPS = 5;
const TWO_DAYS_MS = 48 * 3_600_000;

export const capKey = (offer, now = new Date()) => `cap:${offer.id}:${localParts(now, offer.cap_timezone || 'Asia/Kolkata').date}`;

/** Adds one conversion to the offer's counter of the day. */
export async function countCapConversion(kv, offer, now = new Date()) {
  const end = periodEnd('day', now, offer.cap_timezone || 'Asia/Kolkata');
  return kv.incr(capKey(offer, now), end + TWO_DAYS_MS);
}

/** Rebuilds the counter of one offer from the database count (`offer.used`). */
export async function setCapCounter(kv, offer, now = new Date()) {
  const end = periodEnd('day', now, offer.cap_timezone || 'Asia/Kolkata');
  const ttlSec = Math.ceil((end + TWO_DAYS_MS - now.getTime()) / 1000);
  await kv.set(capKey(offer, now), String(offer.used), ttlSec);
}

/** Full for today, or switched off by page monitoring: either way the alternative offer is used. */
export async function isCapped(kv, offer, now = new Date()) {
  if (offer?.monitor_down) return true;
  return Boolean(offer?.cap_daily) && (await kv.count(capKey(offer, now))) >= offer.cap_daily;
}

/**
 * The offer to show instead of `offer`: itself while under its cap, else the first offer along
 * the alternative chain that is under its cap. null = every one is full, or the chain ends.
 *
 * @param {(id:number)=>object|null|Promise<object|null>} getOffer
 */
export async function resolveCap(offer, { getOffer, kv, now = new Date() }) {
  let current = offer;
  const seen = new Set();
  for (let hops = 0; current && hops <= MAX_CAP_HOPS; hops++) {
    if (!(await isCapped(kv, current, now))) return current;
    seen.add(current.id);
    if (!current.alt_offer_id || seen.has(current.alt_offer_id)) return null;
    current = await getOffer(current.alt_offer_id);
  }
  return null;
}
