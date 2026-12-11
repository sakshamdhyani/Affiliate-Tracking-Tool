// "Worker down" alert (release plan v0.5). The API watches the heartbeat, because a stopped
// worker cannot report itself.
export const HEARTBEAT_LIMIT_MS = 2 * 60_000;

export function createWorkerWatch({ kv, alert, startedAt = Date.now() }) {
  return async function check(now = Date.now()) {
    const heartbeat = await kv.get('worker:heartbeat');
    // With no heartbeat at all, give a worker that is just starting two minutes.
    const silent = heartbeat ? now - Date.parse(heartbeat) : now - startedAt;
    if (silent <= HEARTBEAT_LIMIT_MS) return null;
    return alert('worker_down', 'worker', 'The worker is down: no heartbeat for 2 minutes. Clicks wait in the queue and postbacks are not sent.');
  };
}
