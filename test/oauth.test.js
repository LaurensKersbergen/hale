import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import http, { createServer } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openDb } from '../src/db.js';
import { createAuth, sha256 } from '../src/auth.js';
import { openAccounts } from '../src/accounts.js';
import { createApp } from '../src/app.js';
import { clientIdUrl, createDocumentClients, fetchDocument, isPublicAddress } from '../src/client-metadata.js';
import { redirectAllowed, validRedirectUri } from '../src/oauth.js';

const OWNER_KEY = 'test-owner-key-0123456789';
const CLI = fileURLToPath(new URL('../hale.js', import.meta.url));
const REDIRECT = 'https://agent.example/callback';
const iso = (d) => new Date(d).toISOString().slice(0, 19) + '+00:00';
const bearer = (t) => ({ authorization: `Bearer ${t}` });
const marked = (value) => ({ samples: [{ metric: 'steps', start: iso(Date.now() - 2 * 3600_000), end: iso(Date.now() - 3600_000), value, source: 'Watch' }] });
const LIST = { jsonrpc: '2.0', id: 1, method: 'tools/list' };
const STEPS = { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'get_metrics', arguments: { metrics: ['steps'], days: 2 } } };

// What every server in these tests can do, whether it holds one person or several.
function client(base) {
  const call = async (path, { method = 'GET', body, form, headers = {} } = {}) => {
    const res = await fetch(base + path, {
      method,
      redirect: 'manual',
      headers: { ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...(form ? { 'Content-Type': 'application/x-www-form-urlencoded' } : {}), ...headers },
      body: form ? new URLSearchParams(Object.entries(form).filter(([, value]) => value != null)).toString() : body !== undefined ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    const isJson = (res.headers.get('content-type') || '').startsWith('application/json');
    return { status: res.status, headers: res.headers, text, json: text && isJson ? JSON.parse(text) : null };
  };
  const signIn = async (key) => {
    const login = await call('/api/login', { method: 'POST', body: { key } });
    assert.equal(login.status, 200);
    const cookie = login.headers.get('set-cookie').split(';')[0];
    const as = (path, opts = {}) => call(path, { ...opts, headers: { ...opts.headers, cookie } });
    as.cookie = cookie;
    return as;
  };
  const register = async (name = 'Test Agent', redirect_uris = [REDIRECT]) => (await call('/oauth/register', { method: 'POST', body: { client_name: name, redirect_uris, token_endpoint_auth_method: 'none', grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'] } })).json.client_id;
  // An authorization request as a client builds it, with its PKCE verifier kept aside.
  const request = (client_id, extra = {}) => {
    const verifier = randomBytes(32).toString('base64url');
    const params = { response_type: 'code', client_id, redirect_uri: REDIRECT, state: 'st-' + randomBytes(4).toString('hex'), code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256', resource: `${base}/mcp`, scope: 'read', ...extra };
    for (const key of Object.keys(params)) if (params[key] == null) delete params[key];
    return { verifier, params, query: `?${new URLSearchParams(params)}` };
  };
  // The person looks at the request and decides. Answers the address the browser is sent to.
  const decide = async (as, req, approve = true) => {
    const shown = await as('/api/oauth/consent', { method: 'POST', body: { query: req.query } });
    assert.equal(shown.status, 200, shown.text);
    const decided = await as('/api/oauth/decision', { method: 'POST', body: { query: req.query, ticket: shown.json.ticket, approve } });
    assert.equal(decided.status, 200, decided.text);
    return new URL(decided.json.redirect);
  };
  const token = (form) => call('/oauth/token', { method: 'POST', form });
  // The whole way from a request to a pair of tokens.
  const connect = async (as, client_id, extra = {}) => {
    const req = request(client_id, extra);
    const to = await decide(as, req);
    const res = await token({ grant_type: 'authorization_code', code: to.searchParams.get('code'), code_verifier: req.verifier, client_id, redirect_uri: req.params.redirect_uri, resource: req.params.resource });
    assert.equal(res.status, 200, res.text);
    return res.json;
  };
  const mcp = (accessToken, body = LIST, path = '/mcp') => call(path, { method: 'POST', body, headers: bearer(accessToken) });
  return { call, signIn, register, request, decide, token, connect, mcp };
}

async function boot(options = {}) {
  const db = openDb(':memory:');
  const server = createServer(createApp({ db, auth: createAuth(db, OWNER_KEY), ...options }));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const c = client(base);
  return { db, base, port: server.address().port, ...c, owner: await c.signIn(OWNER_KEY), close: () => server.close() };
}

async function bootSeveral({ dataDir = mkdtempSync(join(tmpdir(), 'hale-oauth-')), app = {} } = {}) {
  const accounts = openAccounts({ dataDir, ownerKey: OWNER_KEY });
  const server = createServer(createApp({ accounts, dataDir, ...app }));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const c = client(base);
  const admin = await c.signIn(OWNER_KEY);
  const member = async (name) => {
    const invitation = (await admin('/api/admin/invitations', { method: 'POST', body: {} })).json;
    const joined = await c.call('/api/join', { method: 'POST', body: { code: invitation.code, name, consent: true } });
    assert.equal(joined.status, 201);
    const as = await c.signIn(joined.json.key);
    const id = (await admin('/api/admin/users')).json.users.find((u) => u.name === name).id;
    const send = (await as('/api/tokens', { method: 'POST', body: { scope: 'write', name: 'phone' } })).json.token;
    return { name, id, key: joined.json.key, as, send };
  };
  const stop = () => new Promise((r) => server.close(r));
  const close = async () => {
    await stop();
    accounts.close();
    rmSync(dataDir, { recursive: true, force: true });
  };
  return { dataDir, accounts, base, ...c, admin, member, stop, close };
}

test('an agent finds out where to sign in, registers, and is told what the server supports', async () => {
  const s = await boot({ oauthRateLimit: { register: 100 } });
  try {
    const refused = await s.call('/mcp', { method: 'POST', body: LIST });
    assert.equal(refused.status, 401);
    const where = /resource_metadata="([^"]+)"/.exec(refused.headers.get('www-authenticate'))[1];
    assert.equal(where, `${s.base}/.well-known/oauth-protected-resource/mcp`);
    assert.match(refused.headers.get('www-authenticate'), /scope="read"/);

    const resource = (await s.call(new URL(where).pathname)).json;
    assert.deepEqual(resource, { resource: `${s.base}/mcp`, authorization_servers: [s.base], scopes_supported: ['read'], bearer_methods_supported: ['header'], resource_name: 'Hale' });
    assert.deepEqual((await s.call('/.well-known/oauth-protected-resource')).json, resource);

    const meta = (await s.call('/.well-known/oauth-authorization-server')).json;
    assert.equal(meta.issuer, s.base);
    assert.equal(meta.authorization_endpoint, `${s.base}/oauth/authorize`);
    assert.equal(meta.token_endpoint, `${s.base}/oauth/token`);
    assert.equal(meta.registration_endpoint, `${s.base}/oauth/register`);
    assert.equal(meta.revocation_endpoint, `${s.base}/oauth/revoke`);
    assert.deepEqual(meta.code_challenge_methods_supported, ['S256']);
    assert.deepEqual(meta.response_types_supported, ['code']);
    assert.deepEqual(meta.grant_types_supported, ['authorization_code', 'refresh_token']);
    assert.deepEqual(meta.token_endpoint_auth_methods_supported, ['none']);
    assert.equal(meta.client_id_metadata_document_supported, true);
    assert.equal(meta.authorization_response_iss_parameter_supported, true);

    const made = await s.call('/oauth/register', { method: 'POST', body: { client_name: 'Test Agent', redirect_uris: [REDIRECT, 'http://localhost:7777/cb'], token_endpoint_auth_method: 'client_secret_post' } });
    assert.equal(made.status, 201);
    assert.match(made.json.client_id, /^hale_c_[A-Za-z0-9_-]{22}$/);
    assert.equal(made.json.client_name, 'Test Agent');
    assert.deepEqual(made.json.redirect_uris, [REDIRECT, 'http://localhost:7777/cb']);
    // No client gets a secret, whatever it asked for.
    assert.equal(made.json.token_endpoint_auth_method, 'none');
    assert.equal('client_secret' in made.json, false);

    // An address to return to is HTTPS, or this same computer. Nothing else is registered.
    for (const bad of [['http://agent.example/cb'], ['javascript:alert(1)'], ['myapp://callback'], ['https://agent.example/cb#part'], ['https://user:pw@agent.example/cb'], [], 'https://agent.example/cb', [REDIRECT, 'ftp://x']]) {
      const res = await s.call('/oauth/register', { method: 'POST', body: { client_name: 'Bad', redirect_uris: bad } });
      assert.equal(res.status, 400, JSON.stringify(bad));
      assert.equal(res.json.error, 'invalid_redirect_uri');
    }
    assert.equal((await s.call('/oauth/register', { method: 'POST', body: { redirect_uris: [REDIRECT], grant_types: ['client_credentials'] } })).json.error, 'invalid_client_metadata');
    // A name is kept as plain text of a sensible length; nothing in it is interpreted.
    const odd = await s.call('/oauth/register', { method: 'POST', body: { client_name: `<img src=x onerror=alert(1)>\n${'x'.repeat(200)}`, redirect_uris: [REDIRECT] } });
    assert.equal(odd.json.client_name.length, 80);
    assert.ok(odd.json.client_name.startsWith('<img src=x onerror=alert(1)> x'));
  } finally {
    s.close();
  }
});

test('the whole way: request, sign in, approve, code, tokens, an MCP call', async () => {
  const s = await boot();
  try {
    await s.owner('/ingest', { method: 'POST', body: marked(734561) });
    const id = await s.register('Test Agent');
    const req = s.request(id);

    // The browser arrives. It gets the page, which may not be put in a frame.
    const arrived = await s.call(`/oauth/authorize${req.query}`);
    assert.equal(arrived.status, 200);
    assert.match(arrived.headers.get('content-type'), /^text\/html/);
    assert.match(arrived.headers.get('content-security-policy'), /frame-ancestors 'none'/);
    assert.equal(arrived.headers.get('x-frame-options'), 'DENY');
    assert.match(arrived.text, /<script type="module" src="\/app\.js">/);

    // Nobody is signed in yet: the page is told so, and shows the sign-in first.
    assert.equal((await s.call('/api/oauth/consent', { method: 'POST', body: { query: req.query } })).status, 401);
    assert.equal((await s.call('/api/oauth/decision', { method: 'POST', body: { query: req.query, approve: true } })).status, 401);

    // Signed in, the page learns who asks, where the browser will go and what the app may do.
    const shown = await s.owner('/api/oauth/consent', { method: 'POST', body: { query: req.query } });
    assert.equal(shown.status, 200);
    assert.deepEqual(shown.json.client, { name: 'Test Agent', id });
    assert.equal(shown.json.redirect_host, 'agent.example');
    assert.equal(shown.json.redirect_uri, REDIRECT);
    assert.equal(shown.json.scope, 'read');
    assert.equal(shown.json.loopback, false);
    assert.equal(shown.json.resource, `${s.base}/mcp`);

    // Approving takes the ticket from that screen, and must come from this site.
    const decision = (extra, headers = {}) => s.owner('/api/oauth/decision', { method: 'POST', body: { query: req.query, ticket: shown.json.ticket, approve: true, ...extra }, headers });
    assert.equal((await decision({ ticket: undefined })).status, 400);
    assert.equal((await decision({ ticket: `${Date.now() + 60_000}.forged` })).status, 400);
    assert.equal((await decision({}, { origin: 'https://evil.example' })).status, 403);
    assert.equal((await decision({}, { 'sec-fetch-site': 'cross-site' })).status, 403);
    // A ticket for one request does not approve another.
    const other = s.request(id);
    assert.equal((await s.owner('/api/oauth/decision', { method: 'POST', body: { query: other.query, ticket: shown.json.ticket, approve: true } })).status, 400);
    assert.equal((await s.owner('/api/status')).json.agents.length, 0);

    const approved = await decision({});
    assert.equal(approved.status, 200);
    const to = new URL(approved.json.redirect);
    assert.equal(to.origin + to.pathname, REDIRECT);
    // The address carries the code, the state as it was given and who issued it. Nothing else.
    assert.deepEqual([...to.searchParams.keys()].sort(), ['code', 'iss', 'state']);
    assert.equal(to.searchParams.get('state'), req.params.state);
    assert.equal(to.searchParams.get('iss'), s.base);
    const code = to.searchParams.get('code');

    const traded = await s.token({ grant_type: 'authorization_code', code, code_verifier: req.verifier, client_id: id, redirect_uri: REDIRECT, resource: `${s.base}/mcp` });
    assert.equal(traded.status, 200);
    assert.equal(traded.headers.get('cache-control'), 'no-store');
    assert.deepEqual(Object.keys(traded.json).sort(), ['access_token', 'expires_in', 'refresh_token', 'scope', 'token_type']);
    assert.match(traded.json.access_token, /^hale_at_[A-Za-z0-9_-]{43}$/);
    assert.match(traded.json.refresh_token, /^hale_rt_[A-Za-z0-9_-]{43}$/);
    assert.deepEqual([traded.json.token_type, traded.json.expires_in, traded.json.scope], ['Bearer', 3600, 'read']);

    // The agent reads, over MCP and as text, with the token in the header.
    const listed = await s.mcp(traded.json.access_token);
    assert.equal(listed.status, 200);
    assert.equal(listed.json.result.tools.length, 7);
    assert.match((await s.mcp(traded.json.access_token, STEPS)).json.result.content[0].text, /734561/);
    assert.match((await s.call('/mcp', { headers: bearer(traded.json.access_token) })).text, /^Longevity briefing/);

    // The token is for the MCP address and for reading. It opens nothing else.
    const { access_token: at, refresh_token: rt } = traded.json;
    assert.equal((await s.call('/api/briefing', { headers: bearer(at) })).status, 401);
    assert.equal((await s.call('/api/status', { headers: bearer(at) })).status, 401);
    assert.equal((await s.call('/ingest', { method: 'POST', body: marked(1), headers: bearer(at) })).status, 401);
    assert.equal((await s.call(`/mcp/${at}`, { method: 'POST', body: LIST })).status, 401);
    assert.equal((await s.mcp(rt)).status, 401);
    assert.equal((await s.call('/api/token', { method: 'DELETE', headers: bearer(at) })).status, 401);

    // Stored as hashes only, and listed for the person with the name the app gave.
    const stored = s.db.all('SELECT hash FROM oauth_tokens').map((r) => r.hash).sort();
    assert.deepEqual(stored, [sha256(at), sha256(rt)].sort());
    assert.equal(JSON.stringify(s.db.all('SELECT * FROM oauth_tokens')).includes(at.slice(8)), false);
    const [agent] = (await s.owner('/api/status')).json.agents;
    assert.equal(agent.name, 'Test Agent');
    assert.ok(Math.abs(agent.created - Date.now() / 1000) < 60);
    assert.ok(agent.last_used >= agent.created);
  } finally {
    s.close();
  }
});

test('nothing secret reaches the log: no code, no token, no key, also when every request is logged', async (t) => {
  const lines = [];
  t.mock.method(console, 'log', (...args) => lines.push(args.join(' ')));
  t.mock.method(console, 'error', (...args) => lines.push(args.join(' ')));
  process.env.ACCESS_LOG = 'all';
  const s = await boot();
  delete process.env.ACCESS_LOG;
  try {
    const id = await s.register();
    const req = s.request(id);
    await s.call(`/oauth/authorize${req.query}`);
    const code = (await s.decide(s.owner, req)).searchParams.get('code');
    const tokens = (await s.token({ grant_type: 'authorization_code', code, code_verifier: req.verifier, client_id: id, redirect_uri: REDIRECT })).json;
    await s.mcp(tokens.access_token);
    // Tokens put where they do not belong, by a client that got it wrong.
    await s.call(`/mcp/${tokens.access_token}`, { method: 'POST', body: LIST });
    await s.call(`/mcp/${tokens.refresh_token}`);
    const renewed = (await s.token({ grant_type: 'refresh_token', refresh_token: tokens.refresh_token, client_id: id })).json;
    await s.token({ grant_type: 'refresh_token', refresh_token: tokens.refresh_token, client_id: id });
    await s.call('/oauth/revoke', { method: 'POST', form: { token: renewed.refresh_token, client_id: id } });
    await new Promise((r) => setTimeout(r, 50));

    const log = lines.join('\n');
    assert.ok(lines.filter((line) => /\/oauth\/token/.test(line)).length >= 3, 'the requests were logged');
    for (const secret of [code, req.verifier, req.params.code_challenge, req.params.state, tokens.access_token, tokens.refresh_token, renewed.access_token, renewed.refresh_token, OWNER_KEY]) {
      assert.equal(log.includes(secret), false);
      assert.equal(log.includes(secret.slice(8, 30)), false);
    }
    assert.doesNotMatch(log, /code_challenge|client_id=|[?]/);
  } finally {
    s.close();
  }
});

test('a code works once, for one client, one redirect address and one PKCE verifier', async () => {
  const s = await boot();
  try {
    const id = await s.register();
    const otherClient = await s.register('Other');
    const fresh = async () => {
      const req = s.request(id);
      return { req, code: (await s.decide(s.owner, req)).searchParams.get('code') };
    };
    const trade = (code, verifier, extra = {}) => s.token({ grant_type: 'authorization_code', code, code_verifier: verifier, client_id: id, redirect_uri: REDIRECT, ...extra });
    const refusedAs = async (res, error = 'invalid_grant') => {
      assert.equal(res.status, 400);
      assert.equal(res.json.error, error);
      assert.equal('access_token' in res.json, false);
    };

    // The wrong verifier, and none at all. After a failed try the code is gone too.
    let made = await fresh();
    await refusedAs(await trade(made.code, randomBytes(32).toString('base64url')));
    await refusedAs(await trade(made.code, made.req.verifier));
    made = await fresh();
    await refusedAs(await trade(made.code, undefined));
    // The challenge itself is not the verifier.
    made = await fresh();
    await refusedAs(await trade(made.code, made.req.params.code_challenge));

    // Another client, another redirect address, another resource.
    made = await fresh();
    await refusedAs(await trade(made.code, made.req.verifier, { client_id: otherClient }));
    made = await fresh();
    await refusedAs(await trade(made.code, made.req.verifier, { redirect_uri: 'https://agent.example/other' }));
    made = await fresh();
    await refusedAs(await trade(made.code, made.req.verifier, { resource: 'https://other.example/mcp' }), 'invalid_target');

    // A code that was never given out, and requests that are not a token request.
    await refusedAs(await trade(randomBytes(32).toString('base64url'), made.req.verifier));
    await refusedAs(await s.token({ grant_type: 'password', client_id: id }), 'unsupported_grant_type');
    await refusedAs(await s.token({ grant_type: 'authorization_code', code: 'x' }), 'invalid_request');
    assert.equal((await s.call('/oauth/token', { method: 'POST', body: { grant_type: 'authorization_code' } })).json.error, 'invalid_request');

    // Used twice: the second try fails, and what the first try got stops working.
    made = await fresh();
    const first = await trade(made.code, made.req.verifier);
    assert.equal(first.status, 200);
    assert.equal((await s.mcp(first.json.access_token)).status, 200);
    await refusedAs(await trade(made.code, made.req.verifier));
    assert.equal((await s.mcp(first.json.access_token)).status, 401);
    await refusedAs(await s.token({ grant_type: 'refresh_token', refresh_token: first.json.refresh_token, client_id: id }));
    assert.equal((await s.owner('/api/status')).json.agents.length, 0);
  } finally {
    s.close();
  }
});

test('a code is good for a minute, an access token for an hour', async (t) => {
  const s = await boot();
  try {
    const id = await s.register();
    t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
    const req = s.request(id);
    const code = (await s.decide(s.owner, req)).searchParams.get('code');
    t.mock.timers.tick(61_000);
    const late = await s.token({ grant_type: 'authorization_code', code, code_verifier: req.verifier, client_id: id, redirect_uri: REDIRECT });
    assert.deepEqual([late.status, late.json.error], [400, 'invalid_grant']);

    // An approval screen left open for a quarter of an hour approves nothing.
    const old = s.request(id);
    const shown = await s.owner('/api/oauth/consent', { method: 'POST', body: { query: old.query } });
    t.mock.timers.tick(11 * 60_000);
    assert.equal((await s.owner('/api/oauth/decision', { method: 'POST', body: { query: old.query, ticket: shown.json.ticket, approve: true } })).status, 400);

    const tokens = await s.connect(s.owner, id);
    t.mock.timers.tick(3599_000);
    assert.equal((await s.mcp(tokens.access_token)).status, 200);
    t.mock.timers.tick(2000);
    const expired = await s.mcp(tokens.access_token);
    assert.equal(expired.status, 401);
    assert.match(expired.headers.get('www-authenticate'), /error="invalid_token"/);
    assert.match(expired.headers.get('www-authenticate'), /resource_metadata="/);
    // The refresh token outlives it, for sixty days and no longer.
    const renewed = await s.token({ grant_type: 'refresh_token', refresh_token: tokens.refresh_token, client_id: id });
    assert.equal(renewed.status, 200);
    assert.equal((await s.mcp(renewed.json.access_token)).status, 200);
    t.mock.timers.tick(61 * 86400_000);
    assert.equal((await s.token({ grant_type: 'refresh_token', refresh_token: renewed.json.refresh_token, client_id: id })).json.error, 'invalid_grant');
    // Signed in again after that long, the person sees no agent left.
    const again = await s.signIn(OWNER_KEY);
    assert.deepEqual((await again('/api/status')).json.agents, []);
    assert.equal(s.db.get('SELECT COUNT(*) AS n FROM oauth_tokens').n, 0);
  } finally {
    t.mock.timers.reset();
    s.close();
  }
});

test('a refresh token is traded for a new pair once; used twice, the agent is disconnected', async () => {
  const s = await boot();
  try {
    const id = await s.register();
    const other = await s.register('Other');
    const first = await s.connect(s.owner, id);
    const refresh = (refresh_token, extra = {}) => s.token({ grant_type: 'refresh_token', refresh_token, client_id: id, ...extra });

    // Not for another client, not for another resource, and neither try costs the grant.
    assert.equal((await refresh(first.refresh_token, { client_id: other })).json.error, 'invalid_grant');
    assert.equal((await refresh(first.refresh_token, { resource: 'https://other.example/mcp' })).json.error, 'invalid_target');
    assert.equal((await refresh(first.access_token)).json.error, 'invalid_grant');

    const second = await refresh(first.refresh_token, { resource: `${s.base}/mcp` });
    assert.equal(second.status, 200);
    assert.notEqual(second.json.refresh_token, first.refresh_token);
    assert.notEqual(second.json.access_token, first.access_token);
    assert.deepEqual([second.json.token_type, second.json.expires_in, second.json.scope], ['Bearer', 3600, 'read']);
    // The new pair works, the access token from before does not.
    assert.equal((await s.mcp(second.json.access_token)).status, 200);
    assert.equal((await s.mcp(first.access_token)).status, 401);
    const third = await refresh(second.json.refresh_token);
    assert.equal(third.status, 200);
    assert.equal((await s.owner('/api/status')).json.agents.length, 1);

    // The first refresh token shows up again: someone else holds a copy. Everything ends.
    const reused = await refresh(first.refresh_token);
    assert.deepEqual([reused.status, reused.json.error], [400, 'invalid_grant']);
    assert.equal((await s.mcp(third.json.access_token)).status, 401);
    assert.equal((await refresh(third.json.refresh_token)).json.error, 'invalid_grant');
    assert.equal((await s.owner('/api/status')).json.agents.length, 0);
    assert.equal(s.db.get('SELECT COUNT(*) AS n FROM oauth_tokens').n, 0);
  } finally {
    s.close();
  }
});

test('access ends when the client hands a token back, and when the person revokes', async () => {
  const s = await boot();
  try {
    const id = await s.register('Test Agent');
    const other = await s.register('Other');
    const revoke = (form) => s.call('/oauth/revoke', { method: 'POST', form });

    // RFC 7009: the answer is 200 whether the token existed or not.
    assert.equal((await revoke({ token: 'hale_rt_' + 'A'.repeat(43), client_id: id })).status, 200);
    assert.equal((await revoke({ client_id: id })).status, 400);

    let tokens = await s.connect(s.owner, id);
    // Another client cannot end this one's access.
    assert.equal((await revoke({ token: tokens.refresh_token, client_id: other })).status, 200);
    assert.equal((await s.mcp(tokens.access_token)).status, 200);
    // An access token handed back is gone; the grant stays.
    assert.equal((await revoke({ token: tokens.access_token, token_type_hint: 'access_token', client_id: id })).status, 200);
    assert.equal((await s.mcp(tokens.access_token)).status, 401);
    tokens = (await s.token({ grant_type: 'refresh_token', refresh_token: tokens.refresh_token, client_id: id })).json;
    assert.equal((await s.mcp(tokens.access_token)).status, 200);
    // A refresh token handed back takes everything with it.
    assert.equal((await revoke({ token: tokens.refresh_token, client_id: id })).status, 200);
    assert.equal((await s.mcp(tokens.access_token)).status, 401);
    assert.equal((await s.token({ grant_type: 'refresh_token', refresh_token: tokens.refresh_token, client_id: id })).json.error, 'invalid_grant');
    assert.equal((await s.owner('/api/status')).json.agents.length, 0);

    // The person revokes one agent on the page; the other keeps working.
    const one = await s.connect(s.owner, id);
    const two = await s.connect(s.owner, other);
    const agents = (await s.owner('/api/status')).json.agents;
    assert.deepEqual(agents.map((a) => a.name), ['Test Agent', 'Other']);
    assert.equal((await s.call(`/api/oauth/grants/${agents[0].id}`, { method: 'DELETE' })).status, 401);
    assert.equal((await s.owner(`/api/oauth/grants/${agents[0].id}`, { method: 'DELETE', headers: { origin: 'https://evil.example' } })).status, 403);
    assert.equal((await s.owner(`/api/oauth/grants/${agents[0].id}`, { method: 'DELETE' })).status, 200);
    assert.equal((await s.owner(`/api/oauth/grants/${agents[0].id}`, { method: 'DELETE' })).status, 404);
    assert.equal((await s.mcp(one.access_token)).status, 401);
    assert.equal((await s.token({ grant_type: 'refresh_token', refresh_token: one.refresh_token, client_id: id })).json.error, 'invalid_grant');
    assert.equal((await s.mcp(two.access_token)).status, 200);

    // "Disconnect everything" means every agent, however it connected.
    const key = (await s.owner('/api/tokens', { method: 'POST', body: { scope: 'read', name: 'Key' } })).json.token;
    assert.equal((await s.owner('/api/tokens', { method: 'DELETE' })).json.revoked, 2);
    assert.equal((await s.mcp(two.access_token)).status, 401);
    assert.equal((await s.mcp(key)).status, 401);
  } finally {
    s.close();
  }
});

test('a token is for one address: another audience is refused when asked for and when used', async () => {
  const s = await boot();
  try {
    const id = await s.register();
    // Asking for a token for somewhere else is answered with an error to the client.
    for (const resource of ['https://other.example/mcp', `${s.base}/api/briefing`, s.base, `${s.base}/mcp?x=1`]) {
      const req = s.request(id, { resource });
      const res = await s.call(`/oauth/authorize${req.query}`);
      assert.equal(res.status, 302, resource);
      const to = new URL(res.headers.get('location'));
      assert.equal(to.origin + to.pathname, REDIRECT);
      assert.deepEqual([to.searchParams.get('error'), to.searchParams.get('state'), to.searchParams.get('iss')], ['invalid_target', req.params.state, s.base]);
      assert.equal(to.searchParams.has('code'), false);
      // The page cannot approve such a request either.
      const shown = await s.owner('/api/oauth/consent', { method: 'POST', body: { query: req.query } });
      assert.match(shown.json.redirect, /error=invalid_target/);
      assert.equal('ticket' in shown.json, false);
    }
    // The same address written with a slash at the end or in capitals is the same address.
    assert.equal((await s.call(`/oauth/authorize${s.request(id, { resource: `${s.base.replace('http', 'HTTP')}/mcp/` }).query}`)).status, 200);
    // Without a resource the token is for the MCP address, the only thing there is.
    const tokens = await s.connect(s.owner, id, { resource: null });
    assert.equal((await s.mcp(tokens.access_token)).status, 200);

    // The same server reached under another name is another audience: the token does not fit.
    const viaOtherName = await new Promise((resolve, reject) => {
      const req = http.request({ host: '127.0.0.1', port: s.port, path: '/mcp', method: 'POST', headers: { host: 'other.example', 'content-type': 'application/json', authorization: `Bearer ${tokens.access_token}` } }, (res) => {
        res.resume();
        res.on('end', () => resolve(res));
      });
      req.on('error', reject);
      req.end(JSON.stringify(LIST));
    });
    assert.equal(viaOtherName.statusCode, 401);
    assert.match(viaOtherName.headers['www-authenticate'], /error="invalid_token"/);
    // A token whose grant names another resource is refused on every request.
    s.db.run("UPDATE oauth_grants SET resource = 'https://other.example/mcp'");
    assert.equal((await s.mcp(tokens.access_token)).status, 401);
  } finally {
    s.close();
  }
});

test('requests that are wrong are refused: redirect address, PKCE, response type, unknown client', async () => {
  const s = await boot();
  try {
    const id = await s.register('Test Agent', [REDIRECT, 'http://127.0.0.1/callback']);
    const arrive = (extra) => s.call(`/oauth/authorize${s.request(id, extra).query}`);

    // A redirect address the client did not register: nothing is sent anywhere.
    for (const redirect_uri of ['https://evil.example/callback', `${REDIRECT}/`, `${REDIRECT}?x=1`, 'https://agent.example:8443/callback', 'http://agent.example/callback', 'http://127.0.0.1/other', 'http://localhost/callback', null]) {
      const res = await arrive({ redirect_uri });
      assert.equal(res.status, 400, String(redirect_uri));
      assert.equal(res.headers.get('location'), null);
      assert.match(res.headers.get('content-type'), /^text\/plain/);
      const asked = await s.owner('/api/oauth/consent', { method: 'POST', body: { query: s.request(id, { redirect_uri }).query } });
      assert.equal(asked.status, 400);
    }
    // An app on this computer takes whichever port is free; only the port may differ.
    assert.equal((await arrive({ redirect_uri: 'http://127.0.0.1:53999/callback' })).status, 200);
    const local = await s.owner('/api/oauth/consent', { method: 'POST', body: { query: s.request(id, { redirect_uri: 'http://127.0.0.1:53999/callback' }).query } });
    assert.deepEqual([local.json.redirect_host, local.json.loopback], ['127.0.0.1:53999', true]);

    // An unknown client, or none.
    for (const client_id of ['hale_c_' + 'A'.repeat(22), 'nonsense', null, 'http://agent.example/client.json']) {
      const res = await s.call(`/oauth/authorize${s.request(client_id).query}`);
      assert.equal(res.status, 400, String(client_id));
      assert.equal(res.headers.get('location'), null);
    }
    // The same parameter twice.
    assert.equal((await s.call(`/oauth/authorize${s.request(id).query}&redirect_uri=${encodeURIComponent('https://evil.example/cb')}`)).status, 400);

    // PKCE with S256 is required; anything else is answered to the client as an error.
    const sentBack = async (extra, error) => {
      const res = await arrive(extra);
      assert.equal(res.status, 302, JSON.stringify(extra));
      const to = new URL(res.headers.get('location'));
      assert.equal(to.origin + to.pathname, REDIRECT);
      assert.equal(to.searchParams.get('error'), error);
      assert.equal(to.searchParams.get('iss'), s.base);
      assert.equal(to.searchParams.has('code'), false);
    };
    await sentBack({ code_challenge: null }, 'invalid_request');
    await sentBack({ code_challenge: 'short' }, 'invalid_request');
    await sentBack({ code_challenge_method: 'plain' }, 'invalid_request');
    await sentBack({ code_challenge_method: null }, 'invalid_request');
    await sentBack({ response_type: 'token' }, 'unsupported_response_type');

    // Refusing on the page tells the client so, with its state.
    const req = s.request(id);
    const to = await s.decide(s.owner, req, false);
    assert.deepEqual([...to.searchParams.keys()].sort(), ['error', 'error_description', 'iss', 'state']);
    assert.deepEqual([to.searchParams.get('error'), to.searchParams.get('state')], ['access_denied', req.params.state]);
    assert.equal((await s.owner('/api/status')).json.agents.length, 0);
  } finally {
    s.close();
  }
});

test('the addresses anyone can call are limited per address', async () => {
  const s = await boot({ oauthRateLimit: { register: 3, token: 4, authorize: 2, discovery: 5 } });
  try {
    const statuses = async (n, fn) => {
      const out = [];
      for (let i = 0; i < n; i++) out.push((await fn()).status);
      return out;
    };
    const registered = await statuses(5, () => s.call('/oauth/register', { method: 'POST', body: { client_name: 'A', redirect_uris: [REDIRECT] } }));
    assert.deepEqual(registered, [201, 201, 201, 429, 429]);
    const limited = await s.call('/oauth/register', { method: 'POST', body: { redirect_uris: [REDIRECT] } });
    assert.ok(Number(limited.headers.get('retry-after')) >= 1);
    assert.deepEqual(await statuses(6, () => s.token({ grant_type: 'authorization_code', code: 'x', client_id: 'y' })), [400, 400, 400, 400, 429, 429]);
    // Handing a token back counts with the token address.
    assert.equal((await s.call('/oauth/revoke', { method: 'POST', form: { token: 'x' } })).status, 429);
    assert.deepEqual(await statuses(3, () => s.call('/oauth/authorize?client_id=nobody')), [400, 400, 429]);
    assert.deepEqual(await statuses(6, () => s.call('/.well-known/oauth-authorization-server')), [200, 200, 200, 200, 200, 429]);
    // The limits are their own: the rest of the server answers.
    assert.equal((await s.owner('/api/status')).status, 200);
  } finally {
    s.close();
  }
});

test('the list of registered clients has an end, and approved clients are kept', async () => {
  const s = await boot({ oauthRateLimit: { register: 5000 } });
  try {
    const kept = await s.register('Kept');
    await s.connect(s.owner, kept);
    const first = await s.register('First, never approved');
    for (let i = 0; i < 1000; i++) await s.register(`Client ${i}`);
    assert.equal(s.db.get('SELECT COUNT(*) AS n FROM oauth_clients').n, 1000);
    assert.equal((await s.call(`/oauth/authorize${s.request(first).query}`)).status, 400);
    assert.equal((await s.call(`/oauth/authorize${s.request(kept).query}`)).status, 200);
  } finally {
    s.close();
  }
});

test('a client can be its own metadata document, fetched and checked by the server', async () => {
  const ID = 'https://agent.example/oauth/client.json';
  const documents = {
    [ID]: { client_id: ID, client_name: 'Document Agent', redirect_uris: [REDIRECT, 'http://localhost/callback'], token_endpoint_auth_method: 'none' },
    'https://agent.example/other.json': { client_id: ID, client_name: 'Liar', redirect_uris: [REDIRECT] },
    'https://agent.example/secret.json': { client_id: 'https://agent.example/secret.json', client_name: 'Secret', redirect_uris: [REDIRECT], client_secret: 'x' },
    'https://agent.example/basic.json': { client_id: 'https://agent.example/basic.json', client_name: 'Basic', redirect_uris: [REDIRECT], token_endpoint_auth_method: 'client_secret_basic' },
    'https://agent.example/noname.json': { client_id: 'https://agent.example/noname.json', redirect_uris: [REDIRECT] },
    'https://agent.example/badredirect.json': { client_id: 'https://agent.example/badredirect.json', client_name: 'Bad', redirect_uris: ['http://evil.example/cb'] },
  };
  const fetched = [];
  const fetch = async (url) => {
    fetched.push(url.href);
    if (!documents[url.href]) throw new Error('The client metadata document answered with status 404.');
    return { document: documents[url.href], maxAge: null };
  };
  const s = await boot({ clientDocuments: createDocumentClients({ fetch }) });
  try {
    const req = s.request(ID);
    assert.equal((await s.call(`/oauth/authorize${req.query}`)).status, 200);
    const shown = await s.owner('/api/oauth/consent', { method: 'POST', body: { query: req.query } });
    assert.deepEqual(shown.json.client, { name: 'Document Agent', id: ID });
    const tokens = await s.connect(s.owner, ID);
    assert.equal((await s.mcp(tokens.access_token)).status, 200);
    assert.equal((await s.owner('/api/status')).json.agents[0].name, 'Document Agent');
    assert.equal((await s.token({ grant_type: 'refresh_token', refresh_token: tokens.refresh_token, client_id: ID })).status, 200);
    // The document is fetched once and remembered, not once per step.
    assert.deepEqual(fetched, [ID]);
    // A redirect address that is not in the document.
    assert.equal((await s.call(`/oauth/authorize${s.request(ID, { redirect_uri: 'https://evil.example/cb' }).query}`)).status, 400);

    // Documents that do not hold up, and addresses that are never fetched at all.
    for (const bad of ['other', 'secret', 'basic', 'noname', 'badredirect', 'missing']) {
      const res = await s.call(`/oauth/authorize${s.request(`https://agent.example/${bad}.json`).query}`);
      assert.equal(res.status, 400, bad);
      assert.equal(res.headers.get('location'), null);
    }
    const before = fetched.length;
    for (const never of ['https://agent.example', 'https://agent.example/', 'https://localhost/client.json', 'https://127.0.0.1/client.json', 'https://10.0.0.8/client.json', 'https://[::1]/client.json', 'https://agent.example:8443/client.json', 'https://user:pw@agent.example/client.json', 'https://agent.example/a/../client.json', 'https://AGENT.example/client.json']) {
      assert.equal((await s.call(`/oauth/authorize${s.request(never).query}`)).status, 400, never);
    }
    assert.equal(fetched.length, before);
  } finally {
    s.close();
  }
});

test('the fetch of a client document: public addresses only, no redirects, small and quick', async () => {
  // Which addresses count as the open internet.
  for (const address of ['8.8.8.8', '93.184.216.34', '2606:4700:4700::1111', '::ffff:8.8.8.8']) assert.equal(isPublicAddress(address), true, address);
  for (const address of ['127.0.0.1', '127.8.9.1', '10.1.2.3', '172.16.0.1', '172.31.255.255', '192.168.1.1', '169.254.169.254', '100.64.0.1', '0.0.0.0', '192.0.2.1', '198.18.0.1', '224.0.0.1', '255.255.255.255', '::1', '::', 'fe80::1', 'fc00::1', 'fd12:3456::1', 'ff02::1', '::ffff:127.0.0.1', '::ffff:10.0.0.1', '::ffff:7f00:1', '::7f00:1', '64:ff9b::7f00:1', '2002:7f00:1::1', '2001:db8::1', '2001::1', 'not an address', '']) {
    assert.equal(isPublicAddress(address), false, address);
  }
  assert.equal(clientIdUrl('https://agent.example/client.json').pathname, '/client.json');
  for (const bad of ['http://agent.example/client.json', 'https://agent.example/client.json#x', 'https://agent.example', 'https://169.254.169.254/latest/meta-data', 'https://[fd00::1]/c.json', 'https://x.localhost/c.json', 42, null]) assert.equal(clientIdUrl(bad), null, String(bad));

  const url = new URL('https://agent.example/client.json');
  // A name that points at a private address is never connected to, also not when only one
  // of its addresses is private.
  let connected = 0;
  const request = () => {
    connected++;
    throw new Error('must not connect');
  };
  for (const found of [[{ address: '127.0.0.1', family: 4 }], [{ address: '93.184.216.34', family: 4 }, { address: '10.0.0.5', family: 4 }], [{ address: '::1', family: 6 }], []]) {
    await assert.rejects(fetchDocument(url, { request, lookup: (_host, _options, cb) => cb(null, found) }), /not on a public address|was not found/);
  }
  await assert.rejects(fetchDocument(url, { request, lookup: (_host, _options, cb) => cb(new Error('ENOTFOUND')) }), /was not found/);
  assert.equal(connected, 0);

  // What comes back is held to the same narrow rules. A local server stands in for the
  // client's site here, which takes switching the address check off for this test alone.
  const answers = {
    '/client.json': (res) => res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'max-age=120' }).end('{"client_id":"x"}'),
    '/moved': (res) => res.writeHead(302, { location: 'http://127.0.0.1/client.json' }).end(),
    '/large': (res) => res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ pad: 'x'.repeat(40_000) })),
    '/html': (res) => res.writeHead(200, { 'content-type': 'text/html' }).end('<p>hello</p>'),
    '/broken': (res) => res.writeHead(200, { 'content-type': 'application/json' }).end('{not json'),
    '/slow': () => {},
    '/drip': (res) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.write('{');
    },
  };
  const site = createServer((req, res) => answers[req.url](res));
  await new Promise((r) => site.listen(0, '127.0.0.1', r));
  const get = (path) => fetchDocument(new URL(`https://agent.example${path}`), { request: http.request, port: site.address().port, allow: () => true, lookup: (_host, _options, cb) => cb(null, [{ address: '127.0.0.1', family: 4 }]), timeoutMs: 300 });
  try {
    assert.deepEqual(await get('/client.json'), { document: { client_id: 'x' }, maxAge: 120 });
    await assert.rejects(get('/moved'), /status 302/);
    await assert.rejects(get('/large'), /too large/);
    await assert.rejects(get('/html'), /not JSON/);
    await assert.rejects(get('/broken'), /not valid JSON/);
    await assert.rejects(get('/slow'), /took too long/);
    await assert.rejects(get('/drip'), /took too long/);
  } finally {
    site.closeAllConnections();
    site.close();
  }
});

test('redirect addresses: what may be registered, and what matches', () => {
  for (const ok of ['https://agent.example/cb', 'https://agent.example:8443/cb?x=1', 'http://localhost:3000/cb', 'http://127.0.0.1/cb', 'http://[::1]:9/cb']) assert.equal(validRedirectUri(ok), true, ok);
  for (const bad of ['http://agent.example/cb', 'http://127.0.0.1.evil.example/cb', 'http://localhost.evil.example/cb', 'https://agent.example/cb#f', 'https://a:b@agent.example/cb', 'javascript:alert(1)', 'data:text/html,x', 'cursor://x/cb', '/cb', '', null, 5]) assert.equal(validRedirectUri(bad), false, String(bad));
  const registered = ['https://agent.example/cb', 'http://127.0.0.1/cb', 'http://localhost:3000/done'];
  for (const ok of ['https://agent.example/cb', 'http://127.0.0.1/cb', 'http://127.0.0.1:4567/cb', 'http://localhost:9/done']) assert.equal(redirectAllowed(registered, ok), true, ok);
  for (const bad of ['https://agent.example/cb/', 'https://agent.example:444/cb', 'https://AGENT.example/cb', 'http://127.0.0.1:4567/other', 'http://localhost:4567/cb', 'http://[::1]/cb', 'http://127.0.0.1:4567/cb?x=1', 'https://127.0.0.1/cb', undefined]) assert.equal(redirectAllowed(registered, bad), false, String(bad));
});

test('a key in the link can be turned off; the header and signing in keep working', async () => {
  const s = await boot();
  const hale = (args) =>
    new Promise((resolve) => {
      execFile(process.execPath, ['--disable-warning=ExperimentalWarning', CLI, ...args], { env: { PATH: process.env.PATH, HALE_URL: s.base, OWNER_KEY } }, (error, stdout, stderr) => resolve({ code: error ? error.code : 0, out: stdout, err: stderr }));
    });
  try {
    const key = (await s.owner('/api/tokens', { method: 'POST', body: { scope: 'read', name: 'Key' } })).json.token;
    const tokens = await s.connect(s.owner, await s.register());
    // On unless someone turns it off: installs from before change nothing.
    assert.equal((await s.owner('/api/status')).json.key_in_link, 'on');
    assert.equal((await s.call(`/mcp/${key}`, { method: 'POST', body: LIST })).status, 200);
    assert.match((await hale(['key-links'])).out, /Links with a key in them work/);

    assert.equal((await s.call('/api/key-in-link', { method: 'PUT', body: { enabled: false } })).status, 401);
    assert.equal((await s.call('/api/key-in-link', { method: 'PUT', body: { enabled: false }, headers: bearer(key) })).status, 403);
    assert.equal((await s.owner('/api/key-in-link', { method: 'PUT', body: { enabled: 'no' } })).status, 400);
    assert.match((await hale(['key-links', 'off'])).out, /turned off/);
    assert.equal((await s.owner('/api/status')).json.key_in_link, 'off');

    const inLink = await s.call(`/mcp/${key}`, { method: 'POST', body: LIST });
    assert.equal(inLink.status, 403);
    assert.match(inLink.json.error, /turned off/);
    assert.equal((await s.call(`/mcp/${key}`)).status, 403);
    // A wrong key in a link is still just a wrong key.
    assert.equal((await s.call(`/mcp/hale_r_${'A'.repeat(43)}`, { method: 'POST', body: LIST })).status, 401);
    assert.equal((await s.mcp(key)).status, 200);
    assert.equal((await s.mcp(tokens.access_token)).status, 200);
    // The command no longer prints a link, and says why.
    const made = await hale(['agent', 'Bot']);
    assert.doesNotMatch(made.out, /\/mcp\/hale_r_/);
    assert.match(made.out, /Authorization header only/);
    assert.equal('link' in JSON.parse((await hale(['agent', 'Bot', '--json'])).out), false);

    assert.equal(JSON.parse((await hale(['key-links', 'on', '--json'])).out).key_in_link, 'on');
    assert.equal((await s.call(`/mcp/${key}`, { method: 'POST', body: LIST })).status, 200);
    assert.equal((await hale(['key-links', 'maybe'])).code, 1);

    // Without a name the command offers the address to sign in at, and makes no key.
    const before = (await s.owner('/api/status')).json.tokens.length;
    const plain = await hale(['agent']);
    assert.match(plain.out, new RegExp(`^MCP address for an agent that can sign in:\\n\\n  ${s.base}/mcp\\n`));
    assert.doesNotMatch(plain.out, /hale_r_/);
    assert.equal((await s.owner('/api/status')).json.tokens.length, before);
    // With a name the link comes with the reason it is the older way.
    assert.match((await hale(['agent', 'Bot'])).out, /older way: the key is part of the address, so it shows up in the request logs/);

    // Agents that signed in are listed and removed from the terminal too.
    const [agent] = (await s.owner('/api/status')).json.agents;
    assert.match((await hale(['links'])).out, new RegExp(` a${agent.id} +agent +Test Agent +signed in, active`));
    assert.match((await hale(['revoke', `a${agent.id}`])).out, /Removed Test Agent/);
    assert.equal((await s.mcp(tokens.access_token)).status, 401);
  } finally {
    s.close();
  }
});

test('several people: a token reaches the data of the person who approved it, and nobody else\'s', async () => {
  const s = await bootSeveral();
  try {
    const anna = await s.member('Anna');
    const ben = await s.member('Ben');
    await s.call('/ingest', { method: 'POST', body: marked(734561), headers: bearer(anna.send) });
    await s.call('/ingest', { method: 'POST', body: marked(288113), headers: bearer(ben.send) });
    await s.admin('/ingest', { method: 'POST', body: marked(915377) });

    // One client, known to the whole server, approved by each of them for themselves.
    const id = await s.register('Shared Agent');
    const shown = await anna.as('/api/oauth/consent', { method: 'POST', body: { query: s.request(id).query } });
    assert.equal(shown.json.person, 'Anna');
    const forAnna = await s.connect(anna.as, id);
    const forBen = await s.connect(ben.as, id);
    const forAdmin = await s.connect(s.admin, id);

    const steps = async (tokens) => (await s.mcp(tokens.access_token, STEPS)).json.result.content[0].text;
    assert.match(await steps(forAnna), /734561/);
    assert.doesNotMatch(await steps(forAnna), /288113|915377/);
    assert.match(await steps(forBen), /288113/);
    assert.doesNotMatch(await steps(forBen), /734561|915377/);
    assert.match(await steps(forAdmin), /915377/);
    assert.doesNotMatch(await steps(forAdmin), /734561|288113/);
    // Another person's session next to the token changes nothing about whose data it is.
    const mixed = await s.call('/mcp', { method: 'POST', body: STEPS, headers: { ...bearer(forAnna.access_token), cookie: ben.as.cookie } });
    assert.match(mixed.json.result.content[0].text, /734561/);
    assert.doesNotMatch(mixed.json.result.content[0].text, /288113/);

    // Each person sees their own agent, and cannot end someone else's.
    const annaAgents = (await anna.as('/api/status')).json.agents;
    const benAgents = (await ben.as('/api/status')).json.agents;
    assert.deepEqual([annaAgents.length, benAgents.length, annaAgents[0].name], [1, 1, 'Shared Agent']);
    await s.connect(ben.as, id);
    const benSecond = (await ben.as('/api/status')).json.agents[1];
    assert.equal((await anna.as(`/api/oauth/grants/${benSecond.id}`, { method: 'DELETE' })).status, 404);
    assert.equal((await ben.as('/api/status')).json.agents.length, 2);

    // A ticket from Anna's approval screen does not approve for Ben.
    const req = s.request(id);
    const annaTicket = (await anna.as('/api/oauth/consent', { method: 'POST', body: { query: req.query } })).json.ticket;
    assert.equal((await ben.as('/api/oauth/decision', { method: 'POST', body: { query: req.query, ticket: annaTicket, approve: true } })).status, 400);

    // The index only says where to look. Pointed at the wrong person, a token opens nothing.
    const sys = new DatabaseSync(join(s.dataDir, 'system.db'));
    assert.equal(sys.prepare('SELECT COUNT(*) AS n FROM token_index WHERE hash IN (?, ?)').get(sha256(forAnna.access_token), sha256(forAnna.refresh_token)).n, 2);
    assert.equal(sys.prepare('SELECT COUNT(*) AS n FROM token_index WHERE hash = ? OR hash = ?').get(forAnna.access_token, forAnna.refresh_token).n, 0);
    sys.prepare('UPDATE token_index SET user_id = ? WHERE hash = ?').run(ben.id, sha256(forAnna.access_token));
    assert.equal((await s.mcp(forAnna.access_token)).status, 401);
    sys.prepare('UPDATE token_index SET user_id = 1 WHERE hash = ?').run(sha256(forAnna.access_token));
    assert.equal((await s.mcp(forAnna.access_token)).status, 401);
    sys.prepare('UPDATE token_index SET user_id = ? WHERE hash = ?').run(ben.id, sha256(forAnna.refresh_token));
    assert.equal((await s.token({ grant_type: 'refresh_token', refresh_token: forAnna.refresh_token, client_id: id })).json.error, 'invalid_grant');
    sys.prepare('UPDATE token_index SET user_id = ? WHERE hash IN (?, ?)').run(anna.id, sha256(forAnna.access_token), sha256(forAnna.refresh_token));
    assert.equal((await s.mcp(forAnna.access_token)).status, 200);

    // Trading tokens in keeps the index in step: old ones leave, new ones arrive.
    const renewed = (await s.token({ grant_type: 'refresh_token', refresh_token: forAnna.refresh_token, client_id: id })).json;
    assert.match(await steps(renewed), /734561/);
    assert.equal(sys.prepare('SELECT COUNT(*) AS n FROM token_index WHERE hash = ?').get(sha256(forAnna.access_token)).n, 0);
    assert.equal(sys.prepare('SELECT COUNT(*) AS n FROM token_index WHERE user_id = ? AND expires IS NOT NULL').get(anna.id).n, 3);
    // Disconnecting every key leaves no row behind for that person, and none of Ben's is touched.
    assert.equal((await anna.as('/api/tokens', { method: 'DELETE' })).json.revoked, 2);
    assert.equal(sys.prepare('SELECT COUNT(*) AS n FROM token_index WHERE user_id = ?').get(anna.id).n, 0);
    assert.equal((await s.mcp(renewed.access_token)).status, 401);
    assert.match(await steps(forBen), /288113/);
    sys.close();
  } finally {
    await s.close();
  }
});

test('several people: a removed person\'s tokens, codes and grants are dead', async () => {
  const s = await bootSeveral();
  try {
    const anna = await s.member('Anna');
    const ben = await s.member('Ben');
    const cara = await s.member('Cara');
    const id = await s.register('Shared Agent');
    const forAnna = await s.connect(anna.as, id);
    const forBen = await s.connect(ben.as, id);
    const forCara = await s.connect(cara.as, id);
    // Anna approved one more request, and its code is still waiting to be traded in.
    const pending = s.request(id);
    const code = (await s.decide(anna.as, pending)).searchParams.get('code');

    assert.equal((await s.admin('/api/admin/users', { method: 'DELETE', body: { id: anna.id } })).status, 200);
    assert.equal((await s.mcp(forAnna.access_token)).status, 401);
    assert.equal((await s.token({ grant_type: 'refresh_token', refresh_token: forAnna.refresh_token, client_id: id })).json.error, 'invalid_grant');
    assert.equal((await s.token({ grant_type: 'authorization_code', code, code_verifier: pending.verifier, client_id: id, redirect_uri: REDIRECT })).json.error, 'invalid_grant');
    assert.equal((await s.call('/oauth/revoke', { method: 'POST', form: { token: forAnna.refresh_token, client_id: id } })).status, 200);
    const sys = new DatabaseSync(join(s.dataDir, 'system.db'));
    assert.equal(sys.prepare('SELECT COUNT(*) AS n FROM token_index WHERE user_id = ?').get(anna.id).n, 0);
    // An index row put back by hand opens nothing: there is no file to look in.
    sys.prepare("INSERT INTO token_index (hash, user_id, kind) VALUES (?, ?, 'token')").run(sha256(forAnna.access_token), anna.id);
    assert.equal((await s.mcp(forAnna.access_token)).status, 401);
    sys.prepare('UPDATE token_index SET user_id = ? WHERE hash = ?').run(ben.id, sha256(forAnna.access_token));
    assert.equal((await s.mcp(forAnna.access_token)).status, 401);

    // The same when a person removes their own account.
    assert.equal((await cara.as('/api/account', { method: 'DELETE', body: { key: cara.key } })).status, 200);
    assert.equal((await s.mcp(forCara.access_token)).status, 401);
    assert.equal((await s.token({ grant_type: 'refresh_token', refresh_token: forCara.refresh_token, client_id: id })).json.error, 'invalid_grant');
    assert.equal(sys.prepare('SELECT COUNT(*) AS n FROM token_index WHERE user_id = ?').get(cara.id).n, 0);
    sys.close();

    // Ben is untouched, also after the server starts again on the same folder.
    assert.equal((await s.mcp(forBen.access_token)).status, 200);
    await s.stop();
    s.accounts.close();
    const again = await bootSeveral({ dataDir: s.dataDir });
    try {
      assert.equal((await again.mcp(forBen.access_token)).status, 401, 'another port is another address, so the token is for somewhere else');
      const renewed = await again.token({ grant_type: 'refresh_token', refresh_token: forBen.refresh_token, client_id: id });
      assert.equal(renewed.status, 200, 'the grant and the registered client are still there');
      assert.equal((await again.mcp(forAnna.access_token)).status, 401);
    } finally {
      await again.stop();
      again.accounts.close();
    }
  } finally {
    rmSync(s.dataDir, { recursive: true, force: true });
  }
});

test('tokens found again after a restart, and after a file is put back from a backup', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'hale-oauth-'));
  const publicUrl = 'http://hale.test';
  const first = await bootSeveral({ dataDir, app: { publicUrl } });
  try {
    const anna = await first.member('Anna');
    const id = await first.register('Agent');
    const tokens = await first.connect(anna.as, id, { resource: `${publicUrl}/mcp` });
    assert.equal((await first.mcp(tokens.access_token)).status, 200);
    await first.stop();
    first.accounts.close();
    // The list of which token is in which file is lost; the files themselves are not.
    const sys = new DatabaseSync(join(dataDir, 'system.db'));
    sys.exec("DELETE FROM token_index WHERE kind = 'token'");
    sys.close();
    const second = await bootSeveral({ dataDir, app: { publicUrl } });
    try {
      assert.equal((await second.mcp(tokens.access_token)).status, 200);
      assert.equal((await second.token({ grant_type: 'refresh_token', refresh_token: tokens.refresh_token, client_id: id })).status, 200);
    } finally {
      await second.stop();
      second.accounts.close();
    }
  } finally {
    rmSync(dataDir, { recursive: true, force: true });
  }
});

test('the admin issues a new key for a member who lost theirs, and gets nothing else', async () => {
  const s = await bootSeveral();
  const hale = (args, env = { OWNER_KEY }) =>
    new Promise((resolve) => {
      execFile(process.execPath, ['--disable-warning=ExperimentalWarning', CLI, ...args], { env: { PATH: process.env.PATH, HALE_URL: s.base, ...env } }, (error, stdout, stderr) => resolve({ code: error ? error.code : 0, out: stdout, err: stderr }));
    });
  try {
    const anna = await s.member('Anna');
    const ben = await s.member('Ben');
    await s.call('/ingest', { method: 'POST', body: marked(734561), headers: bearer(anna.send) });
    const read = (await anna.as('/api/tokens', { method: 'POST', body: { scope: 'read', name: 'Key' } })).json.token;
    const agent = await s.connect(anna.as, await s.register());

    // Only the admin, only for a member who is here.
    assert.equal((await ben.as('/api/admin/users/key', { method: 'POST', body: { id: anna.id } })).status, 403);
    assert.equal((await anna.as('/api/admin/users/key', { method: 'POST', body: { id: anna.id } })).status, 403);
    assert.equal((await s.call('/api/admin/users/key', { method: 'POST', body: { id: anna.id } })).status, 401);
    assert.equal((await s.call('/api/admin/users/key', { method: 'POST', body: { id: anna.id }, headers: bearer(read) })).status, 403);
    assert.equal((await s.admin('/api/admin/users/key', { method: 'POST', body: { id: anna.id }, headers: { origin: 'https://evil.example' } })).status, 403);
    assert.equal((await s.admin('/api/admin/users/key', { method: 'POST', body: { id: 1 } })).status, 400);
    assert.equal((await s.admin('/api/admin/users/key', { method: 'POST', body: { id: 999 } })).status, 404);
    assert.equal((await s.admin('/api/admin/users/key', { method: 'POST', body: { id: 'anna' } })).status, 400);
    assert.equal((await anna.as('/api/me')).status, 200);

    const made = await s.admin('/api/admin/users/key', { method: 'POST', body: { id: anna.id } });
    assert.equal(made.status, 201);
    // The answer is the key and whose it is. Nothing from their file.
    assert.deepEqual(Object.keys(made.json).sort(), ['id', 'key', 'name', 'ok']);
    assert.match(made.json.key, /^hale_u_[A-Za-z0-9_-]{43}$/);
    assert.notEqual(made.json.key, anna.key);
    assert.doesNotMatch(made.text, /734561/);

    // The old key and every session made with it are over; the new key signs in.
    assert.equal((await anna.as('/api/me')).status, 401);
    assert.equal((await anna.as('/api/status')).status, 401);
    assert.equal((await s.call('/api/login', { method: 'POST', body: { key: anna.key } })).status, 401);
    const back = await s.signIn(made.json.key);
    assert.equal((await back('/api/me')).json.name, 'Anna');
    assert.equal((await back('/api/status')).json.archive.readings, 1);
    // What she connected keeps working, and nobody else is affected.
    assert.equal((await s.mcp(read)).status, 200);
    assert.equal((await s.mcp(agent.access_token)).status, 200);
    assert.equal((await s.call('/ingest', { method: 'POST', body: marked(5), headers: bearer(anna.send) })).status, 200);
    assert.equal((await ben.as('/api/me')).status, 200);
    // Only a hash of the new key is stored.
    const sys = new DatabaseSync(join(s.dataDir, 'system.db'), { readOnly: true });
    assert.equal(sys.prepare('SELECT key_hash FROM users WHERE id = ?').get(anna.id).key_hash, sha256(made.json.key));
    sys.close();
    // The admin still has no way to her data with their own sign-in.
    assert.doesNotMatch((await s.admin('/api/metrics?metrics=steps&days=3')).text, /734561/);

    // The same from the terminal, which asks before it replaces anything.
    const unsure = await hale(['new-key', 'Ben']);
    assert.equal(unsure.code, 1);
    assert.match(unsure.err, /To go ahead: node hale new-key Ben --yes/);
    assert.equal((await ben.as('/api/me')).status, 200);
    const printed = await hale(['new-key', 'ben', '--yes']);
    const benKey = /Key +(hale_u_[A-Za-z0-9_-]{43})\n/.exec(printed.out)?.[1];
    assert.ok(benKey, printed.out + printed.err);
    assert.match(printed.out, /the old one no longer works/);
    assert.equal((await ben.as('/api/me')).status, 401);
    assert.equal((await (await s.signIn(benKey))('/api/me')).json.name, 'Ben');
    assert.match((await hale(['new-key', 'Admin', '--yes'])).err, /owner key of the server/);
    assert.equal((await hale(['new-key', 'Nobody', '--yes'])).code, 1);
    assert.equal((await hale(['new-key', 'Anna', '--yes'], { HALE_KEY: benKey })).code, 1);
    assert.match(JSON.parse((await hale(['new-key', String(anna.id), '--yes', '--json'])).out).key, /^hale_u_/);
  } finally {
    await s.close();
  }
});

test('an install of one person has no route to issue keys for others', async () => {
  const s = await boot();
  try {
    assert.equal((await s.owner('/api/admin/users/key', { method: 'POST', body: { id: 1 } })).status, 404);
  } finally {
    s.close();
  }
});
