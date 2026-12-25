// Changing what a person wears and which agents they use, without setting everything up again:
// a second agent starts with what the first one may do, "always on" is one switch per agent,
// and a new device is one action.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import { createApp } from '../src/app.js';
import { createAuth } from '../src/auth.js';
import { buildBriefing } from '../src/briefing.js';
import { openDb } from '../src/db.js';
import { ingest } from '../src/ingest.js';
import { sameAsLast } from '../src/permissions.js';
import { cleanSwitches, prioritiesAfter, restartOf, setSwitches } from '../src/switches.js';
import { RESTARTS } from '../public/metrics.js';
import { DAY as DAY_MS, usual } from '../public/trend.js';
import { ALWAYS_ON, LINE, alwaysOnFor } from '../public/always-on.js';

const OWNER_KEY = 'test-owner-key-0123456789';
const REDIRECT = 'https://agent.example/callback';

async function boot() {
  const db = openDb(':memory:');
  const auth = createAuth(db, OWNER_KEY);
  const server = createServer(createApp({ db, auth }));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = async (path, { method = 'GET', body, form, headers = {} } = {}) => {
    const res = await fetch(base + path, {
      method,
      redirect: 'manual',
      headers: { ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...(form ? { 'Content-Type': 'application/x-www-form-urlencoded' } : {}), ...headers },
      body: form ? new URLSearchParams(form).toString() : body !== undefined ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    return { status: res.status, text, json: (res.headers.get('content-type') || '').startsWith('application/json') && text ? JSON.parse(text) : null };
  };
  const login = await fetch(`${base}/api/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ key: OWNER_KEY }) });
  const cookie = login.headers.get('set-cookie').split(';')[0];
  const owner = (path, opts = {}) => call(path, { ...opts, headers: { ...opts.headers, cookie } });
  // An agent asks, the person sees the screen and approves it as it stands, or with their own boxes.
  const connect = async (name, { areas, scope = 'read' } = {}) => {
    const client_id = (await call('/oauth/register', { method: 'POST', body: { client_name: name, redirect_uris: [REDIRECT], token_endpoint_auth_method: 'none', grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'] } })).json.client_id;
    const verifier = randomBytes(32).toString('base64url');
    const query = `?${new URLSearchParams({ response_type: 'code', client_id, redirect_uri: REDIRECT, state: 'st', code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256', resource: `${base}/mcp`, ...(scope ? { scope } : {}) })}`;
    const shown = await owner('/api/oauth/consent', { method: 'POST', body: { query } });
    assert.equal(shown.status, 200, shown.text);
    const decided = await owner('/api/oauth/decision', { method: 'POST', body: { query, ticket: shown.json.ticket, approve: true, ...(areas ? { areas } : {}) } });
    assert.equal(decided.status, 200, decided.text);
    const tokens = await call('/oauth/token', { method: 'POST', form: { grant_type: 'authorization_code', code: new URL(decided.json.redirect).searchParams.get('code'), code_verifier: verifier, client_id, redirect_uri: REDIRECT, resource: `${base}/mcp` } });
    assert.equal(tokens.status, 200, tokens.text);
    return { shown: shown.json, tokens: tokens.json };
  };
  const agents = async () => (await owner('/api/status')).json.agents;
  return { db, auth, base, call, owner, connect, agents, close: () => server.close() };
}

const ticked = (shown) => shown.areas.filter((a) => a.checked).map((a) => a.area);

test('a second agent starts with what the last one may do, and never with more than the screen ticks by itself', async (t) => {
  const app = await boot();
  t.after(app.close);

  // The first agent: nothing to be the same as.
  const first = await app.connect('First', { areas: ['briefing', 'profile', 'sleep', 'events', 'write:settings'] });
  assert.equal(first.shown.same_as, undefined);

  // The second: the boxes follow the first. Sources and remembering were left out there, so they
  // are here; meals and changing the settings were ticked there, and are not here.
  const second = await app.connect('Second');
  assert.equal(second.shown.same_as.name, 'First');
  assert.deepEqual(ticked(second.shown), ['briefing', 'profile', 'sleep']);
  assert.equal(second.shown.same_as.more.length, 2, 'the two sensitive things the first one has are named, not ticked');
  const held = (await app.agents()).find((a) => a.name === 'Second');
  assert.deepEqual(held.areas, ['briefing', 'profile', 'sleep']);
  assert.deepEqual(held.writes ?? [], []);

  // Asking again as the same agent is not "the same as" itself, but as the other one.
  const third = await app.connect('Third', { areas: ['briefing'] });
  assert.equal(third.shown.same_as.name, 'Second');
  assert.equal((await app.connect('Fourth')).shown.same_as.name, 'Third');
});

test('the same as the last one: only another agent counts, and what the new one did not ask for is not given', () => {
  const grants = [
    { client_id: 'a', name: 'A', areas: null, writes: ['memory', 'settings'] },
    { client_id: 'b', name: 'B', areas: ['sleep'], writes: [] },
  ];
  assert.equal(sameAsLast([], 'x'), null);
  assert.equal(sameAsLast([grants[1]], 'b'), null, 'its own earlier approval is not another agent');
  assert.deepEqual(sameAsLast(grants, 'x'), { name: 'B', areas: ['sleep'], writes: [], more: [] });
  const asA = sameAsLast(grants, 'b');
  assert.equal(asA.name, 'A');
  assert.ok(!asA.areas.includes('events') && asA.areas.includes('sources'));
  assert.deepEqual(asA.writes, ['memory']);
  assert.equal(asA.more.length, 2);
  // An agent that asks for workouts only gets no sleep because another one has it.
  assert.equal(sameAsLast(grants, 'x', { requested: ['workouts'] }), null);
  assert.deepEqual(sameAsLast(grants, 'b', { requested: ['workouts'], requestedWrites: [] }).areas, ['workouts']);
});

test('always on for one agent: a switch for a chat app, a key of its own for an app with a hook', async (t) => {
  const app = await boot();
  t.after(app.close);
  await app.connect('ChatGPT');
  await app.connect('Claude Code', { areas: ['briefing', 'profile', 'sleep'] });
  const [chat, code] = await app.agents();
  assert.deepEqual([chat.always_on, code.always_on], [null, null]);
  const set = (id, body) => app.owner(`/api/oauth/grants/${id}/always-on`, { method: 'PUT', body });

  // The chat app: Olna remembers that the person pasted the line.
  assert.deepEqual((await set(chat.id, { on: true, how: 'line' })).json, { ok: true, always_on: 'line' });
  assert.equal((await app.agents())[0].always_on, 'line');
  assert.equal((await set(chat.id, { on: false })).json.always_on, null);

  // The app with a hook: a key that reads the context and nothing else.
  const made = (await set(code.id, { on: true, how: 'key' })).json;
  assert.equal(made.always_on, 'key');
  const withKey = (path, key = made.key) => app.call(path, { headers: { authorization: `Bearer ${key}` } });
  assert.equal((await withKey('/api/context')).status, 200);
  assert.equal((await withKey('/api/sleep')).status, 403);
  assert.equal((await app.agents())[1].always_on, 'key');
  // Status never repeats the key.
  assert.ok(!(await app.owner('/api/status')).text.includes(made.key));

  // A new key replaces the old one.
  const again = (await set(code.id, { on: true, how: 'key' })).json;
  assert.notEqual(again.key, made.key);
  assert.equal((await withKey('/api/context')).status, 401);
  assert.equal((await withKey('/api/context', again.key)).status, 200);
  assert.equal(app.auth.listTokens().filter((k) => / · always on$/.test(k.name)).length, 1);

  // What the person takes away from the agent is gone for its key too, and comes back with it.
  const limit = (areas) => app.owner(`/api/oauth/grants/${code.id}`, { method: 'PUT', body: { areas } });
  const context = async () => (await withKey('/api/context', again.key)).status;
  const mayRead = () => app.auth.listTokens().find((k) => / · always on$/.test(k.name))?.areas;
  await limit(['briefing', 'sleep']);
  assert.deepEqual(mayRead(), ['briefing']);
  await limit(['briefing', 'profile', 'sleep']);
  assert.deepEqual(mayRead(), ['briefing', 'profile']);
  assert.equal(await context(), 200);
  await limit(['sleep']);
  assert.equal(await context(), 401);
  assert.equal((await app.agents())[1].always_on, null);
  await limit(['briefing', 'profile', 'sleep']);
  again.key = (await set(code.id, { on: true, how: 'key' })).json.key;
  assert.equal(await context(), 200);

  // Revoking the agent ends its key too.
  assert.equal((await app.owner(`/api/oauth/grants/${code.id}`, { method: 'DELETE' })).status, 200);
  assert.equal((await withKey('/api/context', again.key)).status, 401);

  // What is refused: an unknown way, an unknown agent, and anyone but the person.
  assert.equal((await set(chat.id, { on: true, how: 'magic' })).status, 400);
  assert.equal((await set(99999, { on: true, how: 'line' })).status, 404);
  assert.equal((await app.call(`/api/oauth/grants/${chat.id}/always-on`, { method: 'PUT', body: { on: true, how: 'line' } })).status, 401);
});

test('always on: an agent that may read neither the briefing nor the profile gets no key', async (t) => {
  const app = await boot();
  t.after(app.close);
  await app.connect('Cursor', { areas: ['sleep'] });
  const [agent] = await app.agents();
  const res = await app.owner(`/api/oauth/grants/${agent.id}/always-on`, { method: 'PUT', body: { on: true, how: 'key' } });
  assert.equal(res.status, 400);
  assert.match(res.json.error, /Allow one of them under What it can read first/);
  assert.equal(app.auth.listTokens().length, 0);
});

test('always on: every app has its one step, and an unknown app is a chat app', () => {
  assert.equal(alwaysOnFor('ChatGPT').kind, 'line');
  assert.equal(alwaysOnFor('Claude').kind, 'line');
  assert.equal(alwaysOnFor('Claude Code').kind, 'key');
  assert.equal(alwaysOnFor('Something Nobody Heard Of').kind, 'line');
  for (const app of Object.values(ALWAYS_ON)) assert.ok(app.kind === 'key' || app.where, `${app.name} says where the line goes`);
  assert.match(LINE, /get_longevity_briefing and get_profile/);
});

test('the usual range starts again at a switch, and only there', () => {
  const t0 = Date.UTC(2026, 10, 1);
  const points = Array.from({ length: 40 }, (_, i) => ({ t: t0 + i * DAY_MS, v: i < 20 ? 40 + (i % 2) : 60 + (i % 2) }));
  const at = t0 + 20 * DAY_MS;
  const plain = usual(points);
  const cut = usual(points, { restarts: [at] });
  assert.deepEqual(cut[19], plain[19], 'the days before the switch keep their range');
  assert.ok(plain[25].lo != null && plain[25].lo < 45, 'without a switch the old device sets the range');
  assert.equal(cut[25].lo, null, 'five nights with the new device are too few');
  assert.ok(cut[39].lo > 55, 'after that only the new device counts');
});

test('a switch: the new device first, choices for the same sort of device gone, a scale left alone', () => {
  const before = [
    { metric: '*', provider: 'fitbit', device_type: 'band', rank: 1 },
    { metric: 'steps', provider: 'iPhone', device_type: 'phone', rank: 1 },
    { metric: '*', provider: 'withings', device_type: 'scale', rank: 2 },
  ];
  assert.deepEqual(prioritiesAfter(before, { provider: 'iPhone', device_type: 'watch' }), [
    { metric: '*', provider: 'iPhone', device_type: 'watch', rank: 1 },
    { metric: '*', provider: 'withings', device_type: 'scale', rank: 2 },
  ]);
  // Another scale does not touch what counts for the watch.
  assert.deepEqual(prioritiesAfter(before, { provider: 'garmin', device_type: 'scale' }).map((r) => `${r.provider}/${r.device_type}`), ['garmin/scale', 'fitbit/band']);

  const clean = cleanSwitches([{ day: '2026-12-12', provider: 'iPhone', device_type: 'watch', name: ' Apple\nWatch ' }, { day: '2026-12-01', provider: 'withings', device_type: 'scale' }], { today: '2026-12-24' });
  assert.deepEqual(clean.map((s) => [s.day, s.name, s.restarts]), [['2026-12-01', 'withings', false], ['2026-12-12', 'Apple Watch', true]]);
  assert.throws(() => cleanSwitches([{ day: '2026-12-25', provider: 'x' }], { today: '2026-12-24' }), /future/);
  assert.throws(() => cleanSwitches([{ day: 'yesterday', provider: 'x' }]), RangeError);
  assert.throws(() => cleanSwitches([{ day: '2026-12-01' }]), RangeError);

  const db = openDb(':memory:');
  setSwitches(db, clean);
  assert.equal(restartOf(db, 'hrv', '2026-12-20').day, '2026-12-12');
  assert.equal(restartOf(db, 'hrv', '2026-12-05'), null, 'a scale restarts nothing, and the watch came later');
  assert.equal(restartOf(db, 'steps', '2026-12-20'), null, 'steps are steps on every device');
  assert.ok(RESTARTS.includes('resting_hr') && !RESTARTS.includes('weight'));
});

test('switching device is one request: it counts first, the briefing says why a range is missing, and it can be taken back', async (t) => {
  const app = await boot();
  t.after(app.close);
  const now = Math.floor(Date.now() / 1000);
  const DAY = 86400;
  const midnight = Math.floor(now / DAY) * DAY;
  const iso = (s) => new Date(s * 1000).toISOString().slice(0, 19) + '+00:00';
  const dayOf = (d) => new Date((midnight - d * DAY) * 1000).toISOString().slice(0, 10);
  const night = (d, source, type, hrv) => [
    { metric: 'sleep', start: iso(midnight - d * DAY - 3600), end: iso(midnight - d * DAY + 6 * 3600), value: 'core', source, device: { type }, id: `s-${source}-${d}` },
    { metric: 'hrv', start: iso(midnight - d * DAY + 3 * 3600), end: iso(midnight - d * DAY + 3 * 3600), value: hrv + (d % 2 ? 2 : -2), source, device: { type }, id: `h-${source}-${d}` },
  ];
  // A band for forty nights, and a watch next to it for the last five, which reads HRV higher.
  ingest(app.db, { samples: Array.from({ length: 40 }, (_, d) => night(d + 1, 'Charge', 'band', 40)).flat() }, { now, provider: 'fitbit' });
  ingest(app.db, { samples: Array.from({ length: 5 }, (_, d) => night(d + 1, 'Watch', 'watch', 70)).flat() }, { now, provider: 'iPhone' });
  const hrvOf = (d) => app.db.get("SELECT value FROM daily WHERE metric = 'hrv' AND day = ?", dayOf(d))?.value;
  const summary = () => buildBriefing(app.db, { now }).pillars.find((p) => p.id === 'recovery').summary;

  const res = await app.owner('/api/switches', { method: 'POST', body: { provider: 'iPhone', device_type: 'watch', name: 'Apple Watch', day: dayOf(5) } });
  assert.equal(res.status, 200, res.text);
  assert.deepEqual(res.json.switched, { day: dayOf(5), provider: 'iPhone', device_type: 'watch', name: 'Apple Watch', restarts: true });
  assert.deepEqual(res.json.priorities.map((r) => [r.metric, r.provider, r.device_type, r.rank]), [['*', 'iPhone', 'watch', 1]]);
  assert.deepEqual(res.json.before, { switches: [], priorities: [] });
  assert.ok(hrvOf(1) > 60, 'the watch is what counts for last night');
  assert.ok(hrvOf(10) < 45, 'the nights before the switch stay as the band measured them');
  assert.match(summary(), /no usual range yet \(4 of 14 nights\)/);
  assert.match(summary(), new RegExp(`the usual ranges start again from the switch to Apple Watch on ${dayOf(5)}, because two devices measure these differently`));
  assert.doesNotMatch(summary(), /baseline needs 14\+ nights/);
  assert.deepEqual((await app.owner('/api/status')).json.switches, res.json.switches);
  assert.deepEqual((await app.owner('/api/switches')).json.switches, res.json.switches);

  // Removing the switch: the range looks back past that day again.
  assert.equal((await app.owner('/api/switches', { method: 'PUT', body: { switches: [] } })).status, 200);
  assert.doesNotMatch(summary(), /switch to Apple Watch/);

  // What is refused: a device that never sent anything, a day that is still to come, and anyone but the person.
  const post = (body) => app.owner('/api/switches', { method: 'POST', body });
  assert.equal((await post({ provider: 'nobody', device_type: 'watch', day: dayOf(1) })).status, 400);
  assert.equal((await post({ provider: 'iPhone', device_type: 'watch', day: dayOf(-2) })).status, 400);
  assert.equal((await post({ provider: 'iPhone', device_type: 'watch' })).status, 400);
  assert.equal((await app.call('/api/switches')).status, 401);
  assert.deepEqual((await app.owner('/api/switches')).json.switches, []);
});
