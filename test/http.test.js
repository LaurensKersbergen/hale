import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { deflateRawSync, gzipSync } from 'node:zlib';
import { mkdtempSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { dbFile, openDb } from '../src/db.js';
import { createAuth } from '../src/auth.js';
import { createApp, lanAddress, reachOf } from '../src/app.js';
import { importFile, parseExport } from '../public/import.js';

const OWNER_KEY = 'test-owner-key-0123456789';

async function boot(options = {}) {
  const db = openDb(':memory:');
  const auth = createAuth(db, OWNER_KEY);
  const server = createServer(createApp({ db, auth, ...options }));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = async (path, { method = 'GET', body, headers = {} } = {}) => {
    const res = await fetch(base + path, {
      method,
      headers: { ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...headers },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    const isJson = (res.headers.get('content-type') || '').startsWith('application/json');
    return { status: res.status, headers: res.headers, text, json: text && isJson ? JSON.parse(text) : null };
  };
  const login = await call('/api/login', { method: 'POST', body: { key: OWNER_KEY } });
  const cookie = login.headers.get('set-cookie').split(';')[0];
  const owner = (path, opts = {}) => call(path, { ...opts, headers: { ...opts.headers, cookie } });
  const token = async (scope, name) => (await owner('/api/tokens', { method: 'POST', body: { scope, name } })).json.token;
  return { db, auth, base, call, owner, token, login, close: () => server.close() };
}

const bearer = (t) => ({ authorization: `Bearer ${t}` });
const iso = (d) => new Date(d).toISOString().slice(0, 19) + '+00:00';

function recentPayload() {
  const now = Date.now();
  const at = (hoursAgo) => iso(now - hoursAgo * 3600_000);
  return {
    steps: '500\n400',
    steps_start: `${at(3)}\n${at(2)}`,
    steps_end: `${at(2.9)}\n${at(1.9)}`,
    hrv: '61',
    hrv_start: at(5),
  };
}

test('nothing is readable or writable without credentials', async () => {
  const s = await boot();
  try {
    for (const path of ['/api/briefing', '/api/metrics', '/api/workouts', '/api/status', '/api/tokens']) {
      assert.equal((await s.call(path)).status, 401, path);
    }
    assert.equal((await s.call('/ingest', { method: 'POST', body: recentPayload() })).status, 401);
    assert.equal((await s.call('/mcp', { method: 'POST', body: { jsonrpc: '2.0', id: 1, method: 'tools/list' } })).status, 401);
    assert.equal((await s.call('/mcp/hale_r_' + 'A'.repeat(43), { method: 'POST', body: { jsonrpc: '2.0', id: 1, method: 'tools/list' } })).status, 401);
    assert.equal((await s.call('/api/tokens', { method: 'POST', body: { scope: 'read' } })).status, 401);
    assert.equal((await s.call('/api/data', { method: 'DELETE' })).status, 401);
    assert.equal((await s.call('/api/login', { method: 'POST', body: { key: 'wrong' } })).status, 401);
    assert.equal((await s.call('/api/briefing', { headers: { cookie: 'hale_session=9999999999.forged' } })).status, 401);
    // Public endpoints expose no data.
    assert.equal((await s.call('/healthz')).status, 200);
    assert.equal(Object.keys((await s.call('/openapi.json')).json.paths).length, 16);
    assert.equal((await s.call('/api/context')).status, 401);
  } finally {
    s.close();
  }
});

test('the session cookie is HttpOnly and SameSite=Strict, and login is throttled', async () => {
  const s = await boot();
  try {
    const cookie = s.login.headers.get('set-cookie');
    assert.match(cookie, /HttpOnly/);
    assert.match(cookie, /SameSite=Strict/);
    // Under the limit the right key signs in, and that wipes the count for the address, as
    // it always did: eight more wrong keys are counted from zero.
    for (let i = 0; i < 7; i++) assert.equal((await s.call('/api/login', { method: 'POST', body: { key: 'nope' } })).status, 401);
    assert.equal((await s.call('/api/login', { method: 'POST', body: { key: OWNER_KEY } })).status, 200);
    for (let i = 0; i < 8; i++) assert.equal((await s.call('/api/login', { method: 'POST', body: { key: 'nope' } })).status, 401);
    // Now this address is refused for a while, before the key is compared: the right key gets
    // the same answer as a wrong one, so the answer says nothing about a guess.
    const refused = await s.call('/api/login', { method: 'POST', body: { key: 'nope' } });
    assert.equal(refused.status, 429);
    assert.ok(Number(refused.headers.get('retry-after')) > 0);
    const right = await s.call('/api/login', { method: 'POST', body: { key: OWNER_KEY } });
    assert.equal(right.status, 429);
    assert.equal(right.headers.get('set-cookie'), null);
    assert.equal(right.text, refused.text);
    // The session from before still works, and the right key signs in from another address.
    assert.equal((await s.owner('/api/status')).status, 200);
    assert.ok(s.auth.login(OWNER_KEY, 'another address').session);
    const foreign = await s.owner('/api/tokens', { method: 'POST', body: { scope: 'read' }, headers: { origin: 'https://evil.example' } });
    assert.equal(foreign.status, 403);
  } finally {
    s.close();
  }
});

test('sign-in attempts are limited even when every attempt claims a different address', async () => {
  // The header only counts behind a proxy, so the app is told there is one.
  const s = await boot({ trustProxy: true });
  try {
    const attempt = (key, from) => s.call('/api/login', { method: 'POST', body: { key }, headers: { 'x-forwarded-for': from } });
    const statuses = [];
    for (let i = 0; i < 120; i++) statuses.push((await attempt('nope', `203.0.113.${i}`)).status);
    assert.equal(statuses.filter((status) => status === 401).length, 100);
    assert.equal(statuses.filter((status) => status === 429).length, 20);
    // The cap on wrong keys in total refuses wrong keys only. The right key signs in.
    assert.equal((await attempt('nope', '198.51.100.7')).status, 429);
    assert.equal((await attempt(OWNER_KEY, '198.51.100.7')).status, 200);
  } finally {
    s.close();
  }

  const auth = createAuth(openDb(':memory:'), OWNER_KEY);
  const start = Date.now();
  for (let i = 0; i < 100; i++) auth.login('nope', `client-${i}`, start);
  assert.equal(auth.login('nope', 'someone new', start + 14 * 60_000).error, 'throttled');
  assert.ok(auth.login(OWNER_KEY, 'owner', start + 14 * 60_000).session);
  assert.equal(auth.login('nope', 'someone new', start + 15 * 60_000).error, 'invalid');
});

test('without a proxy a made-up X-Forwarded-For does not give a fresh count', async () => {
  // createApp believes the header only when it is told a proxy is there.
  const s = await boot();
  try {
    const attempt = (key, from) => s.call('/api/login', { method: 'POST', body: { key }, headers: { 'x-forwarded-for': from } });
    const statuses = [];
    for (let i = 0; i < 12; i++) statuses.push((await attempt('nope', `203.0.113.${i}`)).status);
    assert.deepEqual(statuses, [...Array(8).fill(401), ...Array(4).fill(429)]);
  } finally {
    s.close();
  }
});

test('signing out ends the session on the server', async () => {
  const s = await boot();
  try {
    assert.equal((await s.owner('/api/status')).status, 200);
    assert.equal((await s.owner('/api/logout', { method: 'POST', body: {} })).status, 200);
    // The same cookie, kept by someone, is worth nothing now.
    assert.equal((await s.owner('/api/status')).status, 401);
    // A new sign-in works.
    const again = await s.call('/api/login', { method: 'POST', body: { key: OWNER_KEY } });
    assert.equal((await s.call('/api/status', { headers: { cookie: again.headers.get('set-cookie').split(';')[0] } })).status, 200);
  } finally {
    s.close();
  }
});

test('sign-in and pairing refuse a large request, and the server keeps working', async () => {
  const s = await boot();
  try {
    const large = 'x'.repeat(5000);
    for (const [path, body] of [['/api/login', { key: large }], ['/api/pair', { code: large }]]) {
      const res = await s.call(path, { method: 'POST', body });
      assert.equal(res.status, 413, path);
      assert.equal(res.json.error, 'Request body too large.');
    }
    assert.equal((await s.call('/api/login', { method: 'POST', body: { key: OWNER_KEY } })).status, 200);
  } finally {
    s.close();
  }
});

test('the phone token can only write and agent tokens can only read', async () => {
  const s = await boot();
  try {
    const write = await s.token('write', 'iPhone');
    const read = await s.token('read', 'Claude');
    assert.match(write, /^hale_w_/);
    assert.match(read, /^hale_r_/);

    const synced = await s.call('/ingest', { method: 'POST', body: recentPayload(), headers: bearer(write) });
    assert.equal(synced.status, 200);
    assert.deepEqual(synced.json.received, { steps: 2, hrv: 1 });
    assert.match(synced.json.message, /Synced 2 steps, 1 hrv/);

    assert.equal((await s.call('/api/briefing', { headers: bearer(write) })).status, 403);
    assert.equal((await s.call('/mcp', { method: 'POST', body: { jsonrpc: '2.0', id: 1, method: 'tools/list' }, headers: bearer(write) })).status, 403);
    assert.equal((await s.call('/ingest', { method: 'POST', body: recentPayload(), headers: bearer(read) })).status, 403);
    assert.equal((await s.call('/api/status', { headers: bearer(read) })).status, 403);
    assert.equal((await s.call('/api/data', { method: 'DELETE', headers: bearer(read) })).status, 403);

    const bad = await s.call('/ingest', { method: 'POST', body: { steps: '1', steps_start: 'gisteren' }, headers: bearer(write) });
    assert.equal(bad.status, 400);
    assert.match(bad.json.error, /Use ISO 8601/);

    const briefing = await s.call('/api/briefing', { headers: bearer(read) });
    assert.equal(briefing.status, 200);
    assert.equal(briefing.json.pillars.length, 4);
    assert.equal(briefing.json.stale, false);
    const metrics = await s.call('/api/metrics?metrics=steps,hrv&days=3', { headers: bearer(read) });
    assert.equal(metrics.json.rows.reduce((n, r) => n + (r.steps || 0), 0), 900);
    assert.equal((await s.call('/api/metrics?metrics=heart_rate', { headers: bearer(read) })).status, 400);

    // Tokens are stored hashed and stop working once revoked.
    const stored = s.db.all('SELECT hash FROM tokens').map((r) => r.hash);
    assert.ok(stored.every((hsh) => /^[0-9a-f]{64}$/.test(hsh) && !read.includes(hsh)));
    const list = (await s.owner('/api/status')).json.tokens;
    assert.deepEqual(list.map((t) => [t.name, t.scope]), [['iPhone', 'write'], ['Claude', 'read']]);
    assert.ok(!JSON.stringify(list).includes('hale_'));
    await s.owner(`/api/tokens/${list[1].id}`, { method: 'DELETE' });
    assert.equal((await s.call('/api/briefing', { headers: bearer(read) })).status, 401);
  } finally {
    s.close();
  }
});

test('what was set up before the project was called Hale keeps working', async () => {
  // A key from then starts with vt_; only its hash is stored, so it is recognised by that alone.
  const s = await boot();
  try {
    const old = `vt_r_${'a'.repeat(43)}`;
    s.db.run('INSERT INTO tokens (name, scope, hash, created) VALUES (?, ?, ?, ?)', 'Claude', 'read', createHash('sha256').update(old).digest('hex'), 1);
    assert.equal((await s.call(`/mcp/${old}`)).status, 200);
    assert.equal((await s.call('/api/briefing', { headers: bearer(old) })).status, 200);
    assert.equal((await s.call(`/mcp/vt_r_${'b'.repeat(43)}`)).status, 401);
  } finally {
    s.close();
  }

  // A data folder from then holds vitals.db; it is carried over with what is in it.
  const dir = mkdtempSync(join(tmpdir(), 'hale-'));
  try {
    const before = openDb(join(dir, 'vitals.db'));
    before.run('INSERT INTO tokens (name, scope, hash, created) VALUES (?, ?, ?, ?)', 'iPhone', 'write', 'x'.repeat(64), 1);
    before.close();
    const file = dbFile(dir);
    assert.equal(file, join(dir, 'hale.db'));
    assert.ok(existsSync(file) && !existsSync(join(dir, 'vitals.db')));
    const after = openDb(file);
    assert.deepEqual(after.all('SELECT name FROM tokens').map((r) => r.name), ['iPhone']);
    after.close();
    assert.equal(dbFile(dir), file);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the key is accepted however a platform writes the Authorization header', async () => {
  const s = await boot();
  try {
    const key = await s.token('read', 'Agent');
    for (const authorization of [`Bearer ${key}`, `bearer ${key}`, `Bearer Bearer ${key}`, key, `Bearer ${key} `]) {
      const res = await s.call('/api/briefing', { headers: { authorization } });
      assert.equal(res.status, 200, authorization.replace(key, '<key>'));
    }
    for (const authorization of ['Bearer', `${key} x`, `Bearer ${key}x`, 'Basic dXNlcjpwYXNz']) {
      const res = await s.call('/api/briefing', { headers: { authorization } });
      assert.equal(res.status, 401, authorization.replace(key, '<key>'));
    }
  } finally {
    s.close();
  }
});

test('an agent that only has the OpenAPI description can call everything it describes', async () => {
  const s = await boot({ publicUrl: 'https://hale.example/' });
  try {
    const write = await s.token('write', 'iPhone');
    const read = await s.token('read', 'Agent');
    await s.call('/ingest', { method: 'POST', body: recentPayload(), headers: bearer(write) });

    const spec = (await s.call('/openapi.json')).json;
    assert.equal(spec.openapi, '3.1.0');
    assert.deepEqual(spec.servers, [{ url: 'https://hale.example' }]);
    const [[scheme]] = spec.security.map(Object.keys);
    assert.deepEqual(spec.components.securitySchemes[scheme], { type: 'http', scheme: 'bearer' });

    // The one endpoint that receives: what the schema gives as an example is what the server takes.
    const { post } = spec.paths['/ingest'];
    assert.ok(post.summary.length <= 300);
    const example = post.requestBody.content['application/json'].example;
    const taken = await s.call('/ingest', { method: 'POST', body: example, headers: bearer(write) });
    assert.deepEqual(taken.json.received, { steps: 1, sleep: 1, hrv: 1, workouts: 1 });
    assert.deepEqual(taken.json.warnings, []);
    delete spec.paths['/ingest'];

    const sample = { date: '2026-11-20', end: '2026-11-20', days: 30, metrics: 'steps,hrv', from: '2026-11-01', to: '2026-11-20', source: 'best', start: Date.parse(example.workouts[0].start) / 1000, type: example.workouts[0].type, category: 'meal' };
    const ids = [];
    // What writes (the memory and the profile, for a key allowed to remember) answers 401
    // without a key and 403 to a key that only reads; test/memory.test.js does the rest.
    const writes = [];
    const concrete = (path) => path.replace('{id}', '1');
    for (const [path, ops] of Object.entries(spec.paths)) {
      for (const [method, op] of Object.entries(ops)) {
        if (method === 'get') continue;
        writes.push(op.operationId);
        assert.ok(op.summary.length <= 300, `${method} ${path}`);
        assert.equal((await s.call(concrete(path), { method: method.toUpperCase(), body: {} })).status, 401, `${method} ${path}`);
        assert.equal((await s.call(concrete(path), { method: method.toUpperCase(), body: {}, headers: bearer(read) })).status, 403, `${method} ${path}`);
      }
    }
    assert.deepEqual(writes, ['updateHealthProfile', 'remember', 'forgetMemory', 'restoreMemory']);
    for (const [path, { get }] of Object.entries(spec.paths)) {
      if (!get) continue;
      ids.push(get.operationId);
      // Custom GPT actions allow 300 characters for an operation's description and 700 for a parameter's.
      assert.ok(get.summary.length <= 300, path);
      assert.equal((await s.call(path)).status, 401, path);
      const queries = [''];
      for (const parameter of get.parameters) {
        assert.equal(parameter.in, 'query');
        assert.ok((parameter.description ?? '').length <= 700, parameter.name);
        for (const value of parameter.schema.enum ?? [sample[parameter.name]]) queries.push(`?${parameter.name}=${value}`);
      }
      queries.push('?' + get.parameters.map((p) => `${p.name}=${p.schema.enum?.at(-1) ?? sample[p.name]}`).join('&'));
      for (const query of queries) {
        const res = await s.call(path + query, { headers: bearer(read) });
        assert.equal(res.status, 200, path + query);
        // The health context is Markdown unless asked for JSON, as the schema says.
        if (path === '/api/context' && !query.includes('format=json')) {
          assert.match(res.headers.get('content-type'), /^text\/markdown/);
          assert.match(res.text, /^# Olna health context\n/);
          continue;
        }
        assert.equal(typeof res.json, 'object');
        assert.match(res.headers.get('content-type'), /^application\/json/);
      }
    }
    assert.deepEqual(ids, ['getLongevityBriefing', 'getHealthContext', 'getHealthProfile', 'recallMemories', 'getMetrics', 'getWorkouts', 'listMetricTypes', 'getReadings', 'getSleep', 'getWorkoutStats', 'getWorkoutDetail', 'getEvents', 'getSources']);
  } finally {
    s.close();
  }
});

test('without being told about a proxy, the address in a header is not believed', async () => {
  const s = await boot();
  try {
    const attempt = (key, from) => s.call('/api/login', { method: 'POST', body: { key }, headers: { 'x-forwarded-for': from } });
    for (let i = 0; i < 8; i++) assert.equal((await attempt('nope', `203.0.113.${i}`)).status, 401);
    // Eight wrong keys came from one connection, whatever each of them claimed.
    assert.equal((await attempt('nope', '198.51.100.7')).status, 429);
    // This address is over its own limit, so the right key is refused from it as well.
    assert.equal((await attempt(OWNER_KEY, '198.51.100.8')).status, 429);
  } finally {
    s.close();
  }
});

test('an app that looks for OAuth before connecting is told where signing in starts, and a link with a key needs none', async () => {
  const s = await boot();
  try {
    const key = await s.token('read', 'Agent');
    for (const path of ['/.well-known/oauth-protected-resource', '/.well-known/oauth-protected-resource/mcp', '/.well-known/oauth-authorization-server']) {
      const res = await s.call(path);
      assert.equal(res.status, 200, path);
      assert.match(res.headers.get('content-type'), /^application\/json/);
    }
    // Nothing is described for an address with a key in it, and Hale is no OpenID provider.
    for (const path of [`/.well-known/oauth-protected-resource/mcp/${key}`, '/.well-known/openid-configuration']) {
      const res = await s.call(path);
      assert.equal(res.status, 404, path.replace(key, '<key>'));
      assert.match(res.headers.get('content-type'), /^application\/json/);
    }
    assert.equal((await s.call('/register', { method: 'POST', body: {} })).status, 404);

    const refused = await s.call('/mcp', { method: 'POST', body: { jsonrpc: '2.0', id: 1, method: 'tools/list' } });
    assert.equal(refused.status, 401);
    assert.equal(refused.headers.get('www-authenticate'), `Bearer realm="hale", resource_metadata="${s.base}/.well-known/oauth-protected-resource/mcp", scope="read"`);

    const listed = await s.call(`/mcp/${key}`, {
      method: 'POST',
      headers: { origin: 'https://claude.ai' },
      body: { jsonrpc: '2.0', id: 1, method: 'tools/list' },
    });
    assert.equal(listed.status, 200);
    // The tools that read, recall among them; a key writes nothing unless it was allowed to.
    assert.equal(listed.json.result.tools.length, 12);
  } finally {
    s.close();
  }
});

test('an MCP client can initialize, list tools and call them', async () => {
  const s = await boot();
  try {
    const write = await s.token('write');
    const read = await s.token('read', 'Grok');
    await s.call('/ingest', { method: 'POST', body: { ...recentPayload(), workout: { type: 'Functional Strength Training', minutes: 40 } }, headers: bearer(write) });
    const rpc = (body, path = '/mcp', headers = bearer(read)) => s.call(path, { method: 'POST', body, headers });

    const init = await rpc({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } } });
    assert.equal(init.status, 200);
    assert.equal(init.json.result.protocolVersion, '2025-06-18');
    assert.equal(init.json.result.serverInfo.name, 'hale');
    assert.ok(init.json.result.capabilities.tools);
    assert.equal((await rpc({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '1999-01-01' } })).json.result.protocolVersion, '2025-11-25');

    assert.equal((await rpc({ jsonrpc: '2.0', method: 'notifications/initialized' })).status, 202);

    const tools = (await rpc({ jsonrpc: '2.0', id: 2, method: 'tools/list' })).json.result.tools;
    assert.deepEqual(tools.map((t) => t.name), ['get_longevity_briefing', 'get_profile', 'list_metrics', 'get_metrics', 'get_sleep', 'get_workouts', 'get_sources', 'get_events', 'recall', 'list_connections', 'get_activity', 'get_setup_guide']);
    assert.ok(tools.every((t) => t.inputSchema.type === 'object' && t.annotations.readOnlyHint === true));

    // The token may also travel in the path, for clients that only accept a URL.
    const viaPath = await rpc({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'get_longevity_briefing', arguments: {} } }, `/mcp/${read}`, {});
    assert.equal(viaPath.json.result.isError, false);
    assert.match(viaPath.json.result.content[0].text, /^Longevity briefing for .*\n\nFOCUS TODAY/);
    assert.match(viaPath.json.result.content[0].text, /Strength: 1 strength day/);

    const metrics = await rpc({ jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'get_metrics', arguments: { metrics: ['steps'], days: 3 } } });
    assert.match(metrics.json.result.content[0].text, /day,steps\n/);
    const workouts = await rpc({ jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'get_workouts', arguments: {} } });
    assert.match(workouts.json.result.content[0].text, /Functional Strength Training,40,yes/);

    const badArgs = await rpc({ jsonrpc: '2.0', id: 6, method: 'tools/call', params: { name: 'get_metrics', arguments: { metrics: ['nope'] } } });
    assert.equal(badArgs.json.result.isError, true);

    // A day that cannot be read is an error, never quietly replaced by today.
    for (const [name, args] of [
      ['get_longevity_briefing', { date: 'yesterday' }],
      ['get_longevity_briefing', { date: '2026-02-31' }],
      ['get_metrics', { end: '27-11-2026' }],
    ]) {
      const result = (await rpc({ jsonrpc: '2.0', id: 10, method: 'tools/call', params: { name, arguments: args } })).json.result;
      assert.equal(result.isError, true, JSON.stringify(args));
      assert.match(result.content[0].text, /must be a date as YYYY-MM-DD/);
    }
    for (const path of ['/api/briefing?date=yesterday', '/api/briefing?date=2026-02-31', '/api/metrics?end=27-11-2026']) {
      const res = await s.call(path, { headers: bearer(read) });
      assert.equal(res.status, 400, path);
      assert.match(res.json.error, /must be a date as YYYY-MM-DD/);
    }
    const dated = await s.call('/api/briefing?date=2026-02-28', { headers: bearer(read) });
    assert.equal(dated.json.date, '2026-02-28');
    assert.equal((await s.call('/api/briefing?date=', { headers: bearer(read) })).status, 200);

    assert.equal((await rpc({ jsonrpc: '2.0', id: 7, method: 'tools/call', params: { name: 'delete_everything' } })).json.error.code, -32602);
    assert.equal((await rpc({ jsonrpc: '2.0', id: 8, method: 'nope' })).json.error.code, -32601);
    assert.equal((await rpc({ hello: 'world' })).json.error.code, -32600);
    const batch = await rpc([{ jsonrpc: '2.0', id: 9, method: 'ping' }, { jsonrpc: '2.0', method: 'notifications/initialized' }]);
    assert.deepEqual(batch.json, [{ jsonrpc: '2.0', id: 9, result: {} }]);
    // An MCP client that tries to open an event stream is told there is none.
    assert.equal((await s.call('/mcp', { headers: { ...bearer(read), accept: 'text/event-stream' } })).status, 405);
    assert.equal((await s.call(`/mcp/${read}`, { headers: { accept: 'application/json, text/event-stream' } })).status, 405);
    assert.equal((await s.call(`/mcp/${read}`, { method: 'DELETE' })).status, 405);
  } finally {
    s.close();
  }
});

test('one link per direction: an agent link that also reads as text, a send link for any source', async () => {
  const s = await boot();
  try {
    const send = await s.token('write', 'Garmin script');
    const read = await s.token('read', 'Agents');

    // A source that cannot set a header posts to the link itself.
    const sent = await s.call(`/ingest/${send}`, { method: 'POST', body: recentPayload() });
    assert.equal(sent.status, 200);
    assert.deepEqual(sent.json.received, { steps: 2, hrv: 1 });
    assert.equal((await s.call(`/ingest/${read}`, { method: 'POST', body: recentPayload() })).status, 403);
    assert.equal((await s.call(`/ingest/hale_w_${'A'.repeat(43)}`, { method: 'POST', body: recentPayload() })).status, 401);
    assert.equal((await s.call(`/ingest/${send}`)).status, 404);

    // Opening the agent link, as a browser, curl or a page-fetching agent does, gives the briefing as text.
    const opened = await s.call(`/mcp/${read}`);
    assert.equal(opened.status, 200);
    assert.equal(opened.headers.get('content-type'), 'text/plain; charset=utf-8');
    assert.equal(opened.headers.get('cache-control'), 'no-store');
    assert.match(opened.text, /^Longevity briefing for .*\n\nFOCUS TODAY\n1\. /);
    assert.match(opened.text, /\[INFO\] Cardio: today so far 900 steps/);
    assert.equal(opened.text.split('\n').filter((l) => /^\[/.test(l)).length, 4);
    assert.match((await s.call(`/mcp/${read}?date=2026-02-28`)).text, /^Longevity briefing for Sat 2026-02-28 /);
    assert.equal((await s.call(`/mcp/${read}?date=nonsense`)).status, 400);
    // The same with the key in a header, and the same tools over MCP on the same link.
    assert.equal((await s.call('/mcp', { headers: bearer(read) })).text, opened.text);
    const viaMcp = await s.call(`/mcp/${read}`, { method: 'POST', body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'get_longevity_briefing', arguments: {} } } });
    assert.equal(`${viaMcp.json.result.content[0].text}\n`, opened.text);

    // Reading stays closed to everything else.
    assert.equal((await s.call('/mcp')).status, 401);
    assert.equal((await s.call(`/mcp/${send}`)).status, 403);
    assert.equal((await s.call(`/mcp/hale_r_${'A'.repeat(43)}`)).status, 401);
    const { tokens } = (await s.owner('/api/status')).json;
    await s.owner(`/api/tokens/${tokens.find((t) => t.scope === 'read').id}`, { method: 'DELETE' });
    assert.equal((await s.call(`/mcp/${read}`)).status, 401);
  } finally {
    s.close();
  }
});

// Smallest valid zip writer: one deflated entry per file.
function makeZip(files) {
  const parts = [];
  const central = [];
  let offset = 0;
  for (const [name, content] of files) {
    const nameBuf = Buffer.from(name);
    const raw = Buffer.from(content);
    const data = deflateRawSync(raw);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(8, 8);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(raw.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    parts.push(local, nameBuf, data);
    const cd = Buffer.alloc(46);
    cd.writeUInt32LE(0x02014b50, 0);
    cd.writeUInt16LE(8, 10);
    cd.writeUInt32LE(data.length, 20);
    cd.writeUInt32LE(raw.length, 24);
    cd.writeUInt16LE(nameBuf.length, 28);
    cd.writeUInt32LE(offset, 42);
    central.push(cd, nameBuf);
    offset += 30 + nameBuf.length + data.length;
  }
  const cdBuf = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(cdBuf.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...parts, cdBuf, end]);
}

const EXPORT_XML = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE HealthData [
<!ATTLIST Record type CDATA #REQUIRED value CDATA #IMPLIED>
]>
<HealthData locale="nl_NL">
 <ExportDate value="2026-11-27 09:00:00 +0100"/>
 <Record type="HKQuantityTypeIdentifierHeartRate" sourceName="Apple Watch van L" unit="count/min" startDate="2026-11-20 08:00:00 +0100" endDate="2026-11-20 08:00:00 +0100" value="61"/>
 <Record type="HKQuantityTypeIdentifierStepCount" sourceName="Apple&#160;Watch van L" device="&lt;&lt;HKDevice: 0x1&gt;, name:Apple Watch, model:Watch&gt;" unit="count" creationDate="2026-11-20 08:11:00 +0100" startDate="2026-11-20 08:00:00 +0100" endDate="2026-11-20 08:10:00 +0100" value="900"/>
 <Record type="HKQuantityTypeIdentifierStepCount" sourceName="iPhone van L &amp; co" device="&lt;&lt;HKDevice: 0x2&gt;, name:iPhone, model:iPhone&gt;" unit="count" startDate="2026-11-20 08:00:00 +0100" endDate="2026-11-20 08:10:00 +0100" value="850"/>
 <Record type="HKQuantityTypeIdentifierBodyMass" sourceName="Weegschaal" unit="lb" startDate="2026-11-20 07:00:00 +0100" endDate="2026-11-20 07:00:00 +0100" value="176.37"/>
 <Record type="HKQuantityTypeIdentifierBodyFatPercentage" sourceName="Weegschaal" unit="%" startDate="2026-11-20 07:00:00 +0100" endDate="2026-11-20 07:00:00 +0100" value="0.182"/>
 <Record type="HKQuantityTypeIdentifierHeartRateVariabilitySDNN" sourceName="Apple Watch van L" unit="ms" startDate="2026-11-20 03:00:00 +0100" endDate="2026-11-20 03:01:00 +0100" value="64.2">
  <HeartRateVariabilityMetadataList><InstantaneousBeatsPerMinute bpm="55" time="03:00:01,00"/></HeartRateVariabilityMetadataList>
 </Record>
 <Record type="HKCategoryTypeIdentifierSleepAnalysis" sourceName="Apple Watch van L" startDate="2026-11-19 23:10:00 +0100" endDate="2026-11-20 02:00:00 +0100" value="HKCategoryValueSleepAnalysisAsleepCore"/>
 <Record type="HKCategoryTypeIdentifierSleepAnalysis" sourceName="Apple Watch van L" startDate="2026-11-20 02:00:00 +0100" endDate="2026-11-20 06:40:00 +0100" value="HKCategoryValueSleepAnalysisAsleepREM"/>
 <Workout workoutActivityType="HKWorkoutActivityTypeTraditionalStrengthTraining" duration="47.5" durationUnit="min" sourceName="Apple Watch van L" startDate="2026-11-20 18:00:00 +0100" endDate="2026-11-20 18:47:30 +0100">
  <WorkoutStatistics type="HKQuantityTypeIdentifierActiveEnergyBurned" sum="310" unit="kcal"/>
 </Workout>
 <Workout workoutActivityType="HKWorkoutActivityTypeRunning" duration="30" durationUnit="min" sourceName="Apple Watch van L" startDate="2026-11-21 08:00:00 +0100" endDate="2026-11-21 08:30:00 +0100"/>
</HealthData>
`;

test('an Apple Health export.zip is parsed on the client and lands in the daily values', async () => {
  const s = await boot();
  try {
    const zip = makeZip([
      ['apple_health_export/export_cda.xml', '<ClinicalDocument>' + 'x'.repeat(5000) + '</ClinicalDocument>'],
      ['apple_health_export/exporteren.xml', EXPORT_XML],
      ['apple_health_export/workout-routes/route.gpx', '<gpx/>'],
    ]);
    const file = new Blob([zip]);
    const batches = [];
    const cookie = s.login.headers.get('set-cookie').split(';')[0];
    const totals = await importFile(file, {
      batchSize: 3,
      upload: async (batch) => {
        batches.push(batch);
        const res = await s.call('/ingest', { method: 'POST', body: batch, headers: { cookie } });
        assert.equal(res.status, 200);
      },
    });
    // The heart rate record is kept now too: 8 readings, of which the nine pillar kinds are 7.
    assert.equal(totals.samples, 8);
    assert.equal(totals.workouts, 2);
    assert.ok(batches.length >= 3);

    const day = (metric) => s.db.get("SELECT value FROM daily WHERE metric = ? AND day = '2026-11-20'", metric)?.value;
    assert.equal(day('steps'), 900);
    assert.equal(Number(day('weight').toFixed(1)), 80.0);
    assert.equal(Number(day('body_fat').toFixed(1)), 18.2);
    assert.equal(day('hrv'), 64.2);
    assert.equal(day('sleep_min'), 450);
    assert.equal(day('sleep_onset'), -50);
    assert.equal(s.db.get('SELECT COUNT(*) AS n FROM samples').n, 8);
    assert.deepEqual(
      s.db.all('SELECT day, type, strength, minutes FROM workouts ORDER BY start').map((w) => ({ ...w })),
      [
        { day: '2026-11-20', type: 'Traditional Strength Training', strength: 1, minutes: 47.5 },
        { day: '2026-11-21', type: 'Running', strength: 0, minutes: 30 },
      ],
    );
    assert.equal(s.db.get("SELECT prio FROM samples WHERE metric = 'steps' AND value = 900").prio, 1);

    // The plain export.xml works too, and wiping removes everything.
    const again = await importFile(new Blob([EXPORT_XML]), { upload: async () => {} });
    assert.equal(again.samples, 8);
    assert.equal(again.workouts, 2);
    await assert.rejects(importFile(new Blob([makeZip([['readme.txt', 'hi']])]), { upload: async () => {} }), /no-export-xml/);

    await s.owner('/api/data', { method: 'DELETE' });
    assert.equal(s.db.get('SELECT COUNT(*) AS n FROM samples').n, 0);
    assert.equal(s.db.get('SELECT COUNT(*) AS n FROM daily').n, 0);
    assert.equal((await s.owner('/api/status')).json.tokens.length, 0);
  } finally {
    s.close();
  }
});

test('records that straddle stream chunks are still found', async () => {
  for (const size of [1, 7, 64, 1000]) {
    const stream = new ReadableStream({
      start(controller) {
        for (let i = 0; i < EXPORT_XML.length; i += size) controller.enqueue(EXPORT_XML.slice(i, i + size));
        controller.close();
      },
    });
    const seen = { samples: [], workouts: [] };
    await parseExport(stream, { onSample: (x) => seen.samples.push(x), onWorkout: (x) => seen.workouts.push(x) });
    assert.equal(seen.samples.length, 8, `chunk size ${size}`);
    assert.equal(seen.workouts.length, 2, `chunk size ${size}`);
    assert.equal(seen.samples[2].source, 'iPhone van L & co');
    assert.equal(seen.samples[0].start, '2026-11-20 08:00:00 +0100');
  }
});

test('the phone app pairs with a single-use code and receives a write-only token', async () => {
  const s = await boot();
  try {
    assert.equal((await s.call('/api/pairing', { method: 'POST', body: {} })).status, 401);
    assert.equal((await s.call('/api/pair', { method: 'POST', body: { code: 'ABCDEFGH' } })).status, 401);

    const pairing = (await s.owner('/api/pairing', { method: 'POST', body: {} })).json;
    assert.match(pairing.code, /^[A-HJKMNP-TV-Z2-9]{8}$/);
    // The browser reached the server as 127.0.0.1, which a phone cannot use: the link carries the LAN address.
    const lan = lanAddress();
    const reachable = lan ? `http://${lan}:${new URL(s.base).port}` : s.base;
    assert.equal(pairing.server, reachable);
    assert.equal(pairing.reach, lan ? 'network' : 'this-device');
    assert.equal(pairing.link, `hale://pair?s=${encodeURIComponent(reachable)}&c=${pairing.code}`);

    // Typed by hand: lower case and a dash in the middle are fine.
    const typed = `${pairing.code.slice(0, 4)}-${pairing.code.slice(4)}`.toLowerCase();
    const paired = await s.call('/api/pair', { method: 'POST', body: { code: typed, name: "Laurens' iPhone" } });
    assert.equal(paired.status, 200);
    assert.match(paired.json.token, /^hale_w_/);
    assert.equal(paired.json.server, s.base);

    const synced = await s.call('/ingest', { method: 'POST', body: recentPayload(), headers: bearer(paired.json.token) });
    assert.equal(synced.status, 200);
    assert.equal((await s.call('/api/briefing', { headers: bearer(paired.json.token) })).status, 403);
    assert.deepEqual((await s.owner('/api/status')).json.tokens.map((t) => [t.name, t.scope]), [["Laurens' iPhone", 'write']]);

    // The code cannot be used twice, and a new code replaces the previous one.
    assert.equal((await s.call('/api/pair', { method: 'POST', body: { code: pairing.code } })).status, 401);
    const first = (await s.owner('/api/pairing', { method: 'POST', body: {} })).json.code;
    const second = (await s.owner('/api/pairing', { method: 'POST', body: {} })).json.code;
    assert.equal((await s.call('/api/pair', { method: 'POST', body: { code: first } })).status, 401);

    // A name that is not text is no name, not a crash.
    assert.equal((await s.call('/api/pair', { method: 'POST', body: { code: second, name: { toString: 1 } } })).status, 200);
    const third = (await s.owner('/api/pairing', { method: 'POST', body: {} })).json.code;

    // Guessing is cut off. The code that was being guessed stays: anyone can send wrong
    // codes, and that must not stop the owner's phone from pairing.
    // Three wrong codes came before; seven more make ten.
    for (let i = 0; i < 7; i++) assert.equal((await s.call('/api/pair', { method: 'POST', body: { code: 'WRONG234' } })).status, 401);
    assert.equal((await s.call('/api/pair', { method: 'POST', body: { code: 'WRONG234' } })).status, 429);
    // The address that guessed is refused with the right code too. The code itself stays
    // valid: the owner's phone, on its own address, pairs with it.
    assert.equal((await s.call('/api/pair', { method: 'POST', body: { code: third } })).status, 429);
    assert.match(s.auth.redeemPairing(third, 'iPhone', Date.now(), 'the phone').token, /^hale_w_/);
    assert.equal((await s.owner('/api/tokens', { method: 'POST', body: { scope: 'read', name: { toString: 1 } } })).status, 201);
  } finally {
    s.close();
  }
});

test('a pairing code expires after ten minutes', () => {
  const auth = createAuth(openDb(':memory:'), OWNER_KEY);
  const t0 = Date.now();
  const { code } = auth.createPairing(t0);
  assert.equal(auth.redeemPairing(code, 'x', t0 + 11 * 60_000).error, 'invalid');
  const again = auth.createPairing(t0);
  assert.match(auth.redeemPairing(again.code, 'x', t0 + 9 * 60_000).token, /^hale_w_/);
});

test('pairing uses the public address when one is configured', async () => {
  const s = await boot({ publicUrl: 'https://hale.example.com/' });
  try {
    const pairing = (await s.owner('/api/pairing', { method: 'POST', body: {}, headers: { origin: 'https://hale.example.com' } })).json;
    assert.equal(pairing.server, 'https://hale.example.com');
    assert.equal(pairing.reach, 'public');
    assert.equal((await s.owner('/api/status')).json.reach, 'public');
  } finally {
    s.close();
  }
});

test('addresses are classified by who can reach them', () => {
  assert.equal(reachOf('http://localhost:4319'), 'this-device');
  assert.equal(reachOf('http://127.0.0.1:4319'), 'this-device');
  assert.equal(reachOf('http://192.168.1.20:4319'), 'network');
  assert.equal(reachOf('http://10.0.0.5:4319'), 'network');
  assert.equal(reachOf('http://mac-mini.local:4319'), 'network');
  assert.equal(reachOf('http://100.101.102.103:4319'), 'network');
  assert.equal(reachOf('https://hale.tail1a2b3.ts.net'), 'public');
  assert.equal(reachOf('https://172.32.0.1'), 'public');

  const nic = (address, extra = {}) => ({ address, family: 'IPv4', internal: false, ...extra });
  assert.equal(lanAddress({ lo: [nic('127.0.0.1', { internal: true })], eth0: [nic('10.1.2.3')], wlan0: [nic('192.168.1.20')] }), '192.168.1.20');
  assert.equal(lanAddress({ lo: [nic('127.0.0.1', { internal: true })], eth0: [nic('203.0.113.9')] }), null);
  assert.equal(lanAddress({ en0: [{ address: 'fe80::1', family: 'IPv6', internal: false }, nic('169.254.10.1')] }), null);
});

test('a send may be gzipped, and the server says that it takes it', async () => {
  const s = await boot();
  try {
    const key = await s.token('write', 'iPhone');
    const post = (body, headers = {}) => fetch(`${s.base}/ingest`, { method: 'POST', headers: { ...bearer(key), 'Content-Type': 'application/json', ...headers }, body });
    const at = iso(Date.now() - 3600_000);
    const text = JSON.stringify({ samples: [{ type: 'HKQuantityTypeIdentifierHeartRate', start: at, value: 61, unit: 'bpm', id: 'A', source: 'Sam\u2019s Watch' }] });

    const plain = await post(text);
    assert.equal(plain.status, 200);
    assert.equal(plain.headers.get('accept-encoding'), 'gzip');

    const packed = await post(gzipSync(text.replace('61', '62')), { 'Content-Encoding': 'gzip' });
    assert.equal(packed.status, 200);
    assert.deepEqual((await packed.json()).received, { heart_rate: 1 });
    assert.deepEqual({ ...s.db.get("SELECT value, source FROM samples WHERE metric = 'heart_rate'") }, { value: 62, source: 'Sam\u2019s Watch' });

    assert.equal((await post('not gzip', { 'Content-Encoding': 'gzip' })).status, 400);
    assert.equal((await post(gzipSync(text).subarray(0, 40), { 'Content-Encoding': 'gzip' })).status, 400);
    const other = await post(text, { 'Content-Encoding': 'br' });
    assert.equal(other.status, 415);
    assert.equal(other.headers.get('accept-encoding'), 'gzip');
    // A few kilobytes that unpack into more than a send may hold.
    assert.equal((await post(gzipSync(Buffer.alloc(33 * 1024 * 1024, 32)), { 'Content-Encoding': 'gzip' })).status, 413);
    // Only a send is unpacked: signing in and pairing stay as small as they were.
    const login = await fetch(`${s.base}/api/pair`, { method: 'POST', headers: { 'Content-Encoding': 'gzip' }, body: gzipSync('{"code":"X"}') });
    assert.equal(login.status, 400);
    assert.equal(s.db.get('SELECT COUNT(*) AS n FROM samples').n, 1);
  } finally {
    s.close();
  }
});
