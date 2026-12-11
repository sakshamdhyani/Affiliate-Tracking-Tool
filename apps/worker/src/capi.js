// Sends one Facebook Conversions API event (release plan v1.0). Same queue and retries as postbacks;
// every request and answer goes to capi_log.
import { CAPI_MAX_AGE_DAYS, capiEvent, decryptSecret, sendCapiEvents } from '@tracker/core';
import { facebook } from '@tracker/db';

export async function processCapiJob({ pool, data, attemptsMade = 0, appKey, send = sendCapiEvents, now = new Date() }) {
  const base = {
    conversionId: data.conversionId, campaignId: data.targetId, eventName: data.eventName,
    eventId: `${data.subid}:${data.status}`, attempt: attemptsMade + 1,
  };
  const skip = async (reason) => {
    await facebook.logCapi(pool, { ...base, skipped: reason });
    return { skipped: reason };
  };

  const settings = await facebook.capiSettings(pool, data.targetId);
  if (!settings?.capi_pixel_id || !settings.capi_token_encrypted) return skip('the campaign no longer sends events');
  if (now - new Date(data.clickAt) > CAPI_MAX_AGE_DAYS * 86_400_000) return skip(`older than ${CAPI_MAX_AGE_DAYS} days`);

  let token;
  try {
    token = decryptSecret(settings.capi_token_encrypted, appKey);
  } catch {
    return skip('the stored token cannot be read (APP_KEY changed?)');
  }
  const { rows } = await pool.query("SELECT value FROM settings WHERE key = 'fb_api_version'");
  const event = capiEvent(data);
  const testCode = settings.capi_test_code;
  const result = await send({ pixelId: settings.capi_pixel_id, token, version: rows[0]?.value ?? 'v26.0', events: [event], testCode });
  await facebook.logCapi(pool, {
    ...base, ...result, request: { pixel_id: settings.capi_pixel_id, data: [event], ...(testCode && { test_event_code: testCode }) },
  });
  if (!result.ok) throw new Error(result.error ?? 'Facebook event failed'); // the queue tries again
  return result;
}
