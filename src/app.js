import { existsSync, readFileSync } from 'node:fs';
import { networkInterfaces } from 'node:os';
import { fileURLToPath } from 'node:url';
import { buildBriefing, getTargets, setTargets } from './briefing.js';
import { ingest, IngestError } from './ingest.js';
import { handleMcp } from './mcp.js';
import { openapi } from './openapi.js';
import { clampDays, metricsTable, today, workouts } from './query.js';
import { addDays } from './time.js';

const MAX_BODY = 32 * 1024 * 1024;
// Sign-in and pairing are open to anyone, so they read only a few bytes.
const MAX_BODY_SIGNED_OUT = 4096;
const PUBLIC_DIR = fileURLToPath(new URL('../public/', import.meta.url));
const STATIC = {
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/app.js': ['app.js', 'text/javascript; charset=utf-8'],
  '/import.js': ['import.js', 'text/javascript; charset=utf-8'],
  '/qr.js': ['qr.js', 'text/javascript; charset=utf-8'],
  '/style.css': ['style.css', 'text/css; charset=utf-8'],
  '/icon.svg': ['icon.svg', 'image/svg+xml'],
};
const SECURITY_HEADERS = {
  'Content-Security-Policy':
    "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'X-Frame-Options': 'DENY',
};

class HttpError extends Error {
  constructor(status, message, headers) {
    super(message);
    this.status = status;
    this.headers = headers;
  }
}

function readBody(req, limit) {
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
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

async function readJson(req, limit = MAX_BODY) {
  const text = await readBody(req, limit);
  if (text.trim() === '') return {};
  try {
    return JSON.parse(text);
  } catch {
    throw new HttpError(400, 'Request body is not valid JSON.');
  }
}

const isLoopback = (host) => host === 'localhost' || host === '[::1]' || /^127\./.test(host);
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

export function createApp({ db, auth, publicUrl = null, iosAppUrl = null, dev = false }) {
  const baseUrl = (req) => {
    if (publicUrl) return publicUrl.replace(/\/+$/, '');
    const proto = String(req.headers['x-forwarded-proto'] || 'http').split(',')[0].trim() === 'https' ? 'https' : 'http';
    return `${proto}://${req.headers.host}`;
  };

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

  const identify = (req, pathToken) => {
    // Some agent platforms add "Bearer" themselves and some send the value as typed, so the
    // key is whatever comes last: "Bearer <key>", "Bearer Bearer <key>" and "<key>" all work.
    const bearer = /(\S+)\s*$/.exec(req.headers.authorization || '')?.[1];
    const token = auth.checkToken(pathToken || bearer);
    const cookie = /(?:^|;\s*)hale_session=([^;]+)/.exec(req.headers.cookie || '')?.[1];
    return { owner: auth.validSession(cookie), token };
  };

  const need = (who, kind) => {
    if (kind === 'owner' && who.owner) return;
    if (kind !== 'owner' && (who.owner || who.token?.scope === kind)) return;
    if (who.token) throw new HttpError(403, `This token has "${who.token.scope}" access; this endpoint needs "${kind}".`);
    throw new HttpError(401, 'Authentication required.', { 'WWW-Authenticate': 'Bearer realm="hale"' });
  };

  // Cookie-authenticated writes must come from this site itself.
  const sameOrigin = (req) => {
    const origin = req.headers.origin;
    if (!origin) return;
    let host = null;
    try {
      host = new URL(origin).host;
    } catch {}
    const own = [req.headers.host, req.headers['x-forwarded-host'], publicUrl && new URL(publicUrl).host];
    if (!host || !own.includes(host)) throw new HttpError(403, 'Cross-origin request refused.');
  };

  const send = (res, status, body, headers = {}) => {
    const payload = body == null ? '' : typeof body === 'string' ? body : JSON.stringify(body);
    res.writeHead(status, {
      ...SECURITY_HEADERS,
      'Cache-Control': 'no-store',
      ...(body != null && typeof body !== 'string' ? { 'Content-Type': 'application/json; charset=utf-8' } : {}),
      ...headers,
    });
    res.end(payload);
  };

  async function route(req, res) {
    const url = new URL(req.url, 'http://local');
    const path = url.pathname;
    const method = req.method;

    if (method === 'GET' && STATIC[path]) {
      const [file, type] = STATIC[path];
      return send(res, 200, readFileSync(PUBLIC_DIR + file, 'utf8'), { 'Content-Type': type, 'Cache-Control': 'no-cache' });
    }
    if (method === 'GET' && path === '/healthz') return send(res, 200, { ok: true });
    if (method === 'GET' && path === '/openapi.json') return send(res, 200, openapi(baseUrl(req)));

    // --- agents: MCP -------------------------------------------------------
    const mcp = /^\/mcp(?:\/([^/]+))?\/?$/.exec(path);
    if (mcp) {
      // The same link also answers anything that simply opens it (a browser, curl, an agent that
      // fetches pages) with the briefing as text. MCP clients ask for an event stream here.
      if (method === 'GET' && !/text\/event-stream/i.test(req.headers.accept || '')) {
        need(identify(req, mcp[1]), 'read');
        const text = buildBriefing(db, { date: url.searchParams.get('date') ?? undefined }).text;
        return send(res, 200, `${text}\n`, { 'Content-Type': 'text/plain; charset=utf-8' });
      }
      if (method !== 'POST') return send(res, 405, { error: 'This MCP endpoint is stateless; use POST.' }, { Allow: 'GET, POST' });
      need(identify(req, mcp[1]), 'read');
      const out = handleMcp(db, await readJson(req));
      return out == null ? send(res, 202, null) : send(res, 200, out);
    }

    // --- sources: ingest ---------------------------------------------------
    // Like the agent link, the key may be part of the address, for sources that cannot set a header.
    const source = /^\/(?:api\/)?ingest(?:\/([^/]+))?\/?$/.exec(path);
    if (method === 'POST' && source) {
      const who = identify(req, source[1]);
      need(who, 'write');
      if (!who.token) sameOrigin(req);
      return send(res, 200, ingest(db, await readJson(req)));
    }

    // --- agents: REST ------------------------------------------------------
    if (method === 'GET' && path === '/api/briefing') {
      need(identify(req), 'read');
      return send(res, 200, buildBriefing(db, { date: url.searchParams.get('date') ?? undefined }));
    }
    if (method === 'GET' && path === '/api/metrics') {
      need(identify(req), 'read');
      const q = url.searchParams;
      return send(
        res,
        200,
        metricsTable(db, {
          metrics: q.get('metrics')?.split(',').map((s) => s.trim()).filter(Boolean),
          days: q.get('days') ?? undefined,
          group: q.get('group') ?? undefined,
          end: q.get('end') ?? undefined,
        }),
      );
    }
    if (method === 'GET' && path === '/api/workouts') {
      need(identify(req), 'read');
      const to = today(db);
      const from = addDays(to, -(clampDays(url.searchParams.get('days'), 14) - 1));
      return send(res, 200, { from, to, workouts: workouts(db, from, to) });
    }

    // --- phone app: trade a pairing code for a write-only token --------------
    if (method === 'POST' && path === '/api/pair') {
      const { code, name } = await readJson(req, MAX_BODY_SIGNED_OUT);
      const result = auth.redeemPairing(code, name);
      if (result.error === 'throttled') throw new HttpError(429, 'Too many attempts. Create a new pairing code and try again later.');
      if (result.error) throw new HttpError(401, 'This pairing code is wrong or has expired.');
      return send(res, 200, { ok: true, token: result.token, server: baseUrl(req) });
    }

    // --- owner: sign-in ----------------------------------------------------
    if (method === 'POST' && path === '/api/login') {
      sameOrigin(req);
      const { key } = await readJson(req, MAX_BODY_SIGNED_OUT);
      const client = String(req.headers['x-forwarded-for'] || '').split(',').pop().trim() || req.socket.remoteAddress || 'unknown';
      const result = auth.login(key, client);
      if (result.error === 'throttled') throw new HttpError(429, 'Too many attempts. Try again in 15 minutes.');
      if (result.error) throw new HttpError(401, 'Wrong owner key.');
      const secure = baseUrl(req).startsWith('https://') ? '; Secure' : '';
      return send(res, 200, { ok: true }, { 'Set-Cookie': `hale_session=${result.session}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${result.maxAge}${secure}` });
    }
    if (method === 'POST' && path === '/api/logout') {
      return send(res, 200, { ok: true }, { 'Set-Cookie': 'hale_session=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0' });
    }

    // --- owner: management -------------------------------------------------
    if (path.startsWith('/api/')) {
      const who = identify(req);
      need(who, 'owner');
      if (method !== 'GET') sameOrigin(req);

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
          targets: getTargets(db),
          ios_app_url: iosAppUrl,
        });
      }
      if (method === 'POST' && path === '/api/pairing') {
        const { code, expires_in } = auth.createPairing();
        const server = phoneUrl(req);
        return send(res, 201, { code, expires_in, server, reach: reachOf(server), link: `hale://pair?s=${encodeURIComponent(server)}&c=${code}` });
      }
      if (method === 'POST' && path === '/api/tokens') {
        const { name, scope } = await readJson(req);
        if (scope !== 'read' && scope !== 'write') throw new HttpError(400, 'scope must be "read" or "write".');
        return send(res, 201, auth.createToken(name, scope));
      }
      const tokenId = /^\/api\/tokens\/(\d+)$/.exec(path)?.[1];
      if (method === 'DELETE' && tokenId) {
        if (!auth.revokeToken(Number(tokenId))) throw new HttpError(404, 'Token not found.');
        return send(res, 200, { ok: true });
      }
      if (method === 'PUT' && path === '/api/targets') return send(res, 200, setTargets(db, await readJson(req)));
      if (method === 'DELETE' && path === '/api/data') {
        db.tx(() => {
          for (const table of ['samples', 'workouts', 'daily']) db.run(`DELETE FROM ${table}`);
          db.run("DELETE FROM settings WHERE key IN ('last_sync', 'last_tz', 'data_until')");
        });
        return send(res, 200, { ok: true });
      }
    }

    throw new HttpError(404, 'Not found.');
  }

  return async function handler(req, res) {
    try {
      await route(req, res);
    } catch (err) {
      if (res.headersSent) return res.destroy();
      if (err instanceof HttpError) return send(res, err.status, { ok: false, error: err.message }, err.headers);
      if (err instanceof IngestError || err instanceof RangeError) return send(res, 400, { ok: false, error: err.message });
      // Never log the URL: MCP paths can contain a token.
      console.error(`[error] ${req.method} ${new URL(req.url, 'http://local').pathname.split('/').slice(0, 3).join('/').replace(/(?:hale|vt)_[rw]_[\w-]+/, 'hale_***')}:`, dev ? err : err.message);
      send(res, 500, { ok: false, error: 'Internal error.' });
    }
  };
}
