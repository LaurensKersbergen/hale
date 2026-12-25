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
import { createApp, localAddress } from '../src/app.js';
import { clientIdUrl, createDocumentClients, fetchDocument, isPublicAddress } from '../src/client-metadata.js';
import { MAX_UNAPPROVED_PER_ADDRESS, addressGroup, createClients, readClientMetadata, redirectAllowed, validRedirectUri } from '../src/oauth.js';

const OWNER_KEY = 'test-owner-key-0123456789';
const CLI = fileURLToPath(new URL('../hale.js', import.meta.url));
const REDIRECT = 'https://agent.example/callback';
const iso = (d) => new Date(d).toISOString().slice(0, 19) + '+00:00';
const bearer = (t) => ({ authorization: `Bearer ${t}` });
const marked = (value) => ({ samples: [{ metric: 'steps', start: iso(Date.now() - 2 * 3600_000), end: iso(Date.now() - 3600_000), value, source: 'Watch' }] });
const LIST = { jsonrpc: '2.0', id: 1, method: 'tools/list' };
const STEPS = { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'get_metrics', arguments: { metrics: ['steps'], days: 2 } } };
// What a new agent may read unless the person ticks more: everything but meals, the cycle and pregnancy.
// What a new agent gets when the person approves the screen as it is: every area but the
// events, and remembering, which is ticked by default as in Supermemory.
const DEFAULT_SCOPE = 'read:briefing read:profile read:sleep read:workouts read:readings read:sources write:memory';
const ALL_SCOPES = ['read', 'read:briefing', 'read:profile', 'read:sleep', 'read:workouts', 'read:readings', 'read:events', 'read:sources', 'write:memory', 'write:settings'];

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

// Waits for a fetch that has to end by itself, for three seconds at most. After that the
// test fails and says why, where it would otherwise wait for ever.
const within = (promise, what) => {
  let timer;
  const late = new Promise((_, reject) => (timer = setTimeout(() => reject(new Error(`${what}: the fetch was still waiting after 3 seconds, so its own time limit does not work.`)), 3000)));
  return Promise.race([promise, late]).finally(() => clearTimeout(timer));
};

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
  // The admin agrees to the storing of their own health data, as the page asks of them once
  // someone else is on the server. Without it the server stores and shows nothing for them.
  assert.equal((await admin('/api/consent', { method: 'POST', body: { consent: true } })).status, 200);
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

// The account route also says whether consent was given. These tests look at the rest.
// Who is signed in, without what has tests of its own: consent, where to be reached, passkeys.
const noConsent = ({ consent, email, passkeys, ...rest }) => rest;

test('an agent finds out where to sign in, registers, and is told what the server supports', async () => {
  const s = await boot({ oauthRateLimit: { register: 100 } });
  try {
    const refused = await s.call('/mcp', { method: 'POST', body: LIST });
    assert.equal(refused.status, 401);
    const where = /resource_metadata="([^"]+)"/.exec(refused.headers.get('www-authenticate'))[1];
    assert.equal(where, `${s.base}/.well-known/oauth-protected-resource/mcp`);
    assert.match(refused.headers.get('www-authenticate'), /scope="read"/);

    const resource = (await s.call(new URL(where).pathname)).json;
    assert.deepEqual(resource, { resource: `${s.base}/mcp`, authorization_servers: [s.base], scopes_supported: ALL_SCOPES, bearer_methods_supported: ['header'], resource_name: 'Olna' });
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
    assert.deepEqual(meta.scopes_supported, ALL_SCOPES);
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
    // A box for each area, ticked but for meals, the cycle and pregnancy, one for
    // remembering, ticked for an agent that asks for nothing in particular, and one for
    // changing the settings, never ticked by itself.
    assert.deepEqual(shown.json.areas.map((a) => [a.area, a.checked, a.requested]), [['briefing', true, true], ['profile', true, true], ['sleep', true, true], ['workouts', true, true], ['readings', true, true], ['events', false, true], ['sources', true, true], ['write:memory', true, false], ['write:settings', false, false]]);
    assert.equal(shown.json.areas.find((a) => a.area === 'events').name, 'Meals, the menstrual cycle and pregnancy');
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
    assert.deepEqual([traded.json.token_type, traded.json.expires_in, traded.json.scope], ['Bearer', 3600, DEFAULT_SCOPE]);

    // The agent reads, over MCP and as text, with the token in the header. Not the events:
    // nobody ticked them. It may remember: that box was ticked. The settings it may ask for.
    const listed = await s.mcp(traded.json.access_token);
    assert.equal(listed.status, 200);
    assert.deepEqual(listed.json.result.tools.map((t) => t.name), ['get_longevity_briefing', 'get_profile', 'list_metrics', 'get_metrics', 'get_sleep', 'get_workouts', 'get_sources', 'recall', 'remember', 'forget', 'update_profile', 'set_targets', 'set_body', 'list_connections', 'get_activity', 'get_setup_guide', 'complete_setup']);
    assert.ok(listed.json.result.tools.filter((t) => t.name.startsWith('set_')).every((t) => t.description.startsWith("Needs the user's approval")));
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
    assert.deepEqual([second.json.token_type, second.json.expires_in, second.json.scope], ['Bearer', 3600, DEFAULT_SCOPE]);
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
    const elsewhere = ['https://other.example/mcp', `${s.base}/api/briefing`, s.base, `${s.base}/mcp?x=1`];
    // Asking for a token for somewhere else is refused on a page of Hale itself: nobody is
    // sent anywhere, signed in or not, as long as this person has not connected the client.
    for (const resource of elsewhere) {
      const req = s.request(id, { resource });
      for (const res of [await s.call(`/oauth/authorize${req.query}`), await s.owner(`/oauth/authorize${req.query}`)]) {
        assert.equal(res.status, 400, resource);
        assert.equal(res.headers.get('location'), null);
        assert.match(res.text, /gives tokens for .*\/mcp only/);
      }
      // The page cannot approve such a request either.
      const shown = await s.owner('/api/oauth/consent', { method: 'POST', body: { query: req.query } });
      assert.equal(shown.status, 400);
      assert.equal(shown.json.redirect, undefined);
      assert.equal('ticket' in shown.json, false);
    }
    // Once the person has connected the client, the error is answered to the client, as
    // OAuth asks. Still not for someone who is not signed in.
    const first = await s.connect(s.owner, id);
    for (const resource of elsewhere) {
      const req = s.request(id, { resource });
      assert.equal((await s.call(`/oauth/authorize${req.query}`)).status, 400);
      const res = await s.owner(`/oauth/authorize${req.query}`);
      assert.equal(res.status, 302, resource);
      const to = new URL(res.headers.get('location'));
      assert.equal(to.origin + to.pathname, REDIRECT);
      assert.deepEqual([to.searchParams.get('error'), to.searchParams.get('state'), to.searchParams.get('iss')], ['invalid_target', req.params.state, s.base]);
      assert.equal(to.searchParams.has('code'), false);
      const shown = await s.owner('/api/oauth/consent', { method: 'POST', body: { query: req.query } });
      assert.match(shown.json.redirect, /error=invalid_target/);
      assert.equal('ticket' in shown.json, false);
    }
    await s.call('/oauth/revoke', { method: 'POST', form: { token: first.refresh_token, client_id: id } });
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

    // PKCE with S256 is required. Anyone can register a client with any redirect address,
    // so a wrong request is not answered there: it is refused on a page of Hale itself,
    // for a stranger and for a signed-in person who never connected this client.
    const wrong = [[{ code_challenge: null }, 'invalid_request'], [{ code_challenge: 'short' }, 'invalid_request'], [{ code_challenge_method: 'plain' }, 'invalid_request'], [{ code_challenge_method: null }, 'invalid_request'], [{ response_type: 'token' }, 'unsupported_response_type']];
    const evil = await s.register('Evil', ['https://evil.example/phish']);
    for (const [extra] of wrong) {
      for (const [client_id, redirect_uri] of [[id, REDIRECT], [evil, 'https://evil.example/phish']]) {
        const query = s.request(client_id, { redirect_uri, ...extra }).query;
        for (const res of [await s.call(`/oauth/authorize${query}`), await s.owner(`/oauth/authorize${query}`)]) {
          assert.equal(res.status, 400, JSON.stringify(extra));
          assert.equal(res.headers.get('location'), null);
          assert.match(res.headers.get('content-type'), /^text\/plain/);
        }
        const asked = await s.owner('/api/oauth/consent', { method: 'POST', body: { query } });
        assert.equal(asked.status, 400);
        assert.equal(asked.json.redirect, undefined);
      }
    }
    // For a client this person has connected, the error goes to the client, as OAuth asks.
    const connected = await s.connect(s.owner, id);
    const sentBack = async (extra, error) => {
      assert.equal((await arrive(extra)).status, 400, 'not signed in');
      const res = await s.owner(`/oauth/authorize${s.request(id, extra).query}`);
      assert.equal(res.status, 302, JSON.stringify(extra));
      const to = new URL(res.headers.get('location'));
      assert.equal(to.origin + to.pathname, REDIRECT);
      assert.equal(to.searchParams.get('error'), error);
      assert.equal(to.searchParams.get('iss'), s.base);
      assert.equal(to.searchParams.has('code'), false);
    };
    for (const [extra, error] of wrong) await sentBack(extra, error);
    await s.call('/oauth/revoke', { method: 'POST', form: { token: connected.refresh_token, client_id: id } });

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
    // A flood right after, from one address: it stops at twenty clients that nobody approved
    // for that address, and nobody who just registered is pushed out.
    let refused = null;
    for (let i = 0; i < 1000; i++) {
      const res = await s.call('/oauth/register', { method: 'POST', body: { client_name: `Client ${i}`, redirect_uris: [REDIRECT] } });
      if (res.status !== 201) refused ??= res;
    }
    assert.equal(s.db.get('SELECT COUNT(*) AS n FROM oauth_clients').n, 1 + MAX_UNAPPROVED_PER_ADDRESS);
    assert.equal(refused.status, 429);
    assert.ok(Number(refused.headers.get('retry-after')) >= 60);
    assert.equal((await s.call(`/oauth/authorize${s.request(first).query}`)).status, 200);
    assert.equal((await s.call(`/oauth/authorize${s.request(kept).query}`)).status, 200);

    // The same list with the clock in hand, filled up to 1000 from other addresses, ten
    // clients each. The list as a whole stops there.
    const clients = createClients(s.db);
    const at = Date.now();
    for (let i = 0; clients.count() < 1000; i++) assert.ok(clients.register({ name: `Other ${i}`, redirectUris: [REDIRECT] }, at, `198.51.${Math.floor(i / 2550)}.${Math.floor(i / 10) % 255}`));
    // Ten minutes on, a new one registers from an address of its own. The oldest that nobody
    // approved of the address with the most of them makes room; the approved one stays.
    const late = clients.register({ name: 'Later', redirectUris: [REDIRECT] }, at + 11 * 60_000, '203.0.113.7');
    assert.ok(late);
    assert.equal(clients.count(), 1000);
    assert.equal(clients.get(first, at + 11 * 60_000), null);
    assert.ok(clients.get(kept, at + 11 * 60_000));
    // One a signed-in person looked at is kept for an hour.
    const [second, third] = s.db.all("SELECT client_id FROM oauth_clients WHERE approved = 0 ORDER BY seq LIMIT 2").map((row) => row.client_id);
    clients.seen(second, at + 11 * 60_000);
    assert.ok(clients.register({ name: 'Another', redirectUris: [REDIRECT] }, at + 12 * 60_000, '203.0.113.8'));
    assert.ok(clients.get(second, at + 12 * 60_000));
    assert.equal(clients.get(third, at + 12 * 60_000), null);
    // What one registration stores is small.
    assert.ok(s.db.get('SELECT MAX(LENGTH(redirect_uris)) AS n FROM oauth_clients').n < 2200);
    // A day on, every client nobody approved is forgotten: it is not found, and the next
    // registration clears the rows. The approved one is still there.
    const dayOn = at + 86400_000 + 13 * 60_000;
    assert.equal(clients.get(late.id, dayOn), null);
    assert.ok(clients.get(late.id, dayOn - 3600_000));
    assert.ok(clients.register({ name: 'Next day', redirectUris: [REDIRECT] }, dayOn));
    assert.equal(clients.count(), 2);
    assert.ok(clients.get(kept, dayOn));
  } finally {
    s.close();
  }
});

test('a flood of registrations from many addresses cannot keep a new app out', async () => {
  const s = await boot({ trustProxy: true, publicUrl: 'https://hale.example.com', oauthRateLimit: { register: 5000 } });
  try {
    const register = (name, from) => s.call('/oauth/register', { method: 'POST', body: { client_name: name, redirect_uris: [REDIRECT] }, headers: { 'x-forwarded-for': from } });
    // A hundred networks, ten registrations each, all within the last minutes: the list is full.
    for (let i = 0; i < 1000; i++) assert.equal((await register(`Flood ${i}`, `2001:db8:0:${Math.floor(i / 10).toString(16)}::${i % 10}`)).status, 201);
    const clients = createClients(s.db);
    assert.equal(clients.count(), 1000);
    // A new app from an address of its own registers at once, and so do the next ones.
    const legit = await register('Legit', '203.0.113.7');
    assert.equal(legit.status, 201, legit.text);
    for (let i = 0; i < 30; i++) assert.equal((await register(`Flood again ${i}`, `2001:db8:0:${i.toString(16)}::99`)).status, 201);
    // The flood pushed out its own clients. The new app, with one client, is still there.
    assert.equal(clients.count(), 1000);
    assert.ok(clients.get(legit.json.client_id));
    assert.equal(s.db.get("SELECT COUNT(*) AS n FROM oauth_clients WHERE name LIKE 'Flood%'").n, 999);

    // One network counts as one address: every address in an IPv6 /64 shares twenty places.
    const one = createClients(openDb(':memory:'));
    const at = Date.now();
    for (let i = 0; i < MAX_UNAPPROVED_PER_ADDRESS; i++) assert.ok(one.register({ name: `N ${i}`, redirectUris: [REDIRECT] }, at, `2001:db8:1:2::${i.toString(16)}`));
    assert.equal(one.register({ name: 'One more', redirectUris: [REDIRECT] }, at, '2001:db8:1:2:ffff::1'), null);
    assert.ok(one.register({ name: 'Next door', redirectUris: [REDIRECT] }, at, '2001:db8:1:3::1'));
    // Ten minutes on, the address may register again: its own oldest makes room.
    assert.ok(one.register({ name: 'Later', redirectUris: [REDIRECT] }, at + 11 * 60_000, '2001:db8:1:2::1'));
    assert.equal(one.count(), MAX_UNAPPROVED_PER_ADDRESS + 1);
    assert.deepEqual(['2001:DB8:1:2::9', '[2001:db8:1:2:a:b:c:d]', '::ffff:203.0.113.7', '203.0.113.7', '::1', 'fe80::1%eth0'].map(addressGroup), ['2001:db8:1:2::/64', '2001:db8:1:2::/64', '203.0.113.7', '203.0.113.7', '0:0:0:0::/64', 'fe80:0:0:0::/64']);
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
    // Held to three seconds by the test itself: without the fetch's own time limit these
    // two would wait for ever, and a test that hangs says nothing.
    await within(assert.rejects(get('/slow'), /took too long/), '/slow');
    await within(assert.rejects(get('/drip'), /took too long/), '/drip');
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
    const send = (await s.owner('/api/tokens', { method: 'POST', body: { scope: 'write', name: 'Script' } })).json.token;
    const sendLinks = [`/ingest/${send}`, `/api/ingest/${send}`, `/api/v1/ingest/${send}`, `/ingest/${send}/`];
    const tokens = await s.connect(s.owner, await s.register());
    // On unless someone turns it off: installs from before change nothing.
    assert.equal((await s.owner('/api/status')).json.key_in_link, 'on');
    assert.equal((await s.call(`/mcp/${key}`, { method: 'POST', body: LIST })).status, 200);
    for (const link of sendLinks) assert.equal((await s.call(link, { method: 'POST', body: marked(11) })).status, 200, link);
    assert.match((await hale(['source', 'Garmin'])).out, /\/ingest\/hale_w_/);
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
    // A send link is a link with a key in it too: it stops, and nothing it carried is stored.
    const stored = s.db.get('SELECT COUNT(*) AS n FROM raw').n;
    for (const link of sendLinks) {
      const res = await s.call(link, { method: 'POST', body: marked(999) });
      assert.equal(res.status, 403, link);
      assert.match(res.json.error, /turned off.*Authorization header/);
    }
    assert.equal(s.db.get('SELECT COUNT(*) AS n FROM raw').n, stored);
    assert.equal((await s.call(`/ingest/hale_w_${'A'.repeat(43)}`, { method: 'POST', body: marked(1) })).status, 401);
    // The same key in a header keeps working, which is how the iPhone app sends.
    assert.equal((await s.call('/ingest', { method: 'POST', body: marked(12), headers: bearer(send) })).status, 200);
    assert.equal((await s.call('/api/ingest', { method: 'POST', body: marked(12), headers: bearer(send) })).status, 200);
    // The command for a source prints the address and the header, not a link.
    const source = await hale(['source', 'Garmin']);
    assert.doesNotMatch(source.out, /\/ingest\/hale_w_/);
    assert.match(source.out, /Authorization header only/);
    assert.match(source.out, new RegExp(`Address +${s.base}/ingest\\n`));
    assert.match(source.out, /Authorization header +Bearer hale_w_/);
    assert.equal('link' in JSON.parse((await hale(['source', 'Garmin', '--json'])).out), false);
    assert.match((await hale(['key-links'])).out, /agent links and send links alike/);
    // The command no longer prints a link, and says why.
    const made = await hale(['agent', 'Bot']);
    assert.doesNotMatch(made.out, /\/mcp\/hale_r_/);
    assert.match(made.out, /Authorization header only/);
    assert.equal('link' in JSON.parse((await hale(['agent', 'Bot', '--json'])).out), false);

    assert.equal(JSON.parse((await hale(['key-links', 'on', '--json'])).out).key_in_link, 'on');
    assert.equal((await s.call(`/mcp/${key}`, { method: 'POST', body: LIST })).status, 200);
    assert.equal((await s.call(`/ingest/${send}`, { method: 'POST', body: marked(13) })).status, 200);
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

test('a lost key: the admin issues a one-time reset code and never a key; whoever redeems it gets the new key, and the member sees that it was replaced', async () => {
  const s = await bootSeveral();
  const hale = (args, env = { OWNER_KEY }) =>
    new Promise((resolve) => {
      execFile(process.execPath, ['--disable-warning=ExperimentalWarning', CLI, ...args], { env: { PATH: process.env.PATH, HALE_URL: s.base, ...env } }, (error, stdout, stderr) => resolve({ code: error ? error.code : 0, out: stdout, err: stderr }));
    });
  // This test is about the code and the key. It asks to leave agents and sources alone, which
  // was the only behaviour before; ending them is in a test of its own below.
  const redeem = (code, headers = {}) => s.call('/api/reset', { method: 'POST', body: { code, end_agents: false }, headers });
  const person = async (id) => (await s.admin('/api/admin/users')).json.users.find((u) => u.id === id);
  try {
    const anna = await s.member('Anna');
    const ben = await s.member('Ben');
    await s.call('/ingest', { method: 'POST', body: marked(734561), headers: bearer(anna.send) });
    const read = (await anna.as('/api/tokens', { method: 'POST', body: { scope: 'read', name: 'Key' } })).json.token;
    const agent = await s.connect(anna.as, await s.register());

    // The route that handed the admin a working key is gone.
    assert.equal((await s.admin('/api/admin/users/key', { method: 'POST', body: { id: anna.id } })).status, 404);
    assert.equal((await anna.as('/api/admin/users/key', { method: 'POST', body: { id: anna.id } })).status, 403);

    // Only the admin, only for a member who is here.
    assert.equal((await ben.as('/api/admin/users/reset', { method: 'POST', body: { id: anna.id } })).status, 403);
    assert.equal((await anna.as('/api/admin/users/reset', { method: 'POST', body: { id: anna.id } })).status, 403);
    assert.equal((await s.call('/api/admin/users/reset', { method: 'POST', body: { id: anna.id } })).status, 401);
    assert.equal((await s.call('/api/admin/users/reset', { method: 'POST', body: { id: anna.id }, headers: bearer(read) })).status, 403);
    assert.equal((await s.admin('/api/admin/users/reset', { method: 'POST', body: { id: anna.id }, headers: { origin: 'https://evil.example' } })).status, 403);
    assert.equal((await s.admin('/api/admin/users/reset', { method: 'POST', body: { id: 1 } })).status, 400);
    assert.equal((await s.admin('/api/admin/users/reset', { method: 'POST', body: { id: 999 } })).status, 404);
    assert.equal((await s.admin('/api/admin/users/reset', { method: 'POST', body: { id: 'anna' } })).status, 400);
    assert.equal((await anna.as('/api/me')).status, 200);
    assert.equal('reset' in (await person(anna.id)), false);

    const made = await s.admin('/api/admin/users/reset', { method: 'POST', body: { id: anna.id } });
    assert.equal(made.status, 201);
    // The answer is a code and whose it is. No key, and nothing from their file.
    assert.deepEqual(Object.keys(made.json).sort(), ['code', 'expires', 'id', 'name', 'ok']);
    assert.match(made.json.code, /^[A-Z2-9]{5}(-[A-Z2-9]{5}){3}$/);
    assert.doesNotMatch(made.text, /hale_u_|734561/);
    const until = made.json.expires - Date.now() / 1000;
    assert.ok(until > 24 * 3600 - 60 && until <= 24 * 3600);
    assert.equal((await person(anna.id)).reset.state, 'open');

    // The code alone gives no access to anything: it is not a key, a session or a token.
    assert.equal((await s.call('/api/login', { method: 'POST', body: { key: made.json.code } })).status, 401);
    for (const path of ['/api/me', '/api/status', '/api/export', '/api/briefing', '/api/metrics?metrics=steps&days=3']) {
      assert.equal((await s.call(path, { headers: bearer(made.json.code) })).status, 401, path);
      assert.equal((await s.call(path, { headers: { cookie: `hale_session=${made.json.code}` } })).status, 401, path);
    }
    assert.equal((await s.mcp(made.json.code)).status, 401);
    // Until someone redeems it nothing changes for the member.
    assert.equal((await anna.as('/api/me')).status, 200);
    assert.deepEqual(noConsent((await anna.as('/api/me')).json), { name: 'Anna', role: 'member' });
    assert.equal((await s.call('/api/login', { method: 'POST', body: { key: anna.key } })).status, 200);
    // Only a hash of the code is stored.
    let sys = new DatabaseSync(join(s.dataDir, 'system.db'), { readOnly: true });
    const kept = sys.prepare('SELECT code_hash FROM key_resets WHERE user_id = ?').get(anna.id).code_hash;
    assert.equal(kept, sha256(`reset:${made.json.code.replaceAll('-', '')}`));
    assert.doesNotMatch(JSON.stringify(sys.prepare('SELECT * FROM key_resets').all()), new RegExp(made.json.code.replaceAll('-', '')));
    sys.close();

    // A wrong code, and a code from another site, get nothing.
    assert.equal((await redeem('AAAAA-AAAAA-AAAAA-AAAAA')).status, 401);
    assert.equal((await redeem(null)).status, 401);
    assert.equal((await redeem(made.json.code, { origin: 'https://evil.example' })).status, 403);
    assert.equal((await anna.as('/api/me')).status, 200);
    // A new code takes the place of the one before it.
    const second = (await s.admin('/api/admin/users/reset', { method: 'POST', body: { id: anna.id } })).json;
    assert.equal((await redeem(made.json.code)).status, 401);

    // Redeeming: the server makes the key and shows it once, to whoever holds the code.
    const before = Math.floor(Date.now() / 1000);
    const redeemed = await redeem(second.code.toLowerCase());
    assert.equal(redeemed.status, 200);
    assert.deepEqual(Object.keys(redeemed.json).sort(), ['key', 'name', 'ok']);
    assert.equal(redeemed.json.name, 'Anna');
    assert.match(redeemed.json.key, /^hale_u_[A-Za-z0-9_-]{43}$/);
    assert.notEqual(redeemed.json.key, anna.key);
    assert.equal(redeemed.headers.get('set-cookie'), null);
    // The code works once.
    assert.equal((await redeem(second.code)).status, 401);

    // The old key and every session made with it are over; the new key signs in.
    assert.equal((await anna.as('/api/me')).status, 401);
    assert.equal((await anna.as('/api/status')).status, 401);
    assert.equal((await s.call('/api/login', { method: 'POST', body: { key: anna.key } })).status, 401);
    const back = await s.signIn(redeemed.json.key);
    assert.equal((await back('/api/status')).json.archive.readings, 1);
    // Her page says that the key was replaced, when and how. It is stored, so it is there
    // at every sign-in, whoever redeemed the code.
    const me = (await back('/api/me')).json;
    assert.deepEqual(Object.keys(me).sort(), ['consent', 'email', 'key_changes', 'key_replaced', 'name', 'passkeys', 'role']);
    assert.ok(me.key_replaced >= before && me.key_replaced <= before + 5);
    assert.deepEqual(me.key_changes, [{ at: me.key_replaced, how: 'reset' }]);
    assert.deepEqual((await (await s.signIn(redeemed.json.key))('/api/me')).json, me);
    // The admin sees that the code was used, and nothing else changed for the admin.
    assert.deepEqual((await person(anna.id)).reset, { state: 'used', at: me.key_replaced });
    assert.doesNotMatch((await s.admin('/api/metrics?metrics=steps&days=3')).text, /734561/);
    // What she connected keeps working, and nobody else is affected.
    assert.equal((await s.mcp(read)).status, 200);
    assert.equal((await s.mcp(agent.access_token)).status, 200);
    assert.equal((await s.call('/ingest', { method: 'POST', body: marked(5), headers: bearer(anna.send) })).status, 200);
    assert.equal((await ben.as('/api/me')).status, 200);
    assert.deepEqual(noConsent((await ben.as('/api/me')).json), { name: 'Ben', role: 'member' });
    // Only a hash of the new key is stored.
    sys = new DatabaseSync(join(s.dataDir, 'system.db'), { readOnly: true });
    assert.equal(sys.prepare('SELECT key_hash FROM users WHERE id = ?').get(anna.id).key_hash, sha256(redeemed.json.key));
    sys.close();

    // What this does not stop, and why it cannot happen unseen: an admin who keeps a code
    // and redeems it gets in. The member is locked out at that moment, and the replacement
    // stays on her page, also after she is let in again with another code.
    const keptByAdmin = (await s.admin('/api/admin/users/reset', { method: 'POST', body: { id: anna.id } })).json;
    const adminAsAnna = await s.signIn((await redeem(keptByAdmin.code)).json.key);
    assert.equal((await adminAsAnna('/api/export')).status, 200);
    assert.equal((await back('/api/me')).status, 401);
    assert.equal((await s.call('/api/login', { method: 'POST', body: { key: redeemed.json.key } })).status, 401);
    const again = (await s.admin('/api/admin/users/reset', { method: 'POST', body: { id: anna.id } })).json;
    const annaAgain = await s.signIn((await redeem(again.code)).json.key);
    // Her redeeming ends the session the admin made.
    assert.equal((await adminAsAnna('/api/me')).status, 401);
    assert.equal((await adminAsAnna('/api/export')).status, 401);
    const seen = (await annaAgain('/api/me')).json.key_changes;
    assert.deepEqual(seen.map((c) => c.how), ['reset', 'reset', 'reset']);

    // A code is good for 24 hours, and the admin can take an open one back.
    const expiring = s.accounts.createReset(ben.id, Date.now() - 24 * 3600_000 - 1000);
    assert.equal((await redeem(expiring.code)).status, 401);
    assert.equal((await person(ben.id)).reset.state, 'expired');
    const almost = s.accounts.createReset(ben.id, Date.now() - 23 * 3600_000);
    assert.equal((await person(ben.id)).reset.state, 'open');
    assert.equal((await ben.as('/api/admin/users/reset', { method: 'DELETE', body: { id: ben.id } })).status, 403);
    assert.equal((await s.admin('/api/admin/users/reset', { method: 'DELETE', body: { id: ben.id } })).status, 200);
    assert.equal((await s.admin('/api/admin/users/reset', { method: 'DELETE', body: { id: ben.id } })).status, 404);
    assert.equal((await redeem(almost.code)).status, 401);
    assert.equal((await ben.as('/api/me')).status, 200);

    // The same from the terminal, which asks first and says what the code can do.
    const unsure = await hale(['reset-code', 'Ben']);
    assert.equal(unsure.code, 1);
    assert.match(unsure.err, /Whoever redeems it gets their new key.*To go ahead: node hale reset-code Ben --yes/);
    const printed = await hale(['reset-code', 'ben', '--yes']);
    const benCode = /Code +([A-Z2-9-]{23})\n/.exec(printed.out)?.[1];
    assert.ok(benCode, printed.out + printed.err);
    assert.doesNotMatch(printed.out, /hale_u_/);
    assert.match(printed.out, /works once, for 24 hours/);
    assert.match(printed.out, /The code is not a key, and you never see theirs\. But whoever redeems the code gets the new key\. If you redeemed it yourself you would be signed in as Ben\. They would notice: their key stops working, and their page says from then on that the key was replaced/);
    assert.match((await hale(['users'])).out, /Reset code for Ben: open, not used yet\./);
    assert.equal((await ben.as('/api/me')).status, 200);
    const benKey = (await redeem(benCode)).json.key;
    assert.equal((await ben.as('/api/me')).status, 401);
    assert.equal((await (await s.signIn(benKey))('/api/me')).json.name, 'Ben');
    assert.match((await hale(['users'])).out, /Reset code for Ben: used on \d{4}-\d\d-\d\d\./);
    assert.match((await hale(['reset-code', 'Admin', '--yes'])).err, /owner key of the server/);
    assert.equal((await hale(['reset-code', 'Nobody', '--yes'])).code, 1);
    assert.equal((await hale(['reset-code', 'Anna', '--yes'], { HALE_KEY: benKey })).code, 1);
    assert.match(JSON.parse((await hale(['reset-code', String(anna.id), '--yes', '--json'])).out).code, /^[A-Z2-9-]{23}$/);
    // The old command is gone.
    assert.equal((await hale(['new-key', 'Ben', '--yes'])).code, 1);

    // Wrong codes are counted per address; after five the address waits.
    const tries = [];
    for (let i = 0; i < 7; i++) tries.push((await redeem(`BBBBB-BBBBB-BBBBB-BBBB${i + 2}`)).status);
    assert.deepEqual(tries.slice(-2), [429, 429]);
  } finally {
    await s.close();
  }
});

test('a member changes their own key while signed in, with the old key', async () => {
  const s = await bootSeveral();
  try {
    const anna = await s.member('Anna');
    const ben = await s.member('Ben');
    const other = await s.signIn(anna.key);
    const change = (as, key, headers = {}) => as('/api/account/key', { method: 'POST', body: { key }, headers });
    // Signed in, with the key she has, from this site.
    assert.equal((await s.call('/api/account/key', { method: 'POST', body: { key: anna.key } })).status, 401);
    assert.equal((await change(anna.as, ben.key)).status, 401);
    assert.equal((await change(anna.as, undefined)).status, 401);
    assert.equal((await change(ben.as, anna.key)).status, 401);
    assert.equal((await change(anna.as, anna.key, { origin: 'https://evil.example' })).status, 403);
    assert.equal((await change(s.admin, OWNER_KEY)).status, 400);
    assert.equal((await anna.as('/api/me')).status, 200);

    const made = await change(anna.as, anna.key);
    assert.equal(made.status, 200);
    assert.deepEqual(Object.keys(made.json).sort(), ['key', 'ok']);
    assert.match(made.json.key, /^hale_u_[A-Za-z0-9_-]{43}$/);
    assert.notEqual(made.json.key, anna.key);
    // The old key and the sessions made with it are over, on every device.
    assert.equal((await anna.as('/api/me')).status, 401);
    assert.equal((await other('/api/me')).status, 401);
    assert.equal((await s.call('/api/login', { method: 'POST', body: { key: anna.key } })).status, 401);
    // This browser was signed in again with the new key.
    const cookie = made.headers.get('set-cookie');
    assert.match(cookie, /^hale_session=m\.\d+\.\d+\.[\w-]+; HttpOnly; SameSite=Strict; Path=\/; Max-Age=\d+$/);
    const here = (await s.call('/api/me', { headers: { cookie: cookie.split(';')[0] } })).json;
    assert.equal(here.name, 'Anna');
    assert.deepEqual(here.key_changes.map((c) => c.how), ['self']);
    assert.equal((await (await s.signIn(made.json.key))('/api/me')).status, 200);
    assert.equal((await ben.as('/api/me')).status, 200);
    // Wrong keys are counted and slowed down.
    const fresh = await s.signIn(made.json.key);
    const tries = [];
    for (let i = 0; i < 10; i++) tries.push((await change(fresh, 'wrong')).status);
    assert.equal(tries.at(-1), 429);
  } finally {
    await s.close();
  }
});

test('a key or agent planted by whoever redeemed a reset code ends with the next reset or key change', async () => {
  const s = await bootSeveral();
  try {
    const anna = await s.member('Anna');
    const ben = await s.member('Ben');
    const benAgent = await s.connect(ben.as, await s.register());
    const reset = async () => (await s.admin('/api/admin/users/reset', { method: 'POST', body: { id: anna.id } })).json.code;
    const reads = async (token) => (await s.mcp(token)).status;
    const sends = async (token) => (await s.call('/ingest', { method: 'POST', body: marked(5), headers: bearer(token) })).status;

    // Someone else redeems a code, and makes a read key, a send key and an agent as Anna.
    const intruder = await s.signIn((await s.call('/api/reset', { method: 'POST', body: { code: await reset(), end_agents: false } })).json.key);
    const planted = (await intruder('/api/tokens', { method: 'POST', body: { scope: 'read', name: 'agent' } })).json.token;
    const plantedSend = (await intruder('/api/tokens', { method: 'POST', body: { scope: 'write', name: 'phone' } })).json.token;
    const plantedClient = await s.register();
    const plantedAgent = await s.connect(intruder, plantedClient);
    // And approves one more agent, whose code is not traded in yet.
    const waiting = s.request(plantedClient);
    const waitingCode = (await s.decide(intruder, waiting)).searchParams.get('code');
    const pairing = (await intruder('/api/pairing', { method: 'POST', body: {} })).json.code;
    assert.deepEqual([await reads(planted), await reads(plantedAgent.access_token), await sends(plantedSend)], [200, 200, 200]);

    // Anna gets a second code and redeems it the way the page does by default.
    assert.equal((await s.call('/api/reset', { method: 'POST', body: { code: await reset(), end_agents: 'yes' } })).status, 400);
    const redeemed = await s.call('/api/reset', { method: 'POST', body: { code: await reset() } });
    assert.equal(redeemed.status, 200);
    assert.deepEqual(redeemed.json.ended, { keys: 3, agents: 1 });
    assert.deepEqual(Object.keys(redeemed.json).sort(), ['ended', 'key', 'name', 'ok']);
    // Everything the intruder left behind is over: the session, the keys, the agent, the
    // refresh token of the agent, and the pairing code.
    assert.equal((await intruder('/api/me')).status, 401);
    assert.deepEqual([await reads(planted), await reads(plantedAgent.access_token), await sends(plantedSend), await reads(anna.send)], [401, 401, 401, 401]);
    assert.equal((await s.token({ grant_type: 'refresh_token', refresh_token: plantedAgent.refresh_token, client_id: plantedClient })).status, 400);
    assert.equal((await s.token({ grant_type: 'authorization_code', code: waitingCode, code_verifier: waiting.verifier, client_id: plantedClient, redirect_uri: waiting.params.redirect_uri, resource: waiting.params.resource })).status, 400);
    assert.equal((await s.call('/api/pair', { method: 'POST', body: { code: pairing } })).status, 401);
    const back = await s.signIn(redeemed.json.key);
    const status = (await back('/api/status')).json;
    assert.deepEqual(status.tokens, []);
    // Nobody else lost anything.
    assert.equal(await reads(benAgent.access_token), 200);
    assert.equal(await sends(ben.send), 200);

    // Changing your own key: the box is off unless asked for.
    const kept = (await back('/api/tokens', { method: 'POST', body: { scope: 'read', name: 'mine' } })).json.token;
    assert.equal((await back('/api/account/key', { method: 'POST', body: { key: redeemed.json.key, end_agents: 1 } })).status, 400);
    const plain = await back('/api/account/key', { method: 'POST', body: { key: redeemed.json.key } });
    assert.deepEqual([plain.status, 'ended' in plain.json, await reads(kept)], [200, false, 200]);
    const again = await s.signIn(plain.json.key);
    const agent = await s.connect(again, await s.register());
    const ticked = await again('/api/account/key', { method: 'POST', body: { key: plain.json.key, end_agents: true } });
    assert.deepEqual([ticked.status, ticked.json.ended], [200, { keys: 1, agents: 1 }]);
    assert.deepEqual([await reads(kept), await reads(agent.access_token)], [401, 401]);
    // A wrong key ends nothing, with the box ticked or not.
    const last = await s.signIn(ticked.json.key);
    const mine = (await last('/api/tokens', { method: 'POST', body: { scope: 'read', name: 'mine' } })).json.token;
    assert.equal((await last('/api/account/key', { method: 'POST', body: { key: 'wrong', end_agents: true } })).status, 401);
    assert.equal(await reads(mine), 200);
    assert.equal(await reads(benAgent.access_token), 200);
  } finally {
    await s.close();
  }
});

test('an install of one person has no route for reset codes or for changing a key', async () => {
  const s = await boot();
  try {
    assert.equal((await s.owner('/api/admin/users/key', { method: 'POST', body: { id: 1 } })).status, 404);
    assert.equal((await s.owner('/api/admin/users/reset', { method: 'POST', body: { id: 1 } })).status, 404);
    const lost = await s.call('/api/reset', { method: 'POST', body: { code: 'AAAAA-AAAAA-AAAAA-AAAAA' } });
    assert.equal(lost.status, 404);
    assert.match(lost.json.error, /owner key/);
    assert.equal((await s.owner('/api/account/key', { method: 'POST', body: { key: OWNER_KEY } })).status, 400);
    assert.deepEqual(noConsent((await s.owner('/api/me')).json), { name: 'Owner', role: 'admin' });
  } finally {
    s.close();
  }
});

test('without a public address agents sign in only over a connection that is local itself', async () => {
  // The same app behind three doors: one as it is, one where every connection seems to come
  // from the internet, one where it seems to come from the local network.
  const db = openDb(':memory:');
  const roomy = { oauthRateLimit: { discovery: 1000, authorize: 1000, register: 1000 } };
  const app = createApp({ db, auth: createAuth(db, OWNER_KEY), ...roomy });
  const proxiedApp = createApp({ db, auth: createAuth(db, OWNER_KEY), trustProxy: true, ...roomy });
  const fixedApp = createApp({ db, auth: createAuth(db, OWNER_KEY), trustProxy: true, publicUrl: 'https://hale.example', ...roomy });
  const servers = [];
  const from = async (handler, remote) => {
    const server = createServer((req, res) => {
      if (remote) Object.defineProperty(req.socket, 'remoteAddress', { value: remote, configurable: true });
      handler(req, res);
    });
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    servers.push(server);
    return server.address().port;
  };
  try {
    const meta = async (port, host, headers = {}) => {
      const res = await rawRequest(port, '/.well-known/oauth-authorization-server', { headers: { host, ...headers } });
      return [res.status, res.json?.issuer ?? null];
    };
    const LOCAL_HOSTS = ['localhost', 'localhost:4319', '127.0.0.1', '[::1]', '10.0.0.5', '192.168.1.9:80', 'hale.local', 'raspberrypi', '[fd00::1]', '169.254.169.254'];

    // A caller from elsewhere who writes a local name in the Host header gets nothing.
    for (const remote of ['203.0.113.9', '8.8.8.8', '::ffff:203.0.113.9', '2001:db8::1', '172.32.0.1', '100.128.0.1', '11.0.0.1']) {
      const outside = await from(app, remote);
      for (const host of LOCAL_HOSTS) assert.deepEqual(await meta(outside, host), [503, null], `${remote} ${host}`);
      const refused = await rawRequest(outside, '/mcp', { method: 'POST', headers: { host: 'localhost', 'content-type': 'application/json' }, body: JSON.stringify(LIST) });
      assert.deepEqual([refused.status, refused.headers['www-authenticate']], [401, 'Bearer realm="hale"']);
      const id = (await rawRequest(outside, '/oauth/register', { method: 'POST', headers: { host: 'localhost', 'content-type': 'application/json' }, body: JSON.stringify({ redirect_uris: [REDIRECT] }) })).json.client_id;
      const arrive = await rawRequest(outside, `/oauth/authorize?response_type=code&client_id=${id}&redirect_uri=${encodeURIComponent(REDIRECT)}`, { headers: { host: 'localhost' } });
      assert.equal(arrive.status, 503);
      assert.match(arrive.text, /set PUBLIC_URL/);
    }
    // From this computer and the local network it works as before, for a local name only.
    for (const remote of [null, '127.0.0.1', '::1', '::ffff:127.0.0.1', '192.168.1.20', '::ffff:10.1.2.3', '172.16.5.5', '100.64.0.9', '169.254.1.1', 'fd12:3456::1', 'fe80::1%eth0']) {
      const inside = await from(app, remote);
      for (const host of LOCAL_HOSTS) assert.deepEqual(await meta(inside, host), [200, `http://${host}`], `${remote} ${host}`);
      assert.deepEqual(await meta(inside, 'hale.example.com'), [503, null]);
    }
    assert.deepEqual(['127.0.0.1', '::1', '10.0.0.1', '203.0.113.9', '', undefined, 'localhost', '127.0.0.1.evil.example'].map(localAddress), [true, true, true, false, false, false, false, false]);

    // Behind a proxy every connection comes from the proxy, which is local. So there the
    // exception does not apply: no public address, no sign-in for agents.
    const proxied = await from(proxiedApp, null);
    for (const host of LOCAL_HOSTS) assert.deepEqual(await meta(proxied, host, { 'x-forwarded-for': '127.0.0.1' }), [503, null], host);
    // With the public address set it works, whoever calls.
    assert.deepEqual(await meta(await from(fixedApp, '203.0.113.9'), 'localhost'), [200, 'https://hale.example']);
  } finally {
    for (const server of servers) server.close();
  }
});

// --- found in the security review of version 2.5 ---------------------------------------------

const rawRequest = (port, path, { method = 'GET', headers = {}, body } = {}) =>
  new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path, method, headers, setHost: !('host' in headers) }, (res) => {
      let text = '';
      res.on('data', (chunk) => (text += chunk));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, text, json: /json/.test(res.headers['content-type'] || '') ? JSON.parse(text) : null }));
    });
    req.on('error', reject);
    req.end(body);
  });

test('a client anyone registered cannot be used to send a stranger\'s browser somewhere', async () => {
  const s = await boot();
  try {
    const evil = await s.register('Evil', ['https://evil.example/phish']);
    for (const extra of [{ response_type: 'token' }, { code_challenge: null }, { code_challenge_method: 'plain' }, { resource: 'https://other.example/mcp' }, { response_type: null }]) {
      const res = await s.call(`/oauth/authorize${s.request(evil, { redirect_uri: 'https://evil.example/phish', ...extra }).query}`);
      assert.equal(res.status, 400, JSON.stringify(extra));
      assert.equal(res.headers.get('location'), null);
      assert.doesNotMatch(res.text, /evil\.example/);
    }
  } finally {
    s.close();
  }
});

test('an approval counts once: the same ticket does not approve or refuse a second time', async () => {
  const s = await boot();
  try {
    const id = await s.register();
    const req = s.request(id);
    const shown = await s.owner('/api/oauth/consent', { method: 'POST', body: { query: req.query } });
    const decide = (approve) => s.owner('/api/oauth/decision', { method: 'POST', body: { query: req.query, ticket: shown.json.ticket, approve } });
    const first = await decide(true);
    assert.equal(first.status, 200);
    for (const approve of [true, true, false]) {
      const again = await decide(approve);
      assert.equal(again.status, 400);
      assert.match(again.json.error, /used already/);
      assert.equal(again.json.redirect, undefined);
    }
    // The one code that was given works; there is one agent, not three.
    const code = new URL(first.json.redirect).searchParams.get('code');
    assert.equal((await s.token({ grant_type: 'authorization_code', code, code_verifier: req.verifier, client_id: id })).status, 200);
    assert.equal((await s.owner('/api/status')).json.agents.length, 1);
    // Refusing uses the ticket up as well.
    const other = s.request(id);
    const asked = await s.owner('/api/oauth/consent', { method: 'POST', body: { query: other.query } });
    assert.equal((await s.owner('/api/oauth/decision', { method: 'POST', body: { query: other.query, ticket: asked.json.ticket, approve: false } })).status, 200);
    assert.equal((await s.owner('/api/oauth/decision', { method: 'POST', body: { query: other.query, ticket: asked.json.ticket, approve: true } })).status, 400);
  } finally {
    s.close();
  }
});

test('a code that turns up again ends its grant for as long as the access token works, not for a minute', async (t) => {
  const s = await boot();
  try {
    const id = await s.register();
    t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
    const trade = async () => {
      const req = s.request(id);
      const code = (await s.decide(s.owner, req)).searchParams.get('code');
      const form = { grant_type: 'authorization_code', code, code_verifier: req.verifier, client_id: id };
      const res = await s.token(form);
      assert.equal(res.status, 200);
      return { form, tokens: res.json };
    };
    // After two minutes, and after 59 minutes: the grant ends, both tokens with it.
    for (const later of [121_000, 59 * 60_000]) {
      const { form, tokens } = await trade();
      t.mock.timers.tick(later);
      const replay = await s.token(form);
      assert.deepEqual([replay.status, replay.json.error, replay.json.error_description], [400, 'invalid_grant', 'This code was used before.']);
      assert.equal((await s.mcp(tokens.access_token)).status, 401, String(later));
      assert.equal((await s.token({ grant_type: 'refresh_token', refresh_token: tokens.refresh_token, client_id: id })).status, 400);
      assert.equal((await s.owner('/api/status')).json.agents.length, 0);
    }
    // After the hour the code is forgotten: it is refused like any unknown code.
    const { form, tokens } = await trade();
    t.mock.timers.tick(3601_000);
    assert.equal((await s.token(form)).json.error_description, 'This code is unknown or has expired.');
    assert.equal((await s.token({ grant_type: 'refresh_token', refresh_token: tokens.refresh_token, client_id: id })).status, 200);
  } finally {
    t.mock.timers.reset();
    s.close();
  }
});

test('a request with a code or refresh token the server knows is never refused because of what others sent', async () => {
  const s = await boot({ oauthRateLimit: { token: 3 } });
  try {
    const id = await s.register();
    const tokens = await s.connect(s.owner, id);
    const req = s.request(id);
    const code = (await s.decide(s.owner, req)).searchParams.get('code');
    // Junk from the same address fills the limit: every caller behind a proxy can look like one.
    const junk = () => s.token({ grant_type: 'refresh_token', refresh_token: `hale_rt_${'A'.repeat(43)}`, client_id: id });
    for (let i = 0; i < 5; i++) await junk();
    assert.equal((await junk()).status, 429);
    assert.equal((await s.token({ grant_type: 'authorization_code', code: 'unknown', client_id: id })).status, 429);
    assert.equal((await s.token({ grant_type: 'password', client_id: id })).status, 429);
    assert.equal((await s.call('/oauth/token', { method: 'POST', body: {} })).status, 429);
    // The real ones go through, as often as they come.
    const renewed = await s.token({ grant_type: 'refresh_token', refresh_token: tokens.refresh_token, client_id: id });
    assert.equal(renewed.status, 200);
    assert.equal((await s.token({ grant_type: 'refresh_token', refresh_token: renewed.json.refresh_token, client_id: id })).status, 200);
    const traded = await s.token({ grant_type: 'authorization_code', code, code_verifier: req.verifier, client_id: id });
    assert.equal(traded.status, 200);
    // A spent one is still looked at, so using it twice still ends the grant.
    assert.equal((await s.token({ grant_type: 'authorization_code', code, code_verifier: req.verifier, client_id: id })).json.error_description, 'This code was used before.');
    assert.equal((await s.mcp(traded.json.access_token)).status, 401);
    assert.equal((await junk()).status, 429);
  } finally {
    s.close();
  }
});

test('only so many codes wait to be traded in at once', async () => {
  const s = await boot({ oauthMaxCodes: 3 });
  try {
    const id = await s.register();
    for (let i = 0; i < 3; i++) await s.decide(s.owner, s.request(id));
    const req = s.request(id);
    const shown = await s.owner('/api/oauth/consent', { method: 'POST', body: { query: req.query } });
    const full = await s.owner('/api/oauth/decision', { method: 'POST', body: { query: req.query, ticket: shown.json.ticket, approve: true } });
    assert.equal(full.status, 429);
    assert.ok(Number(full.headers.get('retry-after')) >= 1);
    assert.equal(full.json.redirect, undefined);
    // Refusing still works, and the default leaves room for more than a few.
    assert.equal((await s.owner('/api/oauth/decision', { method: 'POST', body: { query: req.query, ticket: shown.json.ticket, approve: false } })).status, 200);
  } finally {
    s.close();
  }
  const roomy = await boot();
  try {
    const id = await roomy.register();
    for (let i = 0; i < 5; i++) await roomy.decide(roomy.owner, roomy.request(id));
  } finally {
    roomy.close();
  }
});

test('the name an app gives itself is plain text, and what it registers is checked', async () => {
  const s = await boot({ oauthRateLimit: { register: 1000 } });
  try {
    const named = async (client_name) => (await s.call('/oauth/register', { method: 'POST', body: { client_name, redirect_uris: [REDIRECT] } }));
    // Control characters become spaces; characters that hide or turn text around go.
    assert.equal((await named('Good\u0007\u0000 App\u001b[31m\r\nline\u007f\u0085end')).json.client_name, 'Good App [31m line end');
    assert.equal((await named('‮evil‬ ⁦x⁩​‏﻿؜!')).json.client_name, 'evil x!');
    assert.equal((await named('n'.repeat(500))).json.client_name.length, 80);
    assert.equal((await named(undefined)).json.client_name, 'An app without a name');
    assert.equal((await named('‮\u0007')).json.client_name, 'An app without a name');
    // The page is shown the same clean name.
    const id = (await named('A\u0007‮B')).json.client_id;
    assert.equal((await s.owner('/api/oauth/consent', { method: 'POST', body: { query: s.request(id).query } })).json.client.name, 'A B');
    // A name that is not text is refused.
    for (const bad of [{ toString: 1 }, 42, ['x'], true]) {
      const res = await named(bad);
      assert.deepEqual([res.status, res.json.error], [400, 'invalid_client_metadata'], JSON.stringify(bad));
    }
    assert.equal(readClientMetadata({ client_name: 5, redirect_uris: [REDIRECT] }).error, 'invalid_client_metadata');

    // Redirect addresses are written as https://host/..., with nothing a parser would repair.
    for (const bad of [' https://agent.example/cb', 'https://agent.example/cb ', 'https://agent.example/cb\t', 'https://agent.example/\r\nX: y', 'https://agent.example/c\u0000b', 'https://agent.example/c\u0085b', 'https:agent.example/cb', 'https:///agent.example/cb', 'https:/agent.example/cb', 'HTTPS://agent.example/cb', 'https://AGENT.example/cb', 'https://agent.example\\@evil.example/cb', 'https://agent.example/a\\b', 'https://agent.example:443/cb', 'http://LOCALHOST:9/cb', 'http://127.1:5/cb', 'http://2130706433/cb', 'http://[0:0:0:0:0:0:0:1]:9/cb', 'https://agent.example/c b']) {
      assert.equal(validRedirectUri(bad), false, JSON.stringify(bad));
      const res = await s.call('/oauth/register', { method: 'POST', body: { client_name: 'x', redirect_uris: [bad] } });
      assert.deepEqual([res.status, res.json.error], [400, 'invalid_redirect_uri'], JSON.stringify(bad));
    }
    for (const ok of ['https://agent.example', 'https://agent.example/', 'https://agent.example?x=1', 'https://agent.example/cb?x=%20y', 'https://xn--mnchen-3ya.example/cb']) assert.equal(validRedirectUri(ok), true, ok);
    // A registration is small: at most ten addresses, together under 2,000 characters.
    const many = (n, pad = '') => s.call('/oauth/register', { method: 'POST', body: { client_name: 'x', redirect_uris: Array.from({ length: n }, (_, i) => `https://a.example/${pad}${i}`) } });
    assert.equal((await many(10)).status, 201);
    assert.equal((await many(11)).status, 400);
    assert.equal((await many(7, 'p'.repeat(1900))).status, 400);
    assert.equal((await many(2, 'p'.repeat(1000))).status, 400);
    assert.equal((await many(2, 'p'.repeat(900))).status, 201);
  } finally {
    s.close();
  }
});

test('special-purpose address ranges are not the open internet', () => {
  const special = [
    // IPv4 special-purpose blocks, first and last address of each, and multicast.
    '0.0.0.0', '0.255.255.255', '10.0.0.0', '10.255.255.255', '100.64.0.0', '100.127.255.255', '127.0.0.0', '127.255.255.255', '169.254.0.0', '169.254.255.255',
    '172.16.0.0', '172.31.255.255', '192.0.0.0', '192.0.0.8', '192.0.0.9', '192.0.0.10', '192.0.0.170', '192.0.0.255', '192.0.2.0', '192.0.2.255', '192.31.196.0', '192.31.196.255',
    '192.52.193.0', '192.52.193.255', '192.88.99.0', '192.88.99.1', '192.88.99.255', '192.168.0.0', '192.168.255.255', '192.175.48.0', '192.175.48.255', '198.18.0.0', '198.19.255.255',
    '198.51.100.0', '198.51.100.255', '203.0.113.0', '203.0.113.255', '224.0.0.0', '239.255.255.255', '240.0.0.0', '255.255.255.254', '255.255.255.255',
    // IPv6 special-purpose blocks.
    '::1', '::', '::ffff:192.88.99.1', '64:ff9b::808:808', '64:ff9b:1::1', '100::1', '100:0:0:1::1', '2001::1', '2001:1::1', '2001:1::2', '2001:1::3', '2001:2::1', '2001:3::1', '2001:4:112::1',
    '2001:10::1', '2001:20::1', '2001:30::1', '2001:1ff:ffff::1', '2001:db8::1', '2002:808:808::1', '2620:4f:8000::1', '3fff::1', '3fff:fff:ffff::1', '5f00::1', 'fc00::1', 'fdff::1', 'fe80::1', 'febf::1', 'ff00::1',
  ];
  for (const address of special) assert.equal(isPublicAddress(address), false, address);
  // Their neighbours are ordinary addresses.
  for (const address of ['1.0.0.0', '9.255.255.255', '11.0.0.0', '100.63.255.255', '100.128.0.0', '126.255.255.255', '128.0.0.0', '169.253.255.255', '169.255.0.0', '172.15.255.255', '172.32.0.0', '192.0.1.0', '192.0.3.0', '192.31.195.255', '192.31.197.0', '192.52.192.255', '192.52.194.0', '192.88.98.255', '192.88.100.0', '192.167.255.255', '192.169.0.0', '192.175.47.255', '192.175.49.0', '198.17.255.255', '198.20.0.0', '198.51.99.255', '198.51.101.0', '203.0.112.255', '203.0.114.0', '223.255.255.255', '2001:200::1', '2001:4860:4860::8888', '2620:4f:7fff::1', '2620:4f:8001::1', '3fff:1000::1', '2a00:1450::1']) {
    assert.equal(isPublicAddress(address), true, address);
  }
});

test('a client document: what the other server said stays with the server, and fetching is limited per address', async () => {
  const fetched = [];
  const fetch = async (url) => {
    fetched.push(url.href);
    if (url.pathname === '/redirect.json') throw new Error('The client metadata document answered with status 302.');
    if (url.pathname === '/internal.json') throw new Error('The client metadata document answered with status 403.');
    if (url.pathname === '/liar.json') return { document: { client_id: 'https://agent.example/other.json', client_name: 'SECRET-BODY-TEXT', redirect_uris: [REDIRECT] }, maxAge: null };
    return { document: { client_id: url.href, client_name: 'Document Agent', redirect_uris: [REDIRECT] }, maxAge: null };
  };
  const s = await boot({ clientDocuments: createDocumentClients({ fetch }), oauthRateLimit: { document: 4 } });
  try {
    // Whatever went wrong on the other side, a stranger and a signed-in person read the same sentence.
    const answers = new Set();
    for (const name of ['redirect', 'internal', 'liar']) {
      const query = s.request(`https://agent.example/${name}.json`).query;
      const res = await s.call(`/oauth/authorize${query}`);
      assert.equal(res.status, 400, name);
      assert.doesNotMatch(res.text, /302|403|status|SECRET|other\.json|names another/);
      answers.add(res.text);
    }
    assert.equal(answers.size, 1);
    assert.match([...answers][0], /could not be fetched, or it is not valid/);
    // An address that is never fetched is still explained: nothing remote is in that answer.
    assert.match((await s.call(`/oauth/authorize${s.request('https://127.0.0.1/c.json').query}`)).text, /needs https, a path/);
    assert.equal(fetched.length, 3);

    // The fourth fetch from this address is the last one for this minute.
    assert.equal((await s.call(`/oauth/authorize${s.request('https://agent.example/ok.json').query}`)).status, 200);
    const limited = await s.call(`/oauth/authorize${s.request('https://agent.example/fifth.json').query}`);
    assert.equal(limited.status, 429);
    assert.ok(Number(limited.headers.get('retry-after')) >= 1);
    assert.equal(fetched.length, 4);
    // A document that is remembered costs no fetch, so it is not counted; neither is a
    // client that registered itself.
    assert.equal((await s.call(`/oauth/authorize${s.request('https://agent.example/ok.json').query}`)).status, 200);
    assert.equal((await s.call(`/oauth/authorize${s.request(await s.register()).query}`)).status, 200);
    // A signed-in person is counted the same way.
    assert.equal((await s.owner('/api/oauth/consent', { method: 'POST', body: { query: s.request('https://agent.example/sixth.json').query } })).status, 429);
    assert.equal(fetched.length, 4);
  } finally {
    s.close();
  }
});

test('what is remembered of client documents: for a day at most, and two hundred of them', async () => {
  let fetches = 0;
  const fetch = async (url) => {
    fetches++;
    return { document: { client_id: url.href, client_name: 'Agent', redirect_uris: [REDIRECT] }, maxAge: url.pathname === '/year.json' ? 365 * 86400 : url.pathname === '/now.json' ? 0 : null };
  };
  const documents = createDocumentClients({ fetch });
  const at = Date.now();
  const year = 'https://agent.example/year.json';
  await documents.resolve(year, at);
  await documents.resolve(year, at + 86399_000);
  assert.equal(fetches, 1);
  // A document that asks to be kept for a year is fetched again after a day.
  await documents.resolve(year, at + 86401_000);
  assert.equal(fetches, 2);
  // One that asks not to be kept is still kept for a minute, and no longer.
  await documents.resolve('https://agent.example/now.json', at);
  await documents.resolve('https://agent.example/now.json', at + 59_000);
  assert.equal(fetches, 3);
  await documents.resolve('https://agent.example/now.json', at + 61_000);
  assert.equal(fetches, 4);
  // Without a wish of its own: five minutes.
  await documents.resolve('https://agent.example/plain.json', at);
  await documents.resolve('https://agent.example/plain.json', at + 299_000);
  assert.equal(fetches, 5);
  await documents.resolve('https://agent.example/plain.json', at + 301_000);
  assert.equal(fetches, 6);

  // Two hundred are remembered. One more, and the one remembered longest is fetched again.
  const many = createDocumentClients({ fetch });
  fetches = 0;
  for (let i = 0; i < 200; i++) await many.resolve(`https://agent.example/c${i}.json`, at);
  for (let i = 0; i < 200; i++) await many.resolve(`https://agent.example/c${i}.json`, at);
  assert.equal(fetches, 200);
  await many.resolve('https://agent.example/one-more.json', at);
  await many.resolve('https://agent.example/c199.json', at);
  assert.equal(fetches, 201);
  await many.resolve('https://agent.example/c0.json', at);
  assert.equal(fetches, 202);
});

test('a client document that never answers ends the fetch; the test fails, and does not hang, when it does not', { timeout: 20_000 }, async () => {
  const site = createServer((req, res) => {
    if (req.url === '/drip') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.write('{');
    }
  });
  await new Promise((r) => site.listen(0, '127.0.0.1', r));
  const get = (path) => fetchDocument(new URL(`https://agent.example${path}`), { request: http.request, port: site.address().port, allow: () => true, lookup: (_host, _options, cb) => cb(null, [{ address: '127.0.0.1', family: 4 }]), timeoutMs: 200 });
  // The fetch has 200 ms. This test gives it three seconds and then says what is wrong.
  try {
    for (const path of ['/slow', '/drip']) {
      const began = Date.now();
      await within(assert.rejects(get(path), /took too long/), path);
      assert.ok(Date.now() - began < 2000, path);
    }
    // A name that is never found in time ends the same way.
    const stuck = fetchDocument(new URL('https://agent.example/c.json'), { request: http.request, lookup: () => {}, timeoutMs: 200 });
    await within(assert.rejects(stuck, /took too long/), 'lookup');
  } finally {
    site.closeAllConnections();
    site.close();
  }
});

test('the server\'s own address: not taken from a caller, except on this computer and the local network', async () => {
  const roomy = { oauthRateLimit: { discovery: 1000, authorize: 1000, register: 1000 } };
  const s = await boot(roomy);
  const fixed = await boot({ publicUrl: 'https://hale.example/', ...roomy });
  const proxied = await boot({ trustProxy: true, ...roomy });
  try {
    const get = (server, path, headers) => rawRequest(server.port, path, { headers });
    const post = (server, path, headers) => rawRequest(server.port, path, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(LIST) });

    // Without a public address, a host that is not local gets no description to follow.
    for (const host of ['evil.example', 'evil.example:8443', 'hale.example.com', '8.8.8.8', '8.8.8.8:4319', '[2001:4860::1]', 'localhost.evil.example', '127.0.0.1.evil.example']) {
      for (const path of ['/.well-known/oauth-authorization-server', '/.well-known/oauth-protected-resource', '/.well-known/oauth-protected-resource/mcp']) {
        const res = await get(s, path, { host });
        assert.equal(res.status, 503, `${host} ${path}`);
        assert.match(res.json.error_description, /set PUBLIC_URL/);
        assert.doesNotMatch(res.text, /evil|8\.8\.8\.8|2001:4860/);
      }
      const id = await s.register();
      const arrive = await get(s, `/oauth/authorize${s.request(id).query}`, { host });
      assert.equal(arrive.status, 503, host);
      assert.match(arrive.text, /set PUBLIC_URL/);
      assert.equal((await rawRequest(s.port, '/api/oauth/consent', { method: 'POST', headers: { host, cookie: s.owner.cookie, 'content-type': 'application/json' }, body: JSON.stringify({ query: s.request(id).query }) })).status, 503);
      // The MCP address still says a key is needed, and points nowhere.
      const refused = await post(s, '/mcp', { host });
      assert.equal(refused.status, 401);
      assert.equal(refused.headers['www-authenticate'], 'Bearer realm="hale"');
    }
    // A key in a header works under any name; only signing in needs the address.
    const key = (await s.owner('/api/tokens', { method: 'POST', body: { scope: 'read', name: 'Key' } })).json.token;
    assert.equal((await post(s, '/mcp', { host: 'evil.example', authorization: `Bearer ${key}` })).status, 200);

    // On this computer and the local network the address in the request is used.
    for (const host of ['localhost:4319', '127.0.0.1:4319', '[::1]:4319', '192.168.1.20:4319', '10.0.0.5', '172.20.0.2:4319', 'hale.local', 'nas.lan:4319', 'hale_app:4319', 'raspberrypi', '[fd12:3456::1]:4319', '[fe80::1]']) {
      const res = await get(s, '/.well-known/oauth-authorization-server', { host });
      assert.equal(res.status, 200, host);
      assert.equal(res.json.issuer, `http://${host}`);
      assert.match((await post(s, '/mcp', { host })).headers['www-authenticate'], new RegExp(`resource_metadata="http://${host.replace(/[[\].]/g, '\\$&')}/\\.well-known/`));
    }

    // A Host that is not a host name is not used for anything.
    for (const host of ['a.example", error="x', 'a.example"', 'local host', 'a.example/path', 'user@a.example', 'a.example:port', '<script>', 'a.example\\', '[::1', 'a..example', '']) {
      const refused = await post(s, '/mcp', { host });
      assert.equal(refused.status, 401, JSON.stringify(host));
      assert.equal(refused.headers['www-authenticate'], 'Bearer realm="hale"');
      assert.equal((await get(s, '/.well-known/oauth-authorization-server', { host })).status, 503, JSON.stringify(host));
      assert.equal((await get(s, '/openapi.json', { host })).status, 400, JSON.stringify(host));
      const withKey = await rawRequest(s.port, '/api/status', { headers: { host, cookie: s.owner.cookie } });
      assert.equal(withKey.status, 400, JSON.stringify(host));
      assert.doesNotMatch(withKey.text, /error="x|script/);
    }

    // The header that says "this was HTTPS" is believed behind a proxy only.
    assert.equal((await get(s, '/.well-known/oauth-authorization-server', { host: 'localhost:4319', 'x-forwarded-proto': 'https' })).json.issuer, 'http://localhost:4319');
    // Behind a proxy without a public address agents cannot sign in at all (see the test on
    // local connections below), so the address the server takes itself to have is read from
    // the API description here.
    const address = async (server, headers) => (await get(server, '/openapi.json', headers)).json.servers[0].url;
    assert.equal(await address(s, { host: 'localhost:4319', 'x-forwarded-proto': 'https' }), 'http://localhost:4319');
    assert.equal(await address(proxied, { host: 'localhost:4319', 'x-forwarded-proto': 'https' }), 'https://localhost:4319');
    assert.equal(await address(proxied, { host: 'localhost:4319' }), 'http://localhost:4319');
    // What a caller wrote in front of the proxy's own entry does not count.
    assert.equal(await address(proxied, { host: 'localhost:4319', 'x-forwarded-proto': 'https, http' }), 'http://localhost:4319');
    const login = (server, headers) => rawRequest(server.port, '/api/login', { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify({ key: OWNER_KEY }) });
    assert.doesNotMatch((await login(s, { 'x-forwarded-proto': 'https' })).headers['set-cookie'][0], /Secure/);
    assert.match((await login(proxied, { 'x-forwarded-proto': 'https' })).headers['set-cookie'][0], /; Secure$/);

    // With a public address set, nothing follows the Host header.
    for (const host of ['evil.example', 'a.example", error="x', 'localhost']) {
      const meta = await get(fixed, '/.well-known/oauth-authorization-server', { host, 'x-forwarded-proto': 'http' });
      assert.equal(meta.status, 200);
      assert.deepEqual([meta.json.issuer, meta.json.authorization_endpoint, meta.json.token_endpoint, meta.json.registration_endpoint], ['https://hale.example', 'https://hale.example/oauth/authorize', 'https://hale.example/oauth/token', 'https://hale.example/oauth/register']);
      const resource = await get(fixed, '/.well-known/oauth-protected-resource/mcp', { host });
      assert.deepEqual([resource.json.resource, resource.json.authorization_servers], ['https://hale.example/mcp', ['https://hale.example']]);
      assert.equal((await post(fixed, '/mcp', { host })).headers['www-authenticate'], 'Bearer realm="hale", resource_metadata="https://hale.example/.well-known/oauth-protected-resource/mcp", scope="read"');
    }
  } finally {
    s.close();
    fixed.close();
    proxied.close();
  }
});
