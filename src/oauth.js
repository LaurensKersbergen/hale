// What OAuth sign-in for agents stores, and the rules it checks. No HTTP in here: the
// addresses are in routes/oauth.js.
//
// A grant is one agent that one person approved. It lives in that person's own database,
// next to their other keys, so it reaches their file and no other. Its tokens are kept as
// hashes. An access token works for an hour. A refresh token works once: trading it in gives
// a new pair, and a refresh token that shows up a second time ends the whole grant.
import { createHash, randomBytes } from 'node:crypto';
import { safeEqual, sha256, tidy } from './auth.js';
import { AREAS, SCOPE_ALL, WRITE_AREAS, checkAreas, checkWrites, grantedAreas, grantedWrites, scopeOf, writeScope } from './permissions.js';

// Scopes as a list, and back. declined holds what the person said no to.
const scopeList = (text) => (typeof text === 'string' ? text.split(/\s+/).filter(Boolean) : []);
// Every scope a grant can hold, one by one: "read" stands for each read:<area>.
const eachScope = (scope) => {
  const parts = scopeList(scope);
  return [...(parts.includes(SCOPE_ALL) ? AREAS.map((a) => `read:${a}`) : parts.filter((p) => p.startsWith('read:'))), ...WRITE_AREAS.map(writeScope).filter((w) => parts.includes(w))];
};

export const ACCESS_TTL = 3600;
export const REFRESH_TTL = 60 * 86400;
export const CODE_TTL = 60;
// What a 401 asks for: everything. The person then ticks what this agent may read.
export const SCOPE = 'read';
export const ACCESS_RE = /^hale_at_[A-Za-z0-9_-]{43}$/;
export const REFRESH_RE = /^hale_rt_[A-Za-z0-9_-]{43}$/;
const CLIENT_ID_RE = /^hale_c_[A-Za-z0-9_-]{22}$/;
// RFC 7636: 43 to 128 characters from a small alphabet, for the verifier and the challenge.
const PKCE_RE = /^[A-Za-z0-9._~-]{43,128}$/;
const MAX_CLIENTS = 1000;
// One client may list a few addresses, and together they stay short: registering is open to
// anyone, so what one registration can store is small.
const MAX_REDIRECT_URIS = 10;
const MAX_REDIRECT_CHARS = 2000;
// A client that was never approved is forgotten after a day.
export const UNUSED_CLIENT_TTL = 86400;
// A client that just registered, or that a signed-in person is looking at, is not pushed out
// by newer registrations: someone may be in the middle of signing in with it.
const NEW_CLIENT_GRACE = 600;
const SEEN_CLIENT_GRACE = 3600;
// How many clients that nobody approved one address may have in the list at once. Without it
// a flood from a few addresses fills every place, and no new app can register.
export const MAX_UNAPPROVED_PER_ADDRESS = 20;

// What counts as one address for that limit. A network hands out a whole IPv6 /64 to one
// customer, so all of it is one address here; an IPv4 address written as IPv6 is the IPv4 one.
export function addressGroup(address) {
  const a = String(address ?? '').toLowerCase().replace(/^\[|\]$/g, '').replace(/%.*$/, '').slice(0, 64);
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(a);
  if (mapped) return mapped[1];
  if (!a.includes(':')) return a;
  const [head, tail] = a.split('::');
  const left = head ? head.split(':') : [];
  const right = tail ? tail.split(':') : [];
  const groups = tail === undefined ? left : [...left, ...Array(Math.max(0, 8 - left.length - right.length)).fill('0'), ...right];
  return `${groups.slice(0, 4).map((g) => g.replace(/^0+(?=.)/, '')).join(':')}::/64`;
}

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

const parse = (value) => {
  try {
    return typeof value === 'string' && value.length <= 2000 ? new URL(value) : null;
  } catch {
    return null;
  }
};

export const isLoopbackRedirect = (uri) => {
  const url = parse(uri);
  return Boolean(url) && url.protocol === 'http:' && LOOPBACK_HOSTS.has(url.hostname);
};

// A redirect address is HTTPS, or plain HTTP to this same computer. Nothing else: not a
// fragment, not a name and password, not a scheme a browser would run. It has to be written
// as "https://host/...", the way a URL parser writes it: no spaces or control characters, no
// backslash, no missing slashes. A parser repairs those, and a browser may repair them
// differently.
export function validRedirectUri(uri) {
  const url = parse(uri);
  if (!url || url.hash || uri.includes('#') || url.username || url.password) return false;
  if (/[\u0000-\u0020\u007f-\u009f\\]/.test(uri)) return false;
  const start = `${url.protocol}//${url.host}`;
  if (!uri.startsWith(start) || !/^(?:$|[/?])/.test(uri.slice(start.length))) return false;
  return url.protocol === 'https:' || isLoopbackRedirect(uri);
}

// The address has to be one the client registered, character for character. One exception,
// from OAuth 2.1: an app on this same computer may use any port, because it takes whichever
// port is free at that moment.
export function redirectAllowed(registered, given) {
  if (typeof given !== 'string' || !validRedirectUri(given)) return false;
  if (registered.includes(given)) return true;
  if (!isLoopbackRedirect(given)) return false;
  const portless = (uri) => {
    const url = new URL(uri);
    return `${url.hostname}|${url.pathname}|${url.search}`;
  };
  return registered.some((uri) => isLoopbackRedirect(uri) && portless(uri) === portless(given));
}

// The name of what a token is for, written one way: no fragment, no query, no slash at the
// end. Null for anything that is not such an address.
export function canonicalResource(value) {
  const url = parse(value);
  if (!url || !/^https?:$/.test(url.protocol) || url.hash || url.search || url.username || url.password) return null;
  return `${url.origin}${url.pathname.replace(/\/+$/, '')}`;
}

export const validChallenge = (value) => typeof value === 'string' && PKCE_RE.test(value);

// True when the verifier is the one the challenge was made from (S256).
export function pkceMatches(verifier, challenge) {
  if (typeof verifier !== 'string' || !PKCE_RE.test(verifier)) return false;
  return safeEqual(createHash('sha256').update(verifier).digest('base64url'), challenge);
}

// The name an app gives itself is shown to the person who approves it, so it is plain text:
// no control characters, and none of the characters that hide or turn the text around them.
const cleanName = (name) => tidy(name).slice(0, 80);

// What a client says about itself, checked. Used for a registration and for a client
// metadata document alike.
//   { name, redirectUris } | { error, description }
export function readClientMetadata(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return { error: 'invalid_client_metadata', description: 'The client metadata must be a JSON object.' };
  const uris = body.redirect_uris;
  if (!Array.isArray(uris) || uris.length === 0 || uris.length > MAX_REDIRECT_URIS) return { error: 'invalid_redirect_uri', description: `redirect_uris must list 1 to ${MAX_REDIRECT_URIS} addresses.` };
  if (!uris.every(validRedirectUri)) return { error: 'invalid_redirect_uri', description: 'Every redirect address must be written as https://host/..., or http:// to localhost, 127.0.0.1 or [::1], and have no fragment.' };
  if (uris.join('').length > MAX_REDIRECT_CHARS) return { error: 'invalid_redirect_uri', description: `The redirect addresses together must stay under ${MAX_REDIRECT_CHARS} characters.` };
  if (body.client_name !== undefined && body.client_name !== null && typeof body.client_name !== 'string') return { error: 'invalid_client_metadata', description: 'client_name must be text.' };
  if (body.grant_types !== undefined && !(Array.isArray(body.grant_types) && body.grant_types.includes('authorization_code'))) return { error: 'invalid_client_metadata', description: 'grant_types must include authorization_code.' };
  if (body.response_types !== undefined && !(Array.isArray(body.response_types) && body.response_types.includes('code'))) return { error: 'invalid_client_metadata', description: 'response_types must include code.' };
  return { name: cleanName(body.client_name) || 'An app without a name', redirectUris: [...uris] };
}

// --- clients that registered themselves -----------------------------------------------------
// One list for the whole server: in system.db when several people share it, otherwise in the
// one database there is. q is { get, all, run } on that database. A client is not a secret
// and gives no access; a person still has to approve it.
export function createClients(q) {
  q.run(`CREATE TABLE IF NOT EXISTS oauth_clients (
    seq           INTEGER PRIMARY KEY AUTOINCREMENT, -- the order they registered in
    client_id     TEXT NOT NULL UNIQUE,
    name          TEXT NOT NULL,
    redirect_uris TEXT NOT NULL,              -- JSON list
    created       INTEGER NOT NULL,
    approved      INTEGER NOT NULL DEFAULT 0, -- 1 once a signed-in person approved it
    seen          INTEGER,                    -- when a signed-in person last looked at a request of it
    address       TEXT NOT NULL DEFAULT ''    -- where it registered from (addressGroup)
  )`);
  // The list of a version before this one has no "seen" or "address" yet.
  const has = (name) => q.all('PRAGMA table_info(oauth_clients)').some((column) => column.name === name);
  if (!has('seen')) q.run('ALTER TABLE oauth_clients ADD COLUMN seen INTEGER');
  if (!has('address')) q.run("ALTER TABLE oauth_clients ADD COLUMN address TEXT NOT NULL DEFAULT ''");
  const seconds = (ms) => Math.floor(ms / 1000);
  // A client nobody approved goes a day after it registered, or a day after a signed-in
  // person last looked at it.
  const expire = (at) => q.run('DELETE FROM oauth_clients WHERE approved = 0 AND created <= ? AND (seen IS NULL OR seen <= ?)', at - UNUSED_CLIENT_TTL, at - UNUSED_CLIENT_TTL);
  return {
    // Registering is open to anyone, so the list has two limits.
    //
    // Per address: one address has room for so many clients that nobody approved. When it has
    // that many, its own oldest makes room, unless that one registered in the last ten
    // minutes or a signed-in person looked at it in the last hour: it may be in the middle of
    // signing in. Then the address has to wait.
    //
    // In total: when the list is full, the address with the most clients that nobody approved
    // gives up its oldest, however new. So a flood pushes out its own clients first, and can
    // never hold every place against a new app. A client a signed-in person looked at in the
    // last hour stays, and a client someone approved is never pushed out.
    //   the client | null when nothing may go
    register({ name, redirectUris }, now = Date.now(), address = '') {
      const at = seconds(now);
      const from = addressGroup(address);
      expire(at);
      if (q.get('SELECT COUNT(*) AS n FROM oauth_clients WHERE approved = 0 AND address = ?', from).n >= MAX_UNAPPROVED_PER_ADDRESS) {
        const gone = q.run(
          'DELETE FROM oauth_clients WHERE seq = (SELECT MIN(seq) FROM oauth_clients WHERE approved = 0 AND address = ? AND created <= ? AND (seen IS NULL OR seen <= ?))',
          from,
          at - NEW_CLIENT_GRACE,
          at - SEEN_CLIENT_GRACE,
        ).changes;
        if (!gone) return null;
      }
      while (q.get('SELECT COUNT(*) AS n FROM oauth_clients').n >= MAX_CLIENTS) {
        const gone = q.run(
          `DELETE FROM oauth_clients WHERE seq = (
             SELECT MIN(seq) FROM oauth_clients WHERE approved = 0 AND (seen IS NULL OR seen <= ?) AND address = (
               SELECT address FROM oauth_clients WHERE approved = 0 AND (seen IS NULL OR seen <= ?)
               GROUP BY address ORDER BY COUNT(*) DESC, MIN(seq) LIMIT 1))`,
          at - SEEN_CLIENT_GRACE,
          at - SEEN_CLIENT_GRACE,
        ).changes;
        if (!gone) return null;
      }
      const id = `hale_c_${randomBytes(16).toString('base64url')}`;
      q.run('INSERT INTO oauth_clients (client_id, name, redirect_uris, created, address) VALUES (?, ?, ?, ?, ?)', id, name, JSON.stringify(redirectUris), at, from);
      return { id, name, redirectUris, created: at };
    },
    get(id, now = Date.now()) {
      if (typeof id !== 'string' || !CLIENT_ID_RE.test(id)) return null;
      const row = q.get('SELECT client_id, name, redirect_uris, approved, created, seen FROM oauth_clients WHERE client_id = ?', id);
      if (!row) return null;
      const last = Math.max(row.created, row.seen ?? 0);
      if (!row.approved && last <= seconds(now) - UNUSED_CLIENT_TTL) return null;
      return { id: row.client_id, name: row.name, redirectUris: JSON.parse(row.redirect_uris) };
    },
    approved(id) {
      q.run('UPDATE oauth_clients SET approved = 1 WHERE client_id = ?', id);
    },
    // A signed-in person has a request of this client in front of them.
    seen(id, now = Date.now()) {
      q.run('UPDATE oauth_clients SET seen = ? WHERE client_id = ?', seconds(now), id);
    },
    count: () => q.get('SELECT COUNT(*) AS n FROM oauth_clients').n,
  };
}

// --- grants of one person ---------------------------------------------------------------------
// db is that person's database. index and unindex keep the list in step that tells a server
// with several people which file a token belongs to.
export function createGrants(db, { index = () => {}, unindex = () => {} } = {}) {
  const seconds = (ms) => Math.floor(ms / 1000);

  const drop = (where, ...params) => {
    const hashes = db.all(`SELECT hash FROM oauth_tokens WHERE ${where}`, ...params).map((row) => row.hash);
    if (hashes.length === 0) return 0;
    db.run(`DELETE FROM oauth_tokens WHERE ${where}`, ...params);
    unindex(hashes);
    return hashes.length;
  };

  function endGrant(id) {
    drop('grant_id = ?', id);
    return db.run('DELETE FROM oauth_grants WHERE id = ?', id).changes > 0;
  }

  // Tokens past their time go, and so does a grant that has no token left to use.
  function prune(now) {
    drop('expires <= ?', seconds(now));
    for (const row of db.all('SELECT id FROM oauth_grants WHERE id NOT IN (SELECT grant_id FROM oauth_tokens WHERE spent IS NULL)')) endGrant(row.id);
  }

  // The scope in a token answer is what the grant holds now: what the person approved, or
  // changed it to since. Nothing a client sends changes it.
  function mint(grantId, now) {
    const { scope } = db.get('SELECT scope FROM oauth_grants WHERE id = ?', grantId);
    const access = `hale_at_${randomBytes(32).toString('base64url')}`;
    const refresh = `hale_rt_${randomBytes(32).toString('base64url')}`;
    const at = seconds(now);
    for (const [token, kind, ttl] of [[access, 'access', ACCESS_TTL], [refresh, 'refresh', REFRESH_TTL]]) {
      db.run('INSERT INTO oauth_tokens (hash, grant_id, kind, expires) VALUES (?, ?, ?, ?)', sha256(token), grantId, kind, at + ttl);
      index(sha256(token), at + ttl);
    }
    return { grant: grantId, access_token: access, token_type: 'Bearer', expires_in: ACCESS_TTL, refresh_token: refresh, scope };
  }

  const find = (token, kind) => db.get('SELECT t.hash, t.grant_id, t.expires, t.spent, g.client_id, g.client_name, g.resource, g.scope, g.declined, g.last_used FROM oauth_tokens t JOIN oauth_grants g ON g.id = t.grant_id WHERE t.hash = ? AND t.kind = ?', sha256(token), kind);

  return {
    // A person approved a client: the grant and its first pair of tokens.
    //   areas     what the person allowed it to read (permissions.js); null is everything
    //   writes    what the person allowed it to write, such as ["memory"]; nothing by default
    //   declined  scopes the person was offered and left unticked: the agent is not sent to
    //             ask for them again (step-up in app.js)
    //   grant     the grant of this client the person added to (step-up): areas and writes
    //             are then what they added, on top of what the grant holds now (the person
    //             may have changed it since the screen was shown). It gets a new pair of
    //             tokens and stays one agent under Connections. Null when that grant is gone:
    //             the person ended it meanwhile, and nothing is made.
    issue({ clientId, clientName, resource, areas = null, writes = [], declined = [], grant = null }, now = Date.now()) {
      return db.tx(() => {
        prune(now);
        if (grant != null) {
          const before = db.get('SELECT id, scope, declined FROM oauth_grants WHERE id = ? AND client_id = ? AND resource = ?', grant, clientId, resource);
          if (!before) return null;
          const held = grantedAreas(before.scope);
          const reads = held == null ? null : AREAS.filter((a) => held.includes(a) || (areas ?? []).includes(a));
          const scope = scopeOf(reads, WRITE_AREAS.filter((w) => grantedWrites(before.scope).includes(w) || checkWrites(writes).includes(w)));
          const granted = new Set(eachScope(scope));
          const no = [...new Set([...scopeList(before.declined), ...declined])].filter((x) => !granted.has(x));
          db.run('UPDATE oauth_grants SET scope = ?, declined = ?, client_name = ? WHERE id = ?', scope, no.join(' ') || null, clientName, before.id);
          return mint(before.id, now);
        }
        const scope = scopeOf(checkAreas(areas), checkWrites(writes));
        const granted = new Set(eachScope(scope));
        const no = [...new Set(declined)].filter((x) => !granted.has(x));
        const id = Number(db.run('INSERT INTO oauth_grants (client_id, client_name, resource, scope, created, declined) VALUES (?, ?, ?, ?, ?, ?)', clientId, clientName, resource, scope, seconds(now), no.join(' ') || null).lastInsertRowid);
        return mint(id, now);
      });
    },

    // The newest grant this person gave this client for this address, or null: what a client
    // that asks again holds already. { id, scope, declined: [scopes] }
    forClient(clientId, resource, now = Date.now()) {
      if (typeof clientId !== 'string' || typeof resource !== 'string') return null;
      db.tx(() => prune(now));
      const row = db.get('SELECT id, scope, declined FROM oauth_grants WHERE client_id = ? AND resource = ? ORDER BY id DESC LIMIT 1', clientId, resource);
      return row ? { id: row.id, scope: row.scope, scopes: eachScope(row.scope), declined: scopeList(row.declined) } : null;
    },

    // { id, name, scope, grant, areas } for an access token that is valid and was made for
    // this resource, otherwise null. A token made for another address is not accepted here.
    // areas is read from the grant at every request: a change by the person counts at once,
    // also for an access token that was handed out before it.
    checkAccess(token, resource, now = Date.now()) {
      if (typeof token !== 'string' || !ACCESS_RE.test(token) || typeof resource !== 'string') return null;
      const row = find(token, 'access');
      if (!row || row.expires <= seconds(now) || !safeEqual(row.resource, resource)) return null;
      if (!row.last_used || seconds(now) - row.last_used > 60) db.tryRun('UPDATE oauth_grants SET last_used = ? WHERE id = ?', seconds(now), row.grant_id);
      const areas = grantedAreas(row.scope);
      const writes = grantedWrites(row.scope);
      return { id: `agent-${row.grant_id}`, name: row.client_name, scope: SCOPE, grant: row.grant_id, granted: row.scope, declined: scopeList(row.declined), ...(areas ? { areas } : {}), ...(writes.length ? { writes } : {}) };
    },

    // Trades a refresh token for a new pair. The old one is spent; seeing it again means two
    // parties hold it, so the grant ends for both.
    //   tokens | { error: 'invalid_grant' | 'invalid_target' }
    refresh(token, { clientId, resource = null }, now = Date.now()) {
      if (typeof token !== 'string' || !REFRESH_RE.test(token)) return { error: 'invalid_grant' };
      return db.tx(() => {
        const row = find(token, 'refresh');
        if (!row) return { error: 'invalid_grant' };
        if (typeof clientId !== 'string' || !safeEqual(row.client_id, clientId)) return { error: 'invalid_grant' };
        if (row.spent != null) {
          endGrant(row.grant_id);
          return { error: 'invalid_grant', reused: true };
        }
        if (row.expires <= seconds(now)) {
          prune(now);
          return { error: 'invalid_grant' };
        }
        if (resource != null && !safeEqual(row.resource, resource)) return { error: 'invalid_target' };
        db.run('UPDATE oauth_tokens SET spent = ? WHERE hash = ?', seconds(now), row.hash);
        drop("grant_id = ? AND kind = 'access'", row.grant_id);
        db.run('UPDATE oauth_grants SET last_used = ? WHERE id = ?', seconds(now), row.grant_id);
        return mint(row.grant_id, now);
      });
    },

    // RFC 7009. A refresh token takes its whole grant with it, an access token only itself.
    // A client can only revoke its own tokens.
    revokeToken(token, clientId) {
      if (typeof token !== 'string') return false;
      const kind = REFRESH_RE.test(token) ? 'refresh' : ACCESS_RE.test(token) ? 'access' : null;
      const row = kind && find(token, kind);
      if (!row || typeof clientId !== 'string' || !safeEqual(row.client_id, clientId)) return false;
      return db.tx(() => (kind === 'refresh' ? endGrant(row.grant_id) : drop('hash = ?', row.hash) > 0));
    },

    // Ends the grant a code was traded for, when that code turns up a second time.
    end: (id) => db.tx(() => endGrant(Number(id))),

    // True when this person has an agent of this client connected right now.
    hasClient(clientId, now = Date.now()) {
      if (typeof clientId !== 'string') return false;
      db.tx(() => prune(now));
      return Boolean(db.get('SELECT 1 AS x FROM oauth_grants WHERE client_id = ? LIMIT 1', clientId));
    },

    // True for a refresh token this person's file knows, spent or not. Such a request is
    // never held up by a limit that others filled.
    knowsRefresh: (token) => typeof token === 'string' && REFRESH_RE.test(token) && Boolean(find(token, 'refresh')),

    // areas: null for everything. writes: what it may write, [] for nothing.
    list(now = Date.now()) {
      db.tx(() => prune(now));
      return db.all('SELECT id, client_name AS name, client_id, created, last_used, scope FROM oauth_grants ORDER BY id').map((row) => ({ ...row, areas: grantedAreas(row.scope), writes: grantedWrites(row.scope) }));
    },

    // The person changes what an agent may read (areas) or write (writes). What is not given
    // stays as it is. It counts from its next request, and the next token answer says so.
    // True when there is such an agent.
    // What the person takes away here they decided: the agent is not sent to ask for it again.
    // What they give is no longer declined.
    limit(id, areas, writes) {
      const row = db.get('SELECT scope, declined FROM oauth_grants WHERE id = ?', id);
      if (!row) return false;
      const reads = areas === undefined ? grantedAreas(row.scope) : checkAreas(areas);
      const writing = writes === undefined ? grantedWrites(row.scope) : checkWrites(writes);
      const scope = scopeOf(reads, writing);
      const now = new Set(eachScope(scope));
      const taken = eachScope(row.scope).filter((x) => !now.has(x));
      const declined = [...new Set([...scopeList(row.declined), ...taken])].filter((x) => !now.has(x));
      return db.run('UPDATE oauth_grants SET scope = ?, declined = ? WHERE id = ?', scope, declined.join(' ') || null, id).changes > 0;
    },

    // The person said no to what this agent asked for: it is not sent to ask again.
    decline(id, scopes) {
      const row = db.get('SELECT declined FROM oauth_grants WHERE id = ?', id);
      if (!row) return false;
      const declined = [...new Set([...scopeList(row.declined), ...scopes])];
      return db.run('UPDATE oauth_grants SET declined = ? WHERE id = ?', declined.join(' ') || null, id).changes > 0;
    },

    // The person approved more for this agent from a link it handed them (app.js): what it
    // holds now and what they added.
    widen(id, { areas = [], writes = [] }) {
      const row = db.get('SELECT scope, declined FROM oauth_grants WHERE id = ?', id);
      if (!row) return false;
      const held = grantedAreas(row.scope);
      const reads = held == null ? null : AREAS.filter((a) => held.includes(a) || areas.includes(a));
      const writing = WRITE_AREAS.filter((w) => grantedWrites(row.scope).includes(w) || writes.includes(w));
      const scope = scopeOf(reads, writing);
      const now = new Set(eachScope(scope));
      const declined = scopeList(row.declined).filter((x) => !now.has(x));
      return db.run('UPDATE oauth_grants SET scope = ?, declined = ? WHERE id = ?', scope, declined.join(' ') || null, id).changes > 0;
    },

    revokeAll() {
      return db.tx(() => {
        drop('1 = 1');
        return Number(db.run('DELETE FROM oauth_grants').changes);
      });
    },

    // Every stored hash with its end time, for the list of which file a token is in.
    hashes: () => db.all('SELECT hash, expires FROM oauth_tokens'),
  };
}
