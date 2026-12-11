// Processes one outgoing-postback job: one HTTP attempt, always logged.
import { sendOnce, MAX_ATTEMPTS } from '@tracker/core';
import { postbackOut } from '@tracker/db';

/**
 * @param {object} p
 * @param {import('pg').Pool} p.pool
 * @param {{conversionId:number|null, status:string|null, targetType:string, targetId:number|null, url:string, method:string}} p.data
 * @param {number} p.attemptsMade   attempts finished before this one
 * @param {number} [p.maxAttempts]
 * @param {Function} [p.send]       replaceable in tests
 * @param {Function} [p.alert]      told when the last attempt fails
 * @throws when the attempt failed, so BullMQ schedules the retry
 */
export async function processOutJob({ pool, data, attemptsMade, maxAttempts = MAX_ATTEMPTS, send = sendOnce, alert = null }) {
  const attempt = attemptsMade + 1;
  const result = await send({ url: data.url, method: data.method });
  await postbackOut.insertAttempt(pool, {
    conversionId: data.conversionId ?? null,
    status: data.status ?? null,
    targetType: data.targetType,
    targetId: data.targetId ?? null,
    url: data.url,
    method: data.method,
    attempt,
    httpStatus: result.httpStatus,
    response: result.response,
    error: result.error,
    ok: result.ok,
    willRetry: !result.ok && attempt < maxAttempts,
  });
  if (!result.ok && attempt >= maxAttempts && alert) {
    // Only the host: the rest of a postback URL often holds tokens.
    const host = URL.canParse(data.url) ? new URL(data.url).host : 'an invalid URL';
    const text = `Postback failed after ${attempt} attempts: ${data.targetType} ${data.targetId ?? ''} to ${host} (${result.error}).`;
    await alert('postback_failed', `${data.targetType}:${data.targetId}`, text).catch((err) => console.error('[alert]', err.message));
  }
  if (!result.ok) throw new Error(result.error ?? 'postback failed');
  return result;
}
