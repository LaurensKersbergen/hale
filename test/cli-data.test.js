import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';
import { openDb } from '../src/db.js';
import { createAuth } from '../src/auth.js';
import { createApp } from '../src/app.js';

const OWNER_KEY = 'test-owner-key-0123456789';
const CLI = fileURLToPath(new URL('../hale.js', import.meta.url));

async function boot() {
  const db = openDb(':memory:');
  const server = createServer(createApp({ db, auth: createAuth(db, OWNER_KEY) }));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const hale = (args) =>
    new Promise((resolve) => {
      execFile(process.execPath, ['--disable-warning=ExperimentalWarning', CLI, ...args], { env: { PATH: process.env.PATH, HALE_URL: base, OWNER_KEY } }, (error, stdout, stderr) =>
        resolve({ code: error ? error.code : 0, out: stdout, err: stderr }),
      );
    });
  const json = async (args) => JSON.parse((await hale([...args, '--json'])).out);
  const post = (path, body, token) =>
    fetch(base + path, { method: 'POST', headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify(body) });
  const get = async (path, token) => {
    const res = await fetch(base + path, { headers: { authorization: `Bearer ${token}` } });
    return { status: res.status, json: await res.json() };
  };
  // What an agent is told by a tool, over MCP.
  const { token: agent } = await json(['agent', 'Claude']);
  const tool = async (name, args = {}) =>
    (await (await post('/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }, agent)).json()).result.content[0].text;
  return { base, hale, json, post, get, tool, agent, close: () => server.close() };
}

// Everything is sent with fixed days, and asked for with from and to.
const DAY = '2026-03-10';
const at = (time, day = DAY) => `${day}T${time}:00+00:00`;
const PERIOD = ['from=2026-03-01', 'to=2026-03-12'];
const RANGE = { from: '2026-03-01', to: '2026-03-12' };

async function fill(s) {
  const { token } = await s.json(['source', 'Watch']);
  const sent = await s.post('/ingest', {
    samples: [
      { metric: 'steps', start: at('08:00', '2026-03-09'), end: at('09:00', '2026-03-09'), value: 1111, source: 'Watch' },
      { metric: 'steps', start: at('08:00'), end: at('09:00'), value: 4321, source: 'Watch' },
      { metric: 'hrv', start: at('06:30'), value: 58, source: 'Watch' },
      { metric: 'blood_glucose', start: at('12:00'), value: 5.4, source: 'Watch' },
      { metric: 'sleep', start: at('23:00', '2026-03-09'), end: at('23:59', '2026-03-09'), value: 'core', source: 'Watch' },
      { metric: 'sleep', start: at('00:00'), end: at('06:00'), value: 'deep', source: 'Watch' },
    ],
    workouts: [
      { type: 'Running', start: at('17:00'), end: at('17:30'), source: 'Watch', distance_m: 5000, avg_hr: 151 },
      { type: 'Traditional Strength Training', start: at('17:00', '2026-03-09'), end: at('17:40', '2026-03-09'), source: 'Watch' },
    ],
    events: [
      { category: 'meal', type: 'lunch', start: at('12:00'), id: 'meal-1', details: { dietary_protein_g: 30 } },
      { category: 'menstrual_cycle', type: 'menstrual_flow', start: at('09:00'), id: 'flow-1' },
    ],
  }, token);
  assert.equal(sent.status, 200);
}

test('nights, workouts, readings and events are read from the terminal as an agent reads them', async () => {
  const s = await boot();
  try {
    await fill(s);
    // Runs a command, checks it says what the tool says, and hands back the text.
    const same = async (args, name, toolArgs) => {
      const got = await s.hale(args);
      assert.equal(got.code, 0, got.err);
      assert.equal(got.out, `${await s.tool(name, toolArgs)}\n`);
      return got.out;
    };

    assert.match(await same(['sleep', ...PERIOD], 'get_sleep', RANGE), /\n2026-03-10,419,419,360,/);
    const nights = await s.json(['sleep', ...PERIOD]);
    assert.deepEqual([nights.from, nights.to], ['2026-03-01', '2026-03-12']);
    assert.equal(nights.nights[0].deep_min, 360);

    const plain = await same(['workouts', ...PERIOD], 'get_workouts', RANGE);
    assert.match(plain, /\n2026-03-10,17:00,Running,30,no\n/);
    assert.match(await same(['workouts', '--details', ...PERIOD], 'get_workouts', { ...RANGE, details: true }), /Running,30,no,.*,5000,151,/);
    const listed = await s.json(['workouts', ...PERIOD]);
    assert.equal(listed.workouts.length, 2);
    assert.equal(listed.workouts[0].details, undefined);
    assert.equal((await s.json(['workouts', '--details', ...PERIOD])).workouts[1].details.distance_m, 5000);

    assert.match(await same(['workouts', 'stats', ...PERIOD], 'get_workouts', { ...RANGE, summary: true }), /\nall,,2,70,5000,/);
    assert.equal((await s.json(['workouts', 'stats', ...PERIOD])).total.sessions, 2);

    assert.match(await same(['metrics', 'steps', 'hrv', ...PERIOD], 'get_metrics', { ...RANGE, metrics: ['steps', 'hrv'] }), /\nday,steps,hrv\n2026-03-09,1111,\n2026-03-10,4321,58\n/);
    assert.match(await same(['metrics', 'steps', 'bucket=week', ...PERIOD], 'get_metrics', { ...RANGE, metrics: ['steps'], bucket: 'week' }), /\n2026-03-09,5432\n/);
    assert.match(await same(['metrics', 'blood_glucose', 'source=all', ...PERIOD], 'get_metrics', { ...RANGE, metrics: ['blood_glucose'], source: 'all' }), /blood_glucose@/);
    const table = await s.json(['metrics', 'steps,hrv', ...PERIOD]);
    assert.deepEqual(table.columns, ['day', 'steps', 'hrv']);
    assert.equal(table.rows[1].steps, 4321);

    assert.match(await same(['events', ...PERIOD], 'get_events', RANGE), /menstrual_flow/);
    const meals = await same(['events', 'meal', ...PERIOD], 'get_events', { ...RANGE, category: 'meal' });
    assert.match(meals, /dietary_protein_g/);
    assert.doesNotMatch(meals, /menstrual_flow/);
    assert.equal((await s.json(['events', 'meal', ...PERIOD])).events.length, 1);

    // Without a code the kinds are listed, as before.
    assert.match((await s.hale(['metrics'])).out, /^ {2}code +unit +agg +first +last +readings +from\n/);
    assert.ok((await s.json(['metrics'])).some((m) => m.code === 'blood_glucose'));

    // A number of days counted back from a last day covers the same days in both forms.
    assert.match(await same(['sleep', 'days=3', 'to=2026-03-12'], 'get_sleep', { days: 3, to: '2026-03-12' }), /^Nights from 2026-03-10 to 2026-03-12/);
    assert.equal((await s.json(['sleep', 'days=3', 'to=2026-03-12'])).from, '2026-03-10');
  } finally {
    s.close();
  }
});

test('an archive with nothing in it says so', async () => {
  const s = await boot();
  try {
    for (const [args, says, list] of [
      [['sleep'], /^No sleep between /, 'nights'],
      [['workouts'], /^No workouts between /, 'workouts'],
      [['workouts', 'stats'], /^No workouts between /, 'types'],
      [['metrics', 'steps'], /^No data between .*steps \(never received\)/, 'rows'],
      [['events'], /^No events between /, 'events'],
    ]) {
      const got = await s.hale(args);
      assert.equal(got.code, 0, got.err);
      assert.match(got.out, says);
      const answer = await s.json(args);
      assert.deepEqual(answer[list], []);
      // The text and the JSON are about the same days when none were given.
      assert.ok(got.out.includes(`between ${answer.from} and ${answer.to}`), args.join(' '));
    }
    assert.equal((await s.hale(['metrics'])).out, 'No readings yet.\n');
  } finally {
    s.close();
  }
});

test('a question that cannot be answered ends with the reason and status 1', async () => {
  const s = await boot();
  try {
    for (const [args, says] of [
      // Said by the server.
      [['sleep', 'from=yesterday'], /from must be a date as YYYY-MM-DD/],
      [['workouts', 'from=2026-02-31'], /from must be a date as YYYY-MM-DD/],
      [['workouts', 'stats', 'from=2026-03-02', 'to=2026-03-01'], /from must not be after to/],
      [['metrics', 'stepz'], /Unknown metric "stepz"/],
      [['metrics', 'steps', 'bucket=year'], /bucket must be one of raw/],
      [['events', 'Meal-Plan'], /category must be a name such as meal/],
      // Said by the command, for what the JSON routes would pass over.
      [['sleep', 'dayz=3'], /The names are: days, from, to\./],
      [['sleep', 'days=soon'], /days must be a whole number from 1 to 1100/],
      [['sleep', 'days=3', 'from=2026-03-01'], /both say where the period starts/],
      [['workouts', 'running'], /^Usage: node hale workouts/],
      [['metrics', 'days=30'], /Which kinds\?/],
    ]) {
      const got = await s.hale(args);
      assert.equal(got.code, 1, args.join(' '));
      assert.match(got.err, says);
      assert.equal(got.out, '');
      const scripted = await s.hale([...args, '--json']);
      assert.equal(scripted.code, 1, args.join(' '));
      const answer = JSON.parse(scripted.out);
      assert.equal(answer.ok, false);
      assert.match(answer.error, says);
    }
  } finally {
    s.close();
  }
});

test('a route that answers as text lets nobody in that its JSON answer keeps out', async () => {
  const s = await boot();
  try {
    await fill(s);
    const routes = ['/api/sleep', '/api/workouts', '/api/workouts/stats', '/api/readings', '/api/events'];
    const status = async (path, token) => (await s.get(`${path}?format=text`, token)).status;
    const key = async (list) => (await s.json(['read-key', 'Website', list])).token;
    const { token: sender } = await s.json(['source', 'Script']);
    const [sleep, workouts, hrv] = [await key('sleep'), await key('workouts'), await key('hrv')];
    for (const path of routes) {
      assert.equal(await status(path, 'nobody'), 401, path);
      assert.equal(await status(path, sender), 403, path);
      assert.equal(await status(path, hrv), 403, path);
      assert.equal(await status(path, sleep), path === '/api/sleep' ? 200 : 403, path);
      assert.equal(await status(path, workouts), path === '/api/workouts' ? 200 : 403, path);
      const open = await s.get(`${path}?format=text`, s.agent);
      assert.deepEqual([open.status, Object.keys(open.json)], [200, ['text']], path);
    }
  } finally {
    s.close();
  }
});
