// Flow engine and click routing (release plan v0.3). Pure logic: data and the key-value
// store are passed in, so the click server, the simulator and the tests run the same code.
import crypto from 'node:crypto';
import { limitKey, matchFlow, periodEnd } from './filters.js';

export const MAX_HOPS = 3;

export const visitorHashOf = (ip, userAgent) =>
  crypto.createHash('sha1').update(`${ip ?? ''}|${userAgent ?? ''}`).digest('hex');

/** Picks one item by `weight`; all zero weights → the first. */
export function pickWeighted(items, rng = Math.random) {
  if (!items.length) return null;
  const total = items.reduce((s, i) => s + Math.max(0, i.weight ?? 0), 0);
  if (total <= 0) return items[0];
  let r = rng() * total;
  for (const item of items) {
    r -= Math.max(0, item.weight ?? 0);
    if (r < 0) return item;
  }
  return items.at(-1);
}

/**
 * Chooses the flow of one campaign.
 *  1 forced flows in position order, first match wins
 *  2 sticky: the visitor's remembered flow, if still active and matching
 *  3 regular flows: position mode → first match; weight mode → random by weight among all matches
 *  4 default flow       5 nothing → no_flow
 * @returns {Promise<{flow:object|null, reason:string, trace:object[]}>}
 */
export async function chooseFlow({ campaign, flows, ctx, stickyState = null, rng = Math.random }) {
  const active = flows.filter((f) => f.active !== false).sort((a, b) => a.position - b.position || a.id - b.id);
  const trace = [];
  const test = async (flow) => {
    const r = await matchFlow(flow, ctx);
    trace.push({ flow_id: flow.id, name: flow.name, type: flow.type, matched: r.matched, filters: r.filters });
    return r.matched;
  };

  for (const flow of active.filter((f) => f.type === 'forced')) {
    if (await test(flow)) return { flow, reason: 'forced', trace };
  }
  if (campaign.sticky && stickyState?.flowId) {
    const flow = active.find((f) => f.id === stickyState.flowId && f.type !== 'forced');
    if (flow && (flow.type === 'default' || (await test(flow)))) return { flow, reason: 'sticky', trace };
  }
  const regular = active.filter((f) => f.type === 'regular');
  if (campaign.rotation === 'weight') {
    const matching = [];
    for (const flow of regular) if (await test(flow)) matching.push(flow);
    if (matching.length) return { flow: pickWeighted(matching, rng), reason: 'weight', trace };
  } else {
    for (const flow of regular) if (await test(flow)) return { flow, reason: 'position', trace };
  }
  const fallback = active.find((f) => f.type === 'default');
  if (fallback) return { flow: fallback, reason: 'default', trace };
  return { flow: null, reason: 'no_flow', trace };
}

/**
 * Picks the offer of a flow, then applies the daily cap: a full offer is replaced by its
 * alternative; one with no free alternative is dropped and another target is picked.
 */
async function applyCaps(flow, picked, stickyState, sticky, resolveOffer, rng) {
  let targets = flow.targets;
  let choice = picked;
  while (choice.offer) {
    const offer = await resolveOffer(choice.offer);
    if (offer) return { landing: choice.landing, offer, capped: false };
    const full = choice.offer.id;
    targets = targets.filter((t) => t.offer?.id !== full);
    if (!targets.some((t) => t.offer)) return { landing: null, offer: null, capped: true };
    choice = pickTargets({ ...flow, targets }, stickyState, sticky, rng);
  }
  return { ...choice, capped: false };
}

/** Landing and offer of a "targets" flow: one of each by weight, the sticky pair if still valid. */
export function pickTargets(flow, stickyState, sticky, rng = Math.random) {
  const landings = flow.targets.filter((t) => t.landing);
  const offers = flow.targets.filter((t) => t.offer);
  const keep = (group, id, key) => (sticky && id ? group.find((t) => t[key].id === id) : null);
  const landing = keep(landings, stickyState?.landingId, 'landing') ?? pickWeighted(landings, rng);
  const offer = keep(offers, stickyState?.offerId, 'offer') ?? pickWeighted(offers, rng);
  return { landing: landing?.landing ?? null, offer: offer?.offer ?? null };
}

/**
 * Decides where a visitor goes. Writes nothing; call commitRoute() afterwards for a real click.
 *
 * @param {object} p
 * @param {object} p.campaign          loaded campaign with .flows[].targets[]
 * @param {(id:number)=>Promise<object|null>} p.loadCampaign   for "send to campaign" actions
 * @param {object} p.visitor           enriched request: ip, user_agent, referrer, language, geo, device, bot fields, params, fields
 * @param {object} p.kv
 * @param {string} p.visitorHash
 * @param {Date} [p.now]
 * @param {(offer:object)=>Promise<object|null>} [p.resolveOffer]   daily caps (resolveCap)
 * @returns {Promise<object>} route = { kind: 'page'|'redirect'|'404'|'text'|'html', campaign, flow, landing, offer, url, text, html, reason, trace, hops }
 */
export async function decideRoute({
  campaign, loadCampaign, visitor, kv, visitorHash, now = new Date(), rng = Math.random,
  resolveOffer = async (offer) => offer,
}) {
  let current = campaign;
  const trace = [];
  const trail = [campaign.id];
  for (let hops = 0; ; hops++) {
    const ctx = { ...visitor, kv, visitorHash, now, tz: current.timezone ?? 'Asia/Kolkata', campaignId: current.id };
    const stickyRaw = current.sticky ? await kv.get(`b:${current.id}:${visitorHash}`) : null;
    const stickyState = stickyRaw ? safeJson(stickyRaw) : null;
    const choice = await chooseFlow({ campaign: current, flows: current.flows, ctx, stickyState, rng });
    trace.push({ campaign_id: current.id, campaign: current.name, reason: choice.reason, flows: choice.trace });
    const base = { campaign: current, flow: choice.flow, landing: null, offer: null, reason: choice.reason, trace, hops, trail };
    if (!choice.flow) return { ...base, kind: '404', reason: 'no_flow' };
    const flow = choice.flow;

    if (flow.schema === 'redirect') return { ...base, kind: 'redirect', url: flow.redirect_url };
    if (flow.schema === 'action') {
      const a = flow.action ?? {};
      if (a.type === 'text') return { ...base, kind: 'text', text: a.text ?? '' };
      if (a.type === 'html') return { ...base, kind: 'html', html: a.html ?? '' };
      if (a.type === 'campaign') {
        if (hops >= MAX_HOPS) return { ...base, kind: '404', reason: 'loop' };
        const next = await loadCampaign(Number(a.campaign_id));
        if (!next || next.status !== 'active') return { ...base, kind: '404', reason: 'campaign_missing' };
        current = next;
        trail.push(next.id);
        continue;
      }
      return { ...base, kind: '404', reason: choice.reason === 'default' ? 'default' : choice.reason };
    }
    const sameFlow = stickyState?.flowId === flow.id ? stickyState : null;
    const picked = pickTargets(flow, sameFlow, current.sticky, rng);
    const { landing, offer, capped } = await applyCaps(flow, picked, sameFlow, current.sticky, resolveOffer, rng);
    if (capped) return { ...base, kind: '404', reason: 'cap_reached' };
    if (!landing && !offer) return { ...base, kind: '404', reason: 'no_target' };
    return { ...base, kind: 'page', landing, offer };
  }
}

function safeJson(text) {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

/**
 * Remembers a real click: uniqueness (campaign, flow, global), click-limit counters, sticky pair.
 * @returns {Promise<{is_unique_campaign:boolean, is_unique_flow:boolean|null, is_unique_global:boolean}>}
 */
export async function commitRoute({ route, kv, visitorHash, now = new Date() }) {
  const { campaign, flow } = route;
  const ttl = (campaign.uniqueness_hours ?? 24) * 3600;
  const result = {
    is_unique_campaign: await kv.setNx(`u:c:${campaign.id}:${visitorHash}`, ttl),
    is_unique_flow: flow ? await kv.setNx(`u:f:${flow.id}:${visitorHash}`, ttl) : null,
    is_unique_global: await kv.setNx(`u:g:${visitorHash}`, ttl),
  };
  if (flow) {
    for (const f of flow.filters ?? []) {
      if (f.type === 'click_limit') await kv.incr(limitKey(flow.id, f.period), periodEnd(f.period, now, campaign.timezone ?? 'Asia/Kolkata'));
    }
    if (campaign.sticky && flow.type !== 'forced') {
      await kv.set(
        `b:${campaign.id}:${visitorHash}`,
        JSON.stringify({ flowId: flow.id, landingId: route.landing?.id ?? null, offerId: route.offer?.id ?? null }),
        ttl,
      );
    }
  }
  return result;
}
