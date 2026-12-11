// Fetches a client metadata document: the JSON an OAuth client keeps at the HTTPS address it
// uses as its client id. The address comes from whoever starts a sign-in, so this is the one
// place where Hale makes a request to an address a stranger chose. It is kept narrow:
// HTTPS on the standard port, a public address only, no redirects, a few seconds, a few
// kilobytes.
import { lookup as dnsLookup } from 'node:dns';
import https from 'node:https';
import { isIP } from 'node:net';
import { readClientMetadata } from './oauth.js';

const TIMEOUT_MS = 5000;
const MAX_BYTES = 16 * 1024;
const CACHE_DEFAULT = 300;
const CACHE_MIN = 60;
const CACHE_MAX = 86400;
const CACHE_ENTRIES = 200;

// The blocks of the IANA IPv4 Special-Purpose Address Registry, and multicast (224.0.0.0/4,
// which has a registry of its own). A few of them can be reached from anywhere (the AS112
// and relay anycast blocks); no client keeps its metadata document there, so they are not
// counted as public either.
function publicIPv4(address) {
  const [a, b, c] = address.split('.').map(Number);
  if (a === 0 || a === 10 || a === 127 || a >= 224) return false; // this network, private, loopback, multicast, reserved, broadcast
  if (a === 100 && b >= 64 && b <= 127) return false; // 100.64.0.0/10 shared address space
  if (a === 169 && b === 254) return false; // link local
  if (a === 172 && b >= 16 && b <= 31) return false; // private
  if (a === 192 && b === 168) return false; // private
  if (a === 192 && b === 0 && (c === 0 || c === 2)) return false; // 192.0.0.0/24 protocol assignments, 192.0.2.0/24 documentation
  if (a === 192 && b === 31 && c === 196) return false; // AS112
  if (a === 192 && b === 52 && c === 193) return false; // AMT
  if (a === 192 && b === 88 && c === 99) return false; // 6to4 relay anycast, deprecated
  if (a === 192 && b === 175 && c === 48) return false; // AS112 direct delegation
  if (a === 198 && (b === 18 || b === 19)) return false; // benchmarking
  if (a === 198 && b === 51 && c === 100) return false; // documentation
  if (a === 203 && b === 0 && c === 113) return false; // documentation
  return true;
}

// The eight groups of an IPv6 address as numbers.
function groups(address) {
  let text = address.split('%')[0];
  const v4 = /(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(text);
  if (v4) text = text.slice(0, v4.index) + `${((+v4[1] << 8) | +v4[2]).toString(16)}:${((+v4[3] << 8) | +v4[4]).toString(16)}`;
  const [head, tail = null] = text.split('::');
  const left = head ? head.split(':') : [];
  const right = tail ? tail.split(':') : [];
  const fill = tail === null ? [] : Array(Math.max(0, 8 - left.length - right.length)).fill('0');
  return [...left, ...fill, ...right].map((g) => parseInt(g, 16));
}

// True for an address on the open internet. Loopback, private ranges, link-local, carrier
// ranges, documentation ranges, multicast and the ways to wrap an IPv4 address in IPv6 are not.
export function isPublicAddress(address) {
  const kind = isIP(address);
  if (kind === 4) return publicIPv4(address);
  if (kind !== 6) return false;
  const g = groups(address);
  if (g.length !== 8 || g.some((n) => !Number.isInteger(n))) return false;
  const v4 = `${g[6] >> 8}.${g[6] & 255}.${g[7] >> 8}.${g[7] & 255}`;
  if (g.slice(0, 5).every((n) => n === 0) && (g[5] === 0xffff || g[5] === 0)) return g[5] === 0xffff && publicIPv4(v4);
  if (g[0] === 0x64 && g[1] === 0xff9b) return false;
  if ((g[0] & 0xfe00) === 0xfc00 || (g[0] & 0xffc0) === 0xfe80 || (g[0] & 0xff00) === 0xff00) return false;
  // Inside 2000::/3, the blocks of the IANA IPv6 Special-Purpose Address Registry: 6to4,
  // 2001::/23 (Teredo, benchmarking, ORCHID and the other protocol assignments),
  // documentation (2001:db8::/32 and 3fff::/20) and AS112 (2620:4f:8000::/48).
  if (g[0] === 0x2002 || (g[0] === 0x2001 && (g[1] < 0x200 || g[1] === 0xdb8))) return false;
  if (g[0] === 0x3fff && g[1] < 0x1000) return false;
  if (g[0] === 0x2620 && g[1] === 0x4f && g[2] === 0x8000) return false;
  // Only global unicast, 2000::/3. Everything else in the registry lies outside it.
  return (g[0] & 0xe000) === 0x2000;
}

// A client id that is a document address: https, a path, nothing odd. Returns the URL or null.
export function clientIdUrl(id) {
  if (typeof id !== 'string' || id.length > 1000 || !id.startsWith('https://')) return null;
  let url;
  try {
    url = new URL(id);
  } catch {
    return null;
  }
  // The address must already be written the way a URL parser writes it, so that the id in
  // the document can be compared with it letter by letter.
  if (url.href !== id || url.hash || id.includes('#') || url.username || url.password) return null;
  if (url.pathname === '/' || /\/\.{1,2}(\/|$)/.test(url.pathname)) return null;
  if (url.port !== '') return null;
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (host === 'localhost' || host.endsWith('.localhost') || (isIP(host) && !isPublicAddress(host))) return null;
  return url;
}

// Gets the document. lookup, request and allow can be replaced in a test.
//   { document, maxAge } or throws an Error with a short reason
export function fetchDocument(url, { lookup = dnsLookup, request = https.request, allow = isPublicAddress, timeoutMs = TIMEOUT_MS, maxBytes = MAX_BYTES, port = 443 } = {}) {
  return new Promise((resolve, reject) => {
    const host = url.hostname.replace(/^\[|\]$/g, '');
    let done = false;
    let req = null;
    const finish = (err, value) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      req?.destroy();
      if (err) reject(err);
      else resolve(value);
    };
    // One clock for everything: looking up the name, connecting and reading.
    const timer = setTimeout(() => finish(new Error('The client metadata document took too long.')), timeoutMs);

    const go = (address, family) => {
      req = request({
        host,
        servername: isIP(host) ? undefined : host,
        port,
        path: url.pathname + url.search,
        method: 'GET',
        headers: { Accept: 'application/json', 'User-Agent': 'Hale' },
        agent: false,
        // The connection goes to the address that was checked, not to whatever the name
        // answers a moment later.
        lookup: (_name, options, cb) => (options?.all ? cb(null, [{ address, family }]) : cb(null, address, family)),
      });
      req.on('error', () => finish(new Error('The client metadata document could not be fetched.')));
      req.on('response', (res) => {
        // A redirect is not followed: it could lead to an address that was not checked.
        if (res.statusCode !== 200) return finish(new Error(`The client metadata document answered with status ${res.statusCode}.`));
        if (!/json/i.test(res.headers['content-type'] || '')) return finish(new Error('The client metadata document is not JSON.'));
        const chunks = [];
        let size = 0;
        res.on('data', (chunk) => {
          size += chunk.length;
          if (size > maxBytes) return finish(new Error('The client metadata document is too large.'));
          chunks.push(chunk);
        });
        res.on('error', () => finish(new Error('The client metadata document could not be read.')));
        res.on('end', () => {
          let document;
          try {
            document = JSON.parse(Buffer.concat(chunks).toString('utf8'));
          } catch {
            return finish(new Error('The client metadata document is not valid JSON.'));
          }
          const cache = String(res.headers['cache-control'] || '');
          const age = /max-age=(\d+)/i.exec(cache)?.[1];
          finish(null, { document, maxAge: /no-store|no-cache/i.test(cache) ? 0 : age != null ? Number(age) : null });
        });
      });
      req.end();
    };

    if (isIP(host)) return allow(host) ? go(host, isIP(host)) : finish(new Error('The client metadata document is not on a public address.'));
    lookup(host, { all: true }, (err, found) => {
      if (done) return;
      if (err || !Array.isArray(found) || found.length === 0) return finish(new Error('The address of the client metadata document was not found.'));
      // Every address the name has must be public, so the choice between them cannot be used.
      if (!found.every((a) => allow(a.address))) return finish(new Error('The client metadata document is not on a public address.'));
      go(found[0].address, found[0].family);
    });
  });
}

// Looks clients up by the address of their document, and remembers each answer for as long
// as the document allows (between a minute and a day).
//   resolve(id) -> { id, name, redirectUris } or throws an Error with a short reason
// An error about the address itself has "local" set. Every other error says something about
// what the other server answered, and is not for a caller nobody knows.
//   beforeFetch  called when the document really has to be fetched; may throw to stop that
export function createDocumentClients({ fetch = fetchDocument } = {}) {
  const cache = new Map();
  return {
    async resolve(id, now = Date.now(), { beforeFetch = () => {} } = {}) {
      const url = clientIdUrl(id);
      if (!url) throw Object.assign(new Error('This client id is not an address a client metadata document can be at: it needs https, a path, and no port, fragment or sign-in part.'), { local: true });
      const hit = cache.get(id);
      if (hit && hit.until > now) return hit.client;
      beforeFetch();
      const { document, maxAge } = await fetch(url);
      if (!document || typeof document !== 'object' || document.client_id !== id) throw new Error('The client metadata document names another client id than its own address.');
      if (typeof document.client_name !== 'string' || !document.client_name.trim()) throw new Error('The client metadata document has no client_name.');
      // A document anyone can read cannot hold a secret, and Hale has no other way to tell
      // clients apart than PKCE.
      if ('client_secret' in document || 'client_secret_expires_at' in document) throw new Error('The client metadata document holds a client secret.');
      if (document.token_endpoint_auth_method !== undefined && document.token_endpoint_auth_method !== 'none') throw new Error('Only clients without a secret are supported (token_endpoint_auth_method "none").');
      const read = readClientMetadata(document);
      if (read.error) throw new Error(read.description);
      const client = { id, name: read.name, redirectUris: read.redirectUris, document: true };
      const ttl = Math.min(Math.max(maxAge ?? CACHE_DEFAULT, CACHE_MIN), CACHE_MAX);
      if (cache.size >= CACHE_ENTRIES) cache.delete(cache.keys().next().value);
      cache.set(id, { client, until: now + ttl * 1000 });
      return client;
    },
  };
}
