import { parseDevice, parseLanguage } from './device.js';

export { parseDevice, parseLanguage } from './device.js';
export { openGeo, noGeo } from './geo.js';
export { createBotChecker, inRange, parseIp, parseRange } from './bots.js';

/**
 * Everything we learn about a visitor from the request itself.
 * @param {{ip:string|null, userAgent:string|null, acceptLanguage?:string|null}} req
 * @param {{geo:{lookup:Function}, bots:{check:Function}}} deps
 */
export function enrichRequest(req, { geo, bots }) {
  return {
    ...geo.lookup(req.ip),
    ...parseDevice(req.userAgent),
    language: parseLanguage(req.acceptLanguage),
    ...bots.check(req.ip, req.userAgent),
  };
}
