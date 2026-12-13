// The one place a conversion is created or changed (release plan v0.2, "Incoming postback").
// Used by the click server's postback endpoint and by the API's CSV import, so both
// follow exactly the same rules.
import * as outbox from './queries/outbox.js';
import {
  buildPlaceholderContext, checkTransition, clickFields, fillPlaceholders,
  isKnownStatus, isPayable, pickPayoutRule,
} from '@tracker/core';
import { withTransaction } from './helpers.js';
import * as clicks from './queries/clicks.js';
import * as conversions from './queries/conversions.js';
import * as conversionTypes from './queries/conversionTypes.js';
import * as payoutRules from './queries/payoutRules.js';

export class ConversionError extends Error {
  constructor(httpStatus, reason) {
    super(reason);
    this.httpStatus = httpStatus;
  }
}

async function offerRow(db, id) {
  const { rows } = await db.query(
    'SELECT id, default_revenue, default_revenue_currency, cap_daily, cap_timezone FROM offers WHERE id = $1',
    [id],
  );
  return rows[0] ?? null;
}

/** What the affiliate is told: the payable amount, 0 when the conversion is not payable. */
function sentPayout(conv) {
  return conv.payable && conv.payout !== null ? Number(conv.payout) : 0;
}

/**
 * The Facebook event of this status change, if the campaign sends it and the click came from
 * Facebook (has fbclid). Phone and e-mail are already hashed; the token stays in the database.
 */
async function capiJob(db, { click, conversion, status, hashes }) {
  if (!click.fbclid) return null;
  const { rows } = await db.query(
    `SELECT c.alias, d.host, c.capi_event_map->>$2 AS event_name, l.url AS landing_url, o.url AS offer_url
       FROM campaigns c JOIN domains d ON d.id = c.domain_id
       LEFT JOIN fb_pixels p ON p.id = c.fb_pixel_id
       LEFT JOIN landings l ON l.id = $3 AND l.type = 'redirect'
       LEFT JOIN offers o ON o.id = $4 AND o.type = 'redirect'
      WHERE c.id = $1 AND COALESCE(p.pixel_id, c.capi_pixel_id) IS NOT NULL
        AND COALESCE(p.token_encrypted, c.capi_token_encrypted) IS NOT NULL`,
    [conversion.campaign_id, status, click.landing_id ?? null, click.offer_id ?? null],
  );
  const c = rows[0];
  if (!c?.event_name) return null;
  // The page the visitor saw, without its query (that holds our placeholders).
  const page = (c.landing_url ?? c.offer_url ?? '').split(/[?#]/)[0];
  return {
    jobId: `${conversion.id}-${status}-capi-${conversion.campaign_id}`,
    data: {
      conversionId: Number(conversion.id),
      status,
      targetType: 'capi',
      targetId: conversion.campaign_id,
      eventName: c.event_name,
      subid: conversion.subid,
      time: new Date(conversion.updated_at ?? Date.now()).toISOString(),
      clickAt: new Date(click.created_at).toISOString(),
      fbclid: click.fbclid,
      ip: click.ip_text ?? click.ip ?? null,
      userAgent: click.user_agent ?? null,
      sourceUrl: page && !page.includes('{') ? page : `https://${c.host}/${c.alias}`,
      value: conversion.revenue === null || conversion.revenue === undefined ? null : Number(conversion.revenue),
      currency: conversion.revenue_currency ?? null,
      ph: hashes.ph ?? null,
      em: hashes.em ?? null,
    },
  };
}

/**
 * Builds the outgoing postback jobs for one status of one conversion:
 * the click's source (if its status list has this status) and every active campaign postback.
 * URLs are filled now, so a later change of the source never alters what was due.
 * Job id = <conversion>:<status>:<target>, so the same status is never queued twice.
 */
export async function buildOutgoingJobs(db, { click, conversion, status, hashes = {}, now = new Date() }) {
  // One client in a transaction runs one query at a time: no Promise.all here.
  const { rows: sourceRows } = await db.query(
    'SELECT id, name, postback_url, postback_method, postback_statuses, active FROM sources WHERE id = $1',
    [conversion.source_id],
  );
  // The offer is the click's (flows decide it), not the campaign's first offer; either name may be missing.
  const { rows: nameRows } = await db.query(
    `SELECT (SELECT name FROM campaigns WHERE id = $1) AS campaign_name,
            (SELECT name FROM offers WHERE id = $2) AS offer_name`,
    [conversion.campaign_id, click.offer_id],
  );
  const { rows: targets } = await db.query(
    `SELECT id, url, method FROM campaign_postbacks WHERE campaign_id = $1 AND active AND $2 = ANY(statuses) ORDER BY id`,
    [conversion.campaign_id, status],
  );
  const source = sourceRows[0];
  const names = {
    campaignName: nameRows[0].campaign_name ?? '',
    offerName: nameRows[0].offer_name ?? '',
    sourceName: source?.name ?? '',
  };
  const values = {
    ...clickFields(click, names),
    status,
    tid: conversion.tid,
    payout: sentPayout(conversion),
    payout_currency: conversion.payout_currency ?? '',
    revenue: conversion.revenue === null || conversion.revenue === undefined ? '' : Number(conversion.revenue),
    revenue_currency: conversion.revenue_currency ?? '',
    conversion_time: conversion.updated_at,
    params: { ...click.params, ...click.extra_params },
  };
  const ctx = buildPlaceholderContext(values);
  // Affiliates never see revenue (release plan v0.5), not even through their own postback.
  const affiliateCtx = buildPlaceholderContext({ ...values, revenue: '', revenue_currency: '' });

  const jobs = [];
  const add = (targetType, targetId, template, method) => {
    jobs.push({
      jobId: `${conversion.id}-${status}-${targetType}-${targetId}`,
      data: {
        conversionId: Number(conversion.id),
        status,
        targetType,
        targetId,
        url: fillPlaceholders(template, targetType === 'source' ? affiliateCtx : ctx),
        method,
      },
    });
  };
  if (source?.active && source.postback_url && source.postback_statuses.includes(status)) {
    add('source', source.id, source.postback_url, source.postback_method);
  }
  for (const t of targets) add('campaign', t.id, t.url, t.method);

  const capi = await capiJob(db, { click, conversion, status, hashes });
  if (capi) jobs.push(capi);
  return jobs;
}

/**
 * Applies one status for (subid, tid) in a single transaction.
 *
 * @param {import('pg').Pool} pool
 * @param {{subid:string, status:string, revenue:number|null, currency:string|null, tid:string}} input
 * @param {{via?: 'postback'|'import'|'manual', now?: Date, findClick?: (subid:string)=>Promise<object|null>}} [opts]
 *   `findClick` reads the click cache, so a postback for a click that is still queued works.
 * @returns {Promise<{outcome:'created'|'updated'|'duplicate', conversionId:number|null, jobs:object[], capOffer?:object}>}
 *   `jobs` are to be queued by the caller after this returns (the transaction has committed) and then
 *   removed from the outbox; what is left there the worker queues later. And
 *   `capOffer` (set for a new conversion of a capped offer) is to be counted with countCapConversion().
 */
export async function applyConversion(pool, input, { via = 'postback', now = new Date(), findClick = null } = {}) {
  return withTransaction(pool, async (tx) => {
    const types = await conversionTypes.asMap(tx);
    if (!isKnownStatus(types, input.status)) throw new ConversionError(400, `unknown status "${input.status}"`);

    const click = (findClick ? await findClick(input.subid) : null) ?? (await clicks.findBySubid(tx, input.subid));
    if (!click) throw new ConversionError(404, 'click not found');

    let conv = await conversions.getForUpdate(tx, input.subid, input.tid);
    let created = false;
    let capOffer;

    if (!conv) {
      const rules = click.source_id ? await payoutRules.listForSource(tx, click.source_id) : [];
      const rule = click.source_id
        ? pickPayoutRule(rules, { sourceId: click.source_id, offerId: click.offer_id, country: click.country ?? null, at: now })
        : null;
      const model = rule?.model ?? null;
      const offer = click.offer_id ? await offerRow(tx, click.offer_id) : null;
      // No amount from the CRM → the offer's default revenue.
      const useDefault = input.revenue === null && offer?.default_revenue !== null && offer?.default_revenue !== undefined;
      const inserted = await conversions.insertIfAbsent(tx, {
        subid: input.subid,
        tid: input.tid,
        status: input.status,
        revenue: useDefault ? offer.default_revenue : input.revenue,
        revenueCurrency: useDefault ? offer.default_revenue_currency : input.currency,
        flowId: click.flow_id ?? null,
        landingId: click.landing_id ?? null,
        deviceType: click.device_type ?? null,
        clickAt: click.created_at,
        campaignId: click.campaign_id,
        offerId: click.offer_id,
        sourceId: click.source_id,
        externalId: click.external_id,
        country: click.country ?? null,
        sub1: click.sub_id_1, sub2: click.sub_id_2, sub3: click.sub_id_3, sub4: click.sub_id_4, sub5: click.sub_id_5,
        payout: rule ? rule.amount : null,
        payoutCurrency: rule?.currency ?? null,
        payoutModel: model,
        payable: isPayable(model, input.status),
        payoutRuleId: rule?.id ?? null,
      });
      if (inserted) {
        created = true;
        conv = { ...inserted, subid: input.subid, tid: input.tid, campaign_id: click.campaign_id, source_id: click.source_id };
        await conversions.addHistory(tx, { conversionId: conv.id, from: null, to: input.status, via });
        if (offer?.cap_daily && types[input.status].counts_conversion) capOffer = offer;
      } else {
        // A concurrent request created it between our SELECT and INSERT: lock it and continue.
        conv = await conversions.getForUpdate(tx, input.subid, input.tid);
      }
    }

    if (!created) {
      const change = checkTransition(types, conv.status, input.status);
      if (change === 'refused') {
        throw new ConversionError(409, `status change not allowed (${conv.status} → ${input.status})`);
      }
      if (change === 'same') {
        const revenueChanged = input.revenue !== null && Number(conv.revenue) !== input.revenue;
        const currencyChanged = input.currency !== null && conv.revenue_currency !== input.currency;
        if (!revenueChanged && !currencyChanged) return { outcome: 'duplicate', conversionId: Number(conv.id), jobs: [] };
        await conversions.setRevenue(tx, conv.id, { revenue: input.revenue, revenueCurrency: input.currency });
        return { outcome: 'updated', conversionId: Number(conv.id), jobs: [] };
      }
      const from = conv.status;
      conv = {
        ...(await conversions.setStatus(tx, conv.id, {
          status: input.status,
          payable: isPayable(conv.payout_model, input.status),
          revenue: input.revenue,
          revenueCurrency: input.currency,
        })),
        subid: input.subid,
        tid: input.tid,
        campaign_id: conv.campaign_id,
        source_id: conv.source_id,
      };
      await conversions.addHistory(tx, { conversionId: conv.id, from, to: input.status, via });
    }

    const jobs = await buildOutgoingJobs(tx, { click, conversion: conv, status: input.status, hashes: { ph: input.ph, em: input.em } });
    await outbox.add(tx, jobs); // in the same transaction: see queries/outbox.js
    return { outcome: created ? 'created' : 'updated', conversionId: Number(conv.id), jobs, capOffer };
  });
}
