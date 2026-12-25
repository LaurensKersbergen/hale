import { createHash, randomBytes } from 'node:crypto';
import { createReadStream, existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable, pipeline } from 'node:stream';
import { finished } from 'node:stream/promises';
import { createGzip } from 'node:zlib';
import { networkInterfaces } from 'node:os';
import { fileURLToPath } from 'node:url';
import { eraseData, exportLines, recordRun, removeRaw, snapshot, syncStatus } from './archive.js';
import { createAssets, packed } from './assets.js';
import { HttpError, TAKES_GZIP, parseBody } from './body.js';
import { healthReport } from './health.js';
import { LEGAL_PAGES, createLegal } from './legal.js';
import { readingTotals } from './counts.js';
import * as logger from './log.js';
import { LIMIT_AREAS, checkLimits } from './auth.js';
import { listActivity, outcomeOf, readerOf, record, summarize } from './activity.js';
import { AREAS, CODE_ROUTES, ROUTE_AREAS, TOOL_WRITES, WRITE_AREAS, areaList, areaOfCode, areaFor, checkAreas, checkWrites, mayRead, mayReadCode, mayWrite, permissionsOf, refusal, scopeParts, scopesOf, writeList, writeRefusal, writeScope } from './permissions.js';
import { undoActivity, writerOf } from './memory.js';
import { DAILY_METRICS } from './metrics.js';
import { buildBriefing, getTargets, setTargets } from './briefing.js';
import { IngestError } from './ingest.js';
import { listJobs, startJob } from './jobs.js';
import { StepUp, answerMcp, callTool, serverCard, toolsFor } from './mcp.js';
import { buildContext } from './context.js';
import { listSwitches } from './switches.js';
import { agentSetUp, alwaysOn, setupOf, versionSeen } from './always-on.js';
import { changelog, setupGuide } from './setup-guide.js';
import { createDocumentClients } from './client-metadata.js';
import { ACCESS_RE, createClients, createGrants } from './oauth.js';
import { createOAuth } from './routes/oauth.js';
import { createSends } from './sends.js';
import { openapi } from './openapi.js';
import { retentionConfirmed, setRetention } from './retention.js';
import { metricsTable, today, workouts } from './query.js';
import { createFailureGate, createRateLimiter } from './ratelimit.js';
import { range } from './read.js';
import { handle as providerRoutes } from './routes/providers.js';
import { relyingParty } from './passkeys.js';
import { handle as readRoutes } from './routes/read.js';
import { handle as memoryRoutes } from './routes/memory.js';
import { handle as replayRoutes } from './routes/replay.js';
import { takeTurn } from './turns.js';
import { workoutsDetailed } from './workouts.js';

// Asking the person for more (step-up). An agent that signed in and calls a tool it lacks the
// permission for gets HTTP 403 with a challenge, once; its client signs in again and the
// person approves only what is new. A client that does not, and an agent key, get a link the
// person opens to approve it. Only the person approves: a link does nothing until they are
// signed in and press Approve on Olna's own page.
const CHALLENGE_AGAIN_MS = 10 * 60_000;
const APPROVAL_TTL_MS = 30 * 60_000;
const APPROVALS_MAX = 500;

// Each part of Hale outside the core keeps its routes in a file of its own.
const EXTENSIONS = [readRoutes, memoryRoutes, providerRoutes, replayRoutes];

const MAX_BODY = 32 * 1024 * 1024;
// Sign-in and pairing are open to anyone, so they read only a few bytes.
const MAX_BODY_SIGNED_OUT = 4096;
const PUBLIC_DIR = fileURLToPath(new URL('../public/', import.meta.url));
export const VERSION = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;
// A request that takes longer than this is worth a line in the log.
const SLOW_MS = 2000;
// Requests per minute for one key or one signed-in person. A phone sending years of history
// stays far below this; a client that runs wild does not.
const REQUESTS_PER_MINUTE = 6000;
// Requests per minute from one address to the sign-in addresses for agents, which anyone can
// call. Registering a client writes to the database, so it gets less.
// "document" counts the times one address makes this server fetch a client metadata document.
const OAUTH_PER_MINUTE = { discovery: 120, authorize: 60, token: 60, register: 10, document: 10 };
const KEY_LINKS_OFF = 'Links with a key in them are turned off here.';
// What a person, their phone or their agent is told while consent for health data is missing.
const CONSENT_FIRST = 'Olna stores and shows health data only with consent, and this person has not given it yet. Open Olna in a browser, sign in and agree. Until then nothing is stored, fetched or shown. A device that sends keeps its data and can send it again afterwards.';
// What stays open without consent: seeing who you are, giving consent, taking your data out,
// removing things (data, keys, connections, the account), and running the server. Signing in
// and out need no check at all. A person can always take their data out and leave.
const CONSENT_FREE = [
  ['GET', /^\/api\/me$/],
  ['POST', /^\/api\/consent$/],
  ['GET', /^\/api\/(?:export|backup)$/],
  ['DELETE', /^\/api\/(?:account|data|sources\/data|tokens(?:\/\d+)?|oauth\/grants\/\d+|providers\/[a-z-]+|memories\/\d+)$/],
  // Changing what an agent or a key may read, and seeing what they read.
  ['PUT', /^\/api\/(?:tokens\/\d+|oauth\/grants\/\d+)$/],
  ['GET', /^\/api\/activity$/],
  // Undoing what an agent wrote.
  ['POST', /^\/api\/activity\/\d+\/undo$/],
  ['POST', /^\/api\/account\/key$/],
  // Where to be reached, and passkeys: how someone signs in is theirs before anything is stored.
  ['PUT', /^\/api\/account\/email$/],
  [null, /^\/api\/passkeys(?:\/options|\/\d+)?$/],
  [null, /^\/api\/admin\//],
];
// The browser's session lives in one cookie, readable by the server only.
const sessionOf = (req) => /(?:^|;\s*)hale_session=([^;]+)/.exec(req.headers.cookie || '')?.[1];
const sessionCookie = (session, maxAge, https) => `hale_session=${session}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${maxAge}${https ? '; Secure' : ''}`;
const CLEAR_SESSION = 'hale_session=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0';
const consentFree = (method, path) => CONSENT_FREE.some(([m, re]) => (m == null || m === method) && re.test(path));
const STATIC = {
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/app.js': ['app.js', 'text/javascript; charset=utf-8'],
  '/import.js': ['import.js', 'text/javascript; charset=utf-8'],
  '/qr.js': ['qr.js', 'text/javascript; charset=utf-8'],
  '/chart.js': ['chart.js', 'text/javascript; charset=utf-8'],
  '/trend.js': ['trend.js', 'text/javascript; charset=utf-8'],
  '/metrics.js': ['metrics.js', 'text/javascript; charset=utf-8'],
  '/devices.js': ['devices.js', 'text/javascript; charset=utf-8'],
  '/views.js': ['views.js', 'text/javascript; charset=utf-8'],
  '/ui.js': ['ui.js', 'text/javascript; charset=utf-8'],
  '/core.js': ['core.js', 'text/javascript; charset=utf-8'],
  '/connect.js': ['connect.js', 'text/javascript; charset=utf-8'],
  '/agents.js': ['agents.js', 'text/javascript; charset=utf-8'],
  '/settings.js': ['settings.js', 'text/javascript; charset=utf-8'],
  '/profile.js': ['profile.js', 'text/javascript; charset=utf-8'],
  '/always-on.js': ['always-on.js', 'text/javascript; charset=utf-8'],
  '/agent-marks.js': ['agent-marks.js', 'text/javascript; charset=utf-8'],
  '/passkey.js': ['passkey.js', 'text/javascript; charset=utf-8'],
  '/setup.js': ['setup.js', 'text/javascript; charset=utf-8'],
  '/brand.css': ['brand.css', 'text/css; charset=utf-8'],
  '/tokens.css': ['tokens.css', 'text/css; charset=utf-8'],
  '/style.css': ['style.css', 'text/css; charset=utf-8'],
  // The brand font, kept on this server so the page asks nobody else for anything.
  '/fonts/Geist-Variable.woff2': ['fonts/Geist-Variable.woff2', 'font/woff2'],
  '/icon.svg': ['icon.svg', 'image/svg+xml'],
};
export const SECURITY_HEADERS = {
  'Content-Security-Policy':
    "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'X-Frame-Options': 'DENY',
};

function readBytes(req, limit) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > limit) {
        // Stop keeping what arrives, answer, and let the connection close after the answer.
        req.removeAllListeners('data').resume();
        reject(new HttpError(413, 'Request body too large.', { Connection: 'close' }));
      } else chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

const readBody = async (req, limit) => (await readBytes(req, limit)).toString('utf8');

// Lets a body that is not wanted come in, and forgets it. An answer that overtakes the request
// can break the connection, and the sender then never reads what it was told. Not worth it for
// a large one: that connection is closed.
const SMALL_ENOUGH = 1024 * 1024;
async function letGo(req, length) {
  if (length > SMALL_ENOUGH) return { Connection: 'close' };
  if (!req.destroyed && !req.readableEnded) await finished(req.resume()).catch(() => {});
  return {};
}

async function readJsonBody(req, limit = MAX_BODY) {
  return parseBody(await readBytes(req, limit));
}

const isLoopback = (host) => host === 'localhost' || host === '[::1]' || /^127\./.test(host);
// What a Host header may hold: a name, an IPv4 address or an IPv6 address in brackets, with
// or without a port. Anything else is not used to build an address from.
const HOST_RE = /^(?:[a-z0-9_](?:[a-z0-9_-]{0,61}[a-z0-9_])?(?:\.[a-z0-9_](?:[a-z0-9_-]{0,61}[a-z0-9_])?)*\.?|\[[0-9a-f:.]{2,45}\])(?::\d{1,5})?$/i;
export const validHost = (host) => typeof host === 'string' && host.length <= 255 && HOST_RE.test(host);
// True for a host that is this computer or on the local network: the places where a server
// without a public address is used.
export function localHost(host) {
  if (!validHost(host)) return false;
  const name = host.replace(/:\d+$/, '').toLowerCase();
  if (name.startsWith('[')) return name === '[::1]' || /^\[f[cd][0-9a-f]{2}:/.test(name) || /^\[fe[89ab][0-9a-f]:/.test(name);
  // An address is judged as an address, whole: "10.evil.example" is a name, not 10.0.0.0/8.
  const v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.?$/.exec(name);
  if (v4) return v4.slice(1).every((part) => Number(part) <= 255) && (isLoopback(name) || isPrivate(name));
  if (/^[\d.]+$/.test(name)) return false;
  return name === 'localhost' || !name.includes('.') || /\.(local|lan|home|internal|localhost)$/.test(name);
}
// True for the address at the other end of a connection when that is this computer or the
// local network. Unlike the Host header, the caller does not get to write this one.
export function localAddress(address) {
  const a = String(address ?? '').toLowerCase().replace(/%.*$/, '');
  const v4 = /^(?:::ffff:)?(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})$/.exec(a)?.[1];
  if (v4) return /^127\./.test(v4) || /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|169\.254\.|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.)/.test(v4);
  return a === '::1' || /^f[cd][0-9a-f]{2}:/.test(a) || /^fe[89ab][0-9a-f]:/.test(a);
}
const isPrivate = (host) => /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|169\.254\.|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.)/.test(host) || /\.(local|lan|home|internal)$/.test(host) || !host.includes('.');

// "this-device": only this computer; "network": devices on the same network; "public": anywhere.
export function reachOf(url) {
  const { hostname } = new URL(url);
  return isLoopback(hostname) ? 'this-device' : isPrivate(hostname) ? 'network' : 'public';
}

export function lanAddress(interfaces = networkInterfaces()) {
  const found = Object.values(interfaces)
    .flat()
    .filter((i) => i && i.family === 'IPv4' && !i.internal && isPrivate(i.address) && !i.address.startsWith('169.254.'))
    .map((i) => i.address);
  return found.find((a) => a.startsWith('192.168.')) || found.find((a) => a.startsWith('10.')) || found[0] || null;
}

// An install of one person: the same database and keys for every request.
function installOfOne(db, auth) {
  const grants = createGrants(db);
  const handle = () => ({ db, auth, grants, user: null, release() {} });
  return {
    multi: false,
    clients: createClients(db),
    login: (key, client) => auth.login(key, client),
    endSession: (cookie) => auth.endSession(cookie),
    // resource is set only where an OAuth access token may be used: the MCP address.
    identify: ({ token, cookie, resource = null }) => ({ ...handle(), owner: auth.validSession(cookie), token: auth.checkToken(token) || (resource ? grants.checkAccess(token, resource) : null) }),
    redeemPairing: (code, name, now, client, { allow = () => true } = {}) => (allow(null) ? auth.redeemPairing(code, name, now, client) : { error: 'consent' }),
    acquireById: handle,
    acquireByToken: handle,
    peopleCount: () => 1,
    // With one person the record of consent sits in their own settings.
    consentOf: () => db.getSetting('consent', null),
    recordConsent(_user, version, now = Date.now()) {
      db.setSetting('consent', { at: Math.floor(now / 1000), version: String(version).slice(0, 40) });
      return db.getSetting('consent', null);
    },
  };
}

// createApp({ db, auth }) serves one person. createApp({ accounts }) serves several, each
// from a database of their own (src/accounts.js); every request is answered from the
// database of the person it comes from, and from no other.
//   trustProxy  take the caller's address from X-Forwarded-For. Only right behind a proxy:
//               anyone can write that header, so it is off unless asked for. server.js asks
//               for it when TRUST_PROXY=1, and on Railway unless TRUST_PROXY=0.
//   rateLimit   requests per minute for one key or one signed-in person
//   oauthRateLimit  requests per minute from one address to the sign-in addresses for agents:
//               { discovery, authorize, token, register }
//               { discovery, authorize, token, register, document }
//   oauthMaxCodes  how many sign-in codes may wait to be traded in at once
//   clientDocuments  looks up an OAuth client by the address of its metadata document
//   hosted      this server is run as a service for other people (HOSTED=1): everyone is asked
//               for consent, also when one person is here, and the admin is told while the
//               privacy statement is unfinished
//   sends       stores what sources send (src/sends.js); in this process unless given
//   legal       the privacy statement, the terms and the security page (src/legal.js)
//
// Without publicUrl the server only knows its address from the Host header, which the caller
// writes. That is fine on this computer and on the local network, when the connection itself
// comes from there too. For any other host or caller, and always behind a proxy (trustProxy),
// agents cannot sign in until publicUrl is set (server.js: PUBLIC_URL).
export function createApp({ db, auth, accounts = null, sends = createSends(), secrets = null, publicUrl = null, iosAppUrl = null, dataDir = null, dev = false, trustProxy = false, rateLimit = REQUESTS_PER_MINUTE, oauthRateLimit = {}, oauthMaxCodes = undefined, clientDocuments = createDocumentClients(), hosted = false, legal = createLegal() }) {
  const people = accounts || installOfOne(db, auth);
  // Consent for health data: when it was given and for which version of the privacy statement.
  // It is asked of whoever has no record yet, on a server with more than one person or a
  // hosted one. Someone who runs Hale for themselves alone is not asked.
  const consentState = (user) => {
    const given = people.consentOf(user);
    return { given_at: given?.at ?? null, version: given?.version ?? null, current_version: legal.privacy().version, needed: !given && (hosted || people.peopleCount() > 1) };
  };
  // True while this person is asked for consent and has not given it. The server then
  // stores, fetches and shows nothing for them (CONSENT_FREE says what stays open).
  const consentNeeded = (user) => (hosted || people.peopleCount() > 1) && !people.consentOf(user);
  const limiter = createRateLimiter({ max: rateLimit });
  const oauthLimits = { ...OAUTH_PER_MINUTE, ...oauthRateLimit };
  const oauthLimiters = Object.fromEntries(Object.entries(oauthLimits).map(([kind, max]) => [kind, createRateLimiter({ max })]));
  // Wrong keys given to remove an account are counted like wrong sign-ins.
  const accountGate = createFailureGate();
  const NO_PASSKEYS = 'Passkeys are for a server with accounts. Here you sign in with the owner key.';
  // "Is it really you", before a key is replaced or an account removed: the person's key, or
  // an answer made just now with one of their passkeys. An open browser tab is not enough.
  // Wrong keys are counted per address; only wrong ones, and never those of other addresses.
  function confirmIsYou(user, { key, passkey }, req, nothing) {
    const client = clientAddress(req);
    if (passkey != null && people.ownPasskey) {
      const own = people.ownPasskey(user, passkey, relyingParty(baseUrl(req)), client);
      if (own === true) return;
      if (own.error === 'throttled') throw new HttpError(429, 'Too many attempts. Try again later.', { 'Retry-After': String(own.retryAfter) });
      throw new HttpError(401, `${own.message} ${nothing}`);
    }
    const blocked = accountGate.blocked(client);
    if (blocked) throw new HttpError(429, 'Too many attempts. Try again later.', { 'Retry-After': String(blocked) });
    if (!people.ownKey(user, key)) {
      const wait = accountGate.wait(client);
      if (wait) throw new HttpError(429, 'Too many attempts. Try again later.', { 'Retry-After': String(wait) });
      accountGate.fail(client);
      throw new HttpError(401, `That is not your key. ${nothing}`);
    }
  }

  // The address failed sign-ins are counted for. A header is only believed behind a proxy;
  // the last entry is the one the nearest proxy wrote.
  const clientAddress = (req) => (trustProxy && String(req.headers['x-forwarded-for'] || '').split(',').pop().trim()) || req.socket.remoteAddress || 'unknown';

  // The header that says the caller used HTTPS is written by a proxy, or by anyone when
  // there is none. Like the caller's address, it is believed only behind a proxy.
  const baseUrl = (req) => {
    if (publicUrl) return publicUrl.replace(/\/+$/, '');
    if (!validHost(req.headers.host)) throw new HttpError(400, 'The Host header of this request is not a host name.');
    const proto = trustProxy && String(req.headers['x-forwarded-proto'] || '').split(',').pop().trim() === 'https' ? 'https' : 'http';
    return `${proto}://${req.headers.host}`;
  };
  // Whether agents can sign in on the address this request came in on. Without a public
  // address that is only so for a request that really is local: the Host header names this
  // computer or the local network, and so does the connection it came over. The header alone
  // proves nothing, because the caller writes it. Behind a proxy every connection comes from
  // the proxy, so there the server has to be told its address.
  const oauthServed = (req) => Boolean(publicUrl) || (!trustProxy && localHost(req.headers.host) && localAddress(req.socket.remoteAddress));

  // The address the phone should use. A browser on the server itself says "localhost", which a phone
  // cannot reach, so pairing falls back to this machine's address on the local network.
  const phoneUrl = (req) => {
    const base = baseUrl(req);
    if (publicUrl) return base;
    const url = new URL(base);
    if (!isLoopback(url.hostname)) return base;
    // Inside a container the network address is the container's own, which nothing outside can reach.
    const lan = existsSync('/.dockerenv') ? null : lanAddress();
    return lan ? `http://${lan}:${url.port || 80}` : base;
  };

  // Throws 401/403 unless the caller has that access. Answers who the caller is.
  // reads: for 'read', what this request reads ({ sleep }, { workouts } or { metrics: [...] }).
  // A read key limited to a few kinds of data gets through only where reads is given and
  // everything in it is on its list; every other read endpoint refuses it.
  // area: for 'read', which areas the address reads (permissions.js), and the metric codes
  // when it reads those by code. An agent or agent key gets through only when it may read
  // one of those areas, and each of the codes.
  const access = (who, kind, reads = null, area = null) => {
    if (kind === 'owner' && who.owner) return who;
    // Writing to the memory: the person, or an agent or agent key they allowed to. A key or a
    // token speaks for itself, also next to the person's own session.
    if (kind === 'memory') {
      if (who.token) {
        if (mayWrite(permissionsOf(who), 'memory')) return who;
        throw new HttpError(403, writeRefusal('memory'));
      }
      if (who.owner) return who;
      throw new HttpError(401, 'Authentication required.', { 'WWW-Authenticate': 'Bearer realm="hale"' });
    }
    if (kind === 'read' && who.token?.limited_to) {
      const list = who.token.limited_to;
      const allowed = (metric) => list.includes(metric) || (metric.startsWith('sleep_') && list.includes('sleep'));
      const what = `This key is limited to ${list.join(', ') || 'nothing'}`;
      if (!reads) throw new HttpError(403, `${what}. It reads /api/metrics, /api/sleep and /api/workouts only.`);
      if (reads.sleep && !list.includes('sleep')) throw new HttpError(403, `${what}, not sleep.`);
      if (reads.workouts && !list.includes('workouts')) throw new HttpError(403, `${what}, not workouts.`);
      if (reads.metrics) {
        if (reads.metrics.length === 0) throw new HttpError(403, `${what}. Name the metrics to read, for example ?metrics=${list.filter((m) => !LIMIT_AREAS.includes(m)).slice(0, 2).join(',') || 'sleep_min'}.`);
        const refused = reads.metrics.filter((m) => !allowed(m));
        if (refused.length) throw new HttpError(403, `${what}, not ${refused.join(', ')}.`);
      }
      return who;
    }
    if (kind !== 'owner' && (who.owner || who.token?.scope === kind)) {
      if (kind === 'read' && who.token) checkArea(who, area);
      return who;
    }
    if (who.token) throw new HttpError(403, `This token has "${who.token.scope}" access; this endpoint needs "${kind}".`);
    throw new HttpError(401, 'Authentication required.', { 'WWW-Authenticate': 'Bearer realm="hale"' });
  };

  // An agent or agent key reads only the areas the person allowed. An address without an
  // area is refused to all of them, so a new one cannot be read before it has one.
  //   area  { areas, codes } | { mcp: true }: MCP checks each tool call itself (mcp.js)
  const checkArea = (who, area) => {
    if (area?.mcp) return;
    if (!area?.areas) throw new HttpError(403, 'Agents and keys cannot read this address.');
    const perm = permissionsOf(who);
    if (perm.all) return;
    if (area.codes) {
      const refused = area.codes.filter((code) => !mayReadCode(perm, code));
      if (refused.length) {
        const hint = area.named ? '' : ' Name the kinds to read with ?metrics=.';
        throw new HttpError(403, `${refusal([...new Set(refused.map(areaOfCode))], { codes: area.named ? refused : null })}${hint}`);
      }
      return;
    }
    if (!area.areas.some((a) => mayRead(perm, a))) throw new HttpError(403, refusal(area.areas));
  };

  // Cookie-authenticated writes must come from this site itself.
  const sameOrigin = (req) => {
    const origin = req.headers.origin;
    if (!origin) return;
    let host = null;
    try {
      host = new URL(origin).host;
    } catch {}
    const own = [req.headers.host, trustProxy && req.headers['x-forwarded-host'], publicUrl && new URL(publicUrl).host];
    if (!host || !own.includes(host)) throw new HttpError(403, 'Cross-origin request refused.');
  };

  const send = (res, status, body, headers = {}) => {
    const text = body == null ? '' : typeof body === 'string' ? body : JSON.stringify(body);
    // The size of the answer, for the activity log: what was read, not what it was packed into.
    res.sentBytes = Buffer.byteLength(text);
    const { payload, headers: packing } = packed(res.req, text);
    res.writeHead(status, {
      ...SECURITY_HEADERS,
      'Cache-Control': 'no-store',
      ...packing,
      ...(body != null && typeof body !== 'string' ? { 'Content-Type': 'application/json; charset=utf-8' } : {}),
      ...headers,
    });
    res.end(payload);
  };

  // Whose agent or key it is: the person's id on a server with several people, null for the
  // owner of a server for one. Not the database itself, which is closed and opened again when
  // many people use the server (accounts.js).
  const personOf = (user) => user?.id ?? null;
  // id -> { person, kind: 'agent' | 'key', ref, name, scopes: ['write:memory', ...], expires }
  const approvals = new Map();
  // "person grant scope" -> when that agent was last challenged for that scope
  const challenged = new Map();
  const askApproval = (req, person, reader, scopes) => {
    const now = Date.now();
    for (const [id, a] of approvals) if (a.expires <= now) approvals.delete(id);
    for (const [id, a] of approvals) if (a.person === person && a.kind === reader.kind && a.ref === reader.ref && a.scopes.join(' ') === scopes.join(' ')) return `${baseUrl(req)}/approve?r=${id}`;
    if (approvals.size >= APPROVALS_MAX) approvals.delete(approvals.keys().next().value);
    const id = randomBytes(18).toString('base64url');
    approvals.set(id, { person, kind: reader.kind, ref: reader.ref, name: reader.name, scopes, expires: now + APPROVAL_TTL_MS });
    return `${baseUrl(req)}/approve?r=${id}`;
  };
  // What an agent or a key is told when a tool needs a permission it lacks (mcp.js stepUp).
  const stepUpFor = (req, who) => {
    const reader = readerOf(who);
    if (!reader || !who.token || who.token.limited_to) return null;
    const person = personOf(who.user);
    return (scope) => {
      if (!scope) return null;
      const t = who.token;
      // The person said no to this when they connected the agent: the refusal already says where
      // they can change their mind, and Olna does not ask them again.
      if (t.grant != null && t.declined?.includes(scope)) return null;
      if (t.grant != null) {
        const key = `${person} ${t.grant} ${scope}`;
        const now = Date.now();
        if (!challenged.has(key) || now - challenged.get(key) > CHALLENGE_AGAIN_MS) {
          challenged.delete(key);
          challenged.set(key, now);
          if (challenged.size > 5000) challenged.delete(challenged.keys().next().value);
          const all = [...new Set([...scopesOf(permissionsOf(who)), scope])].join(' ');
          throw new StepUp(all, `This needs the user's approval (${scope}). Sign in again with the scope "${all}": Olna asks the user only for what is new.`);
        }
      }
      return `To allow it, the user opens this link, signed in to Olna, and approves: ${askApproval(req, person, reader, [scope])} . Then call it again.`;
    };
  };
  // What an agent that signed in may ask for in one click: what it may not write yet and the
  // person did not say no to. Listed as needing approval (mcp.js toolsFor).
  const permOf = (who) => {
    const perm = permissionsOf(who);
    // A grant that reads nothing (a scope Olna cannot read) is not offered anything either.
    if (who.token?.grant == null || (!perm.all && !perm.areas.size)) return perm;
    // agent: the id of the agent that signed in, for what only such an agent is offered (mcp.js).
    const requestable = new Set(WRITE_AREAS.filter((w) => !perm.writes.has(w) && !(who.token.declined ?? []).includes(writeScope(w))));
    return { ...perm, requestable, agent: who.token.grant };
  };

  const asset = createAssets(PUBLIC_DIR);
  const sendFile = async (res, path) => {
    const [file, type] = STATIC[path];
    const { status, headers, body } = await asset(res.req, file, type);
    // A font does not change between versions of the page. The rest is asked for every time.
    res.writeHead(status, { ...SECURITY_HEADERS, 'Cache-Control': type === 'font/woff2' ? 'public, max-age=604800' : 'no-cache', ...headers });
    res.end(body);
  };
  const page = (res) => sendFile(res, '/');
  const oauth = createOAuth({
    people,
    baseUrl,
    served: oauthServed,
    send,
    readBody,
    HttpError,
    maxCodes: oauthMaxCodes,
    documents: clientDocuments,
    page,
    addressOf: clientAddress,
    take(kind, req) {
      const wait = oauthLimiters[kind].take(clientAddress(req));
      if (wait) throw new HttpError(429, 'Too many requests. Wait a moment and try again.', { 'Retry-After': String(wait) });
    },
  });

  // Ends a member's agent keys, send keys and connected agents, and the sign-in codes that
  // still wait to be traded in. Answers how many keys and agents that were.
  const endAccess = (user) => {
    oauth.dropCodes(user.id);
    return people.endAccess(user);
  };

  async function route(req, res) {
    const url = new URL(req.url, 'http://local');
    // Every /api/... route also answers under /api/v1/...
    const path = url.pathname === '/api/v1' || url.pathname.startsWith('/api/v1/') ? `/api${url.pathname.slice(7)}` : url.pathname;
    const method = req.method;

    // Who this request is from, worked out once. With it comes that person's database, which
    // is the only one this request gets to see.
    let who = null;
    // What an agent or a key read, written to the activity log once the answer is out.
    let audit = null;
    res.once('finish', () => {
      // A write was logged when it was made (logWrite).
      const outcome = audit && !audit.logged && outcomeOf(res.statusCode);
      if (outcome) logRead(audit.db, audit.reader, { ...audit, outcome, bytes: res.sentBytes ?? 0 });
    });
    // Written after a send that is being stored for this person, so the server never stands
    // still for it. The database stays open until then.
    const logRead = (db, reader, entry, now = Date.now()) =>
      hold(
        takeTurn(db).then((done) => {
          try {
            record(db, reader, entry, now);
          } finally {
            done();
          }
        }),
      );
    // Lets a send that is being stored for this person finish first. What the caller writes
    // right after this, before it waits for anything else, is then not in the way of one.
    const settle = async () => {
      const done = await takeTurn(who.db);
      setImmediate(done);
    };
    const readJson = async (...args) => {
      const body = await readJsonBody(...args);
      if (who?.db && method !== 'GET' && !path.startsWith('/mcp')) await settle();
      return body;
    };
    // oauth: this address also takes an access token an agent got by signing in.
    const identify = (_req, pathToken, { oauth: tokens = false } = {}) => {
      if (who) return who;
      // Some agent platforms add "Bearer" themselves and some send the value as typed, so the
      // key is whatever comes last: "Bearer <key>", "Bearer Bearer <key>" and "<key>" all work.
      const bearer = /(\S+)\s*$/.exec(req.headers.authorization || '')?.[1];
      const cookie = sessionOf(req);
      // An access token is only looked at in the header, and only for the address it was made for.
      who = people.identify({ token: pathToken || bearer, cookie, resource: tokens && !pathToken ? oauth.resourceOf(req) : null });
      // The database is given back when the answer is out, also when it is a long download.
      if (res.writableFinished || res.destroyed) who.release();
      else res.once('close', who.release);
      const key = who.token ? `key:${who.user?.id ?? 0}:${who.token.id}` : who.owner ? `person:${who.user?.id ?? 0}` : null;
      const wait = key ? limiter.take(key) : 0;
      if (wait) throw new HttpError(429, 'Too many requests. Wait a moment and try again.', { 'Retry-After': String(wait) });
      return who;
    };
    // Access, and consent with it: whoever has the right key or session is still refused
    // while the person the data belongs to has not agreed to the storing of it. 403, not 401:
    // the phone app gives up its pairing on 401 only. On 403 it keeps what it has not sent,
    // shows this message, and tries again at its next sync.
    //   area  for 'read': which areas this answer reads. Taken from the address (ROUTE_AREAS),
    //         unless given; { mcp: true } leaves it to each tool call.
    const need = (caller, kind, reads, area = null) => {
      // An agent or a key that reads is written down, also when it is refused (activity.js).
      // The record is made when the answer is out, with its status and size.
      const reader = readerOf(caller);
      // The address is written down without anything that looks like a key in it.
      if (reader && !area?.mcp) audit = { db: caller.db, reader, how: area?.link ? 'link' : 'rest', what: area?.link ? (area.what ?? '/mcp') : path.replace(/(?:hale|vt)_[a-z]+_[\w-]*/g, 'hale_***').slice(0, 80), area: null, summary: summarize(Object.fromEntries(url.searchParams)) };
      // A write is named with its method: the same address also reads.
      if (audit && area?.write) Object.assign(audit, { what: `${method} ${audit.what}`.slice(0, 80), area: area.write, summary: '' });
      if (kind === 'read' && !area) area = routeArea();
      if (audit && area?.areas) audit.area = area.codes?.length && area.codes.every((c) => areaOfCode(c) === 'sleep') ? 'sleep' : areaFor(area.areas, permissionsOf(caller));
      const found = access(caller, kind, reads, area);
      if (consentFree(method, path)) return found;
      // How the server is doing is the admin's to see, whatever they agreed to themselves.
      if (method === 'GET' && path === '/api/health' && (!found.user || found.user.role === 'admin')) return found;
      if (consentNeeded(found.user)) throw new HttpError(403, CONSENT_FIRST);
      return found;
    };
    // The areas of the address this request is for, and the metric codes it reads.
    const routeArea = () => {
      const areas = Object.hasOwn(ROUTE_AREAS, path) ? ROUTE_AREAS[path] : null;
      if (!areas || !CODE_ROUTES.includes(path)) return { areas };
      // Every ?metrics= counts: one handler reads the first, another the last.
      const named = url.searchParams.getAll('metrics').join(',').split(',').map((s) => s.trim()).filter(Boolean);
      return { areas, codes: named.length ? named : DAILY_METRICS, named: named.length > 0 };
    };
    // Work that goes on after the answer keeps the person's database open until it is done.
    const hold = (promise) => {
      const extra = identify(req).user ? people.acquireById(who.user.id) : null;
      Promise.resolve(promise).catch(() => {}).finally(() => extra?.release());
      return promise;
    };

    if (method === 'GET' && STATIC[path]) return sendFile(res, path);
    // For the host's health check: says the server is up and which version it is, nothing more.
    if (method === 'GET' && path === '/healthz') return send(res, 200, { ok: true, version: VERSION });
    if (method === 'GET' && path === '/openapi.json') return send(res, 200, openapi(baseUrl(req)));
    // The privacy statement, the terms and the security page, for anyone, signed in or not.
    if (method === 'GET' && LEGAL_PAGES[path]) {
      const html = legal.page(path);
      if (html == null) throw new HttpError(404, 'Not found.');
      return send(res, 200, html, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache' });
    }

    // The setup guide for agents (setup-guide.js), for anyone: a person hands this address to
    // an agent, which reads it and runs setup with them. It holds nothing of anyone.
    if (method === 'GET' && ['/prompts/setup', '/prompts/setup.md', '/prompts/setup/changelog', '/prompts/setup/changelog.md'].includes(path)) {
      const wait = oauthLimiters.discovery.take(clientAddress(req));
      if (wait) throw new HttpError(429, 'Too many requests. Wait a moment and try again.', { 'Retry-After': String(wait) });
      const text = path.includes('changelog') ? `# Olna setup guide: changes\n\n${changelog()}` : setupGuide({ baseUrl: baseUrl(req) });
      return send(res, 200, text, { 'Content-Type': 'text/markdown; charset=utf-8', 'Cache-Control': 'public, max-age=300', 'Access-Control-Allow-Origin': '*' });
    }

    // The page where the person approves what an agent asked for with a link (step-up).
    if (method === 'GET' && path === '/approve') return page(res);

    // --- agents: MCP -------------------------------------------------------
    // The server card says what this server is and where to connect, to anyone, before signing
    // in. Its address comes before the agent links (/mcp/<key>), and no key looks like it.
    if (path === '/mcp/server-card' && (method === 'GET' || method === 'OPTIONS')) {
      const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'GET', 'Access-Control-Allow-Headers': 'Content-Type, If-None-Match', 'Access-Control-Expose-Headers': 'ETag' };
      if (method === 'OPTIONS') return send(res, 204, null, cors);
      const wait = oauthLimiters.discovery.take(clientAddress(req));
      if (wait) throw new HttpError(429, 'Too many requests. Wait a moment and try again.', { 'Retry-After': String(wait) });
      const body = JSON.stringify(serverCard(baseUrl(req), VERSION));
      const headers = { ...cors, 'Cache-Control': 'public, max-age=3600', ETag: `"${createHash('sha256').update(body).digest('base64url').slice(0, 22)}"` };
      if (req.headers['if-none-match'] === headers.ETag) return send(res, 304, null, headers);
      return send(res, 200, body, { ...headers, 'Content-Type': 'application/mcp-server-card+json' });
    }
    const mcp = /^\/mcp(?:\/([^/]+))?\/?$/.exec(path);
    if (mcp) {
      // Whoever comes without a valid key or token is told where signing in starts.
      //   area  { link: true, areas: ['briefing'] } for the briefing as text, { mcp: true } for
      //         MCP, where each tool call is checked and written down on its own
      const reader = (area) => {
        try {
          need(identify(req, mcp[1], { oauth: true }), 'read', null, area);
        } catch (err) {
          if (err.status === 401) err.headers = { 'WWW-Authenticate': oauth.challenge(req, !mcp[1] && ACCESS_RE.test(/(\S+)\s*$/.exec(req.headers.authorization || '')?.[1] || '')) };
          throw err;
        }
        // A person can turn off keys in the link: such a link ends up in the logs of the host.
        if (mcp[1] && who.db.getSetting('key_in_link', 'on') === 'off') {
          throw new HttpError(403, `${KEY_LINKS_OFF} Use the MCP address without the key and sign in, or send the key in an Authorization header.`);
        }
        return who;
      };
      // The same link also answers anything that simply opens it (a browser, curl, an agent that
      // fetches pages) with the briefing as text. MCP clients ask for an event stream here.
      // With ?context it is the health context instead (context.js): the briefing and the
      // profile in one short document, for a hook or an app that can only open a link.
      if (method === 'GET' && !/text\/event-stream/i.test(req.headers.accept || '')) {
        if (url.searchParams.has('context')) {
          const { db } = reader({ link: true, areas: ROUTE_AREAS['/api/context'], what: '/api/context' });
          const perm = permissionsOf(who);
          return send(res, 200, `${buildContext(db, perm, { toolNames: toolsFor(perm).map((t) => t.name) }).text}\n`, { 'Content-Type': 'text/markdown; charset=utf-8' });
        }
        const { db } = reader({ link: true, areas: ROUTE_AREAS['/mcp'] });
        const text = buildBriefing(db, { date: url.searchParams.get('date') ?? undefined }).text;
        return send(res, 200, `${text}\n`, { 'Content-Type': 'text/plain; charset=utf-8' });
      }
      if (method !== 'POST') return send(res, 405, { error: 'This MCP endpoint is stateless; use POST.' }, { Allow: 'GET, POST' });
      const { db } = reader({ mcp: true });
      // A key or a token is something another website cannot have. Without one the browser's own
      // session is what gives access, and that counts for this server's own pages only.
      if (!who.token) sameOrigin(req);
      const caller = readerOf(who);
      const message = await readJson(req);
      // A call that writes waits for a send of this person that is being stored, like every
      // other write (settle); the rest of MCP does not wait. The call then runs in this turn,
      // so what it does, and its line in the activity log, are written at once.
      const writes = [message].flat().some((m) => m?.method === 'tools/call' && TOOL_WRITES[m.params?.name]);
      if (writes) await settle();
      const onCall = caller ? (entry) => (writes ? record : logRead)(db, caller, { ...entry, how: 'mcp' }) : undefined;
      const later = (steps) => startJob('count active minutes again', steps, { owner: who.user?.id ?? null, db });
      // What an agent that signed in says about its own setup is kept by its id (always-on.js).
      const agentId = who.token?.grant ?? null;
      const setup = agentId == null ? null : { seen: (v) => versionSeen(db, agentId, v), done: (said) => agentSetUp(db, agentId, said) };
      const { status, body, stepUp } = answerMcp(db, message, req.headers, { version: VERSION, perm: permOf(who), onCall, writer: writerOf(who), stepUp: stepUpFor(req, who), later, setup });
      // The client is asked to sign in again with more (MCP authorization, step-up).
      if (stepUp) return send(res, 403, body, { 'WWW-Authenticate': oauth.insufficient(req, stepUp.scope, stepUp.message) });
      return send(res, status, body);
    }

    // --- sources: ingest ---------------------------------------------------
    // Like the agent link, the key may be part of the address, for sources that cannot set a header.
    const source = /^\/(?:api\/)?ingest(?:\/([^/]+))?\/?$/.exec(path);
    if (method === 'POST' && source) {
      const { db } = need(identify(req, source[1]), 'write');
      if (!who.token) sameOrigin(req);
      // The switch is for every link with a key in it, a send link as much as an agent link.
      if (source[1] && db.getSetting('key_in_link', 'on') === 'off') {
        throw new HttpError(403, `${KEY_LINKS_OFF} Send to the address without the key, with the key in an Authorization header: "Bearer <send key>".`);
      }
      // The send link names the provider; the sender may say what kind of delivery this is.
      const header = (name) => String(req.headers[name] || '').slice(0, 64);
      const said = header('x-hale-sync-type');
      const kind = ['live', 'historical', 'import', 'fetch'].includes(said) ? said : who.token ? 'live' : 'import';
      const options = {
        provider: who.token?.name || 'owner',
        kind,
        cause: header('x-hale-sync-cause'),
        session: header('x-hale-sync-session'),
        // What the owner uploads by hand is an import of a file they still have; keeping a
        // second copy of an export with millions of records would only fill the disk.
        raw: who.token ? undefined : false,
      };
      const live = kind === 'live';
      // The body stays on the network until there is room for it, so a thousand phones that
      // send at once do not fill the memory. One that does not say how long it is counts as
      // the longest there can be.
      const length = Number(req.headers['content-length'] ?? MAX_BODY);
      const store = async () => {
        const free = await sends.admit(Math.min(length, MAX_BODY), who.user?.id ?? 0, { live }).catch(async (err) => {
          Object.assign(err.headers, await letGo(req, length));
          throw err;
        });
        try {
          if (req.destroyed) throw new HttpError(400, 'The connection was closed before the request was read.');
          const bytes = await readBytes(req, MAX_BODY);
          return await sends.store(db, { bytes, encoding: req.headers['content-encoding'], limit: MAX_BODY }, options, { live });
        } finally {
          free();
        }
      };
      return send(res, 200, await hold(store()), TAKES_GZIP);
    }

    // --- agents: REST ------------------------------------------------------
    if (method === 'GET' && path === '/api/briefing') {
      const { db } = need(identify(req), 'read');
      return send(res, 200, buildBriefing(db, { date: url.searchParams.get('date') ?? undefined }));
    }
    // The health context: what an agent gets at the start of every session (context.js),
    // with only what the caller may read. Markdown, or JSON with ?format=json.
    if (method === 'GET' && path === '/api/context') {
      const { db } = need(identify(req), 'read');
      const perm = permissionsOf(who);
      const context = buildContext(db, perm, { toolNames: toolsFor(perm).map((t) => t.name) });
      if (url.searchParams.get('format') === 'json') return send(res, 200, context);
      return send(res, 200, `${context.text}\n`, { 'Content-Type': 'text/markdown; charset=utf-8' });
    }
    if (method === 'GET' && path === '/api/metrics') {
      const q = url.searchParams;
      const metrics = q.get('metrics')?.split(',').map((s) => s.trim()).filter(Boolean);
      const { db } = need(identify(req), 'read', { metrics: metrics ?? [] });
      return send(
        res,
        200,
        metricsTable(db, {
          metrics,
          days: q.get('days') ?? undefined,
          group: q.get('group') ?? undefined,
          end: q.get('end') ?? undefined,
        }),
      );
    }
    if (method === 'GET' && path === '/api/workouts') {
      const { db } = need(identify(req), 'read', { workouts: true });
      const q = Object.fromEntries(url.searchParams);
      const { from, to } = range(db, q, 14);
      const details = q.details === 'true' || q.details === '1';
      if (q.format === 'text') return send(res, 200, { text: callTool(db, 'get_workouts', { from, to, details }) });
      return send(res, 200, { from, to, workouts: details ? workoutsDetailed(db, from, to) : workouts(db, from, to) });
    }

    // --- phone app: trade a pairing code for a write-only token --------------
    if (method === 'POST' && path === '/api/pair') {
      const { code, name } = await readJson(req, MAX_BODY_SIGNED_OUT);
      const result = people.redeemPairing(code, name, Date.now(), clientAddress(req), { allow: (user) => !consentNeeded(user) });
      if (result.error === 'consent') throw new HttpError(403, CONSENT_FIRST);
      if (result.error === 'throttled') throw new HttpError(429, 'Too many attempts. Wait 10 minutes, then choose Pair iPhone again for a new code.', { 'Retry-After': '600' });
      if (result.error) throw new HttpError(401, 'This pairing code is wrong or has expired. Choose Pair iPhone again for a new one.');
      // The phone starts sending years of history right after this: gzipped from the first request.
      return send(res, 200, { ok: true, token: result.token, server: baseUrl(req) }, TAKES_GZIP);
    }

    // --- a source or an agent disconnecting itself ----------------------------
    // The phone app calls this when the user disconnects, so the server can tell "disconnected"
    // from "gone quiet".
    if (method === 'DELETE' && path === '/api/token') {
      const { db, auth } = identify(req);
      if (!who.token) throw new HttpError(401, 'Authentication required.', { 'WWW-Authenticate': 'Bearer realm="hale"' });
      await settle();
      auth.revokeToken(who.token.id);
      if (who.token.scope === 'write') recordRun(db, { provider: who.token.name, cause: 'disconnect', started: Date.now() / 1000, status: 'disconnected' });
      return send(res, 200, { ok: true });
    }

    // --- owner: sign-in ----------------------------------------------------
    if (method === 'POST' && path === '/api/login') {
      sameOrigin(req);
      const { key } = await readJson(req, MAX_BODY_SIGNED_OUT);
      const result = people.login(key, clientAddress(req));
      if (result.error === 'throttled') throw new HttpError(429, 'Too many attempts. Try again in 15 minutes.', { 'Retry-After': String(result.retryAfter ?? 900) });
      if (result.error) throw new HttpError(401, people.multi ? 'Wrong key.' : 'Wrong owner key.');
      return send(res, 200, { ok: true }, { 'Set-Cookie': sessionCookie(result.session, result.maxAge, baseUrl(req).startsWith('https://')) });
    }
    // What the sign-in and join screens need to know before anyone is signed in: whether a
    // passkey can work here, and whether joining asks for an e-mail address.
    if (method === 'GET' && path === '/api/signin') {
      return send(res, 200, { passkeys: Boolean(people.anyPasskey?.()), email: hosted ? 'required' : 'optional' });
    }
    // Signing in with a passkey: a challenge for anyone who asks, and a session for whoever
    // answers it with a passkey this server keeps.
    if (method === 'POST' && path === '/api/passkey/options') {
      sameOrigin(req);
      if (!people.passkeyChallenge) throw new HttpError(404, NO_PASSKEYS);
      const wait = oauthLimiters.authorize.take(clientAddress(req));
      if (wait) throw new HttpError(429, 'Too many requests. Wait a moment and try again.', { 'Retry-After': String(wait) });
      return send(res, 200, { challenge: people.passkeyChallenge(), rp_id: relyingParty(baseUrl(req)).rpId });
    }
    if (method === 'POST' && path === '/api/passkey/login') {
      sameOrigin(req);
      if (!people.passkeyLogin) throw new HttpError(404, NO_PASSKEYS);
      const result = people.passkeyLogin(await readJson(req, MAX_BODY_SIGNED_OUT), relyingParty(baseUrl(req)), clientAddress(req));
      if (result.error === 'throttled') throw new HttpError(429, 'Too many attempts. Try again in 15 minutes.', { 'Retry-After': String(result.retryAfter ?? 900) });
      if (result.error) throw new HttpError(401, result.message);
      return send(res, 200, { ok: true }, { 'Set-Cookie': sessionCookie(result.session, result.maxAge, baseUrl(req).startsWith('https://')) });
    }
    if (method === 'POST' && path === '/api/logout') {
      // The session ends on the server as well: a copy of the cookie is worth nothing after this.
      people.endSession(sessionOf(req));
      return send(res, 200, { ok: true }, { 'Set-Cookie': CLEAR_SESSION });
    }

    // --- joining with an invitation code ----------------------------------------
    // Answers with the new person's key, once. Nothing is signed in yet: the key is theirs
    // to save first.
    if (method === 'POST' && path === '/api/join' && people.multi) {
      sameOrigin(req);
      // consent must be exactly true: the box for health data on the join screen, ticked by
      // the person. It is stored with the moment and the version of the privacy statement.
      // email is where the person is reached about their account. A service for other
      // people (HOSTED=1) takes nobody in without one.
      const { code, name, consent, email = null } = await readJson(req, MAX_BODY_SIGNED_OUT);
      // A service for other people takes nobody in while there is no finished privacy
      // statement to agree to. The admin reads why in /api/health.
      if (hosted && legal.privacy().open_decisions !== 0) throw new HttpError(503, 'This server does not take new people yet: its privacy statement is not finished. Ask whoever runs it. Your invitation code was not used.');
      const result = people.join(code, name, clientAddress(req), Date.now(), { consent: consent === true ? legal.privacy().version : null, email, needEmail: hosted });
      if (result.error === 'throttled') throw new HttpError(429, 'Too many attempts. Try again later.', { 'Retry-After': String(result.retryAfter) });
      if (result.error === 'name') throw new HttpError(400, 'Give a name of 1 to 40 characters.');
      if (result.error === 'reserved') throw new HttpError(409, 'That name is kept for the admin of this server. Choose another name.');
      if (result.error === 'email') throw new HttpError(400, 'Give an e-mail address where you can be reached about your account, like name@example.com.');
      if (result.error === 'consent') throw new HttpError(400, 'Olna stores health data only with your consent. Tick the box to agree, or do not join.');
      if (result.error) throw new HttpError(401, 'This invitation code is wrong, used or has expired.');
      logger.info('a person joined', { people: people.serverSummary().people });
      return send(res, 201, { ok: true, name: result.user.name, key: result.key });
    }

    // --- a lost key: trade a reset code from the admin for a new key -------------------
    // Answers with the new key, once, to whoever holds the code. The key is made here; the
    // admin never sees it. Every session of the member ends, and the member's page says
    // from then on that the key was replaced.
    // Every agent key, send key and connected agent of the member ends too, unless the body
    // says "end_agents": false. A key is reset because it was lost or someone else had it,
    // and whoever had it may have made a key or approved an agent that would outlive the reset.
    if (method === 'POST' && path === '/api/reset') {
      if (!people.multi) throw new HttpError(404, 'This server has one person, who signs in with the owner key. It is saved on the server in data/owner-key.');
      sameOrigin(req);
      const { code, end_agents: endAgents = true } = await readJson(req, MAX_BODY_SIGNED_OUT);
      if (typeof endAgents !== 'boolean') throw new HttpError(400, 'end_agents must be true or false.');
      const result = people.redeemReset(code, clientAddress(req));
      if (result.error === 'throttled') throw new HttpError(429, 'Too many attempts. Try again later.', { 'Retry-After': String(result.retryAfter) });
      if (result.error) throw new HttpError(401, 'This reset code is wrong, used or has expired.');
      logger.info('a reset code was redeemed');
      return send(res, 200, { ok: true, name: result.user.name, key: result.key, ...(endAgents ? { ended: endAccess(result.user) } : {}) });
    }

    // --- agents signing in through OAuth ----------------------------------------
    if (await oauth.handle({ req, res, url, path, method, identify, need, readJson, sameOrigin })) return;

    // --- everything outside the core ------------------------------------------
    const ctx = {
      req, res, url, path, method, secrets, send, need, identify, readJson, sameOrigin, baseUrl, HttpError, hold, settle,
      // A write by an agent or a key, written to the activity log now rather than when the
      // answer is out, so the next request already counts it (memory.js). With undo: the ids
      // that take it back. The person's own writes are not logged.
      logWrite(entry) {
        if (!audit) return;
        record(audit.db, audit.reader, { ...audit, ...entry, outcome: 'ok', bytes: 0 });
        audit.logged = true;
      },
      // The caller's own database and keys. Null when the request carries no valid credentials.
      get db() {
        return identify(req).db;
      },
      get auth() {
        return identify(req).auth;
      },
      // Whose data a job or a consent belongs to; null on an install of one person.
      get owner() {
        return identify(req).user?.id ?? null;
      },
      multi: people.multi,
      // True while the caller is asked for consent for health data and has not given it.
      consentNeeded: () => consentNeeded(identify(req).user),
      acquireById: (id) => people.acquireById(id),
      // What stores a payload in this database, for work of the server's own.
      storeIn: (db) => (body, options) => sends.store(db, { body }, options, { patient: true }),
      startJob: (name, steps, options = {}) => {
        const job = startJob(name, steps, { ...options, owner: identify(req).user?.id ?? null, db: identify(req).db });
        hold(job.finished);
        return job;
      },
      listJobs: () => listJobs(identify(req).user?.id ?? null),
    };
    for (const extension of EXTENSIONS) if (await extension(ctx)) return;

    // --- the signed-in person: management ---------------------------------------
    if (path.startsWith('/api/')) {
      const { db, auth, grants, user } = need(identify(req), 'owner');
      if (method !== 'GET') sameOrigin(req);
      // The others that write have a body, and wait once it is read.
      if (method === 'DELETE') await settle();

      // key_changes: every time this member's key was replaced, newest first, and how:
      // "reset" with a reset code from the admin, "self" by the member. key_replaced is the
      // time of the latest one. Whoever got in with a reset code cannot take this away.
      if (method === 'GET' && path === '/api/me') {
        if (!user) return send(res, 200, { name: 'Owner', role: 'admin', consent: consentState(user) });
        // email: where this person is reached about their account. passkeys: how many they have.
        const mine = { name: user.name, role: user.role, consent: consentState(user), email: people.emailOf(user), passkeys: people.listPasskeys(user).length };
        if (user.role !== 'member') return send(res, 200, mine);
        const changes = people.keyChanges(user.id);
        // Only there when there is something to look at.
        return send(res, 200, changes.length ? { ...mine, key_replaced: changes[0].at, key_changes: changes } : mine);
      }

      // The address this person is reached at about their account. An empty one clears it,
      // except on a service for other people, where everyone has one.
      if (method === 'PUT' && path === '/api/account/email') {
        if (!user) throw new HttpError(404, 'This server has one person and keeps no e-mail address.');
        const { email } = await readJson(req, MAX_BODY_SIGNED_OUT);
        if (hosted && user.role === 'member' && (email == null || email === '')) throw new HttpError(400, 'This service needs an e-mail address to reach you about your account.');
        const kept = people.setEmail(user, email);
        if (kept === false) throw new HttpError(400, 'That is not an e-mail address. It looks like name@example.com.');
        return send(res, 200, { ok: true, email: kept });
      }

      // Passkeys of the signed-in person: the list, making one, removing one.
      if (path === '/api/passkeys' || path.startsWith('/api/passkeys/')) {
        if (!user) throw new HttpError(404, NO_PASSKEYS);
        const party = relyingParty(baseUrl(req));
        if (method === 'GET' && path === '/api/passkeys') return send(res, 200, { passkeys: people.listPasskeys(user) });
        if (method === 'POST' && path === '/api/passkeys/options') return send(res, 200, people.passkeyCreation(user, party));
        if (method === 'POST' && path === '/api/passkeys') {
          const sent = await readJson(req, MAX_BODY_SIGNED_OUT);
          const made = people.addPasskey(user, sent, party, { name: sent?.name, userAgent: req.headers['user-agent'] });
          if (made.error === 'full') throw new HttpError(409, 'You have ten passkeys here already. Remove one first.');
          if (made.error) throw new HttpError(400, made.message);
          return send(res, 201, { ok: true, passkey: made.passkey });
        }
        const one = /^\/api\/passkeys\/(\d+)$/.exec(path);
        if (method === 'DELETE' && one) {
          if (!people.removePasskey(user, one[1])) throw new HttpError(404, 'No such passkey.');
          return send(res, 200, { ok: true });
        }
        throw new HttpError(404, 'Not found.');
      }

      // A member replaces their own key. It asks for the key they have, so an open browser
      // tab is not enough. The new key is made here and shown once. Every session ends with
      // the old key; this browser gets a new one.
      if (method === 'POST' && path === '/api/account/key') {
        if (!user || user.role === 'admin') throw new HttpError(400, 'The admin signs in with the owner key of the server. node hale rotate shows how to replace it.');
        // With "end_agents": true every agent key, send key and connected agent ends as well.
        // Whoever signs in with a passkey may never have saved a key: they answer with the passkey.
        const { key, passkey, end_agents: endAgents = false } = await readJson(req, MAX_BODY_SIGNED_OUT);
        if (typeof endAgents !== 'boolean') throw new HttpError(400, 'end_agents must be true or false.');
        confirmIsYou(user, { key, passkey }, req, 'Nothing was changed.');
        const made = people.changeKey(user);
        const session = people.login(made.key, clientAddress(req));
        return send(res, 200, { ok: true, key: made.key, ...(endAgents ? { ended: endAccess(made.user) } : {}) }, { 'Set-Cookie': sessionCookie(session.session, session.maxAge, baseUrl(req).startsWith('https://')) });
      }

      // Someone who was here before consent was asked gives it once, on the screen the page
      // shows them. Taking it back is removing the account, so there is no call for that.
      if (method === 'POST' && path === '/api/consent') {
        const { consent } = await readJson(req, MAX_BODY_SIGNED_OUT);
        if (consent !== true) throw new HttpError(400, 'Olna stores health data only with your consent. Tick the box to agree.');
        if (!people.consentOf(user)) people.recordConsent(user, legal.privacy().version);
        return send(res, 200, { ok: true, consent: consentState(user) });
      }

      // A person removes their own account and everything stored for them. It asks for
      // their key again, so an open browser tab is not enough.
      if (method === 'DELETE' && path === '/api/account') {
        if (!user || user.role === 'admin') throw new HttpError(400, 'The admin account cannot be removed. To remove everything, delete the data folder of the server.');
        const { key, passkey } = await readJson(req, MAX_BODY_SIGNED_OUT);
        confirmIsYou(user, { key, passkey }, req, 'Nothing was removed.');
        people.removeUser(user.id);
        return send(res, 200, { ok: true }, { 'Set-Cookie': CLEAR_SESSION });
      }

      // --- the admin: who is on this server. Never what is in their data. ----------
      if (path.startsWith('/api/admin/')) {
        if (!people.multi) throw new HttpError(404, 'Not found.');
        if (user.role !== 'admin') throw new HttpError(403, 'Only the admin of this server can do this.');
        if (method === 'GET' && path === '/api/admin/users') return send(res, 200, { users: people.listPeople() });
        if (method === 'DELETE' && path === '/api/admin/users') {
          const { id } = await readJson(req);
          if (!Number.isInteger(id)) throw new HttpError(400, 'id must be the number of a person from the list.');
          const done = people.removeUser(id);
          if (done === 'admin') throw new HttpError(400, 'The admin cannot be removed.');
          if (!done) throw new HttpError(404, 'There is no such person.');
          return send(res, 200, { ok: true });
        }
        // A member lost their key: a reset code, shown once, that works once within 24 hours.
        // The admin never gets a key. Whoever redeems the code on the sign-in screen gets
        // the new key from the server. An admin who redeems it themselves does get in; the
        // member is then locked out and sees on their page that the key was replaced.
        if (method === 'POST' && path === '/api/admin/users/reset') {
          const { id } = await readJson(req);
          if (!Number.isInteger(id)) throw new HttpError(400, 'id must be the number of a person from the list.');
          const made = people.createReset(id);
          if (made === 'admin') throw new HttpError(400, 'The admin signs in with the owner key of the server. node hale rotate shows how to replace it.');
          if (!made) throw new HttpError(404, 'There is no such person.');
          logger.info('a reset code was made for a member');
          return send(res, 201, { ok: true, id: made.id, name: made.name, code: made.code, expires: made.expires });
        }
        if (method === 'DELETE' && path === '/api/admin/users/reset') {
          const { id } = await readJson(req);
          if (!Number.isInteger(id) || !people.withdrawReset(id)) throw new HttpError(404, 'There is no reset code to withdraw.');
          return send(res, 200, { ok: true });
        }
        if (method === 'GET' && path === '/api/admin/invitations') return send(res, 200, { invitations: people.listInvitations() });
        if (method === 'POST' && path === '/api/admin/invitations') {
          const made = people.createInvitation();
          return send(res, 201, { ...made, link: `${baseUrl(req)}/#join=${made.code}` });
        }
        if (method === 'DELETE' && path === '/api/admin/invitations') {
          const { id } = await readJson(req);
          if (!Number.isInteger(id) || !people.deleteInvitation(id)) throw new HttpError(404, 'There is no such invitation.');
          return send(res, 200, { ok: true });
        }
        throw new HttpError(404, 'Not found.');
      }

      // What an open page asks every moment: another "revision" says there may be something
      // new, the same one that there is not. What changes by itself as time passes, such as a
      // source that goes quiet, is not in it, except for the day.
      if (method === 'GET' && path === '/api/changes') {
        const jobs = listJobs(user?.id ?? null).map((j) => `${j.id}${j.status}`);
        return send(res, 200, { revision: createHash('sha256').update([db.revision(), today(db), ...jobs].join(' ')).digest('base64url').slice(0, 22) });
      }

      if (method === 'GET' && path === '/api/status') {
        const coverage = db.all('SELECT metric, COUNT(*) AS days, MIN(day) AS first, MAX(day) AS last FROM daily GROUP BY metric ORDER BY metric');
        const w = db.get('SELECT COUNT(*) AS n, MIN(day) AS first, MAX(day) AS last FROM workouts');
        return send(res, 200, {
          base_url: baseUrl(req),
          reach: reachOf(baseUrl(req)),
          last_sync: db.getSetting('last_sync', null),
          coverage,
          workouts: w,
          tokens: auth.listTokens(),
          // Agents that signed in through OAuth, and whether a key may still be part of a link.
          agents: ((on, setup) => grants.list().map((a) => ({ ...a, always_on: on[a.id] ?? null, setup: on[a.id] ? setup[a.id] ?? null : null })))(alwaysOn(db, auth), setupOf(db)),
          // The areas an agent or a key can be allowed to read, with their names, and what
          // it can be allowed to write (named write:<area>).
          areas: areaList(),
          writes: writeList(),
          key_in_link: db.getSetting('key_in_link', 'on'),
          targets: getTargets(db),
          ios_app_url: iosAppUrl,
          schema_version: db.getSetting('schema_version', null),
          retention_days: db.getSetting('retention_days', null),
          retention_confirmed: retentionConfirmed(db),
          raw_storage: db.getSetting('raw_storage', 'on'),
          sources: db.all('SELECT id, provider, name, device_type, device_model, manufacturer, software, app_id, first_seen, last_seen FROM sources ORDER BY provider, name'),
          sync: syncStatus(db),
          // The days the person switched to another device, for the charts.
          switches: listSwitches(db),
          archive: {
            ...readingTotals(db),
            events: db.get('SELECT COUNT(*) AS n FROM events').n,
            raw_payloads: db.get('SELECT COUNT(*) AS n FROM raw').n,
            raw_bytes: db.get('SELECT COALESCE(SUM(LENGTH(payload)), 0) AS n FROM raw').n,
          },
        });
      }
      // How the server itself is doing, with what needs attention spelled out.
      if (method === 'GET' && path === '/api/health') {
        // A member sees their own data only; the disk and the number of people are the admin's.
        const isAdmin = !user || user.role === 'admin';
        const report = healthReport({ db, dataDir: dataDir || tmpdir(), file: db.path, version: VERSION, owner: user?.id ?? null, disk: isAdmin });
        // Whoever runs a hosted server hears it while the privacy statement is unfinished.
        if (isAdmin && hosted) {
          const privacy = legal.privacy();
          report.privacy = privacy;
          if (privacy.open_decisions !== 0) {
            report.problems.push(privacy.too_large ? 'The privacy statement is too large to serve: docs/privacy.md is over 512 KB. Nobody can join until it is a page again.' : privacy.open_decisions == null ? 'The privacy statement is missing: docs/privacy.md was not found. Nobody can join until it is there.' : `The privacy statement still has open decisions (${privacy.open_decisions}). Nobody can join until every [DECISION] in docs/privacy.md is filled in.`);
            report.ok = false;
          }
        }
        return send(res, 200, people.multi && isAdmin ? { ...report, server: people.serverSummary() } : report);
      }
      if (method === 'GET' && path === '/api/sync-runs') {
        const limit = Math.min(Math.max(Math.floor(Number(url.searchParams.get('limit')) || 50), 1), 500);
        const provider = url.searchParams.get('provider');
        const rows = provider
          ? db.all('SELECT * FROM sync_runs WHERE provider = ? ORDER BY id DESC LIMIT ?', provider, limit)
          : db.all('SELECT * FROM sync_runs ORDER BY id DESC LIMIT ?', limit);
        return send(res, 200, { runs: rows.map((r) => ({ ...r, received: JSON.parse(r.received) })) });
      }
      // Everything about the user as JSON lines, gzipped: the way out that needs no Hale.
      if (method === 'GET' && path === '/api/export') {
        res.writeHead(200, { ...SECURITY_HEADERS, 'Cache-Control': 'no-store', 'Content-Type': 'application/gzip', 'Content-Disposition': 'attachment; filename="hale-export.ndjson.gz"' });
        // pipeline, not pipe: a row that cannot be read ends the download instead of the server.
        pipeline(Readable.from(exportLines(db, { raw: url.searchParams.get('raw') === '1' })), createGzip(), res, (err) => {
          if (err) logger.error('export stopped', { reason: err.message });
        });
        return;
      }
      // A consistent copy of the database file itself, for backups.
      if (method === 'GET' && path === '/api/backup') {
        const dir = mkdtempSync(join(tmpdir(), 'hale-backup-'));
        const file = join(dir, 'hale.db');
        const clean = () => rmSync(dir, { recursive: true, force: true });
        try {
          snapshot(db, file);
        } catch (err) {
          clean();
          throw err;
        }
        res.writeHead(200, { ...SECURITY_HEADERS, 'Cache-Control': 'no-store', 'Content-Type': 'application/vnd.sqlite3', 'Content-Disposition': 'attachment; filename="hale.db"' });
        createReadStream(file).on('close', clean).on('error', () => res.destroy()).pipe(res);
        return;
      }
      // How long readings are kept. Older detail is removed once a day; the day values stay.
      if (method === 'PUT' && path === '/api/retention') {
        // A number of days needs "confirm": true, because what it removes does not come back.
        const { days, confirm } = await readJson(req);
        return send(res, 200, { ok: true, retention_days: setRetention(db, days, { confirm }) });
      }
      // Turning it off keeps the payloads stored so far, unless "remove": true is sent along:
      // then they are removed for good, and nothing can be read again from them.
      if (method === 'PUT' && path === '/api/raw-storage') {
        const { enabled, remove } = await readJson(req);
        if (typeof enabled !== 'boolean') throw new HttpError(400, 'enabled must be true or false.');
        if (remove != null && (remove !== true || enabled)) throw new HttpError(400, 'remove can only be true, together with "enabled": false.');
        db.setSetting('raw_storage', enabled ? 'on' : 'off');
        return send(res, 200, { ok: true, raw_storage: enabled ? 'on' : 'off', ...(remove ? { removed: removeRaw(db) } : {}) });
      }
      if (method === 'PUT' && path === '/api/key-in-link') {
        const { enabled } = await readJson(req);
        if (typeof enabled !== 'boolean') throw new HttpError(400, 'enabled must be true or false.');
        db.setSetting('key_in_link', enabled ? 'on' : 'off');
        return send(res, 200, { ok: true, key_in_link: enabled ? 'on' : 'off' });
      }
      if (method === 'DELETE' && path === '/api/tokens') {
        return send(res, 200, { ok: true, revoked: auth.revokeAllTokens() + grants.revokeAll() });
      }
      if (method === 'POST' && path === '/api/pairing') {
        const { code, expires_in } = auth.createPairing();
        const server = phoneUrl(req);
        return send(res, 201, { code, expires_in, server, reach: reachOf(server), link: `hale://pair?s=${encodeURIComponent(server)}&c=${code}` });
      }
      if (method === 'POST' && path === '/api/tokens') {
        const { name, scope, limited_to: limitedTo, areas, writes } = await readJson(req);
        if (scope !== 'read' && scope !== 'write') throw new HttpError(400, 'scope must be "read" or "write".');
        let limits = null;
        let allowed = null;
        let writing = [];
        try {
          if (limitedTo != null) limits = checkLimits(limitedTo);
          if (areas != null) allowed = checkAreas(areas);
          writing = checkWrites(writes);
        } catch (err) {
          throw new HttpError(400, err.message);
        }
        if (writing.length && (scope !== 'read' || limits)) throw new HttpError(400, 'Only a key for an agent can be allowed to write: writes goes with scope "read", and not with limited_to.');
        if (limits && scope !== 'read') throw new HttpError(400, 'Only a read key can be limited: limited_to goes with scope "read".');
        if (allowed && scope !== 'read') throw new HttpError(400, 'Only a read key can be limited: areas goes with scope "read".');
        if (limits && allowed) throw new HttpError(400, 'Send areas for an agent key, or limited_to for a key for a website, not both.');
        return send(res, 201, auth.createToken(name, scope, { limitedTo: limits, areas: allowed, writes: writing }));
      }
      const tokenId = /^\/api\/tokens\/(\d+)$/.exec(path)?.[1];
      if (method === 'DELETE' && tokenId) {
        if (!auth.revokeToken(Number(tokenId))) throw new HttpError(404, 'Token not found.');
        return send(res, 200, { ok: true });
      }
      // What a read key may read: { "areas": [...] | "all" } for an agent key, { "limited_to":
      // [...] } for a key made for a website. It counts from the key's next request.
      if (method === 'PUT' && tokenId) {
        const body = await readJson(req);
        if (!body || typeof body !== 'object' || Array.isArray(body)) throw new HttpError(400, 'Send areas, or limited_to for a key made for a website.');
        let changed;
        try {
          changed = auth.limitToken(Number(tokenId), { areas: body.areas, limitedTo: body.limited_to, writes: body.writes });
        } catch (err) {
          throw new HttpError(400, err.message);
        }
        if (!changed) throw new HttpError(404, 'There is no such read key.');
        return send(res, 200, { ok: true, token: changed });
      }
      // What agents and keys read, newest first. ?who=a3 for one agent, ?who=5 for one key.
      if (method === 'GET' && path === '/api/activity') {
        const q = url.searchParams;
        const whoId = q.get('who');
        if (whoId != null && !/^a?\d{1,12}$/.test(whoId)) throw new HttpError(400, 'who must be the id of an agent (a3) or a key (5), as node hale links shows them.');
        // A key's number can be given again once the newest key is revoked. Its rows start when it was made.
        const key = whoId && !whoId.startsWith('a') ? auth.listTokens().find((t) => t.id === Number(whoId)) : null;
        const before = q.get('before') != null ? Number(q.get('before')) : null;
        return send(res, 200, { entries: listActivity(db, { who: whoId, since: key?.created ?? null, before: Number.isInteger(before) ? before : null, limit: q.get('limit') ?? 50 }) });
      }
      // What an agent asked to be allowed with a link (step-up): shown, then decided, by the
      // person whose agent it is. { id } from ?r= in the link.
      if (method === 'POST' && (path === '/api/approvals/show' || path === '/api/approvals/decide')) {
        const site = req.headers['sec-fetch-site'];
        if (site && site !== 'same-origin') throw new HttpError(403, 'Cross-origin request refused.');
        const body = await readJson(req);
        const asked = typeof body?.id === 'string' ? approvals.get(body.id) : null;
        // Another person's link is not found, the same as one that ran out.
        if (!asked || asked.expires <= Date.now() || asked.person !== personOf(user)) throw new HttpError(404, 'This approval link has expired or is not yours. Ask the agent again.');
        const { areas: addAreas, writes: addWrites } = scopeParts(asked.scopes);
        const still = asked.kind === 'agent' ? grants.list().find((g) => g.id === asked.ref) : auth.listTokens().find((t) => t.id === asked.ref && t.scope === 'read' && !t.limited_to);
        if (!still) throw new HttpError(404, `${asked.name} is no longer connected.`);
        const items = [...areaList().filter((i) => addAreas.includes(i.area)), ...writeList().filter((i) => addWrites.includes(i.area.slice(6)))];
        if (path === '/api/approvals/show') return send(res, 200, { name: still.name, kind: asked.kind, items: items.map((i) => ({ ...i, checked: true })) });
        approvals.delete(body.id);
        if (body.approve !== true) {
          if (asked.kind === 'agent') grants.decline(asked.ref, asked.scopes);
          return send(res, 200, { ok: true, approved: false });
        }
        if (asked.kind === 'agent') grants.widen(asked.ref, { areas: addAreas, writes: addWrites });
        else {
          const reads = still.areas == null ? undefined : AREAS.filter((a) => still.areas.includes(a) || addAreas.includes(a));
          auth.limitToken(asked.ref, { areas: reads, writes: WRITE_AREAS.filter((w) => (still.writes ?? []).includes(w) || addWrites.includes(w)) });
        }
        return send(res, 200, { ok: true, approved: true });
      }
      // Undoes a write an agent or a key made: the id of its line in the activity log.
      const undoId = /^\/api\/activity\/(\d{1,12})\/undo$/.exec(path)?.[1];
      if (method === 'POST' && undoId) {
        try {
          return send(res, 200, { ok: true, done: undoActivity(db, Number(undoId)) });
        } catch (err) {
          if (err instanceof RangeError) throw new HttpError(/There is no line/.test(err.message) ? 404 : 409, err.message);
          throw err;
        }
      }
      if (method === 'PUT' && path === '/api/targets') return send(res, 200, setTargets(db, await readJson(req)));
      if (method === 'DELETE' && path === '/api/data') {
        eraseData(db);
        return send(res, 200, { ok: true });
      }
    }

    throw new HttpError(404, 'Not found.');
  }

  // The path of a request as it may appear in a log: never the part that can hold a key.
  const safePath = (req) => new URL(req.url, 'http://local').pathname.split('/').slice(0, 3).join('/').replace(/(?:hale|vt)_[a-z]+_[\w-]+/, 'hale_***');
  const accessLog = process.env.ACCESS_LOG || 'slow';

  async function handler(req, res) {
    const began = Date.now();
    res.on('finish', () => {
      const ms = Date.now() - began;
      if (accessLog === 'all' || (accessLog !== 'off' && ms >= SLOW_MS)) {
        logger.log(ms >= SLOW_MS ? 'warn' : 'info', ms >= SLOW_MS ? 'slow request' : 'request', { method: req.method, path: safePath(req), status: res.statusCode, ms });
      }
    });
    try {
      await route(req, res);
    } catch (err) {
      if (res.headersSent) return res.destroy();
      if (err instanceof HttpError) return send(res, err.status, { ok: false, error: err.message }, err.headers);
      // A limit of the memory (memory.js) was reached: 429, so a client knows to wait.
      if (err instanceof RangeError && err.status === 429) return send(res, 429, { ok: false, error: err.message });
      if (err instanceof IngestError || err instanceof RangeError) return send(res, 400, { ok: false, error: err.message });
      // Never log the URL: MCP paths can contain a token.
      logger.error('request failed', { method: req.method, path: safePath(req), reason: err.message });
      if (dev) console.error(err);
      send(res, 500, { ok: false, error: 'The server could not finish this request. Try again. If it keeps happening, look in the log of the server.' });
    }
  }
  // For work that is not a request, such as the hourly fetch: user is a row from the list of
  // people, or null on an install of one person.
  handler.consentNeeded = (user) => consentNeeded(user);
  return handler;
}
