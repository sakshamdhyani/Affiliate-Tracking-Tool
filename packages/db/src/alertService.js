// Telegram alerts (release plan v0.5). Used by the worker (most alerts) and the API
// ("worker down", which a stopped worker cannot report, and the test button).
import { decryptSecret } from '@tracker/core';

export const ALERT_TYPES = Object.freeze([
  'postback_failed', 'incoming_errors', 'click_backlog', 'worker_down', 'disk', 'domain', 'page', 'fb_import', 'fb_token', 'fb_unattributed', 'capi_errors', 'backup',
]);
export const REPEAT_MINUTES = 15;

export async function getAlertSettings(db) {
  const { rows } = await db.query('SELECT telegram_bot_token, chat_ids, enabled FROM alert_settings WHERE id = 1');
  return rows[0] ?? { telegram_bot_token: null, chat_ids: [], enabled: {} };
}

/** `token` undefined keeps the stored one; null removes it. It is already encrypted. */
export async function saveAlertSettings(db, { token, chatIds, enabled }) {
  await db.query(
    `UPDATE alert_settings SET telegram_bot_token = CASE WHEN $1 THEN $2 ELSE telegram_bot_token END,
            chat_ids = $3, enabled = $4, updated_at = now() WHERE id = 1`,
    [token !== undefined, token ?? null, chatIds, JSON.stringify(enabled)],
  );
}

/** One message to one chat. Never throws; the token never appears in the returned error. */
export async function sendTelegram({ token, chatId, text, fetchImpl = fetch }) {
  try {
    const res = await fetchImpl(`https://api.telegram.org/bot${token}/sendMessage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chat_id: chatId, text, disable_web_page_preview: true }),
      signal: AbortSignal.timeout(10_000),
    });
    if (res.status >= 200 && res.status < 300) return { ok: true, error: null };
    const body = (await res.text().catch(() => '')).slice(0, 200);
    return { ok: false, error: `Telegram answered ${res.status}: ${body}` };
  } catch (err) {
    return { ok: false, error: String(err?.cause?.code ?? err?.name ?? 'request failed') };
  }
}

/** True if this key has not been alerted in the last 15 minutes, and marks it as alerted now. */
async function claim(db, key) {
  const { rowCount } = await db.query(
    `INSERT INTO alert_sent (key) VALUES ($1)
     ON CONFLICT (key) DO UPDATE SET at = now() WHERE alert_sent.at < now() - make_interval(mins => $2)`,
    [key, REPEAT_MINUTES],
  );
  return rowCount > 0;
}

/**
 * Creates the function that raises alerts.
 *   alert(type, key, text) → 'sent' | 'off' | 'repeat' | 'not_configured' | 'failed'
 * `key` separates things of one type (one domain, one monitor).
 */
export function createAlerter({ pool, appKey, send = sendTelegram, log = console }) {
  return async function alert(type, key, text) {
    const settings = await getAlertSettings(pool);
    if (settings.enabled?.[type] === false) return 'off';
    if (!settings.telegram_bot_token || !settings.chat_ids.length || !appKey) {
      log.warn(`[alert] not sent, Telegram is not set up: ${text}`);
      return 'not_configured';
    }
    const id = `${type}:${key}`;
    if (!(await claim(pool, id))) return 'repeat';
    let token;
    try {
      token = decryptSecret(settings.telegram_bot_token, appKey);
    } catch {
      log.error('[alert] the bot token cannot be read: APP_KEY has changed, enter the token again');
      return 'failed';
    }
    const results = [];
    for (const chatId of settings.chat_ids) results.push(await send({ token, chatId, text }));
    if (results.some((r) => r.ok)) return 'sent';
    await pool.query('DELETE FROM alert_sent WHERE key = $1', [id]); // try again next time
    log.error(`[alert] ${results[0]?.error}`);
    return 'failed';
  };
}
