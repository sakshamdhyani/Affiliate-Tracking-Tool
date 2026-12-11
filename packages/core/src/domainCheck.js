// DNS and SSL state of a tracking domain (release plan v0.4), shared by the API and the worker.
import dns from 'node:dns/promises';
import https from 'node:https';

/** Does https://host/ answer with a valid certificate? Any HTTP status will do. */
function probeHttps(host) {
  return new Promise((resolve) => {
    const req = https.get({ host, path: '/', timeout: 10_000 }, (res) => {
      res.resume();
      resolve(true);
    });
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', () => resolve(false));
  });
}

/**
 * DNS is 'waiting' until the A record points here; only then is SSL tried. Without `serverIp` any
 * A record counts. The probe is also what makes Caddy request the certificate the first time.
 *
 * @returns {Promise<{dnsStatus:'waiting'|'ok'|'error', sslStatus:'pending'|'active'|'error'}>}
 */
export async function inspectDomain(hostWithPort, { serverIp = null, resolve = dns.resolve4, probe = probeHttps } = {}) {
  const host = hostWithPort.split(':')[0];
  let dnsStatus = 'waiting';
  try {
    const ips = await resolve(host);
    if (ips.length && (!serverIp || ips.includes(serverIp))) dnsStatus = 'ok';
  } catch (err) {
    if (!['ENOTFOUND', 'ENODATA'].includes(err.code)) dnsStatus = 'error';
  }
  if (dnsStatus !== 'ok') return { dnsStatus, sslStatus: 'pending' };
  return { dnsStatus, sslStatus: (await probe(host)) ? 'active' : 'error' };
}
