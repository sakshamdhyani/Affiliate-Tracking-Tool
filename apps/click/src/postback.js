// Incoming postback — GET|POST /:key/postback  (release plan v0.1 + v0.2)
//
// 1. Check the key.               wrong → "Incorrect postback key"
// 2. Read subid, status, payout (= our revenue), currency, tid from query or body.
// 3. Missing subid/status or unknown status → logged with the reason.
// 4. applyConversion(): find the click, create or move the conversion, history, outgoing jobs
//    — one database transaction (packages/db/src/conversionService.js).
// 5. Queue the outgoing postbacks, answer OK. Every request, good or bad, goes into postback_in_log.
import { applyConversion, ConversionError, outbox, postbackLog, settings } from '@tracker/db';
import { enqueueJobs } from '@tracker/queue';
import { countCapConversion, hashEmail, hashPhone } from '@tracker/core';
import { firstString, normaliseIp, safeEqual } from './util.js';

function readParam(req, name) {
  const fromQuery = firstString(req.query?.[name]);
  if (fromQuery !== '') return fromQuery;
  return firstString(req.body?.[name]);
}

function parseInput(req) {
  const subid = readParam(req, 'subid');
  const status = readParam(req, 'status').toLowerCase();
  const revenueRaw = readParam(req, 'payout');
  const currencyRaw = readParam(req, 'currency');
  const tid = readParam(req, 'tid').slice(0, 255);

  if (!subid) throw new ConversionError(400, 'subid missing');
  if (!status) throw new ConversionError(400, 'status missing');

  let revenue = null;
  if (revenueRaw !== '') {
    revenue = Number(revenueRaw.replace(',', '.'));
    if (!Number.isFinite(revenue) || revenue < 0) throw new ConversionError(400, 'payout is not a valid number');
  }
  const currency = currencyRaw ? currencyRaw.toUpperCase().slice(0, 10) : null;
  // For the Conversions API only (release plan v1.0).
  const ph = hashPhone(readParam(req, 'ph'));
  const em = hashEmail(readParam(req, 'em'));
  return { subid: subid.slice(0, 64), status, revenue, currency, tid, ph, em };
}

const hidePersonal = (data) =>
  Object.fromEntries(Object.entries(data).map(([k, v]) => [k, /^(ph|em)$/i.test(k) && v ? '(hidden)' : v]));

export function createPostbackHandler(pool, { queue = null, kv = null, findClick = null } = {}) {
  return async function postbackHandler(req, res) {
    const logEntry = {
      method: req.method,
      query: hidePersonal(req.query ?? {}),
      body: hidePersonal(req.body && typeof req.body === 'object' ? req.body : {}),
      ip: normaliseIp(req.ip),
    };

    let httpStatus = 200;
    let text = 'OK';
    try {
      const key = await settings.get(pool, 'postback_key');
      if (!key || !safeEqual(req.params.key, key)) {
        throw new ConversionError(403, 'incorrect postback key');
      }
      const result = await applyConversion(pool, parseInput(req), { findClick });
      if (result.capOffer && kv) await countCapConversion(kv, result.capOffer);
      logEntry.outcome = result.outcome;
      // The conversion is saved: from here a failure must not turn the answer into an error.
      await outbox.remove(pool, await enqueueJobs(queue, result.jobs)).catch((err) => console.error(`[postback] ${req.id} outbox`, err));
    } catch (err) {
      logEntry.outcome = 'error';
      if (err instanceof ConversionError) {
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
