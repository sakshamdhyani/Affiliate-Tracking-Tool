import { fillPlaceholders } from './placeholders.js';

const HEAD_OPEN = /<head(\s[^>]*)?>/i;

/**
 * Inserts <base href="..."> right after the opening <head> tag so relative
 * CSS / JS / image paths load from the page's own folder. If the document has
 * no <head>, the tag is put at the very start.
 */
export function injectBaseHref(html, href) {
  const tag = `<base href="${href}">`;
  const match = HEAD_OPEN.exec(html);
  if (!match) return tag + html;
  const at = match.index + match[0].length;
  return html.slice(0, at) + tag + html.slice(at);
}

/**
 * Turns a stored index.html into the response body for one click:
 * placeholders filled, then the <base> tag inserted.
 * @param {string} html          raw index.html
 * @param {object} ctx           placeholder context
 * @param {string} baseHref      e.g. "/p/12/"
 */
export function renderLocalPage(html, ctx, baseHref) {
  return injectBaseHref(fillPlaceholders(html, ctx), baseHref);
}
