// Outgoing postbacks: how one attempt is sent and when failures are retried (release plan v0.2).

/** First attempt is immediate; then 5 retries after 1 min, 5 min, 30 min, 2 h, 6 h (≈ 9 hours). */
export const RETRY_DELAYS_MS = Object.freeze([60_000, 300_000, 1_800_000, 7_200_000, 21_600_000]);
export const MAX_ATTEMPTS = RETRY_DELAYS_MS.length + 1;
export const SEND_TIMEOUT_MS = 10_000;

/** Delay before the retry that follows failed attempt number `attempt` (1-based). */
export function retryDelay(attempt) {
  return RETRY_DELAYS_MS[Math.min(attempt, RETRY_DELAYS_MS.length) - 1];
}

/**
 * One HTTP attempt. Any 2xx is success. Never throws.
 * For POST the query string of the URL stays and the same pairs are sent as a form body.
 * @returns {Promise<{ok:boolean, httpStatus:number|null, response:string|null, error:string|null}>}
 */
export async function sendOnce({ url, method = 'GET', timeoutMs = SEND_TIMEOUT_MS, fetchImpl = fetch }) {
  try {
    const init = { method, redirect: 'manual', signal: AbortSignal.timeout(timeoutMs) };
    if (method === 'POST') {
      const q = new URL(url).searchParams.toString();
      init.body = q;
      init.headers = { 'Content-Type': 'application/x-www-form-urlencoded' };
    }
    const res = await fetchImpl(url, init);
    const text = (await res.text().catch(() => '')).slice(0, 500);
    const ok = res.status >= 200 && res.status < 300;
    return { ok, httpStatus: res.status, response: text, error: ok ? null : `HTTP ${res.status}` };
  } catch (err) {
    const reason = err?.name === 'TimeoutError' ? 'timeout after 10 s' : (err?.cause?.code ?? err?.message ?? 'request failed');
    return { ok: false, httpStatus: null, response: null, error: String(reason) };
  }
}
