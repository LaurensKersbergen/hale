// What an assistant gets when it calls a tool: the period it asked for or an error, never a
// confident answer to another question, in a size that fits in a conversation.
import test from 'node:test';
import assert from 'node:assert/strict';
import { metric as kind } from '../public/metrics.js';
import { createServer } from 'node:http';
import { createApp, VERSION } from '../src/app.js';
import { createAuth } from '../src/auth.js';
import { openDb } from '../src/db.js';
import { ingest } from '../src/ingest.js';
import { answerMcp, handleMcp, TOOLS } from '../src/mcp.js';
import { readings } from '../src/read.js';
import { addDays, localDay } from '../src/time.js';

const NOW = Math.floor(Date.now() / 1000);
const TODAY = localDay(NOW, 0);
const day = (n) => addDays(TODAY, -n);
const at = (n, time) => `${day(n)}T${time}:00+00:00`;
const send = (db, body, provider) => ingest(db, body, { now: NOW, provider });

const call = (db, name, args) => handleMcp(db, { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }).result;
const ok = (db, name, args) => {
  const r = call(db, name, args);
  assert.equal(r.isError, false, r.content[0].text);
  return r.content[0].text;
};
const refused = (db, name, args, message) => {
  const r = call(db, name, args);
  assert.equal(r.isError, true, `${name} ${JSON.stringify(args)} answered: ${r.content[0].text.slice(0, 200)}`);
  assert.match(r.content[0].text, message);
};

// A year with a workout, a meal, steps and a night on every tenth day.
function year() {
  const db = openDb(':memory:');
  const samples = [], workouts = [], events = [];
  for (let n = 0; n < 365; n += 10) {
    samples.push({ metric: 'steps', start: at(n, '00:10'), end: at(n, '00:20'), value: 1000 + n, source: 'Watch' });
    samples.push({ metric: 'sleep', start: at(n + 1, '22:00'), end: at(n, '00:01'), value: 'deep', source: 'Watch' });
    workouts.push({ type: 'Running', start: at(n, '00:00'), end: at(n, '00:01'), id: `w${n}` });
    events.push({ category: 'meal', type: 'food', start: at(n, '00:00'), id: `m${n}`, details: { n } });
  }
  send(db, { samples, workouts, events }, 'phone');
  return db;
}
const days = (text) => [...new Set(text.match(/^\d{4}-\d\d-\d\d(?=,)/gm) || [])];

test('every tool with a period reads the period that was asked for, under each of its names', () => {
  const db = year();
  for (const [name, more] of [['get_workouts', {}], ['get_workouts', { details: true }], ['get_events', {}], ['get_sleep', {}], ['get_metrics', { metrics: ['steps'] }], ['get_metrics', { metrics: ['steps'], source: 'all' }]]) {
    for (const period of [{ from: day(205), to: day(195) }, { from: day(205), end: day(195) }, { to: day(195), days: 11 }, { end: day(195), days: '11' }, { from: day(205), to: day(195), days: null }]) {
      assert.deepEqual(days(ok(db, name, { ...more, ...period })), [day(200)], `${name} ${JSON.stringify({ ...more, ...period })}`);
    }
  }
  assert.match(ok(db, 'get_workouts', { summary: true, from: day(205), to: day(195) }), /\nRunning,no,1,/);
  for (const tool of TOOLS.filter((t) => t.inputSchema.properties.days)) {
    assert.deepEqual(['days', 'from', 'to', 'end'].filter((k) => !tool.inputSchema.properties[k]), [], tool.name);
  }
});

test('an argument a tool does not know or cannot read is refused, and the answer says what it takes', () => {
  const db = year();
  refused(db, 'get_workouts', { start_date: day(9) }, /^get_workouts has no argument "start_date"\. It takes: days, from, to, end, details, summary\.$/);
  refused(db, 'list_metrics', { category: 'heart' }, /It takes no arguments/);
  refused(db, 'get_metrics', { constructor: 1 }, /has no argument "constructor"/);
  for (const bad of ['last week', 0, -3, 1.5, 5000, true]) refused(db, 'get_metrics', { days: bad }, /^days must be a whole number from 1 to 1100\. For a longer or an exact period use from and to/);
  refused(db, 'get_sleep', { from: day(9), days: 3 }, /from and days both say where the period starts/);
  refused(db, 'get_sleep', { end: day(9), to: day(3) }, /both name the last day/);
  refused(db, 'get_sleep', { from: day(-3) }, /^from must not be after to: /);
  refused(db, 'get_workouts', { details: 'yes' }, /details must be true or false/);
  refused(db, 'get_metrics', { metrics: { a: 1 } }, /metrics must be a list of metric codes/);
  refused(db, 'get_metrics', { bucket: 'year' }, /bucket must be one of raw, /);
  refused(db, 'get_sleep', [7], /arguments must be an object/);
  refused(db, 'get_longevity_briefing', { date: 5 }, /date must be text/);
  refused(db, 'get_longevity_briefing', { date: 'today' }, /must be a date as YYYY-MM-DD/);
  refused(db, 'get_longevity_briefing', { date: day(-2) }, /has not happened yet: today is /);
  refused(db, 'get_metrics', { metrics: ['Steps'] }, /Unknown metric "Steps"\. Did you mean steps\?/);

  // What is clear is taken for what it is.
  assert.match(ok(db, 'get_workouts', { details: 'true' }), /^date,start,type,minutes,strength,source/);
  assert.match(ok(db, 'get_metrics', { metrics: 'steps,sleep_min' }), /\nday,steps,sleep_min\n/);
  assert.match(ok(db, 'get_metrics', { metrics: ['steps'], days: 30, group: 'month' }), /per-day averages by month/, 'group still works, though it is no longer listed');
  assert.equal(TOOLS.find((t) => t.name === 'get_metrics').inputSchema.properties.group, undefined);
  assert.match(ok(db, 'get_longevity_briefing', undefined), /^Longevity briefing/);
});

test('an answer says its units, what a week or month holds, and which stage of sleep it is', () => {
  const db = year();
  assert.match(ok(db, 'get_metrics', {}), /^\S+ to \S+\. Units: steps in count, exercise_min in min, .*sleep_onset in HH:MM.*intensity_min in min/);
  assert.match(ok(db, 'get_metrics', { metrics: ['steps', 'sleep_min'], bucket: 'month', days: 90 }), /Each month is the total of steps; the average of sleep_min\. The first and last month count only the days inside the range\n/);
  assert.match(ok(db, 'get_metrics', { metrics: ['sleep'], bucket: 'raw' }), /sleep is the stage that starts at that time.*\ntime,sleep\n.* 22:00:00,deep/);
  // An app that reads the numbers over REST keeps getting numbers.
  assert.equal(readings(db, { metrics: ['sleep'], bucket: 'raw' }).rows[0].sleep, 4);
});

test('an answer without data says whether there is any at another time', () => {
  const db = year();
  send(db, { samples: [{ metric: 'heart_rate', start: at(300, '08:00'), value: 60 }] }, 'phone');
  assert.equal(ok(db, 'get_metrics', { metrics: ['heart_rate'], days: 7 }), `No data between ${day(6)} and ${TODAY}. Nothing in this range for heart_rate (has data from ${day(300)} to ${day(300)}).`);
  assert.match(ok(db, 'get_metrics', { metrics: ['steps', 'hrv_rmssd', 'heart_rate'], days: 7 }), new RegExp(`\\nNothing in this range for hrv_rmssd \\(never received\\), heart_rate \\(has data from ${day(300)} to ${day(300)}\\)\\.$`));
  assert.match(ok(db, 'get_sleep', { from: day(8), to: day(2) }), new RegExp(`^No sleep between .*\\. The newest night is ${TODAY}\\.$`));
  assert.match(ok(db, 'get_metrics', { from: day(8), to: day(2) }), new RegExp(`The newest day with data is ${TODAY}`));
});

test('a long answer fits in a conversation, and following what it says gives every row once or more', () => {
  const db = openDb(':memory:');
  const samples = [], workouts = [];
  for (let n = 1; n <= 1000; n++) {
    for (const [metric, value] of [['steps', 12345], ['resting_hr', 55], ['hrv', 61], ['weight', 78.4], ['body_fat', 17.6], ['exercise_min', 31], ['vo2max', 46.2]]) samples.push({ metric, start: at(n, '08:00'), end: at(n, '09:00'), value, source: 'Watch' });
    samples.push({ metric: 'sleep', start: at(n, '00:10'), end: at(n, '07:10'), value: 'core', source: 'Watch' });
    for (const h of ['10', '15']) workouts.push({ type: 'Traditional Strength Training', start: at(n, `${h}:00`), end: at(n, `${h}:45`), id: `w${n}-${h}` });
  }
  send(db, { samples, workouts }, 'phone');
  const every = Array.from({ length: 1000 }, (_, i) => day(1000 - i));

  // Tables of numbers go forward from the first row.
  for (const more of [{}, { source: 'phone', metrics: ['resting_hr', 'hrv', 'weight', 'body_fat', 'vo2max', 'steps', 'exercise_min'] }]) {
    const seen = new Set();
    let from = day(1000), rounds = 0;
    for (;;) {
      const text = ok(db, 'get_metrics', { ...more, from, to: TODAY });
      assert.ok(text.length <= 50_000, `${text.length}`);
      days(text).forEach((d) => seen.add(d));
      const next = /To go on, ask again with from (\S+) and to/.exec(text)?.[1];
      if (!next) break;
      assert.ok(next > from && ++rounds < 20, next);
      from = next;
    }
    assert.deepEqual([...seen].sort(), every);
    if (!more.source) assert.ok(rounds > 0, 'the table of everything does not fit in one answer');
  }
  // Lists go back from the newest.
  const seen = new Set();
  let to = TODAY, rounds = 0;
  for (;;) {
    const text = ok(db, 'get_workouts', { from: day(1000), to });
    assert.ok(text.length <= 50_000, `${text.length}`);
    days(text).forEach((d) => seen.add(d));
    const next = /To see the earlier ones, ask again with to (\S+)\.$/.exec(text)?.[1];
    if (!next) break;
    assert.ok(++rounds < 20);
    to = next;
  }
  assert.ok(rounds > 0);
  assert.deepEqual([...seen].sort(), every);
  assert.ok(ok(db, 'get_sleep', { days: 1100 }).length <= 50_000);
});

test('one event with very large details still fits, and shows as much as there is room for', () => {
  const db = openDb(':memory:');
  send(db, { events: [{ category: 'meal', type: 'dinner', start: at(1, '18:00'), id: 'big', details: { note: 'x'.repeat(200_000) } }] }, 'phone');
  const text = ok(db, 'get_events', {});
  assert.ok(text.length > 20_000 && text.length < 50_000, `${text.length}`);
  assert.match(text, /\.\.\.\[cut: 200011 bytes in full\]"\nDetails that end in \[cut\]/);
});

test('the day, week and month values the database adds up are the ones the readings give', () => {
  const db = openDb(':memory:');
  const kinds = { heart_rate: 'avg', dietary_water: 'sum', height: 'last', uv_exposure: 'max' };
  const sent = [];
  let seed = 7;
  const rand = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  for (const [provider, type] of [['garmin', 'watch'], ['fitbit', 'band']]) {
    const samples = [];
    for (const metric of Object.keys(kinds)) {
      // The watch is away on some days, so the best source changes from day to day.
      for (let n = 1; n <= 70; n++) for (let k = 0; k < 4; k++) if (provider === 'fitbit' || n % 3) samples.push({ metric, start: at(n, `${10 + k * 2}:${10 + Math.floor(rand() * 40)}`), value: Math.round(rand() * 1000) / 10, source: provider, device: { type } });
    }
    send(db, { samples }, provider);
    sent.push(...samples.map((s) => ({ ...s, provider, day: s.start.slice(0, 10) })));
  }
  const add = { avg: (v) => v.reduce((a, b) => a + b, 0) / v.length, sum: (v) => v.reduce((a, b) => a + b, 0), last: (v) => v.at(-1), max: (v) => Math.max(...v) };
  const watchDays = new Set(sent.filter((s) => s.provider === 'garmin').map((s) => s.day));
  for (const [metric, agg] of Object.entries(kinds)) {
    for (const [bucket, key] of [['day', (d) => d], ['month', (d) => d.slice(0, 7)]]) {
      for (const source of ['best', 'fitbit']) {
        const want = {};
        for (const s of sent.filter((x) => x.metric === metric && x.provider === (source === 'fitbit' || !watchDays.has(x.day) ? 'fitbit' : 'garmin')).sort((a, b) => a.start.localeCompare(b.start))) (want[key(s.day)] ??= []).push(s.value);
        const got = readings(db, { metrics: [metric], bucket, source, days: 80 }).rows;
        assert.equal(got.length, Object.keys(want).length);
        for (const r of got) assert.ok(Math.abs(r[metric] - add[agg](want[r[bucket]])) <= 0.5 * 10 ** -kind(metric, { agg }).exact + 1e-9, `${metric} ${bucket} ${source} ${r[bucket]}: ${r[metric]}`);
      }
    }
  }
});

// --- the two kinds of clients ----------------------------------------------------------------

const META = 'io.modelcontextprotocol/';
const stateless = (method, params = {}, { meta = {}, headers = {} } = {}) => ({
  body: { jsonrpc: '2.0', id: 7, method, params: { ...params, _meta: { [`${META}protocolVersion`]: '2026-07-28', [`${META}clientInfo`]: { name: 't', version: '1' }, [`${META}clientCapabilities`]: {}, ...meta } } },
  headers: { 'mcp-protocol-version': '2026-07-28', 'mcp-method': method, ...(params.name ? { 'mcp-name': params.name } : {}), ...headers },
});

test('a client of version 2026-07-28 is served without a handshake', () => {
  const db = year();
  const ask = (method, params, more) => {
    const { body, headers } = stateless(method, params, more);
    return answerMcp(db, body, headers, { version: '9.9.9' });
  };
  const found = ask('server/discover');
  assert.equal(found.status, 200);
  const r = found.body.result;
  assert.equal(r.supportedVersions[0], '2026-07-28');
  assert.ok(r.supportedVersions.includes('2025-11-25'));
  assert.deepEqual([r.resultType, r.capabilities, r.cacheScope, r._meta[`${META}serverInfo`].version], ['complete', { tools: {}, resources: {}, prompts: {} }, 'private', '9.9.9']);
  // Without a caller this is the person themselves, who may also write to the memory.
  assert.ok(r.ttlMs >= 0 && r.instructions.startsWith('Access to'));

  const listed = ask('tools/list').body.result;
  assert.deepEqual([listed.tools.length, listed.resultType, listed.cacheScope, Number.isInteger(listed.ttlMs)], [12, 'complete', 'private', true]);
  const called = ask('tools/call', { name: 'get_workouts', arguments: { from: day(205), to: day(195) } });
  assert.deepEqual([called.status, called.body.id, called.body.result.resultType, called.body.result.isError, days(called.body.result.content[0].text)], [200, 7, 'complete', false, [day(200)]]);
  assert.equal(ask('tools/call', { name: 'get_workouts', arguments: { nope: 1 } }).body.result.isError, true);
  assert.equal(ask('tools/call', { name: 'get_workouts' }, { headers: { 'mcp-name': `=?base64?${Buffer.from('get_workouts').toString('base64')}?=` } }).status, 200);

  const failed = (answer) => [answer.status, answer.body.error.code, answer.body.id];
  assert.deepEqual(failed(ask('tools/call', { name: 'nope' })), [200, -32602, 7]);
  // What this version no longer has, and what this server does not offer.
  for (const method of ['initialize', 'ping', 'resources/subscribe', 'subscriptions/listen']) assert.deepEqual(failed(ask(method)), [404, -32601, 7], method);
  // The headers have to say the same as the body.
  assert.deepEqual(failed(ask('tools/list', {}, { headers: { 'mcp-method': 'tools/call' } })), [400, -32020, 7]);
  assert.deepEqual(failed(ask('tools/list', {}, { headers: { 'mcp-method': undefined } })), [400, -32020, 7]);
  assert.deepEqual(failed(ask('tools/list', {}, { headers: { 'mcp-protocol-version': '2025-11-25' } })), [400, -32020, 7]);
  assert.deepEqual(failed(ask('tools/call', { name: 'get_sleep' }, { headers: { 'mcp-name': 'get_events' } })), [400, -32020, 7]);
  assert.deepEqual(failed(ask('tools/list', {}, { meta: { [`${META}clientCapabilities`]: undefined } })), [400, -32602, 7]);
  assert.deepEqual(failed(answerMcp(db, { jsonrpc: '2.0', id: 7, method: 'tools/list' }, { 'mcp-protocol-version': '2026-07-28' })), [400, -32602, 7]);
  const later = ask('tools/list', {}, { meta: { [`${META}protocolVersion`]: '2027-01-01' }, headers: { 'mcp-protocol-version': '2027-01-01' } });
  assert.deepEqual([...failed(later), later.body.error.data.requested, later.body.error.data.supported.includes('2026-07-28')], [400, -32022, 7, '2027-01-01', true]);
  assert.deepEqual(answerMcp(db, { jsonrpc: '2.0', method: 'notifications/cancelled' }, { 'mcp-protocol-version': '2026-07-28' }), { status: 202, body: null });
});

test('a client that starts with a handshake is served as before', () => {
  const db = year();
  const ask = (method, params, headers = {}) => answerMcp(db, { jsonrpc: '2.0', id: 1, method, params }, headers, { version: '9.9.9' });
  const init = ask('initialize', { protocolVersion: '2025-11-25' });
  assert.deepEqual([init.status, init.body.result.protocolVersion, init.body.result.serverInfo.version], [200, '2025-11-25', '9.9.9']);
  assert.equal(ask('initialize', { protocolVersion: '2026-07-28' }).body.result.protocolVersion, '2025-11-25', 'the version without a handshake is not agreed on in one');
  for (const headers of [{}, { 'mcp-protocol-version': '2025-11-25' }, { 'mcp-protocol-version': '2025-06-18' }]) {
    const listed = ask('tools/list', {}, headers);
    assert.deepEqual([listed.status, listed.body.result.tools.length, 'resultType' in listed.body.result], [200, 12, false]);
  }
  assert.deepEqual(ask('ping').body.result, {});
  const unknown = ask('tools/list', {}, { 'mcp-protocol-version': '1999-01-01' });
  assert.deepEqual([unknown.status, unknown.body.error.code], [400, -32022]);
});

test('another website cannot use the session of the browser, an assistant with a key can say where it is from', async () => {
  const db = openDb(':memory:');
  const server = createServer(createApp({ db, auth: createAuth(db, 'test-owner-key-0123456789') }));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const post = (path, body, headers) => fetch(base + path, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });
  try {
    const cookie = (await post('/api/login', { key: 'test-owner-key-0123456789' })).headers.get('set-cookie').split(';')[0];
    const { token } = await (await post('/api/tokens', { name: 'Agent', scope: 'read' }, { cookie })).json();
    const list = { jsonrpc: '2.0', id: 1, method: 'tools/list' };
    const evil = 'https://evil.example';
    assert.equal((await post('/mcp', list, { cookie, origin: evil })).status, 403);
    assert.equal((await post('/mcp', list, { cookie, origin: base })).status, 200);
    assert.equal((await post('/mcp', list, { authorization: `Bearer ${token}`, origin: 'https://claude.ai' })).status, 200);
    assert.equal((await post(`/mcp/${token}`, list, { origin: 'https://claude.ai' })).status, 200);
    // The status and the headers of the newer version arrive over HTTP, and so does the version of the server.
    const { body, headers } = stateless('server/discover');
    const found = await post('/mcp', body, { ...headers, authorization: `Bearer ${token}` });
    assert.deepEqual([found.status, (await found.json()).result._meta[`${META}serverInfo`].version], [200, VERSION]);
    const gone = stateless('ping');
    assert.equal((await post('/mcp', gone.body, { ...gone.headers, authorization: `Bearer ${token}` })).status, 404);
  } finally {
    server.close();
  }
});

test('a heart rate a watch sent with a dozen decimals is shown in whole beats', () => {
  const db = openDb(':memory:');
  send(db, {
    workouts: [
      { type: 'Running', start: at(2, '07:00'), end: at(2, '08:00'), id: 'a', avg_hr: 168.23661486006625, max_hr: 181.7, distance_m: 7100.123456, energy_kcal: 412.98765 },
      { type: 'Running', start: at(1, '07:00'), end: at(1, '08:00'), id: 'b', avg_hr: 168.4 },
      { type: 'Yoga', start: at(1, '09:00'), end: at(1, '09:30'), id: 'c' },
    ],
  }, 'iPhone');
  const summary = ok(db, 'get_workouts', { days: 7, summary: true });
  assert.match(summary, /\nRunning,no,2,120,7100\.1,413,60,168\n/);
  assert.match(summary, /\nYoga,no,1,30,,,30,\n/);
  // The hardest session is still the one that was hardest before rounding.
  assert.match(summary, new RegExp(`Highest average heart rate: 168 bpm, Running on ${day(1)}\\.`));
  assert.match(ok(db, 'get_workouts', { days: 7, details: true }), /,413,7100\.1,168,182,,/);
});

test('a device is listed once, however many times the Health app renamed it inside', () => {
  const db = openDb(':memory:');
  const seen = (ago, name, device_type, model, app) =>
    db.run('INSERT INTO sources (provider, name, device_type, device_model, app_id, first_seen, last_seen) VALUES (?, ?, ?, ?, ?, ?, ?)', 'iPhone', name, device_type, model, app, NOW - ago, NOW - ago);
  seen(900, 'Watch of Sam', 'watch', 'Watch2,7', 'health.1');
  seen(800, 'Watch of Sam', 'watch', 'Watch2,7', 'health.2');
  seen(60, 'Watch\u00a0of Sam', 'watch', 'Watch7,12', 'health.3');
  seen(700, 'Watch of Sam', 'phone', 'iPhone18,1', 'health.4');
  seen(500, 'Satu\u00adration', 'unknown', '', 'sat');
  seen(400, 'Saturation', 'unknown', '', 'sat.2');
  seen(300, 'KS Fit', 'unknown', '', 'ks');
  seen(200, 'KS Fit C2', 'unknown', '', 'ks.2');
  seen(130, '', 'unknown', '', 'none');
  const text = ok(db, 'get_sources', {});
  assert.match(text, /"Watch of Sam: watch Watch7,12 \/ phone iPhone18,1 \/ watch Watch2,7; \(unnamed\); KS Fit C2; KS Fit; Saturation"/);
  // The archive keeps each of them.
  assert.equal(db.get('SELECT COUNT(*) AS n FROM sources').n, 9);
});
