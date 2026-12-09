/** Builds "scheme://host[:port]" for a tracking domain. */
export function origin(cfg, host) {
  const port = cfg.PUBLIC_PORT ? `:${cfg.PUBLIC_PORT}` : '';
  return `${cfg.PUBLIC_SCHEME}://${host}${port}`;
}

export function trackingUrl(cfg, host, alias) {
  return `${origin(cfg, host)}/${encodeURIComponent(alias)}`;
}

/** The URL to give the CRM; {…} are the CRM's own macros. */
export function postbackUrl(cfg, host, key) {
  return `${origin(cfg, host)}/${key}/postback?subid={subid}&status={status}&payout={payout}&currency={currency}&tid={tid}`;
}
