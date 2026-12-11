// Dropdown values for the filter builder (release plan v0.3).
import express from 'express';

const COUNTRIES = (() => {
  const names = new Intl.DisplayNames('en', { type: 'region' });
  const out = [];
  for (let a = 65; a <= 90; a++) {
    for (let b = 65; b <= 90; b++) {
      const code = String.fromCharCode(a, b);
      try {
        const name = names.of(code);
        if (name && name !== code) out.push({ code, name });
      } catch {
        /* not a region code */
      }
    }
  }
  return out.sort((x, y) => x.name.localeCompare(y.name));
})();

// Names as ua-parser-js reports them.
const OS = ['Android', 'iOS', 'Windows', 'Mac OS', 'Linux', 'Ubuntu', 'Chromium OS', 'HarmonyOS', 'KaiOS'];
const BROWSERS = ['Chrome', 'Mobile Chrome', 'Firefox', 'Safari', 'Mobile Safari', 'Edge', 'Opera', 'Samsung Browser', 'UCBrowser', 'MIUI Browser', 'Facebook', 'Instagram', 'Brave'];
const DEVICE_TYPES = ['mobile', 'tablet', 'desktop', 'smarttv', 'wearable', 'console', 'embedded'];

export function metaRouter() {
  const router = express.Router();
  router.get('/countries', (req, res) => res.json({ items: COUNTRIES }));
  router.get('/os', (req, res) => res.json({ items: OS }));
  router.get('/browsers', (req, res) => res.json({ items: BROWSERS }));
  router.get('/device-types', (req, res) => res.json({ items: DEVICE_TYPES }));
  return router;
}
