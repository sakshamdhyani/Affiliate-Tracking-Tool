// Sending a visitor to an offer (release plan v1.7): the network's parameters and the redirect type.

/** Appends `params` (like "subid={subid}&x=1") to the URL, before a #fragment. Nothing changes when they are empty. */
export function withParams(url, params) {
  const extra = (params ?? '').trim().replace(/^[?&]+/, '');
  if (!extra) return url;
  const hash = url.indexOf('#');
  const base = hash === -1 ? url : url.slice(0, hash);
  const fragment = hash === -1 ? '' : url.slice(hash);
  const joiner = !base.includes('?') ? '?' : /[?&]$/.test(base) ? '' : '&';
  return `${base}${joiner}${extra}${fragment}`;
}

const html = (s) => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const js = (s) => JSON.stringify(s).replace(/</g, '\\u003c').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');

/** { status, location? , body? } for the type: '302' | '301' | 'meta' | 'js'. Only http(s) addresses are ever sent. */
export function redirectResponse(type, url) {
  if (!/^https?:\/\//i.test(url)) return { status: 404, body: 'Not found' };
  if (type === '301') return { status: 301, location: url };
  if (type === 'meta') {
    return { status: 200, body: `<!doctype html><meta charset="utf-8"><meta name="referrer" content="no-referrer"><meta http-equiv="refresh" content="0;url=${html(url)}"><title>…</title>` };
  }
  if (type === 'js') {
    return { status: 200, body: `<!doctype html><meta charset="utf-8"><meta name="referrer" content="no-referrer"><script>location.replace(${js(url)})</script><noscript><meta http-equiv="refresh" content="0;url=${html(url)}"></noscript>` };
  }
  return { status: 302, location: url };
}
