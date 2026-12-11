// One page check of a monitor (release plan v0.5): status 200, text present, or text absent.
const MAX_REDIRECTS = 5;

/** @returns {Promise<{ok:boolean, httpStatus:number|null, ms:number, error:string|null}>} never throws */
export async function checkPage({ url, type = 'status_200', value = null, fetchImpl = fetch, timeoutMs = 10_000 }) {
  const started = Date.now();
  const result = (ok, httpStatus, error = null) => ({ ok, httpStatus, ms: Date.now() - started, error });
  try {
    const signal = AbortSignal.timeout(timeoutMs);
    let target = url;
    let res;
    for (let hop = 0; ; hop++) {
      res = await fetchImpl(target, { method: 'GET', redirect: 'manual', signal, headers: { 'User-Agent': 'TrackerPageMonitor/1.0' } });
      const location = res.status >= 300 && res.status < 400 ? res.headers.get('location') : null;
      if (!location) break;
      if (hop >= MAX_REDIRECTS) return result(false, res.status, 'too many redirects');
      target = new URL(location, target).toString();
    }
    if (res.status !== 200) return result(false, res.status, `HTTP ${res.status}`);
    if (type === 'status_200') return result(true, res.status);
    const found = (await res.text()).includes(value);
    if (type === 'contains') return result(found, res.status, found ? null : 'the text is not on the page');
    return result(!found, res.status, found ? 'the page contains the text it should not' : null);
  } catch (err) {
    const reason = err?.name === 'TimeoutError' ? 'timeout' : (err?.cause?.code ?? err?.code ?? err?.message ?? 'request failed');
    return result(false, null, String(reason));
  }
}
