// The one place a conversion is created or changed (release plan v0.2, "Incoming postback").
// Used by the click server's postback endpoint and by the API's CSV import, so both
// follow exactly the same rules.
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

/** What the affiliate is told: the payable amount, 0 when the conversion is not payable. */
function sentPayout(conv) {
  return conv.payable && conv.payout !== null ? Number(conv.payout) : 0;
}

/**
 * Builds the outgoing postback jobs for one status of one conversion:
 * the click's source (if its status list has this status) and every active campaign postback.
 * URLs are filled now, so a later change of the source never alters what was due.
 * Job id = <conversion>:<status>:<target>, so the same status is never queued twice.
 */
export async function buildOutgoingJobs(db, { click, conversion, status }) {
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
  const ctx = buildPlaceholderContext({
    ...clickFields(click, names),
    status,
    tid: conversion.tid,
    payout: sentPayout(conversion),
    payout_currency: conversion.payout_currency ?? '',
    revenue: conversion.revenue === null || conversion.revenue === undefined ? '' : Number(conversion.revenue),
    revenue_currency: conversion.revenue_currency ?? '',
    conversion_time: conversion.updated_at,
    params: { ...click.params, ...click.extra_params },
  });

  const jobs = [];
  const add = (targetType, targetId, template, method) => {
    jobs.push({
      jobId: `${conversion.id}-${status}-${targetType}-${targetId}`,
      data: {
        conversionId: Number(conversion.id),
        status,
        targetType,
        targetId,
        url: fillPlaceholders(template, ctx),
        method,
      },
    });
  };
  if (source?.active && source.postback_url && source.postback_statuses.includes(status)) {
    add('source', source.id, source.postback_url, source.postback_method);
  }
  for (const t of targets) add('campaign', t.id, t.url, t.method);
  return jobs;
}

/**
 * Applies one status for (subid, tid) in a single transaction.
 *
 * @param {import('pg').Pool} pool
 * @param {{subid:string, status:string, revenue:number|null, currency:string|null, tid:string}} input
 * @param {{via?: 'postback'|'import'|'manual', now?: Date}} [opts]
 * @returns {Promise<{outcome:'created'|'updated'|'duplicate', conversionId:number|null, jobs:object[]}>}
 *   `jobs` are to be queued by the caller after this returns (the transaction has committed).
 */
export async function applyConversion(pool, input, { via = 'postback', now = new Date() } = {}) {
  return withTransaction(pool, async (tx) => {
    const types = await conversionTypes.asMap(tx);
    if (!isKnownStatus(types, input.status)) throw new ConversionError(400, `unknown status "${input.status}"`);

    const click = await clicks.findBySubid(tx, input.subid);
    if (!click) throw new ConversionError(404, 'click not found');

    let conv = await conversions.getForUpdate(tx, input.subid, input.tid);
    let created = false;

    if (!conv) {
      const rules = click.source_id ? await payoutRules.listForSource(tx, click.source_id) : [];
      const rule = click.source_id
        ? pickPayoutRule(rules, { sourceId: click.source_id, offerId: click.offer_id, country: click.country ?? null, at: now })
        : null;
      const model = rule?.model ?? null;
      const inserted = await conversions.insertIfAbsent(tx, {
        subid: input.subid,
        tid: input.tid,
        status: input.status,
        revenue: input.revenue,
        revenueCurrency: input.currency,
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

    const jobs = await buildOutgoingJobs(tx, { click, conversion: conv, status: input.status });
    return { outcome: created ? 'created' : 'updated', conversionId: Number(conv.id), jobs };
  });
}
