import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { openDb } from '../src/db.js';
import { createAuth } from '../src/auth.js';
import { createApp } from '../src/app.js';
import { ingest } from '../src/ingest.js';
import { recomputeFor } from '../src/aggregate.js';
import { callTool } from '../src/mcp.js';
import { putFirst, rankOf, replacePriorities } from '../src/priorities.js';
import { metricTypes, readings, readingsText, sleepNights, sleepText, sourcesReport, sourcesText } from '../src/read.js';

const NOW = Date.UTC(2026, 11, 4, 12, 0, 0) / 1000;
const DAY = { from: '2026-12-04', to: '2026-12-04' };
const at = (h, m = 0, day = '04') => `2026-12-${day}T${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:00+01:00`;
const send = (db, body, provider) => ingest(db, body, { now: NOW, provider });
const col = (table, name) => table.rows.map((r) => r[name]);
const watch = { type: 'watch' };
const band = { type: 'band' };

test('a metric that is not a pillar is read raw, per hour and per day, combined the way its kind says', () => {
  const db = openDb(':memory:');
  send(db, {
    samples: [
      { metric: 'heart_rate', start: at(8), value: 60 },
      { metric: 'heart_rate', start: at(8, 20), value: 70 },
      { metric: 'heart_rate', start: at(8, 40), value: 80 },
      { metric: 'heart_rate', start: at(9, 10), value: 90 },
      { metric: 'dietary_water', start: at(8), value: 250 },
      { metric: 'dietary_water', start: at(8, 30), value: 250 },
      { metric: 'dietary_water', start: at(10), value: 200 },
    ],
  });
  const raw = readings(db, { ...DAY, metrics: ['heart_rate'], bucket: 'raw' });
  assert.deepEqual(col(raw, 'heart_rate'), [60, 70, 80, 90]);
  assert.equal(raw.rows[0].time, '2026-12-04 08:00:00');

  // Heart rate is an average and water is a sum, each by the agg of its kind.
  const hour = readings(db, { ...DAY, metrics: ['heart_rate', 'dietary_water'], bucket: 'hour' });
  assert.deepEqual(hour.rows.map((r) => [r.time, r.heart_rate ?? null, r.dietary_water ?? null]), [
    ['2026-12-04 08:00', 70, 500],
    ['2026-12-04 09:00', 90, null],
    ['2026-12-04 10:00', null, 200],
  ]);
  const day = readings(db, { ...DAY, metrics: ['heart_rate', 'dietary_water'] });
  assert.deepEqual([day.rows[0].heart_rate, day.rows[0].dietary_water], [75, 700]);
  assert.deepEqual(day.units, { heart_rate: 'bpm', dietary_water: 'ml' });
  assert.match(readingsText(db, { ...DAY, metrics: ['heart_rate'] }), /Units: heart_rate in bpm/);

  const types = Object.fromEntries(metricTypes(db).map((t) => [t.code, t]));
  assert.deepEqual([types.heart_rate.readings, types.heart_rate.first_day, types.heart_rate.agg], [4, '2026-12-04', 'avg']);
  assert.equal(types.steps, undefined, 'a kind without readings is not listed');
  assert.throws(() => readings(db, { ...DAY, metrics: ['nope'] }), /Unknown metric/);
});

test('best picks one source per day and all gives a column for each', () => {
  const db = openDb(':memory:');
  send(db, { samples: [{ metric: 'heart_rate', start: at(8), value: 60, source: 'Fitbit Charge', device: band }, { metric: 'heart_rate', start: at(9), value: 64, source: 'Fitbit Charge', device: band }] }, 'fitbit');
  send(db, { samples: [{ metric: 'heart_rate', start: at(8), value: 100, source: 'Forerunner', device: watch }] }, 'garmin');

  // Nobody set a preference, so the built-in order counts: a watch before a band.
  const best = readings(db, { ...DAY, metrics: ['heart_rate'] });
  assert.deepEqual(col(best, 'heart_rate'), [100]);
  const all = readings(db, { ...DAY, metrics: ['heart_rate'], source: 'all' });
  assert.deepEqual(all.columns, ['day', 'heart_rate@fitbit', 'heart_rate@garmin']);
  assert.deepEqual([all.rows[0]['heart_rate@fitbit'], all.rows[0]['heart_rate@garmin']], [62, 100]);
  assert.deepEqual(col(readings(db, { ...DAY, metrics: ['heart_rate'], source: 'fitbit' }), 'heart_rate'), [62]);
  assert.throws(() => readings(db, { ...DAY, metrics: ['heart_rate'], source: 'oura' }), /Providers here: fitbit, garmin/);

  // A preference for the band's provider changes which one best means.
  replacePriorities(db, [{ metric: 'heart_rate', provider: 'fitbit', device_type: '*', rank: 1 }]);
  assert.deepEqual(col(readings(db, { ...DAY, metrics: ['heart_rate'] }), 'heart_rate'), [62]);
});

test('a priority row decides whose steps count in the day value, and resetting restores the built-in choice', () => {
  const db = openDb(':memory:');
  const day = () => db.get("SELECT value FROM daily WHERE metric = 'steps' AND day = '2026-12-04'").value;
  send(db, { samples: [{ metric: 'steps', start: at(8), end: at(9), value: 900, source: 'Charge' }] }, 'fitbit');
  send(db, { samples: [{ metric: 'steps', start: at(8), end: at(9), value: 600, source: 'Forerunner' }] }, 'garmin');
  // Same moment, no preference: the higher count wins.
  assert.equal(Math.round(day()), 900);

  recomputeFor(db, replacePriorities(db, [{ metric: 'steps', provider: 'garmin', device_type: '*', rank: 1 }]));
  assert.equal(Math.round(day()), 600);
  // The pillar reading follows the day value too.
  assert.equal(readings(db, { ...DAY, metrics: ['steps'] }).rows[0].steps, 600);

  // New readings are counted the same way, without anyone recomputing.
  send(db, { samples: [{ metric: 'steps', start: at(9), end: at(10), value: 300, source: 'Charge' }] }, 'fitbit');
  assert.equal(Math.round(day()), 900);
  send(db, { samples: [{ metric: 'steps', start: at(9), end: at(10), value: 100, source: 'Forerunner' }] }, 'garmin');
  assert.equal(Math.round(day()), 700);

  const days = recomputeFor(db, replacePriorities(db, []));
  assert.equal(days, 1);
  assert.equal(Math.round(day()), 1200);
});

test('the most specific priority row wins, and the built-in device order is the fallback', () => {
  const rows = [
    { metric: '*', provider: 'oura', device_type: '*', rank: 1 },
    { metric: 'hrv', provider: 'oura', device_type: 'ring', rank: 5 },
    { metric: 'hrv', provider: '*', device_type: 'watch', rank: 2 },
  ];
  assert.equal(rankOf(rows, 'steps', { provider: 'oura', device_type: 'ring' }), 1);
  assert.equal(rankOf(rows, 'hrv', { provider: 'oura', device_type: 'ring' }), 5);
  assert.equal(rankOf(rows, 'hrv', { provider: 'garmin', device_type: 'watch' }), 2);
  assert.equal(rankOf([], 'hrv', { provider: 'garmin', device_type: 'watch' }), 1);
  assert.equal(rankOf(rows, 'steps', { provider: 'garmin', device_type: 'phone' }), 10);

  const list = putFirst([{ metric: 'steps', provider: 'a', device_type: '*', rank: 1 }, { metric: 'steps', provider: 'b', device_type: '*', rank: 2 }, { metric: 'hrv', provider: 'a', device_type: '*', rank: 1 }], { metric: 'steps', provider: 'b' });
  assert.deepEqual(list.filter((r) => r.metric === 'steps').map((r) => [r.provider, r.rank]), [['b', 1], ['a', 2]]);
  assert.equal(list.filter((r) => r.metric === 'hrv').length, 1);
  assert.throws(() => replacePriorities(openDb(':memory:'), [{ metric: 'steps', rank: 0 }]), /rank must be/);
});

test('a night a provider reported shows whether it is final, next to the night Hale worked out', () => {
  const db = openDb(':memory:');
  send(db, {
    samples: [
      { metric: 'sleep', start: at(23, 10, '03'), end: at(3, 10), value: 'core' },
      { metric: 'sleep', start: at(3, 10), end: at(6, 50), value: 'deep' },
    ],
    events: [{ category: 'sleep', type: 'main', start: at(23, 5, '03'), end: at(6, 55), id: 'night-1', final: false, details: { minutes_asleep: 401 } }],
  }, 'oura');
  const { nights } = sleepNights(db, { from: '2026-12-01', to: '2026-12-06' });
  assert.equal(nights.length, 1);
  const [n] = nights;
  assert.equal(n.sleep_min, 460);
  assert.equal(n.onset, '23:10');
  assert.equal(n.wake, '06:50');
  assert.deepEqual(n.provider_reports.map((p) => [p.provider, p.final, p.details.minutes_asleep]), [['oura', false, 401]]);
  const text = sleepText(db, { from: '2026-12-01', to: '2026-12-06' });
  assert.match(text, /oura,main,2026-12-03 23:05,2026-12-04 06:55,no,/);
  assert.match(text, /final = no: the provider may still change that night/);

  // The provider finishes the night: sending it again replaces the report.
  send(db, { events: [{ category: 'sleep', type: 'main', start: at(23, 5, '03'), end: at(6, 55), id: 'night-1', final: true }] }, 'oura');
  assert.equal(sleepNights(db, { from: '2026-12-01', to: '2026-12-06' }).nights[0].provider_reports[0].final, true);
});

test('a request for more than 2000 rows is cut, and the answer says how to narrow it', () => {
  const db = openDb(':memory:');
  const samples = [];
  for (let i = 0; i < 2100; i++) samples.push({ metric: 'heart_rate', start: new Date(Date.UTC(2026, 11, 3, 0, 0) + i * 60000).toISOString(), value: 60 + (i % 7) });
  send(db, { samples });
  const t = readings(db, { from: '2026-12-03', to: '2026-12-04', metrics: ['heart_rate'], bucket: 'raw' });
  assert.equal(t.rows.length, 2000);
  assert.equal(t.total_rows, 2100);
  assert.equal(t.capped, true);
  const text = readingsText(db, { from: '2026-12-03', to: '2026-12-04', metrics: ['heart_rate'], bucket: 'raw' });
  assert.match(text, /Showing the first 2000 of 2100 rows/);
  assert.match(text, /shorter range.*bigger bucket/);
  // A bigger bucket fits.
  assert.equal(readings(db, { from: '2026-12-03', to: '2026-12-04', metrics: ['heart_rate'], bucket: 'hour' }).capped, false);
});

test('sources shows each provider, whether it has gone quiet, and the scores it reported', () => {
  const db = openDb(':memory:');
  ingest(db, { samples: [{ metric: 'heart_rate', start: '2026-11-25T08:00:00+01:00', value: 60, source: 'Ring', device: { type: 'ring' } }] }, { now: Date.UTC(2026, 10, 25, 9) / 1000, provider: 'oura' });
  send(db, { samples: [{ metric: 'heart_rate', start: at(8), value: 60 }], scores: [{ day: '2026-12-04', category: 'readiness', value: 71, qualifier: 'good' }] }, 'garmin');
  const report = sourcesReport(db, { from: '2026-12-01', to: '2026-12-05' }, NOW);
  assert.deepEqual(report.providers.map((p) => [p.provider, p.quiet]), [['garmin', false], ['oura', true]]);
  assert.equal(report.providers[1].devices[0].device_type, 'ring');
  assert.deepEqual(report.scores.map((s) => [s.provider, s.category, s.value]), [['garmin', 'readiness', 71]]);
  assert.match(sourcesText(db, { from: '2026-12-01', to: '2026-12-05' }, NOW), /Nothing has arrived for two days \(or ever\) from: oura\. /);
});

test('workouts list their details only when asked', () => {
  const db = openDb(':memory:');
  send(db, { workouts: [{ type: 'Running', start: at(7), end: at(8), id: 'w1', energy_kcal: 412, distance_m: 7100, avg_hr: 151, details: { indoor: false } }] }, 'garmin');
  // today() reads the time zone of the last reading; the call needs a range that ends on the day of the data.
  const plain = callTool(db, 'get_workouts', { days: 3650 });
  const full = callTool(db, 'get_workouts', { days: 3650, details: true });
  assert.match(plain, /^date,start,type,minutes,strength\n2026-12-04,07:00,Running,60,no$/);
  assert.match(full, /^date,start,type,minutes,strength,source,energy_kcal,distance_m,avg_hr,max_hr,elevation_m,moderate_min,vigorous_min,hr_curve,more\n/);
  assert.match(full, /2026-12-04,07:00,Running,60,no,garmin,412,7100,151,,,,,,"{""indoor"":false}"/);
});

async function boot() {
  const db = openDb(':memory:');
  const auth = createAuth(db, 'test-owner-key-0123456789');
  const server = createServer(createApp({ db, auth }));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = async (path, { method = 'GET', body, headers = {} } = {}) => {
    const res = await fetch(base + path, { method, headers: { ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...headers }, body: body !== undefined ? JSON.stringify(body) : undefined });
    const text = await res.text();
    return { status: res.status, json: text.startsWith('{') || text.startsWith('[') ? JSON.parse(text) : null, text };
  };
  const login = await fetch(base + '/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ key: 'test-owner-key-0123456789' }) });
  const cookie = login.headers.get('set-cookie').split(';')[0];
  const owner = (path, opts = {}) => call(path, { ...opts, headers: { ...opts.headers, cookie } });
  const token = async (scope, name) => (await owner('/api/tokens', { method: 'POST', body: { scope, name } })).json.token;
  return { db, call, owner, token, close: () => server.close() };
}

test('the read endpoints refuse a write token, and the priorities belong to the owner', async () => {
  const s = await boot();
  try {
    const write = { authorization: `Bearer ${await s.token('write', 'Phone')}` };
    const read = { authorization: `Bearer ${await s.token('read', 'Agent')}` };
    for (const path of ['/api/metric-types', '/api/readings', '/api/sleep', '/api/sources']) {
      assert.equal((await s.call(path)).status, 401, path);
      assert.equal((await s.call(path, { headers: write })).status, 403, path);
      assert.equal((await s.call(path, { headers: read })).status, 200, path);
    }
    assert.equal((await s.call('/api/priorities', { headers: read })).status, 403);
    assert.equal((await s.call('/api/priorities', { method: 'PUT', body: [], headers: write })).status, 403);

    await s.call('/ingest', { method: 'POST', body: { samples: [{ metric: 'steps', start: at(8), end: at(9), value: 900, source: 'Charge' }] }, headers: write });
    const got = await s.call('/api/readings?metrics=steps&bucket=day&from=2026-12-04&to=2026-12-04', { headers: read });
    assert.deepEqual(got.json.rows, [{ day: '2026-12-04', steps: 900 }]);
    assert.equal((await s.call('/api/readings?bucket=year', { headers: read })).status, 400);

    // The owner sets the order; the answer says how many days were worked out again.
    const put = await s.owner('/api/priorities', { method: 'PUT', body: { priorities: [{ metric: 'steps', provider: 'garmin', rank: 1 }] } });
    assert.equal(put.status, 200);
    assert.deepEqual(put.json.priorities, [{ metric: 'steps', provider: 'garmin', device_type: '*', device: '*', rank: 1 }]);
    assert.deepEqual((await s.owner('/api/priorities')).json.priorities.length, 1);
    assert.equal((await s.owner('/api/priorities', { method: 'PUT', body: { priorities: [{ metric: 'steps', provider: 'x', rank: 'first' }] } })).status, 400);
  } finally {
    s.close();
  }
});

test('an MCP client can list and call the archive tools', async () => {
  const s = await boot();
  try {
    const write = { authorization: `Bearer ${await s.token('write', 'Phone')}` };
    const read = { authorization: `Bearer ${await s.token('read', 'Agent')}` };
    await s.call('/ingest', { method: 'POST', body: { samples: [{ metric: 'heart_rate', start: at(8), value: 61, source: 'Charge', device: band }, { metric: 'heart_rate', start: at(8, 30), value: 65, source: 'Charge', device: band }] }, headers: write });
    const rpc = async (id, method, params) => (await s.call('/mcp', { method: 'POST', body: { jsonrpc: '2.0', id, method, params }, headers: read })).json.result;

    const tools = (await rpc(1, 'tools/list')).tools;
    // A key made before agents could write reads, and writes nothing.
    assert.deepEqual(tools.map((t) => t.name), ['get_longevity_briefing', 'get_profile', 'list_metrics', 'get_metrics', 'get_sleep', 'get_workouts', 'get_sources', 'get_events', 'recall', 'list_connections', 'get_activity', 'get_setup_guide']);
    assert.ok(tools.length <= 12 && tools.every((t) => t.annotations.readOnlyHint === true));
    assert.match((await s.call('/mcp', { method: 'POST', body: { jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }, headers: read })).json.result.instructions, /^Read-only access.*Start with get_longevity_briefing/);

    const text = async (name, args) => {
      const r = await rpc(2, 'tools/call', { name, arguments: args });
      assert.equal(r.isError, false, JSON.stringify(r));
      return r.content[0].text;
    };
    assert.match(await text('list_metrics', {}), /^code,name,unit,agg,category,first_day,last_day,readings,providers,headline\nheart_rate,Heart rate,bpm,avg,heart,2026-12-04,2026-12-04,2,/);
    assert.match(await text('get_metrics', { metrics: ['heart_rate'], bucket: 'hour', from: '2026-12-04', to: '2026-12-04' }), /Units: heart_rate in bpm\ntime,heart_rate\n2026-12-04 08:00,63$/);
    assert.match(await text('get_metrics', { metrics: ['heart_rate'], source: 'all', from: '2026-12-04', to: '2026-12-04' }), /day,heart_rate@Phone\n2026-12-04,63/);
    assert.match(await text('get_sleep', {}), /^No sleep between/);
    assert.match(await text('get_sources', { from: '2026-12-01', to: '2026-12-05' }), /^provider,last_delivery/);

    const bad = await rpc(3, 'tools/call', { name: 'get_metrics', arguments: { bucket: 'decade' } });
    assert.equal(bad.isError, true);
    assert.match(bad.content[0].text, /bucket must be one of/);
  } finally {
    s.close();
  }
});

test('the hour buckets of a day add up to the day value when two sources overlap', () => {
  const db = openDb(':memory:');
  send(db, { samples: [{ metric: 'steps', start: at(8), end: at(9), value: 500, source: 'Charge' }, { metric: 'steps', start: at(10), end: at(11), value: 500, source: 'Charge' }] }, 'fitbit');
  send(db, { samples: [{ metric: 'steps', start: at(8), end: at(9), value: 400, source: 'Forerunner' }, { metric: 'steps', start: at(9), end: at(10), value: 111, source: 'Forerunner' }] }, 'garmin');
  const day = readings(db, { ...DAY, metrics: ['steps'] }).rows[0].steps;
  const hours = readings(db, { ...DAY, metrics: ['steps'], bucket: 'hour' });
  assert.equal(day, 1111);
  assert.equal(Math.round(hours.rows.reduce((n, r) => n + r.steps, 0)), day);
  assert.deepEqual(hours.rows.map((r) => [r.time.slice(11), Math.round(r.steps)]), [['08:00', 500], ['09:00', 111], ['10:00', 500]]);
});
