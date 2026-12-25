// What an agent or a key may read, the person deciding it, and the record of what they read.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';
import { openAccounts } from '../src/accounts.js';
import { KEEP_DAYS, MAX_ROWS, listActivity, pruneActivity, record, summarize } from '../src/activity.js';
import { createApp } from '../src/app.js';
import { createAuth } from '../src/auth.js';
import { openDb } from '../src/db.js';
import { answerMcp, instructionsFor, TOOLS } from '../src/mcp.js';
import { openapi } from '../src/openapi.js';
import { AREAS, ROUTE_AREAS, SCOPES, TOOL_AREAS, TOOL_WRITES, checkAreas, grantedAreas, mayReadCode, permissionsOf, proposedAreas, requestedAreas, scopeOf } from '../src/permissions.js';
import { upkeep } from '../src/scheduler.js';
import { takeTurn } from '../src/turns.js';

const OWNER_KEY = 'test-owner-key-0123456789';
const CLI = fileURLToPath(new URL('../hale.js', import.meta.url));
const REDIRECT = 'https://agent.example/callback';
const iso = (msAgo) => new Date(Date.now() - msAgo).toISOString().slice(0, 19) + '+00:00';
const bearer = (t) => ({ authorization: `Bearer ${t}` });
const LIST = { jsonrpc: '2.0', id: 1, method: 'tools/list' };
const callTool = (name, args = {}, id = 2) => ({ jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args } });
// A number nobody would write by accident, to look for in places it must not be.
const STEPS = 734561;
const PROTEIN = 87.25;
// The tools that read: what an agent that may read everything and write nothing gets.
const READING = TOOLS.filter((t) => !Object.hasOwn(TOOL_WRITES, t.name)).length;
// The tools an agent that signed in is shown as needing the person's approval, when nobody
// ticked or unticked them for it: changing the settings is never ticked by itself.
const ASKABLE = ['set_targets', 'set_body'];

// One of everything: steps, a night, a workout, a meal and an entry in the cycle log.
const everything = () => ({
  samples: [
    { metric: 'steps', start: iso(3 * 3600_000), end: iso(2 * 3600_000), value: STEPS, source: 'Watch' },
    { metric: 'hrv', start: iso(5 * 3600_000), value: 61, source: 'Watch' },
    { metric: 'sleep', start: iso(10 * 3600_000), end: iso(9 * 3600_000), value: 'deep', source: 'Watch' },
  ],
  workouts: [{ type: 'Running', start: iso(4 * 3600_000), end: iso(3.5 * 3600_000), source: 'Watch' }],
  events: [
    { category: 'meal', type: 'food', start: iso(6 * 3600_000), id: 'meal-1', details: { dietary_protein_g: PROTEIN } },
    { category: 'menstrual_cycle', type: 'pregnancy_test_result', start: iso(7 * 3600_000), id: 'cycle-1', details: { value: 'positive' } },
  ],
});

function client(base) {
  const call = async (path, { method = 'GET', body, form, headers = {} } = {}) => {
    const res = await fetch(base + path, {
      method,
      redirect: 'manual',
      headers: { ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...(form ? { 'Content-Type': 'application/x-www-form-urlencoded' } : {}), ...headers },
      body: form ? new URLSearchParams(Object.entries(form).filter(([, v]) => v != null)).toString() : body !== undefined ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    const isJson = (res.headers.get('content-type') || '').startsWith('application/json');
    return { status: res.status, headers: res.headers, text, json: text && isJson ? JSON.parse(text) : null };
  };
  const signIn = async (key) => {
    const login = await call('/api/login', { method: 'POST', body: { key } });
    assert.equal(login.status, 200);
    const cookie = login.headers.get('set-cookie').split(';')[0];
    return (path, opts = {}) => call(path, { ...opts, headers: { ...opts.headers, cookie } });
  };
  const register = async (name = 'Test Agent') => (await call('/oauth/register', { method: 'POST', body: { client_name: name, redirect_uris: [REDIRECT] } })).json.client_id;
  const request = (client_id, extra = {}) => {
    const verifier = randomBytes(32).toString('base64url');
    const params = { response_type: 'code', client_id, redirect_uri: REDIRECT, state: 's', code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256', resource: `${base}/mcp`, ...extra };
    for (const key of Object.keys(params)) if (params[key] == null) delete params[key];
    return { verifier, params, query: `?${new URLSearchParams(params)}` };
  };
  const token = (form) => call('/oauth/token', { method: 'POST', form });
  // The person approves, with the boxes they ticked (areas), or with what the screen ticks.
  const connect = async (as, client_id, { areas, scope } = {}) => {
    const req = request(client_id, { scope });
    const shown = await as('/api/oauth/consent', { method: 'POST', body: { query: req.query } });
    assert.equal(shown.status, 200, shown.text);
    const decided = await as('/api/oauth/decision', { method: 'POST', body: { query: req.query, ticket: shown.json.ticket, approve: true, ...(areas !== undefined ? { areas } : {}) } });
    assert.equal(decided.status, 200, decided.text);
    const code = new URL(decided.json.redirect).searchParams.get('code');
    const res = await token({ grant_type: 'authorization_code', code, code_verifier: req.verifier, client_id, redirect_uri: REDIRECT });
    assert.equal(res.status, 200, res.text);
    return { ...res.json, shown: shown.json, client_id };
  };
  const mcp = (t, body = LIST, path = '/mcp', headers = {}) => call(path, { method: 'POST', body, headers: { ...bearer(t), ...headers } });
  return { call, signIn, register, request, token, connect, mcp };
}

async function boot() {
  const db = openDb(':memory:');
  const server = createServer(createApp({ db, auth: createAuth(db, OWNER_KEY) }));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const c = client(base);
  const owner = await c.signIn(OWNER_KEY);
  assert.equal((await owner('/ingest', { method: 'POST', body: everything() })).status, 200);
  const key = async (name, body = {}) => (await owner('/api/tokens', { method: 'POST', body: { scope: 'read', name, ...body } })).json;
  return { db, base, ...c, owner, key, close: () => new Promise((r) => server.close(r)) };
}

const names = (res) => res.json.result.tools.map((t) => t.name);
const text = (res) => res.json.result.content[0].text;
const activity = async (s, who) => (await s.owner(`/api/activity?limit=500${who ? `&who=${who}` : ''}`)).json.entries;

// --- the vocabulary ---------------------------------------------------------------------------

test('areas, scopes and lists: one way to read them', () => {
  assert.deepEqual(AREAS, ['briefing', 'profile', 'sleep', 'workouts', 'readings', 'events', 'sources']);
  assert.deepEqual(SCOPES, ['read', ...AREAS.map((a) => `read:${a}`), 'write:memory', 'write:settings']);
  assert.deepEqual(checkAreas(['Sleep', ' workouts', 'sleep']), ['sleep', 'workouts']);
  assert.deepEqual(checkAreas('sources,briefing'), ['briefing', 'sources']);
  assert.equal(checkAreas('all'), null);
  assert.equal(checkAreas(null), null);
  for (const wrong of [[], '', ['sleep', 'diary'], { sleep: true }, 7]) assert.throws(() => checkAreas(wrong), Error, JSON.stringify(wrong));
  assert.match(String((() => { try { checkAreas(['nope']); } catch (e) { return e.message; } })()), /"nope" is not an area\. The areas are: briefing, profile/);

  assert.equal(scopeOf(null), 'read');
  assert.equal(scopeOf(['sleep', 'events']), 'read:sleep read:events');
  // What a client asks for: unknown values are left out, "read" is everything, nothing named is null.
  assert.equal(requestedAreas('read'), null);
  assert.equal(requestedAreas(undefined), null);
  assert.equal(requestedAreas('openid profile'), null);
  assert.deepEqual(requestedAreas('read:sleep read:everything read:events'), ['sleep', 'events']);
  assert.deepEqual(requestedAreas('read:events read:sleep offline_access'), ['sleep', 'events']);
  assert.equal(requestedAreas('read:sleep read'), null);
  // What a grant holds: "read" is everything; anything unreadable is nothing, never everything.
  assert.equal(grantedAreas('read'), null);
  assert.deepEqual(grantedAreas('read:sleep read:workouts'), ['sleep', 'workouts']);
  assert.deepEqual(grantedAreas(''), []);
  assert.deepEqual(grantedAreas('garbage'), []);
  // The boxes ticked by themselves: what was asked for, never the events.
  assert.deepEqual(proposedAreas(null), ['briefing', 'profile', 'sleep', 'workouts', 'readings', 'sources']);
  assert.deepEqual(proposedAreas(['sleep', 'events']), ['sleep']);
});

test('who may read which kind of reading', () => {
  const person = permissionsOf({ owner: true, token: null });
  assert.equal(person.all, true);
  assert.equal(permissionsOf({ token: { scope: 'read', id: 1 } }).all, true);
  const sleepOnly = permissionsOf({ token: { scope: 'read', id: 1, areas: ['sleep'] } });
  assert.deepEqual(['sleep_min', 'sleep', 'SLEEP_ONSET', 'steps', 'hrv'].map((c) => mayReadCode(sleepOnly, c)), [true, true, true, false, false]);
  const readingsOnly = permissionsOf({ token: { scope: 'read', id: 1, areas: ['readings'] } });
  assert.deepEqual(['sleep_min', 'steps'].map((c) => mayReadCode(readingsOnly, c)), [false, true]);
  // A key for a website reads the codes on its list, and the sleep values when sleep is on it.
  const website = permissionsOf({ token: { scope: 'read', id: 1, limited_to: ['sleep', 'hrv'] } });
  assert.equal(website.website, true);
  assert.deepEqual(['sleep_min', 'hrv', 'steps'].map((c) => mayReadCode(website, c)), [true, true, false]);
});

test('every tool and every address that reads has an area', async () => {
  for (const tool of TOOLS) assert.ok(Object.hasOwn(TOOL_AREAS, tool.name) || Object.hasOwn(TOOL_WRITES, tool.name), `the tool ${tool.name} has no area in TOOL_AREAS or TOOL_WRITES (src/permissions.js)`);
  for (const areas of [...Object.values(TOOL_AREAS), ...Object.values(ROUTE_AREAS)]) for (const area of areas) assert.ok(AREAS.includes(area), area);
  // Every address the OpenAPI schema offers an agent, apart from sending.
  // Writing is checked by what a key may write (TOOL_WRITES), not by an area: only what reads.
  for (const path of Object.entries(openapi('http://x').paths).filter(([p, ops]) => p.startsWith('/api/') && ops.get).map(([p]) => p)) assert.ok(Object.hasOwn(ROUTE_AREAS, path), `${path} has no area in ROUTE_AREAS`);

  // Every address in the code, called with a key that reads everything: what answers must
  // have an area, and none is refused for lack of one.
  const files = ['src/app.js', ...readdirSync(new URL('../src/routes/', import.meta.url)).map((f) => `src/routes/${f}`)];
  const paths = new Set();
  for (const file of files) for (const [, p] of readFileSync(new URL(`../${file}`, import.meta.url), 'utf8').matchAll(/'(\/api\/[a-z][a-z0-9/-]*)'/g)) paths.add(p);
  // What the sign-in page asks before anyone is signed in: it says the same to everyone, and
  // nothing about a person.
  const SAME_FOR_ALL = ['/api/signin'];
  const s = await boot();
  try {
    const full = (await s.key('Everything')).token;
    for (const path of paths) {
      for (const p of [path, path.replace(/^\/api\//, '/api/v1/')]) {
        const res = await s.call(p, { headers: bearer(full) });
        assert.ok(!(res.status === 403 && /cannot read this address/.test(res.text)), `${p} reads, but has no area in ROUTE_AREAS (src/permissions.js)`);
        if (res.status === 200 && !SAME_FOR_ALL.includes(path)) assert.ok(Object.hasOwn(ROUTE_AREAS, path), `${p} answers an agent but has no area`);
      }
    }
    // The briefing as text is an address too.
    assert.equal((await s.call(`/mcp/${full}`)).status, 200);
  } finally {
    await s.close();
  }
});

// --- signing in with part of the data --------------------------------------------------------

test('the person ticks what an agent may read; its tokens carry that, and refreshing keeps it', async () => {
  const s = await boot();
  try {
    const id = await s.register('Sleep coach');
    // The client asks for sleep and the events: the events come unticked all the same.
    const asked = s.request(id, { scope: 'read:sleep read:events' });
    const shown = (await s.owner('/api/oauth/consent', { method: 'POST', body: { query: asked.query } })).json;
    assert.equal(shown.scope, 'read:sleep read:events');
    assert.deepEqual(shown.areas.filter((a) => a.checked).map((a) => a.area), ['sleep']);
    assert.deepEqual(shown.areas.filter((a) => a.requested).map((a) => a.area), ['sleep', 'events']);
    // An area that does not exist, or none at all, is refused; the screen can still decide.
    const decide = (areas) => s.owner('/api/oauth/decision', { method: 'POST', body: { query: asked.query, ticket: shown.ticket, approve: true, areas } });
    assert.match((await decide(['sleep', 'diary'])).json.error, /"diary" is not an area/);
    assert.equal((await decide([])).status, 400);
    assert.equal((await decide(['sleep', 'workouts'])).status, 200);

    const got = await s.connect(s.owner, id, { areas: ['sleep', 'workouts'] });
    assert.equal(got.scope, 'read:sleep read:workouts');
    // The settings it may ask the person for are listed too, saying so (headless.test.js).
    assert.deepEqual(names(await s.mcp(got.access_token)), ['get_metrics', 'get_sleep', 'get_workouts', ...ASKABLE]);
    const listed = (await s.owner('/api/status')).json.agents.find((a) => a.name === 'Sleep coach');
    assert.deepEqual([listed.scope, listed.areas], ['read:sleep read:workouts', ['sleep', 'workouts']]);

    // A refresh asking for more gets what was granted, no more.
    const again = await s.token({ grant_type: 'refresh_token', refresh_token: got.refresh_token, client_id: id, scope: 'read' });
    assert.equal(again.status, 200);
    assert.equal(again.json.scope, 'read:sleep read:workouts');
    assert.deepEqual(names(await s.mcp(again.json.access_token)), ['get_metrics', 'get_sleep', 'get_workouts', ...ASKABLE]);

    // Without a list, what the screen ticks. With an agent approved before, that is the same
    // as for that one (swap.test.js); never the events.
    const plain = await s.connect(s.owner, await s.register('Plain'));
    assert.equal(plain.scope, 'read:sleep read:workouts');
    assert.equal(names(await s.mcp(plain.access_token)).includes('get_events'), false);
    // Ticked by the person, the events are there.
    const all = await s.connect(s.owner, await s.register('All'), { areas: AREAS });
    assert.equal(all.scope, AREAS.map((a) => `read:${a}`).join(' '));
    assert.equal(names(await s.mcp(all.access_token)).length, READING + ASKABLE.length);
  } finally {
    await s.close();
  }
});

test('an agent reads only what it may: tools, codes, the text link and the newest MCP alike', async () => {
  const s = await boot();
  try {
    const id = await s.register('Sleep coach');
    const { access_token: at } = await s.connect(s.owner, id, { areas: ['sleep', 'workouts'] });

    // A tool it may not use says so, and where the person changes it.
    for (const name of ['get_events', 'get_longevity_briefing', 'list_metrics', 'get_sources']) {
      const r = (await s.mcp(at, callTool(name))).json.result;
      assert.equal(r.isError, true, name);
      assert.match(r.content[0].text, /^Not allowed: the user has not let this agent read .+\. The user can change what it may read in Olna, under Connections\.$/);
    }
    assert.doesNotMatch(text(await s.mcp(at, callTool('get_events'))), /protein|positive|87/);
    // get_metrics reads the sleep values, and refuses any other kind by name.
    const steps = (await s.mcp(at, callTool('get_metrics', { metrics: ['sleep_min', 'steps'], days: 2 }))).json.result;
    assert.equal(steps.isError, true);
    assert.match(steps.content[0].text, /not let this agent read steps\./);
    assert.doesNotMatch(steps.content[0].text, new RegExp(String(STEPS)));
    const nights = (await s.mcp(at, callTool('get_metrics', { metrics: ['sleep_min'], days: 2 }))).json.result;
    assert.equal(nights.isError, false, nights.content[0].text);
    // Without codes it gets the sleep values only.
    const plain = text(await s.mcp(at, callTool('get_metrics', { days: 2 })));
    assert.match(plain, /sleep_min/);
    assert.doesNotMatch(plain, /steps|734561|hrv/);
    assert.equal((await s.mcp(at, callTool('get_metrics', { days: 2, bucket: 'week' }))).json.result.isError, false);
    assert.equal((await s.mcp(at, callTool('get_sleep', { days: 2 }))).json.result.isError, false);
    assert.equal((await s.mcp(at, callTool('get_workouts', { days: 2, summary: true }))).json.result.isError, false);
    // An unknown tool is still an unknown tool.
    assert.equal((await s.mcp(at, callTool('get_diary'))).json.error.code, -32602);

    // A batch is checked message by message.
    const batch = (await s.mcp(at, [LIST, callTool('get_events', {}, 3), callTool('get_sleep', { days: 2 }, 4)])).json;
    assert.deepEqual(batch.map((m) => m.id), [1, 3, 4]);
    assert.equal(batch[0].result.tools.some((t) => t.name === 'get_events'), false);
    assert.deepEqual([batch[1].result.isError, batch[2].result.isError], [true, false]);

    // The instructions name only what it can call.
    const init = (await s.mcp(at, { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } } })).json.result;
    for (const name of ['get_longevity_briefing', 'get_events', 'list_metrics', 'get_sources']) assert.doesNotMatch(init.instructions, new RegExp(name), name);
    assert.match(init.instructions, /get_sleep/);
    assert.match(init.instructions, /sleep and workouts/);

    // The briefing as text is the briefing area: refused.
    const link = await s.call('/mcp', { headers: bearer(at) });
    assert.equal(link.status, 403);
    assert.match(link.json.error, /not let this agent read briefing/);

    // The newest version of MCP, without a handshake: the same.
    const META = 'io.modelcontextprotocol/';
    const stateless = (method, params = {}) => s.mcp(at, { jsonrpc: '2.0', id: 9, method, params: { ...params, _meta: { [`${META}protocolVersion`]: '2026-07-28', [`${META}clientCapabilities`]: {} } } }, '/mcp', { 'mcp-protocol-version': '2026-07-28', 'mcp-method': method, ...(params.name ? { 'mcp-name': params.name } : {}) });
    assert.deepEqual(names(await stateless('tools/list')), ['get_metrics', 'get_sleep', 'get_workouts', ...ASKABLE]);
    const discover = (await stateless('server/discover')).json.result;
    assert.doesNotMatch(discover.instructions, /get_events|get_longevity_briefing/);
    const refused = (await stateless('tools/call', { name: 'get_events', arguments: {} })).json.result;
    assert.deepEqual([refused.isError, /^Not allowed/.test(refused.content[0].text)], [true, true]);
    assert.equal((await stateless('tools/call', { name: 'get_sleep', arguments: { days: 2 } })).json.result.isError, false);
  } finally {
    await s.close();
  }
});

test('the person changes what an agent may read, and it counts at once, also for the token it holds', async () => {
  const s = await boot();
  try {
    const id = await s.register('Coach');
    const got = await s.connect(s.owner, id, { areas: ['sleep'] });
    const grant = (await s.owner('/api/status')).json.agents[0].id;
    assert.deepEqual(names(await s.mcp(got.access_token)), ['get_metrics', 'get_sleep', ...ASKABLE]);

    const change = (body, headers = {}) => s.owner(`/api/oauth/grants/${grant}`, { method: 'PUT', body, headers });
    // Only the person, from this site, with a list that means something.
    assert.equal((await s.call(`/api/oauth/grants/${grant}`, { method: 'PUT', body: { areas: 'all' }, headers: bearer(got.access_token) })).status, 401);
    assert.equal((await change({ areas: 'all' }, { origin: 'https://evil.example' })).status, 403);
    assert.equal((await change({ areas: [] })).status, 400);
    assert.equal((await change({ areas: ['diary'] })).status, 400);
    assert.equal((await change({})).status, 400);
    assert.equal((await s.owner('/api/oauth/grants/999', { method: 'PUT', body: { areas: ['sleep'] } })).status, 404);

    const changed = await change({ areas: ['briefing', 'events'] });
    assert.equal(changed.status, 200);
    assert.deepEqual(changed.json.agent.areas, ['briefing', 'events']);
    // The same access token, at once.
    assert.deepEqual(names(await s.mcp(got.access_token)), ['get_longevity_briefing', 'get_events', ...ASKABLE, 'get_setup_guide', 'complete_setup']);
    assert.equal((await s.mcp(got.access_token, callTool('get_sleep'))).json.result.isError, true);
    assert.equal((await s.call('/mcp', { headers: bearer(got.access_token) })).status, 200);
    // The next token answer says what it holds now.
    const next = await s.token({ grant_type: 'refresh_token', refresh_token: got.refresh_token, client_id: id });
    assert.equal(next.json.scope, 'read:briefing read:events');

    // "all" is everything, as for an agent that connected before areas existed.
    assert.equal((await change({ areas: 'all' })).json.agent.scope, 'read');
    assert.equal(names(await s.mcp(next.json.access_token)).length, READING + ASKABLE.length);
  } finally {
    await s.close();
  }
});

test('agents and keys that were connected before keep reading everything', async () => {
  const s = await boot();
  try {
    // A grant from before: scope "read", as every one of them has.
    const id = await s.register('Old agent');
    const got = await s.connect(s.owner, id, { areas: 'all' });
    s.db.run("UPDATE oauth_grants SET scope = 'read'");
    // It reads everything, and writes nothing: writing has to be allowed by name. It may ask
    // for the settings, which the person was never asked about.
    assert.equal(names(await s.mcp(got.access_token)).length, READING + ASKABLE.length);
    assert.match(text(await s.mcp(got.access_token, callTool('get_events', { days: 2 }))), /meal/);
    assert.equal((await s.call('/mcp', { headers: bearer(got.access_token) })).status, 200);
    // A key from before: no areas.
    const old = await s.key('Old key');
    s.db.run('UPDATE tokens SET areas = NULL');
    for (const path of ['/api/briefing', '/api/events', '/api/v1/events', '/api/metrics?metrics=steps', '/api/metrics', '/api/readings?metrics=steps', '/api/metric-types', '/api/sleep', '/api/workouts', '/api/workouts/stats', '/api/sources', `/mcp/${old.token}`]) {
      assert.equal((await s.call(path, { headers: bearer(old.token) })).status, 200, path);
    }
    assert.equal(names(await s.mcp(old.token)).length, READING - 1, 'everything that reads, without complete_setup');
    // The person on their own page reads everything, and is not written down.
    const before = (await activity(s)).length;
    assert.equal((await s.owner('/api/events')).status, 200);
    assert.equal((await s.owner('/mcp', { method: 'POST', body: callTool('get_events') })).json.result.isError, false);
    assert.equal((await activity(s)).length, before);
    // A grant whose scope cannot be read reads nothing, not everything.
    s.db.run("UPDATE oauth_grants SET scope = 'broken'");
    assert.deepEqual(names(await s.mcp(got.access_token)), []);
  } finally {
    await s.close();
  }
});

// --- keys --------------------------------------------------------------------------------------

test('an agent key limited to areas: REST, MCP and the link follow the same rules', async () => {
  const s = await boot();
  try {
    const made = await s.key('Runner', { areas: ['workouts', 'readings'] });
    assert.deepEqual(made.areas, ['workouts', 'readings']);
    const get = (path) => s.call(path, { headers: bearer(made.token) });
    for (const path of ['/api/workouts', '/api/v1/workouts', '/api/workouts/stats', '/api/workouts/detail', '/api/metrics?metrics=steps', '/api/readings?metrics=steps', '/api/metric-types']) {
      assert.equal((await get(path)).status, 200, path);
    }
    for (const path of ['/api/briefing', '/api/v1/briefing', '/api/events', '/api/v1/events?category=meal', '/api/sleep', '/api/sources', '/api/metrics?metrics=sleep_min', '/api/readings?metrics=sleep', '/api/status', '/api/export', '/api/activity']) {
      const res = await get(path);
      assert.equal(res.status, 403, path);
    }
    // A refusal says why. Without codes, the default list holds sleep values it may not read.
    assert.match((await get('/api/events')).json.error, /not let this agent read events \(meals, cycle, pregnancy\)/);
    assert.match((await get('/api/metrics?metrics=steps,sleep_min')).json.error, /read sleep_min\./);
    // ?metrics= twice: one handler reads the first, another the last. Both are checked.
    for (const path of ['/api/readings?metrics=steps&metrics=sleep_min', '/api/metrics?metrics=steps&metrics=sleep_min', '/api/v1/readings?metrics=sleep_min&metrics=steps']) {
      assert.equal((await get(path)).status, 403, path);
    }
    assert.match((await get('/api/metrics')).json.error, /Name the kinds to read with \?metrics=/);
    // The link: no briefing, so the text is refused; MCP shows its tools.
    assert.equal((await s.call(`/mcp/${made.token}`)).status, 403);
    assert.deepEqual(names(await s.mcp(made.token, LIST, `/mcp/${made.token}`)), ['list_metrics', 'get_metrics', 'get_workouts']);
    assert.match(text(await s.mcp(made.token, callTool('get_metrics', { metrics: ['steps'], days: 2 }))), new RegExp(String(STEPS)));

    // Changed, from the next request on.
    const change = (body) => s.owner(`/api/tokens/${made.id}`, { method: 'PUT', body });
    assert.equal((await change({ areas: [] })).status, 400);
    assert.equal((await change({ limited_to: ['sleep'] })).status, 400);
    assert.equal((await s.owner('/api/tokens/999', { method: 'PUT', body: { areas: ['sleep'] } })).status, 404);
    assert.deepEqual((await change({ areas: ['briefing'] })).json.token.areas, ['briefing']);
    assert.equal((await s.call(`/mcp/${made.token}`)).status, 200);
    assert.equal((await get('/api/workouts')).status, 403);
    assert.equal((await change({ areas: 'all' })).json.token.areas, undefined);
    assert.equal((await get('/api/events')).status, 200);
    // A key cannot change itself.
    assert.equal((await s.call(`/api/tokens/${made.id}`, { method: 'PUT', body: { areas: 'all' }, headers: bearer(made.token) })).status, 403);

    // What cannot be made.
    for (const body of [{ scope: 'write', name: 'x', areas: ['sleep'] }, { scope: 'read', name: 'x', areas: [] }, { scope: 'read', name: 'x', areas: ['diary'] }, { scope: 'read', name: 'x', areas: ['sleep'], limited_to: ['sleep'] }]) {
      assert.equal((await s.owner('/api/tokens', { method: 'POST', body })).status, 400, JSON.stringify(body));
    }
    // A send key cannot be given areas.
    const send = (await s.owner('/api/tokens', { method: 'POST', body: { scope: 'write', name: 'phone' } })).json;
    assert.equal((await s.owner(`/api/tokens/${send.id}`, { method: 'PUT', body: { areas: ['sleep'] } })).status, 404);
  } finally {
    await s.close();
  }
});

test('the profile area holds get_profile and the profile address', async () => {
  const s = await boot();
  try {
    const mine = await s.key('Profile only', { areas: ['profile'] });
    const other = await s.key('Sleep only', { areas: ['sleep'] });
    assert.deepEqual(names(await s.mcp(mine.token)), ['get_profile', 'recall', 'get_setup_guide']);
    assert.equal((await s.mcp(mine.token, callTool('get_profile'))).json.result.isError, false);
    assert.ok(!names(await s.mcp(other.token)).includes('get_profile'));
    const refused = (await s.mcp(other.token, callTool('get_profile'))).json.result;
    assert.equal(refused.isError, true);
    assert.match(refused.content[0].text, /not let this agent read your profile|not let this agent read .*profile/i);
    assert.equal((await s.call('/api/profile', { headers: bearer(mine.token) })).status, 200);
    assert.equal((await s.call('/api/v1/profile', { headers: bearer(other.token) })).status, 403);
    // Changing the profile stays the person's own.
    assert.notEqual((await s.call('/api/profile', { method: 'PUT', body: { birth_year: 1980 }, headers: bearer(mine.token) })).status, 200);
  } finally {
    await s.close();
  }
});

test('a key for a website keeps its rules, and its list can be changed', async () => {
  const s = await boot();
  try {
    const site = await s.key('Website', { limited_to: ['sleep', 'hrv'] });
    const get = (path) => s.call(path, { headers: bearer(site.token) });
    assert.equal((await get('/api/metrics?metrics=hrv,sleep_min')).status, 200);
    for (const path of ['/api/briefing', '/api/readings?metrics=hrv', '/api/metric-types', '/api/workouts', '/api/events', `/mcp/${site.token}`]) assert.equal((await get(path)).status, 403, path);
    assert.equal((await s.mcp(site.token)).status, 403);
    // Its list is changed with limited_to, not with areas.
    assert.equal((await s.owner(`/api/tokens/${site.id}`, { method: 'PUT', body: { areas: ['sleep'] } })).status, 400);
    const changed = await s.owner(`/api/tokens/${site.id}`, { method: 'PUT', body: { limited_to: ['workouts', 'steps'] } });
    assert.deepEqual(changed.json.token.limited_to, ['workouts', 'steps']);
    assert.equal((await get('/api/metrics?metrics=hrv')).status, 403);
    assert.equal((await get('/api/workouts')).status, 200);
    assert.equal((await get('/api/metrics?metrics=steps')).status, 200);
    // Its reads are written down like any other key's.
    assert.ok((await activity(s, String(site.id))).some((e) => e.what === '/api/workouts' && e.outcome === 'ok'));
  } finally {
    await s.close();
  }
});

// --- the activity log --------------------------------------------------------------------------

test('what agents and keys read is written down: what was asked, never what came back', async () => {
  const s = await boot();
  try {
    const id = await s.register('Coach');
    const got = await s.connect(s.owner, id, { areas: ['sleep', 'readings'] });
    const key = await s.key('Script', { areas: ['briefing'] });
    await s.mcp(got.access_token, callTool('get_metrics', { metrics: ['steps'], from: '2026-11-01', to: '2026-11-30' }));
    await s.mcp(got.access_token, callTool('get_events', { category: 'menstrual_cycle', days: 30 }));
    await s.mcp(got.access_token, callTool('get_sleep', { days: 'many' }));
    await s.mcp(got.access_token, LIST);
    await s.call(`/mcp/${key.token}?date=2026-12-01`);
    await s.call('/api/events?category=meal', { headers: bearer(key.token) });
    await s.call('/api/briefing', { headers: bearer(key.token) });

    const rows = await activity(s);
    const agentId = `a${(await s.owner('/api/status')).json.agents[0].id}`;
    const pick = (what) => rows.find((r) => r.what === what);
    assert.deepEqual(rows.map((r) => [r.who.id, r.how, r.what, r.outcome]), [
      [String(key.id), 'rest', '/api/briefing', 'ok'],
      [String(key.id), 'rest', '/api/events', 'refused'],
      [String(key.id), 'link', '/mcp', 'ok'],
      [agentId, 'mcp', 'get_sleep', 'error'],
      [agentId, 'mcp', 'get_events', 'refused'],
      [agentId, 'mcp', 'get_metrics', 'ok'],
    ]);
    assert.deepEqual(pick('get_metrics').who, { kind: 'agent', id: agentId, name: 'Coach' });
    assert.equal(pick('get_metrics').summary, '2026-11-01 to 2026-11-30, metrics steps');
    assert.equal(pick('get_metrics').area, 'readings');
    assert.equal(pick('get_events').summary, '30 days, category menstrual_cycle');
    assert.equal(pick('get_events').area, 'events');
    assert.equal(pick('get_sleep').summary, '? days');
    assert.equal(pick('/mcp').summary, 'day 2026-12-01');
    assert.equal(pick('/mcp').area, 'briefing');
    assert.equal(pick('/api/events').summary, 'category meal');
    assert.ok(pick('/api/briefing').bytes > 100);
    assert.equal(pick('get_events').bytes > 0, true);
    // Nothing of an answer: no value, no detail of a meal or a test.
    const all = JSON.stringify(s.db.all('SELECT * FROM access_log'));
    for (const secret of [String(STEPS), String(PROTEIN), 'positive', 'Longevity briefing', key.token, got.access_token]) assert.ok(!all.includes(secret), secret);

    // One agent or one key, and the next page.
    assert.equal((await activity(s, agentId)).length, 3);
    assert.equal((await activity(s, String(key.id))).length, 3);
    const page = (await s.owner(`/api/activity?limit=2&before=${rows[1].id}`)).json.entries;
    assert.deepEqual(page.map((r) => r.id), [rows[2].id, rows[3].id]);
    assert.equal((await s.owner('/api/activity?who=nobody')).status, 400);

    // Revoked, the record stays, with the name it had.
    await s.owner(`/api/tokens/${key.id}`, { method: 'DELETE' });
    await s.owner(`/api/oauth/grants/${agentId.slice(1)}`, { method: 'DELETE' });
    assert.equal((await activity(s, agentId)).length, 3);
    assert.equal((await activity(s)).filter((r) => r.who.name === 'Script').length, 3);
    // A new key with the same number does not take over the old one's record.
    s.db.run('UPDATE access_log SET at = at - 100');
    const reused = await s.key('New script');
    assert.equal(reused.id, key.id);
    assert.equal((await activity(s, String(reused.id))).length, 0);

    // The export takes the record along.
    const exported = gunzipSync(Buffer.from(await (await fetch(`${s.base}/api/export`, { headers: { cookie: (await s.call('/api/login', { method: 'POST', body: { key: OWNER_KEY } })).headers.get('set-cookie').split(';')[0] } })).arrayBuffer())).toString('utf8');
    assert.ok(exported.includes('"table":"access_log"'));
  } finally {
    await s.close();
  }
});

test('an agent gets its answer while a send is being stored, and the line is written after it', async () => {
  const s = await boot();
  try {
    const key = await s.key('Script');
    const done = await takeTurn(s.db);
    const before = Math.floor(Date.now() / 1000);
    assert.equal((await s.call('/api/briefing', { headers: bearer(key.token) })).status, 200);
    assert.equal((await s.mcp(key.token, callTool('get_sleep'))).status, 200);
    assert.deepEqual(listActivity(s.db), [], 'nothing is written while someone else writes');
    done();
    await new Promise((r) => setImmediate(r));
    const rows = listActivity(s.db);
    assert.deepEqual(rows.map((r) => r.what), ['get_sleep', '/api/briefing']);
    assert.ok(rows.every((r) => r.at >= before && r.bytes > 0));
  } finally {
    await s.close();
  }
});

test('the record is pruned after 400 days and kept short', () => {
  const db = openDb(':memory:');
  const reader = { kind: 'key', ref: 1, name: 'k' };
  const now = Date.now();
  record(db, reader, { how: 'rest', what: '/api/sleep', area: 'sleep', summary: '', outcome: 'ok', bytes: 1 }, now - (KEEP_DAYS + 1) * 86400_000);
  record(db, reader, { how: 'rest', what: '/api/sleep', area: 'sleep', summary: '', outcome: 'ok', bytes: 1 }, now - (KEEP_DAYS - 1) * 86400_000);
  assert.equal(pruneActivity(db, now), 1);
  assert.equal(listActivity(db).length, 1);
  // The daily housekeeping does it.
  record(db, reader, { how: 'rest', what: '/api/sleep', area: 'sleep', summary: '', outcome: 'ok', bytes: 1 }, now - (KEEP_DAYS + 5) * 86400_000);
  upkeep(db, () => ({ finished: Promise.resolve() }), now);
  assert.equal(db.get('SELECT COUNT(*) AS n FROM access_log').n, 1);
  // At most MAX_ROWS, the newest.
  const insert = db.raw.prepare("INSERT INTO access_log (at, kind, ref, name, how, what, outcome) VALUES (?, 'key', 1, 'k', 'rest', '/api/sleep', 'ok')");
  db.tx(() => {
    for (let i = 0; i < MAX_ROWS + 10; i++) insert.run(Math.floor(now / 1000));
  });
  pruneActivity(db, now);
  assert.equal(db.get('SELECT COUNT(*) AS n FROM access_log').n, MAX_ROWS);
  // A summary is made of what has the shape of a date, a number or a code; anything else is "?".
  assert.equal(summarize({ from: 'my diary', metrics: ['steps', 'a b'], category: 'x'.repeat(80), details: true }), '? to today, metrics steps, ?, category ?, with details');
  assert.equal(summarize({ metrics: 'steps,hrv', days: '7', end: '2026-12-01', bucket: 'week' }), '7 days to 2026-12-01, metrics steps, hrv, by week');
  db.close();
});

test('several people: each record is in its own file, seen by that person only', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'hale-activity-'));
  const accounts = openAccounts({ dataDir, ownerKey: OWNER_KEY });
  const server = createServer(createApp({ accounts, dataDir }));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const c = client(`http://127.0.0.1:${server.address().port}`);
  try {
    const admin = await c.signIn(OWNER_KEY);
    await admin('/api/consent', { method: 'POST', body: { consent: true } });
    const invitation = (await admin('/api/admin/invitations', { method: 'POST', body: {} })).json;
    const joined = (await c.call('/api/join', { method: 'POST', body: { code: invitation.code, name: 'Anna', consent: true } })).json;
    const anna = await c.signIn(joined.key);
    const annaKey = (await anna('/api/tokens', { method: 'POST', body: { scope: 'read', name: 'Anna bot', areas: ['sleep'] } })).json.token;
    const adminKey = (await admin('/api/tokens', { method: 'POST', body: { scope: 'read', name: 'Admin bot' } })).json.token;
    await c.call('/api/sleep', { headers: bearer(annaKey) });
    await c.call('/api/events', { headers: bearer(annaKey) });
    await c.mcp(adminKey, callTool('get_sources'));
    const own = async (as) => (await as('/api/activity')).json.entries.map((e) => [e.who.name, e.what, e.outcome]);
    assert.deepEqual(await own(anna), [['Anna bot', '/api/events', 'refused'], ['Anna bot', '/api/sleep', 'ok']]);
    assert.deepEqual(await own(admin), [['Admin bot', 'get_sources', 'ok']]);
    // A key reaches no record, its own person's or anyone's.
    assert.equal((await c.call('/api/activity', { headers: bearer(annaKey) })).status, 403);
    // Anna's agent cannot be changed by the admin: the number is looked up in the admin's own file.
    const annaId = (await anna('/api/status')).json.tokens.find((t) => t.name === 'Anna bot').id;
    const adminChange = await admin(`/api/tokens/${annaId}`, { method: 'PUT', body: { areas: ['sources'] } });
    assert.deepEqual((await anna('/api/status')).json.tokens.find((t) => t.name === 'Anna bot').areas, ['sleep']);
    assert.ok(adminChange.status === 404 || adminChange.json.token.name === 'Admin bot');
    assert.equal((await c.call('/api/sleep', { headers: bearer(annaKey) })).status, 200);
    // Removing Anna removes her file, and her record with it.
    const id = (await admin('/api/admin/users')).json.users.find((u) => u.name === 'Anna').id;
    assert.equal((await admin('/api/admin/users', { method: 'DELETE', body: { id } })).status, 200);
    assert.equal(readdirSync(join(dataDir, 'users')).length, 0);
  } finally {
    await new Promise((r) => server.close(r));
    accounts.close();
    rmSync(dataDir, { recursive: true, force: true });
  }
});

// --- MCP without the server -----------------------------------------------------------------

test('the instructions and the list of tools follow what the caller may read', () => {
  const db = openDb(':memory:');
  const perm = (areas) => permissionsOf({ token: { scope: 'read', id: 1, areas } });
  const list = (p) => answerMcp(db, LIST, {}, { perm: p }).body.result.tools.map((t) => t.name);
  // complete_setup is for an agent that signed in: it says something about that agent.
  assert.deepEqual(list(permissionsOf(null)), TOOLS.map((t) => t.name).filter((n) => n !== 'complete_setup'));
  assert.ok(list({ ...permissionsOf(null), agent: 3 }).includes('complete_setup'));
  assert.deepEqual(list(perm(['events'])), ['get_events']);
  assert.deepEqual(list(perm(['profile'])), ['get_profile', 'recall', 'get_setup_guide']);
  // The person may also write; an agent that reads everything only reads.
  assert.ok(instructionsFor(permissionsOf(null)).startsWith("Access to the user's own health data. Start with get_longevity_briefing"));
  assert.ok(instructionsFor(perm(null)).startsWith("Read-only access to the user's own health data. Start with get_longevity_briefing"));
  assert.doesNotMatch(instructionsFor(perm(null)), /\bremember\b|update_profile/);
  for (const areas of [['events'], ['sleep'], ['readings', 'sources'], ['briefing', 'workouts']]) {
    const said = instructionsFor(perm(areas));
    for (const tool of TOOLS) if (!list(perm(areas)).includes(tool.name)) assert.doesNotMatch(said, new RegExp(`\\b${tool.name}\\b`), `${areas}: ${tool.name}`);
  }
  // With sleep only, get_metrics says which codes it reads.
  const sleepTools = answerMcp(db, LIST, {}, { perm: perm(['sleep']) }).body.result.tools;
  assert.match(sleepTools.find((t) => t.name === 'get_metrics').description, /sleep_min/);
  assert.doesNotMatch(sleepTools.find((t) => t.name === 'get_metrics').description, /list_metrics/);
  db.close();
});

// --- the terminal ------------------------------------------------------------------------------

test('from the terminal: a key with areas, what it may read changed, and what it read', async () => {
  const s = await boot();
  const hale = (args) =>
    new Promise((resolve) => {
      execFile(process.execPath, ['--disable-warning=ExperimentalWarning', CLI, ...args], { env: { PATH: process.env.PATH, HALE_URL: s.base, OWNER_KEY } }, (error, stdout, stderr) => resolve({ code: error ? error.code : 0, out: stdout, err: stderr }));
    });
  try {
    const made = JSON.parse((await hale(['agent', 'Sleep', 'bot', '--areas=sleep,workouts', '--json'])).out);
    assert.deepEqual([made.name, made.areas], ['Sleep bot', ['sleep', 'workouts']]);
    assert.match((await hale(['agent', 'Coach', '--areas=sleep'])).out, /^Agent link for Coach\. It can only read, and it is shown once\. It may read sleep only\./);
    assert.match((await hale(['links'])).out, /Sleep bot +not used yet, reads sleep and workouts/);
    assert.equal((await s.call('/api/events', { headers: bearer(made.token) })).status, 403);

    const id = await s.register('Signed in');
    await s.connect(s.owner, id);
    const grant = `a${(await s.owner('/api/status')).json.agents[0].id}`;
    assert.match((await hale(['links'])).out, new RegExp(`${grant} +agent +Signed in +signed in, not used yet, reads briefing, profile, sleep, workouts, readings and sources`));
    // A signed-in agent was ticked to remember by default; changing its reads leaves that alone.
    assert.match((await hale(['allow', grant, 'sleep,events'])).out, /^Signed in may now read sleep and events \(meals, cycle, pregnancy\)\. It may remember things for you\. It counts from its next request\./);
    assert.match((await hale(['allow', grant, '--write=none'])).out, /^Signed in may now read sleep and events \(meals, cycle, pregnancy\)\. It may not write anything\./);
    assert.match((await hale(['allow', String(made.id), '--write=memory'])).out, /^Sleep bot may now read sleep and workouts\. It may remember things for you\./);
    assert.match((await hale(['links'])).out, /Sleep bot +active just now, reads sleep and workouts, may remember/);
    assert.match((await hale(['allow', String(made.id), '--write=memory,settings'])).out, /^Sleep bot may now read sleep and workouts\. It may remember things for you and change your settings\./);
    assert.match((await hale(['links'])).out, /Sleep bot +active just now, reads sleep and workouts, may remember, may change settings/);
    assert.match((await hale(['allow', String(made.id), 'all'])).out, /^Sleep bot may now read everything\./);
    assert.equal((await s.call('/api/events', { headers: bearer(made.token) })).status, 200);
    const wrong = await hale(['allow', String(made.id), 'diary']);
    assert.equal(wrong.code, 1);
    assert.match(wrong.err, /"diary" is not an area/);
    assert.match((await hale(['allow', 'a999', 'sleep'])).err, /there is no a999/);
    assert.match((await hale(['allow'])).err, /^Usage: node hale allow <id> <areas>/);

    const empty = await hale(['activity', grant]);
    assert.match(empty.out, new RegExp(`^Nothing read by ${grant} yet\\.`));
    const site = await s.key('Website', { limited_to: ['hrv'] });
    assert.match((await hale(['allow', String(site.id), 'hrv,steps'])).out, /^Website may now read hrv, steps only\./);
    await s.call('/api/sleep?days=7', { headers: bearer(made.token) });
    await s.call('/api/sleep', { headers: bearer(site.token) });
    const printed = (await hale(['activity'])).out.split('\n').filter(Boolean);
    // The two reads of /api/events before, and these two, newest first.
    assert.equal(printed.length, 4);
    assert.match(printed[3], /\/api\/events +REFUSED$/);
    assert.match(printed[0], new RegExp(`^  \\d{4}-\\d\\d-\\d\\d \\d\\d:\\d\\d   ${site.id} Website +rest  /api/sleep +REFUSED$`));
    assert.match(printed[1], new RegExp(`${made.id} Sleep bot +rest  /api/sleep +7 days +\\d+ kB$`));
    const json = JSON.parse((await hale(['activity', String(made.id), '--json'])).out);
    assert.deepEqual(json.map((e) => [e.what, e.summary, e.outcome]), [['/api/sleep', '7 days', 'ok'], ['/api/events', '', 'ok'], ['/api/events', '', 'refused']]);
  } finally {
    await s.close();
  }
});

test('an agent that may read only a part hears the same rules for giving a number', () => {
  const perm = (areas) => permissionsOf({ token: { scope: 'agent', id: 1, areas } });
  const everything = instructionsFor(permissionsOf(null));
  for (const areas of [['briefing'], ['readings'], ['sleep'], ['workouts'], ['briefing', 'sleep']]) {
    const said = instructionsFor(perm(areas));
    for (const rule of ['give its headline number and say what it covers', 'Write sleep as 6h15']) {
      assert.ok(everything.includes(rule) && said.includes(rule), `${areas}: ${rule}`);
    }
    // Only who can see HRV is told how to read it.
    assert.equal(said.includes('There is no recovery score'), areas.includes('briefing') || areas.includes('readings'), `${areas} recovery`);
  }
});
