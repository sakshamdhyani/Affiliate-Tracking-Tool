// Device, OS, browser and language from the request headers (release plan v0.3).
import UAParser from 'ua-parser-js';

/** @returns {{device_type:string, device_vendor:string|null, device_model:string|null, os:string|null, os_version:string|null, browser:string|null, browser_version:string|null}} */
export function parseDevice(userAgent) {
  const r = new UAParser(userAgent || '').getResult();
  return {
    device_type: r.device.type ?? 'desktop', // no device type = desktop
    device_vendor: r.device.vendor ?? null,
    device_model: r.device.model ?? null,
    os: r.os.name ?? null,
    os_version: r.os.version ?? null,
    browser: r.browser.name ?? null,
    browser_version: r.browser.version ?? null,
  };
}

/** First language tag of Accept-Language, primary part only: "hi-IN,hi;q=0.9" → "hi". */
export function parseLanguage(acceptLanguage) {
  const first = String(acceptLanguage ?? '').split(',')[0]?.split(';')[0]?.trim().toLowerCase();
  if (!first || first === '*') return null;
  return first.split('-')[0].slice(0, 8) || null;
}
