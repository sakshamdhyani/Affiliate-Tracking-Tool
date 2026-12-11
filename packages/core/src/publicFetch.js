// Media buyers and affiliates choose URLs that the server then calls (postbacks, page checks),
// and see the answer. publicFetch only reaches public addresses, so those URLs cannot be used
// to read this server or its private network.
import dns from 'node:dns';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';

const blocked = new net.BlockList();
for (const [address, prefix] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12],
  ['192.0.0.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['224.0.0.0', 3],
]) blocked.addSubnet(address, prefix, 'ipv4');
for (const [address, prefix] of [['::', 127], ['fc00::', 7], ['fe80::', 10], ['ff00::', 8], ['64:ff9b::', 96]]) {
  blocked.addSubnet(address, prefix, 'ipv6');
}

/** An IPv4 address written inside IPv6 (::ffff:10.0.0.1) is checked as IPv4. */
export function isPrivateAddress(ip) {
  const family = net.isIP(ip);
  return family === 0 || blocked.check(ip, family === 4 ? 'ipv4' : 'ipv6');
}

const refused = () => Object.assign(new Error('this address is not public'), { code: 'PRIVATE_ADDRESS' });

// Checked at connection time, so a name cannot answer differently to the check and to the request.
function publicLookup(hostname, options, callback) {
  dns.lookup(hostname, { ...options, all: true }, (err, addresses) => {
    if (err) return callback(err);
    if (!addresses.length || addresses.some((a) => isPrivateAddress(a.address))) return callback(refused());
    return options.all ? callback(null, addresses) : callback(null, addresses[0].address, addresses[0].family);
  });
}

const MAX_BYTES = 1_000_000;

/** The part of fetch() that sendOnce() and page checks use. Redirects are not followed. */
export function publicFetch(url, { method = 'GET', headers = {}, body, signal } = {}) {
  return new Promise((resolve, reject) => {
    const target = new URL(url);
    if (!['http:', 'https:'].includes(target.protocol)) return reject(refused());
    const host = target.hostname.replace(/^\[|\]$/g, '');
    if (net.isIP(host) && isPrivateAddress(host)) return reject(refused()); // no lookup happens for an IP
    const transport = target.protocol === 'https:' ? https : http;
    const req = transport.request(target, { method, headers, lookup: publicLookup, signal }, (res) => {
      const chunks = [];
      let size = 0;
      const done = () =>
        resolve({
          status: res.statusCode,
          headers: { get: (name) => res.headers[name.toLowerCase()] ?? null },
          text: async () => Buffer.concat(chunks).toString('utf8'),
        });
      res.on('data', (chunk) => {
        chunks.push(chunk);
        size += chunk.length;
        if (size >= MAX_BYTES) {
          done();
          req.destroy();
        }
      });
      res.on('end', done);
      res.on('error', reject);
    });
    req.on('error', (err) => reject(signal?.reason?.name === 'TimeoutError' ? signal.reason : err));
    req.end(body);
  });
}

/** In production only public addresses, unless ALLOW_PRIVATE_URLS says otherwise. */
export function outboundFetch(cfg) {
  return cfg.NODE_ENV === 'production' && !cfg.ALLOW_PRIVATE_URLS ? publicFetch : fetch;
}
