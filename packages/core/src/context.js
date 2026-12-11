import { TRACKING_FIELDS } from './mapping.js';

/**
 * Flat placeholder fields for a click row (+ names looked up by the caller).
 * Used for redirect URLs, local pages and outgoing postbacks, so all three share one list.
 */
export function clickFields(click, { campaignName = '', offerName = '', sourceName = '' } = {}) {
  const out = {
    subid: click.subid,
    campaign_id: click.campaign_id ?? click.campaignId,
    campaign_name: campaignName,
    offer_id: click.offer_id ?? click.offerId,
    offer_name: offerName,
    source_name: sourceName,
    ip: click.ip_text ?? click.ip ?? '',
  };
  const src = click.fields ?? click;
  for (const f of TRACKING_FIELDS) out[f] = src[f] ?? '';
  return out;
}
