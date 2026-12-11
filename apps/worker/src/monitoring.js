// Page monitoring and health alerts (release plan v0.5).
import fs from 'node:fs/promises';
import { checkPage } from '@tracker/core';
import { monitors } from '@tracker/db';
import { QUEUE_ALERT_LENGTH } from '@tracker/queue';

const nameOf = (m) => (m.flow_id ? `flow "${m.flow_name}" of campaign "${m.campaign_name}"` : `offer "${m.offer_name}"`);

async function callWebhook(m, state, fetchImpl, log) {
  if (!m.webhook_url) return;
  try {
    await fetchImpl(m.webhook_url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ monitor_id: m.id, url: m.url, state, at: new Date().toISOString() }),
      redirect: 'manual',
      signal: AbortSignal.timeout(10_000),
    });
  } catch (err) {
    log.warn(`[monitor ${m.id}] webhook failed: ${err.cause?.code ?? err.message}`);
  }
}

/**
 * Checks every monitor that is due. Two failures in a row trigger its action; the first success
 * afterwards sends a recovery alert. Nothing is turned back on automatically.
 *
 * @param {object} p
 * @param {Function} p.alert       createAlerter()
 * @param {Function} [p.publish]   tells the click servers that a flow or offer changed
 */
export async function runMonitors({ pool, alert, publish = () => {}, fetchImpl = fetch, now = new Date(), log = console }) {
  const checked = [];
  for (const m of await monitors.due(pool, now)) {
    const result = await checkPage({ url: m.url, type: m.check_type, value: m.check_value, fetchImpl });
    const failCount = result.ok ? 0 : m.fail_count + 1;
    const status = result.ok ? 'up' : failCount >= 2 ? 'down' : m.last_status;
    await monitors.record(pool, m.id, { ...result, failCount, status }, now);
    checked.push({ id: m.id, ok: result.ok, status });

    if (status === 'down' && m.last_status !== 'down') {
      let done = '';
      if (m.action === 'flow_off') {
        await monitors.turnFlowOff(pool, m.flow_id);
        await publish({ entity: 'flow', id: null });
        done = ' The flow is now off.';
      } else if (m.action === 'switch_offer') {
        await monitors.switchOfferOff(pool, m.offer_id);
        await publish({ entity: 'offer', id: m.offer_id });
        done = ' Traffic now goes to its alternative offer.';
      }
      await alert('page', `${m.id}:down`, `Page down: ${nameOf(m)} — ${m.url} (${result.error}).${done}`);
      await callWebhook(m, 'down', fetchImpl, log);
    } else if (result.ok && m.last_status === 'down') {
      const note = m.action === 'alert' ? '' : ' It stays switched off until you turn it on.';
      await alert('page', `${m.id}:up`, `Page recovered: ${nameOf(m)} — ${m.url}.${note}`);
      await callWebhook(m, 'up', fetchImpl, log);
    }
  }
  return checked;
}

/** Incoming postback errors, Facebook event errors, click queue backlog and disk space. */
export async function runHealthAlerts({ pool, alert, clickQueue = null, diskPath = null, statfs = fs.statfs }) {
  const { rows } = await pool.query(
    `SELECT count(*)::int AS n FROM postback_in_log WHERE outcome = 'error' AND received_at > now() - interval '10 minutes'`,
  );
  if (rows[0].n > 20) await alert('incoming_errors', 'in', `${rows[0].n} incoming postback errors in the last 10 minutes.`);

  // More than 10% of the Facebook events of the last hour failed (from 5 events on).
  const capi = (await pool.query(
    `SELECT count(*)::int AS n, count(*) FILTER (WHERE NOT ok)::int AS failed
       FROM capi_log WHERE skipped IS NULL AND sent_at > now() - interval '1 hour'`,
  )).rows[0];
  if (capi.n >= 5 && capi.failed / capi.n > 0.1) {
    await alert('capi_errors', 'capi', `${capi.failed} of ${capi.n} Facebook events failed in the last hour.`);
  }

  if (clickQueue) {
    const waiting = await clickQueue.clicks.length();
    if (waiting > QUEUE_ALERT_LENGTH) await alert('click_backlog', 'clicks', `${waiting} clicks are waiting to be written.`);
  }
  if (diskPath) {
    const s = await statfs(diskPath).catch(() => null);
    const used = s ? Math.round((1 - s.bavail / s.blocks) * 100) : 0;
    if (used > 80) await alert('disk', 'disk', `The server disk is ${used}% full.`);
  }
}

export async function alertDomainErrors({ pool, alert }) {
  const { rows } = await pool.query(
    `SELECT id, host, dns_status, ssl_status FROM domains WHERE NOT is_admin AND (dns_status = 'error' OR ssl_status = 'error')`,
  );
  for (const d of rows) {
    await alert('domain', d.id, `Domain ${d.host}: ${d.dns_status === 'error' ? 'DNS error' : 'SSL certificate error'}.`);
  }
}
