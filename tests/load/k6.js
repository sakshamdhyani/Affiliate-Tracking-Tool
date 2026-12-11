// T-0401 load test (release plan v0.4): ramp to 100 clicks/s for 10 minutes plus 5 postbacks/s.
// Install k6 (https://k6.io), then against a test campaign with a local page:
//   k6 run -e BASE=https://track.example.com -e ALIAS=loadtest -e KEY=<postback key> tests/load/k6.js
// Locally: add -e BASE=http://127.0.0.1:3001 -e HOST=track.localhost
// Pass: p95 under 50 ms, no errors, and the click queue on the dashboard empty within 5 s of the end.
import http from 'k6/http';
import { check } from 'k6';

const BASE = __ENV.BASE || 'http://127.0.0.1:3001';
const ALIAS = __ENV.ALIAS || 'loadtest';
const headers = __ENV.HOST ? { Host: __ENV.HOST } : {};
const DURATION = __ENV.DURATION || '10m';

export const options = {
  scenarios: {
    clicks: {
      executor: 'ramping-arrival-rate', startRate: 10, timeUnit: '1s', preAllocatedVUs: 100, maxVUs: 500,
      stages: [{ target: 100, duration: '1m' }, { target: 100, duration: DURATION }],
      exec: 'click',
    },
    postbacks: {
      executor: 'constant-arrival-rate', rate: 5, timeUnit: '1s', duration: DURATION, startTime: '1m',
      preAllocatedVUs: 10, maxVUs: 50, exec: 'postback',
    },
  },
  thresholds: {
    'http_req_waiting{kind:click}': ['p(95)<50'],
    http_req_failed: ['rate==0'],
    checks: ['rate==1'],
  },
};

const userAgent = 'Mozilla/5.0 (Linux; Android 13; SM-S918B) AppleWebKit/537.36 Chrome/120.0 Mobile Safari/537.36';
const params = (kind) => ({ headers: { ...headers, 'User-Agent': userAgent }, redirects: 0, tags: { kind } });

export function click() {
  const res = http.get(`${BASE}/${ALIAS}?click_id=k6-${__VU}-${__ITER}`, params('click'));
  check(res, { 'click answered': (r) => r.status === 200 || r.status === 302 });
}

// Each postback is for a click made just before it, so it also tests the queued-click path.
export function postback() {
  const res = http.get(`${BASE}/${ALIAS}`, params('seed'));
  const found = `${res.headers.Location || ''} ${res.body || ''}`.match(/(?:subid|s)=([a-z0-9]{12})/);
  if (!check(found, { 'page shows the subid (use {subid} as s= or subid=)': Boolean })) return;
  const pb = http.get(`${BASE}/${__ENV.KEY}/postback?subid=${found[1]}&status=lead&payout=1`, params('postback'));
  check(pb, { 'postback OK': (r) => r.status === 200 });
}
