// Incoming postback — GET|POST /:key/postback  (release plan v0.1)
//
// 1. Check the key.               wrong → "Incorrect postback key"
// 2. Read subid, status, payout, currency, tid from query or body.
// 3. Missing subid/status or unknown status → logged with the reason.
// 4. Find the click by subid.     none → "Click not found"
// 5. Insert or update the conversion for (subid, tid) in one transaction:
//    a lead can become a sale; a sale never goes back to a lead.
// 6. Answer OK. Every request, good or bad, goes into postback_in_log.
import { isKnownStatus, checkTransition } from '@tracker/core';
import { clicks, conversions, settings, postbackLog, withTransaction } from '@tracker/db';
import { firstString, normaliseIp, safeEqual } from './util.js';

class PostbackError extends Error {
  constructor(httpStatus, reason) {
    super(reason);
    this.httpStatus = httpStatus;
  }
}

function readParam(req, name) {
  const fromQuery = firstString(req.query?.[name]);
  if (fromQuery !== '') return fromQuery;
  return firstString(req.body?.[name]);
}

function parseInput(req) {
  const subid = readParam(req, 'subid');
  const status = readParam(req, 'status').toLowerCase();
  const payoutRaw = readParam(req, 'payout');
  const currencyRaw = readParam(req, 'currency');
  const tid = readParam(req, 'tid').slice(0, 255);

  if (!subid) throw new PostbackError(400, 'subid missing');
  if (!status) throw new PostbackError(400, 'status missing');
  if (!isKnownStatus(status)) throw new PostbackError(400, `unknown status "${status}"`);

  let payout = null;
  if (payoutRaw !== '') {
    payout = Number(payoutRaw.replace(',', '.'));
    if (!Number.isFinite(payout) || payout < 0) throw new PostbackError(400, 'payout is not a valid number');
  }
  const currency = currencyRaw ? currencyRaw.toUpperCase().slice(0, 10) : null;
  return { subid: subid.slice(0, 64), status, payout, currency, tid };
}

/**
 * @returns {Promise<'created'|'updated'|'duplicate'>}
 */
async function applyConversion(pool, input, click) {
  return withTransaction(pool, async (tx) => {
    let conv = await conversions.getForUpdate(tx, input.subid, input.tid);
    if (!conv) {
      const inserted = await conversions.insertIfAbsent(tx, {
        ...input,
        campaignId: click.campaign_id,
        offerId: click.offer_id,
      });
      if (inserted) return 'created';
      // Another request created it between our SELECT and INSERT: lock and continue.
      conv = await conversions.getForUpdate(tx, input.subid, input.tid);
    }

    const change = checkTransition(conv.status, input.status);
    if (change === 'refused') {
      throw new PostbackError(409, `status change not allowed (${conv.status} → ${input.status})`);
    }
    if (change === 'same') {
      const payoutChanged = input.payout !== null && Number(conv.payout) !== input.payout;
      const currencyChanged = input.currency !== null && conv.currency !== input.currency;
      if (!payoutChanged && !currencyChanged) return 'duplicate';
    }
    await conversions.update(tx, conv.id, input);
    return 'updated';
  });
}

export function createPostbackHandler(pool) {
  return async function postbackHandler(req, res) {
    const logEntry = {
      method: req.method,
      query: req.query ?? {},
      body: req.body && typeof req.body === 'object' ? req.body : {},
      ip: normaliseIp(req.ip),
    };

    let httpStatus = 200;
    let text = 'OK';
    try {
      const key = await settings.get(pool, 'postback_key');
      if (!key || !safeEqual(req.params.key, key)) {
        throw new PostbackError(403, 'incorrect postback key');
      }
      const input = parseInput(req);
      const click = await clicks.findBySubid(pool, input.subid);
      if (!click) throw new PostbackError(404, 'click not found');
      logEntry.outcome = await applyConversion(pool, input, click);
    } catch (err) {
      logEntry.outcome = 'error';
      if (err instanceof PostbackError) {
        httpStatus = err.httpStatus;
        logEntry.error = err.message;
        text = err.message === 'incorrect postback key' ? 'Incorrect postback key' : capitalise(err.message);
      } else {
        httpStatus = 500;
        logEntry.error = `server error (request ${req.id})`;
        text = 'Server error';
        console.error(`[postback] ${req.id}`, err);
      }
    }

    try {
      await postbackLog.insert(pool, logEntry);
    } catch (err) {
      console.error(`[postback] ${req.id} could not write postback log`, err);
    }
    res.status(httpStatus).type('text/plain').set('Cache-Control', 'no-store').send(text);
  };
}

function capitalise(s) {
  return s.charAt(0).toUpperCase() + s.slice(1);
}
