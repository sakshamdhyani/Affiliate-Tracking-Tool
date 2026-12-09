import { describe, it, expect } from 'vitest';
import { renderLocalPage, injectBaseHref } from '../src/page.js';
import { buildPlaceholderContext } from '../src/placeholders.js';

describe('injectBaseHref', () => {
  it('inserts right after <head>', () => {
    expect(injectBaseHref('<html><head><title>x</title></head></html>', '/p/1/')).toBe(
      '<html><head><base href="/p/1/"><title>x</title></head></html>',
    );
  });

  it('handles <head> with attributes and upper case', () => {
    expect(injectBaseHref('<HEAD lang="hi"><meta>', '/p/2/')).toBe(
      '<HEAD lang="hi"><base href="/p/2/"><meta>',
    );
  });

  it('does not confuse <header> with <head>', () => {
    const out = injectBaseHref('<body><header>h</header></body>', '/p/3/');
    expect(out).toBe('<base href="/p/3/"><body><header>h</header></body>');
  });

  it('prepends when there is no head', () => {
    expect(injectBaseHref('<p>hi</p>', '/p/4/')).toBe('<base href="/p/4/"><p>hi</p>');
  });
});

describe('renderLocalPage', () => {
  it('fills the subid and adds the base tag', () => {
    const html =
      '<!doctype html><html><head><script>window.KT={subid:"{subid}"}</script></head>' +
      '<body><form><input type="hidden" name="subid" value="{subid}"></form></body></html>';
    const ctx = buildPlaceholderContext({ subid: 'k3j4h5g6f7d8', campaign_id: 1, offer_id: 9 });
    const out = renderLocalPage(html, ctx, '/p/9/');
    expect(out).toContain('<head><base href="/p/9/">');
    expect(out).toContain('value="k3j4h5g6f7d8"');
    expect(out).toContain('window.KT={subid:"k3j4h5g6f7d8"}');
    expect(out).not.toContain('{subid}');
  });
});
