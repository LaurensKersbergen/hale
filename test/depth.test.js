import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';
import { openDb } from '../src/db.js';
import { createAuth } from '../src/auth.js';
import { createApp } from '../src/app.js';
import { ingest } from '../src/ingest.js';
import { napBackfillSteps, summarizeNight } from '../src/aggregate.js';
import { setProfile } from '../src/intensity.js';
import { callTool, TOOLS } from '../src/mcp.js';
import { events, readings, sleepNights } from '../src/read.js';
import { applyRetention, forgetSource, retentionStatus, retentionSteps } from '../src/retention.js';
import { upkeep } from '../src/scheduler.js';
import { heartCurve, workoutDetail, workoutStats } from '../src/workouts.js';

const NOW = Date.UTC(2026, 11, 4, 12, 0, 0) / 1000;
const HALF_A_YEAR_AGO = Date.UTC(2026, 5, 1, 12, 0, 0) / 1000;
const OWNER_KEY = 'test-owner-key-0123456789';
const pad = (n) => String(n).padStart(2, '0');
const at = (h, m = 0, day = '04', month = '12') => `2026-${month}-${day}T${pad(h)}:${pad(m)}:00+01:00`;
const epoch = (iso) => Date.parse(iso) / 1000;
const send = (db, body, provider, now = NOW) => ingest(db, body, { now, provider });
const count = (db, table, where = '1 = 1') => db.get(`SELECT COUNT(*) AS n FROM ${table} WHERE ${where}`).n;
const dayValue = (db, day, metric) => db.get('SELECT value FROM daily WHERE day = ? AND metric = ?', day, metric)?.value;

async function boot() {
  const db = openDb(':memory:');
  const server = createServer(createApp({ db, auth: createAuth(db, OWNER_KEY) }));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = async (path, { method = 'GET', body, headers = {} } = {}) => {
    const res = await fetch(base + path, { method, headers: { ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...headers }, body: body !== undefined ? JSON.stringify(body) : undefined });
    const text = await res.text();
    return { status: res.status, json: text.startsWith('{') || text.startsWith('[') ? JSON.parse(text) : null, text };
  };
  const login = await fetch(base + '/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ key: OWNER_KEY }) });
  const cookie = login.headers.get('set-cookie').split(';')[0];
  const owner = (path, opts = {}) => call(path, { ...opts, headers: { ...opts.headers, cookie } });
  const bearer = async (scope, name) => ({ authorization: `Bearer ${(await owner('/api/tokens', { method: 'POST', body: { scope, name } })).json.token}` });
  return { db, base, call, owner, bearer, close: () => server.close() };
}

// A day of half a year ago with one of everything, delivered then, and a day of this week.
function oldAndNew(db) {
  send(db, {
    samples: [
      { metric: 'steps', start: at(8, 0, '01', '06'), end: at(9, 0, '01', '06'), value: 4000, source: 'Charge' },
      ...Array.from({ length: 12 }, (_, i) => ({ metric: 'heart_rate', start: at(10, i, '01', '06'), value: 60 + i, source: 'Charge' })),
    ],
    workouts: [{ type: 'Running', start: at(7, 0, '01', '06'), end: at(7, 30, '01', '06'), id: 'old-run' }],
    events: [{ category: 'meal', type: 'lunch', start: at(12, 0, '01', '06'), id: 'old-meal', details: { dietary_protein_g: 30 } }],
    daily: [{ day: '2026-06-01', metric: 'steps', value: 4100, source: 'Charge' }],
    scores: [{ day: '2026-06-01', category: 'readiness', value: 71 }],
  }, 'fitbit', HALF_A_YEAR_AGO);
  send(db, {
    samples: [{ metric: 'steps', start: at(8), end: at(9), value: 900, source: 'Charge' }, { metric: 'heart_rate', start: at(10), value: 61, source: 'Charge' }],
    workouts: [{ type: 'Running', start: at(7), end: at(7, 30), id: 'new-run' }],
    events: [{ category: 'meal', type: 'lunch', start: at(12), id: 'new-meal', details: { dietary_protein_g: 25 } }],
  }, 'fitbit');
}
const ARCHIVE = ['samples', 'workouts', 'events', 'provider_daily', 'provider_scores', 'sync_runs', 'raw'];
const sizes = (db) => Object.fromEntries(ARCHIVE.map((table) => [table, count(db, table)]));

test('nothing is removed while no retention is set', () => {
  const db = openDb(':memory:');
  oldAndNew(db);
  const before = sizes(db);
  assert.equal(applyRetention(db, { now: NOW }), null);
  assert.deepEqual([...retentionSteps(db, { now: NOW })], []);
  assert.deepEqual(sizes(db), before);
  assert.deepEqual(retentionStatus(db), { days: null, last_run: null, removed_before: null, removed: null, removed_total: null });
});

test('retention removes old readings, payloads and log rows in slices and keeps the day values', () => {
  const db = openDb(':memory:');
  oldAndNew(db);
  assert.deepEqual(sizes(db), { samples: 15, workouts: 2, events: 2, provider_daily: 1, provider_scores: 1, sync_runs: 2, raw: 2 });
  db.setSetting('retention_days', 90);

  // Five rows at a time: the thirteen old readings take more than one slice.
  const slices = [...retentionSteps(db, { now: NOW, slice: 5 })];
  assert.ok(slices.length >= 4 && slices.every((n) => n >= 1 && n <= 5), `${slices}`);
  assert.equal(slices.reduce((a, b) => a + b, 0), 19);

  assert.deepEqual(sizes(db), { samples: 2, workouts: 1, events: 1, provider_daily: 0, provider_scores: 0, sync_runs: 1, raw: 1 });
  assert.equal(count(db, 'samples', "day < '2026-09-05'"), 0);
  // The day value of the removed day is still there, and still what a trend reads.
  assert.equal(dayValue(db, '2026-06-01', 'steps'), 4000);
  assert.equal(dayValue(db, '2026-12-04', 'steps'), 900);
  assert.equal(readings(db, { metrics: ['steps'], from: '2026-06-01', to: '2026-06-01' }).rows[0].steps, 4000);

  const status = retentionStatus(db);
  assert.deepEqual(status.removed, { samples: 13, workouts: 1, events: 1, provider_daily: 1, provider_scores: 1, sync_runs: 1, raw: 1 });
  assert.deepEqual([status.days, status.last_run, status.removed_before, status.removed_total], [90, NOW, '2026-09-05', 19]);

  // A second run finds nothing left to remove.
  assert.deepEqual(applyRetention(db, { now: NOW + 86400 }).removed, { samples: 0, workouts: 0, events: 0, provider_daily: 0, provider_scores: 0, sync_runs: 0, raw: 0 });
});

test('a payload that a delivery in the log still points to is kept', () => {
  const db = openDb(':memory:');
  const body = { samples: [{ metric: 'weight', start: at(7, 0, '01', '06'), value: 78, source: 'Scale' }] };
  send(db, body, 'scale', HALF_A_YEAR_AGO);
  // The same payload again this week: stored once, under its first arrival.
  send(db, body, 'scale');
  db.setSetting('retention_days', 90);
  applyRetention(db, { now: NOW });
  assert.deepEqual([count(db, 'sync_runs'), count(db, 'raw')], [1, 1]);
});

test('the daily round of housekeeping starts retention only when it is set', () => {
  const db = openDb(':memory:');
  const started = [];
  const start = (name, steps) => (started.push(name), [...steps]);
  upkeep(db, start);
  assert.deepEqual(started, ['tell naps apart in stored nights']);
  db.setSetting('retention_days', 365);
  upkeep(db, start);
  assert.deepEqual(started, ['tell naps apart in stored nights', 'apply retention']);
  assert.equal(retentionStatus(db).last_run != null, true);
});

// Thirty minutes of running with a reading every minute: ten easy, ten moderate, ten hard.
function run(db, extra = {}) {
  const bpm = (i) => (i < 10 ? 120 : i < 20 ? 140 : 170);
  send(db, {
    samples: Array.from({ length: 30 }, (_, i) => ({ metric: 'heart_rate', start: at(7, i), value: bpm(i), source: 'Watch', device: { type: 'watch' } })),
    workouts: [{ type: 'Running', start: at(7), end: at(7, 30), id: 'run', ...extra }],
  }, 'garmin');
}

test('a workout gets its zones and a heart rate curve from the readings inside it', () => {
  const db = openDb(':memory:');
  setProfile(db, { max_hr: 200 });
  run(db);
  // A reading after the session, and one from a phone during it, do not count.
  send(db, { samples: [{ metric: 'heart_rate', start: at(7, 45), value: 190, source: 'Watch', device: { type: 'watch' } }] }, 'garmin');
  send(db, { samples: [{ metric: 'heart_rate', start: at(7, 5), value: 199, source: 'Phone', device: { type: 'phone' } }] }, 'other');

  const w = workoutDetail(db, { start: epoch(at(7)), type: 'Running' });
  assert.deepEqual([w.day, w.start_time, w.type, w.minutes, w.source], ['2026-12-04', '07:00', 'Running', 30, 'garmin']);
  const { curve, ...heart } = w.heart;
  // 120 is 60% of 200 and counts for neither zone, 140 is 70% (moderate), 170 is 85% (vigorous).
  assert.deepEqual(heart, { avg_hr: 143, max_hr: 170, hr_from: 'readings', readings: 30, max_hr_used: 200, moderate_min: 10, vigorous_min: 10 });
  assert.equal(curve.length, 30);
  assert.deepEqual([curve[0], curve[10], curve[29]], [[0, 120], [10, 140], [29, 170]]);

  const text = callTool(db, 'get_workouts', { days: 3650, details: true });
  assert.match(text, /^date,start,type,minutes,strength,source,energy_kcal,distance_m,avg_hr,max_hr,elevation_m,moderate_min,vigorous_min,hr_curve,more\n/);
  assert.match(text, /2026-12-04,07:00,Running,30,no,garmin,,,143,170,,10,10,0:120 1:120 /);
  assert.match(text, /moderate_min is minutes at 64 to 77% of maximum heart rate/);

  assert.equal(workoutDetail(db, { start: epoch(at(9)) }), null);
  assert.equal(workoutDetail(db, {}).start, epoch(at(7)), 'without a start it is the most recent workout');
  assert.throws(() => workoutDetail(db, { start: 'yesterday' }), /epoch seconds/);
});

test('a heart rate curve never has more than 60 points', () => {
  const start = epoch(at(7));
  const threeHours = Array.from({ length: 180 * 12 }, (_, i) => ({ start: start + i * 5, value: 100 + (i % 50) }));
  const curve = heartCurve(threeHours, start, start + 180 * 60);
  assert.ok(curve.length > 50 && curve.length <= 60, `${curve.length}`);
  assert.deepEqual(curve[0], [0, Math.round((100 + 135) / 2)]);
  assert.equal(curve.at(-1)[0], 177);
});

test("the source's own average and maximum heart rate take precedence over the readings", () => {
  const db = openDb(':memory:');
  setProfile(db, { max_hr: 200 });
  run(db, { avg_hr: 151, max_hr: 174 });
  const { heart } = workoutDetail(db, { start: epoch(at(7)) });
  assert.deepEqual([heart.avg_hr, heart.max_hr, heart.hr_from], [151, 174, 'source']);
  // The zones and the curve still come from the readings: the source sent neither.
  assert.deepEqual([heart.moderate_min, heart.vigorous_min, heart.curve.length], [10, 10, 30]);
  assert.match(callTool(db, 'get_workouts', { days: 3650, details: true }), /Running,30,no,garmin,,,151,174,,10,10,/);
});

test('without a known maximum heart rate a workout has no zones', () => {
  const db = openDb(':memory:');
  run(db);
  const { heart } = workoutDetail(db, { start: epoch(at(7)) });
  assert.deepEqual([heart.avg_hr, heart.max_hr, heart.curve.length], [143, 170, 30]);
  assert.equal('moderate_min' in heart || 'vigorous_min' in heart || 'max_hr_used' in heart, false);

  // And a workout without any heart rate has only what the source sent.
  send(db, { workouts: [{ type: 'Yoga', start: at(18), end: at(18, 45), id: 'yoga' }] }, 'garmin');
  assert.deepEqual(workoutDetail(db, { start: epoch(at(18)) }).heart, { avg_hr: null, max_hr: null, hr_from: null, readings: 0 });
});

test('statistics over a period add up per type', () => {
  const db = openDb(':memory:');
  send(db, {
    samples: [{ metric: 'heart_rate', start: at(7, 10, '03'), value: 130, source: 'Watch' }, { metric: 'heart_rate', start: at(7, 20, '03'), value: 150, source: 'Watch' }],
    workouts: [
      { type: 'Running', start: at(7, 0, '02'), end: at(8, 0, '02'), id: 'r1', distance_m: 10000, energy_kcal: 600, avg_hr: 150 },
      { type: 'Running', start: at(7, 0, '03'), end: at(7, 30, '03'), id: 'r2', distance_m: 5000 },
      { type: 'Yoga', start: at(18, 0, '03'), end: at(18, 45, '03'), id: 'y1' },
      { type: 'Traditional Strength Training', start: at(17), end: at(17, 50), id: 's1', energy_kcal: 250, avg_hr: 110 },
    ],
  }, 'garmin');
  const stats = workoutStats(db, { from: '2026-12-01', to: '2026-12-04' });
  assert.deepEqual(stats.types, [
    { type: 'Running', strength: false, sessions: 2, minutes: 90, distance_m: 15000, energy_kcal: 600, longest_min: 60, highest_avg_hr: 150 },
    { type: 'Traditional Strength Training', strength: true, sessions: 1, minutes: 50, distance_m: null, energy_kcal: 250, longest_min: 50, highest_avg_hr: 110 },
    { type: 'Yoga', strength: false, sessions: 1, minutes: 45, distance_m: null, energy_kcal: null, longest_min: 45, highest_avg_hr: null },
  ]);
  assert.deepEqual(stats.total, { sessions: 4, minutes: 185, distance_m: 15000, energy_kcal: 850, longest_min: 60, highest_avg_hr: 150 });
  assert.deepEqual(stats.longest, { day: '2026-12-02', type: 'Running', minutes: 60 });
  assert.deepEqual(stats.highest_avg_hr, { day: '2026-12-02', type: 'Running', avg_hr: 150 });
  // The second run sent no average: it comes from the two readings inside it.
  assert.equal(workoutStats(db, { from: '2026-12-03', to: '2026-12-03' }).types.find((t) => t.type === 'Running').highest_avg_hr, 140);

  const text = callTool(db, 'get_workouts', { days: 3650, summary: true });
  assert.match(text, /type,strength,sessions,minutes,distance_m,energy_kcal,longest_min,highest_avg_hr\nRunning,no,2,90,15000,600,60,150\n/);
  assert.match(text, /\nall,,4,185,15000,850,60,150\nLongest session: Running on 2026-12-02, 60 min\.\nHighest average heart rate: 150 bpm, Running on 2026-12-02\.$/);
  assert.deepEqual(workoutStats(db, { from: '2026-11-01', to: '2026-11-02' }).types, []);
});

const NIGHT = [
  { metric: 'sleep', start: at(23, 0, '03'), end: at(3), value: 'core', source: 'Watch', id: 'n1' },
  { metric: 'sleep', start: at(3), end: at(7), value: 'deep', source: 'Watch', id: 'n2' },
];
const NAP = { metric: 'sleep', start: at(14), end: at(14, 40), value: 'asleep', source: 'Watch', id: 'nap' };

test('a nap is told apart while the total of the day stays what it was', () => {
  const db = openDb(':memory:');
  send(db, { samples: NIGHT });
  const sleepValues = () => Object.fromEntries(db.all("SELECT metric, value FROM daily WHERE day = '2026-12-04' AND metric LIKE 'sleep_%' ORDER BY metric").map((r) => [r.metric, r.value]));
  // A night without a nap has no nap value at all, so nothing is added to days that had none.
  assert.deepEqual(sleepValues(), { sleep_awake_min: 0, sleep_deep_min: 240, sleep_min: 480, sleep_onset: -60, sleep_rem_min: 0, sleep_wake: 420 });

  send(db, { samples: [NAP] });
  // sleep_min is all sleep of the day, the nap included, as it was before naps were told apart;
  // onset and wake are still those of the night.
  assert.deepEqual(sleepValues(), { sleep_awake_min: 0, sleep_deep_min: 240, sleep_min: 520, sleep_nap_min: 40, sleep_onset: -60, sleep_rem_min: 0, sleep_wake: 420 });

  assert.equal(sleepNights(db, { from: '2026-12-04', to: '2026-12-04' }).nights[0].nap_min, 40);
  const text = callTool(db, 'get_sleep', { from: '2026-12-04', to: '2026-12-04' });
  assert.match(text, /\nday,sleep_min,deep_min,rem_min,awake_min,nap_min,onset,wake,/);
  assert.match(text, /\n2026-12-04,520,240,0,0,40,23:00,07:00/);
  assert.equal(readings(db, { metrics: ['sleep_nap_min', 'sleep_min'], from: '2026-12-04', to: '2026-12-04' }).rows[0].sleep_nap_min, 40);

  // The nap is removed at the source: its day value goes with it.
  send(db, { deleted: ['nap'] });
  assert.equal(dayValue(db, '2026-12-04', 'sleep_nap_min'), undefined);
  assert.equal(dayValue(db, '2026-12-04', 'sleep_min'), 480);
});

test('only short sleep in the daytime is a nap', () => {
  const stage = (start, end, value = 1) => ({ start: epoch(start), end: epoch(end), tz: 60, value, source: 'Watch' });
  const night = stage(at(23, 0, '03'), at(5));
  const nap = (...blocks) => summarizeNight('2026-12-04', [night, ...blocks]).sleep_nap_min;
  assert.equal(nap(stage(at(13), at(13, 25)), stage(at(16), at(16, 20))), 45, 'two naps add up');
  assert.equal(nap(stage(at(6, 30), at(8))), undefined, 'back to sleep in the early morning is the night going on');
  assert.equal(nap(stage(at(8, 30), at(9, 30))), undefined, 'a block that starts before 09:00 is not a nap');
  assert.equal(nap(stage(at(19, 30), at(20, 30))), undefined, 'nor one that ends after 20:00');
  assert.equal(nap(stage(at(12), at(15, 30))), undefined, 'nor three hours or more');
  // Sleeping in the daytime only, after a night shift: the main block is never a nap.
  assert.equal(summarizeNight('2026-12-04', [stage(at(10), at(12))]).sleep_nap_min, undefined);
});

test('naps in nights that were already stored are worked out once', () => {
  const db = openDb(':memory:');
  send(db, { samples: [...NIGHT, NAP] });
  const before = db.all("SELECT metric, value FROM daily WHERE metric != 'sleep_nap_min' ORDER BY metric");
  // As a database from before this version: the readings are there, the nap value is not.
  db.run("DELETE FROM daily WHERE metric = 'sleep_nap_min'");
  assert.deepEqual([...napBackfillSteps(db)], [1]);
  assert.equal(dayValue(db, '2026-12-04', 'sleep_nap_min'), 40);
  assert.deepEqual(db.all("SELECT metric, value FROM daily WHERE metric != 'sleep_nap_min' ORDER BY metric"), before);
  assert.deepEqual([...napBackfillSteps(db)], []);
});

const MEAL = { category: 'meal', type: 'lunch', start: at(12, 30), id: 'meal-1', source: 'Health', details: { food: 'Lentil soup', dietary_energy_consumed_kcal: 420, dietary_protein_g: 24 } };
const FLOW = { category: 'menstrual_cycle', type: 'menstrual_flow', start: at(0), end: at(23, 59), id: 'flow-1', source: 'Health', details: { value: 3, label: 'medium', cycle_start: true } };

test('get_events shows meals and the cycle with their details', () => {
  const db = openDb(':memory:');
  send(db, { events: [MEAL, FLOW] }, 'iPhone');
  assert.equal(TOOLS.length, 7);
  assert.deepEqual(Object.keys(TOOLS.find((t) => t.name === 'get_events').inputSchema.properties), ['category', 'days', 'end']);

  const meals = callTool(db, 'get_events', { category: 'meal', days: 7, end: '2026-12-04' });
  assert.match(meals, /^2026-11-28 to 2026-12-04, events of category meal\./);
  assert.match(meals, /\nday,start,end,category,type,provider,final,details\n2026-12-04,2026-12-04 12:30,2026-12-04 12:30,meal,lunch,iPhone,yes,"\{""food"":""Lentil soup"",""dietary_energy_consumed_kcal"":420,""dietary_protein_g"":24\}"$/);

  const all = events(db, { days: 7, end: '2026-12-04' });
  assert.deepEqual(all.events.map((e) => [e.category, e.type]), [['menstrual_cycle', 'menstrual_flow'], ['meal', 'lunch']]);
  assert.deepEqual(all.events[0].details, { value: 3, label: 'medium', cycle_start: true });
  assert.deepEqual([all.total, all.capped, all.categories], [2, false, ['meal', 'menstrual_cycle']]);

  assert.match(callTool(db, 'get_events', { category: 'sleep', days: 7, end: '2026-12-04' }), /^No events of category sleep between 2026-11-28 and 2026-12-04\. Categories that have events: meal, menstrual_cycle\.$/);
  assert.throws(() => callTool(db, 'get_events', { category: 'Robert); DROP' }), RangeError);

  // An entry removed in Apple Health is removed here, like any other record.
  send(db, { deleted: ['flow-1'] }, 'iPhone');
  assert.deepEqual(events(db, { days: 7, end: '2026-12-04' }).events.map((e) => e.category), ['meal']);
});

test('more events than fit are cut to the newest, over MCP and REST', async () => {
  const s = await boot();
  try {
    const many = Array.from({ length: 510 }, (_, i) => ({ category: 'meal', type: 'snack', start: at(8 + Math.floor(i / 60), i % 60, pad(1 + Math.floor(i / 255)), '11'), id: `snack-${i}`, details: { n: i } }));
    send(s.db, { events: [...many, MEAL] }, 'iPhone');

    const text = callTool(s.db, 'get_events', { category: 'meal', days: 60, end: '2026-12-04' });
    assert.equal(text.split('\n').length, 2 + 500 + 1);
    assert.match(text, /\nShowing the newest 500 of 511 events, from 2026-11-01 on\. To see the others, ask for fewer days, an earlier end, or one category\.$/);
    assert.match(text, /Lentil soup/);

    const read = await s.bearer('read', 'Agent');
    const got = await s.call('/api/events?category=meal&from=2026-11-01&to=2026-12-04', { headers: read });
    assert.equal(got.status, 200);
    assert.deepEqual([got.json.events.length, got.json.total, got.json.capped], [500, 511, true]);
    assert.deepEqual(got.json.events.at(-1).details, MEAL.details);
    assert.deepEqual(got.json.events[0].details, { n: 11 }, 'the oldest eleven are the ones left out');
    assert.equal((await s.call('/api/events?category=Meal%20Plan', { headers: read })).status, 400);
  } finally {
    s.close();
  }
});

// Two providers on one day. Fitbit also has a connection of its own, which must survive.
function twoProviders(db) {
  setProfile(db, { max_hr: 200 });
  const band = { type: 'band', model: 'Charge 6' };
  send(db, {
    samples: [
      { metric: 'steps', start: at(8), end: at(9), value: 1000, source: 'Charge', device: band },
      { metric: 'weight', start: at(7), value: 80, source: 'Aria', device: { type: 'scale', model: 'Aria Air' } },
      ...Array.from({ length: 5 }, (_, i) => ({ metric: 'heart_rate', start: at(8, i), value: 150, source: 'Charge', device: band })),
    ],
    workouts: [{ type: 'Walking', start: at(8), end: at(9), id: 'walk', source: 'Charge', device: band }],
    events: [{ category: 'sleep', type: 'main', start: at(23, 0, '03'), end: at(7), id: 'night', source: 'Charge', device: band }],
    daily: [{ day: '2026-12-04', metric: 'steps', value: 1010, source: 'Charge', device: band }],
    scores: [{ day: '2026-12-04', category: 'readiness', value: 71, source: 'Charge', device: band }],
  }, 'fitbit');
  send(db, {
    samples: [{ metric: 'steps', start: at(10), end: at(11), value: 500, source: 'Forerunner' }, { metric: 'weight', start: at(6), value: 79, source: 'Index' }],
    workouts: [{ type: 'Running', start: at(18), end: at(18, 30), id: 'run', source: 'Forerunner' }],
    events: [MEAL],
  }, 'garmin');
  db.run("INSERT INTO connections (provider, account, connected) VALUES ('fitbit', 'me@example.com', ?)", NOW);
}

test('forgetting one provider works its day values out again and leaves the other alone', () => {
  const db = openDb(':memory:');
  twoProviders(db);
  assert.deepEqual([dayValue(db, '2026-12-04', 'steps'), dayValue(db, '2026-12-04', 'weight'), dayValue(db, '2026-12-04', 'intensity_min')], [1500, 80, 5]);
  const garmin = () => ['samples', 'workouts', 'events', 'sync_runs', 'raw'].map((t) => count(db, t, t === 'samples' || t === 'sync_runs' || t === 'raw' ? "provider = 'garmin'" : "source_id IN (SELECT id FROM sources WHERE provider = 'garmin')"));
  const before = garmin();
  assert.deepEqual(before, [2, 1, 1, 1, 1]);

  const done = forgetSource(db, { provider: 'fitbit' });
  assert.deepEqual(done.removed, { samples: 7, workouts: 1, events: 1, provider_daily: 1, provider_scores: 1, sync_runs: 1, raw: 1, sources: 2 });
  assert.equal(done.recomputed_days, 1);
  assert.match(done.kept, /connection and the send link of this provider are left alone/);

  // Steps are Garmin's alone now, the weight is Garmin's weigh-in, and no heart rate is left to count minutes from.
  assert.deepEqual([dayValue(db, '2026-12-04', 'steps'), dayValue(db, '2026-12-04', 'weight'), dayValue(db, '2026-12-04', 'intensity_min')], [500, 79, undefined]);
  assert.deepEqual(garmin(), before);
  assert.deepEqual(db.all('SELECT DISTINCT provider FROM sources').map((r) => r.provider), ['garmin']);
  assert.deepEqual([count(db, 'samples', "provider = 'fitbit'"), count(db, 'provider_daily'), count(db, 'provider_scores'), count(db, 'sync_runs', "provider = 'fitbit'"), count(db, 'raw', "provider = 'fitbit'")], [0, 0, 0, 0, 0]);
  assert.equal(db.get("SELECT account FROM connections WHERE provider = 'fitbit'").account, 'me@example.com');

  assert.throws(() => forgetSource(db, { provider: 'fitbit' }), /Nothing is stored from "fitbit"\. Providers here: garmin/);
  assert.throws(() => forgetSource(db, {}), RangeError);
});

test('forgetting one device of a provider keeps its other devices', () => {
  const db = openDb(':memory:');
  twoProviders(db);
  const scale = db.get("SELECT id FROM sources WHERE provider = 'fitbit' AND name = 'Aria'").id;
  const done = forgetSource(db, { provider: 'fitbit', source_id: scale });
  assert.deepEqual(done.removed, { samples: 1, workouts: 0, events: 0, provider_daily: 0, provider_scores: 0, sources: 1 });
  assert.match(done.kept, /payloads and the delivery log are kept per provider/);
  assert.deepEqual([dayValue(db, '2026-12-04', 'weight'), dayValue(db, '2026-12-04', 'steps'), dayValue(db, '2026-12-04', 'intensity_min')], [79, 1500, 5]);
  assert.equal(count(db, 'sync_runs', "provider = 'fitbit'"), 1);
  assert.throws(() => forgetSource(db, { provider: 'garmin', source_id: scale }), /garmin has no source with id/);
});

test('the new read routes refuse a write token, and removing data belongs to the owner', async () => {
  const s = await boot();
  try {
    twoProviders(s.db);
    const write = await s.bearer('write', 'iPhone');
    const read = await s.bearer('read', 'Agent');
    for (const path of ['/api/events', '/api/workouts/stats?from=2026-12-01&to=2026-12-04', `/api/workouts/detail?start=${epoch(at(8))}&type=Walking`]) {
      assert.equal((await s.call(path)).status, 401, path);
      assert.equal((await s.call(path, { headers: write })).status, 403, path);
      assert.equal((await s.call(path, { headers: read })).status, 200, path);
    }
    const detail = (await s.call(`/api/workouts/detail?start=${epoch(at(8))}`, { headers: read })).json;
    assert.deepEqual([detail.type, detail.heart.avg_hr, detail.heart.vigorous_min, detail.heart.curve.length], ['Walking', 150, 0, 5]);
    assert.equal((await s.call('/api/workouts/detail?start=1', { headers: read })).status, 404);
    assert.equal((await s.call('/api/workouts/detail?start=soon', { headers: read })).status, 400);
    assert.equal((await s.call('/api/workouts/stats?from=2026-12-01&to=2026-12-04', { headers: read })).json.total.sessions, 2);

    // Removing data: not for a source, not for an agent, not from another site.
    for (const [path, method, body] of [['/api/retention/apply', 'POST', {}], ['/api/sources/data', 'DELETE', { provider: 'fitbit' }]]) {
      assert.equal((await s.call(path, { method, body })).status, 401, path);
      assert.equal((await s.call(path, { method, body, headers: write })).status, 403, path);
      assert.equal((await s.call(path, { method, body, headers: read })).status, 403, path);
      assert.equal((await s.owner(path, { method, body, headers: { origin: 'https://elsewhere.example' } })).status, 403, path);
    }
    assert.equal(count(s.db, 'samples', "provider = 'fitbit'"), 7);

    const unset = await s.owner('/api/retention/apply', { method: 'POST', body: {} });
    assert.deepEqual([unset.status, unset.json.applied, unset.json.retention.last_run], [200, false, null]);
    assert.equal((await s.owner('/api/retention', { method: 'PUT', body: { days: 30 } })).status, 200);
    const applied = await s.owner('/api/retention/apply', { method: 'POST', body: {} });
    assert.deepEqual([applied.status, applied.json.applied, applied.json.retention.days, applied.json.retention.removed_total], [200, true, 30, 0]);
    const health = (await s.owner('/api/health')).json;
    assert.deepEqual([health.retention.days, health.retention.last_run != null, health.retention.removed.samples], [30, true, 0]);
    assert.ok(health.jobs.some((j) => j.name === 'apply retention' && j.status === 'done'));

    const forgot = await s.owner('/api/sources/data', { method: 'DELETE', body: { provider: 'fitbit' } });
    assert.deepEqual([forgot.status, forgot.json.removed.samples, forgot.json.recomputed_days], [200, 7, 1]);
    assert.equal((await s.owner('/api/sources/data', { method: 'DELETE', body: { provider: 'nobody' } })).status, 400);
    assert.equal((await s.owner('/api/sources/data', { method: 'DELETE', body: {} })).status, 400);
  } finally {
    s.close();
  }
});

test('the health report says when retention has stopped running', async () => {
  const s = await boot();
  try {
    s.db.setSetting('retention_days', 365);
    applyRetention(s.db, { now: Date.now() / 1000 - 5 * 86400 });
    const late = (await s.owner('/api/health')).json;
    assert.ok(late.problems.some((p) => /kept for 365 days, but nothing has been removed for 5 days/.test(p)), `${late.problems}`);
    applyRetention(s.db);
    assert.equal((await s.owner('/api/health')).json.problems.some((p) => /nothing has been removed/.test(p)), false);
  } finally {
    s.close();
  }
});

test('the command line applies retention and forgets a provider only with --yes', async () => {
  const s = await boot();
  try {
    const CLI = fileURLToPath(new URL('../hale.js', import.meta.url));
    const hale = (...args) =>
      new Promise((resolve) => {
        execFile(process.execPath, ['--disable-warning=ExperimentalWarning', CLI, ...args], { env: { PATH: process.env.PATH, HALE_URL: s.base, OWNER_KEY } }, (error, stdout, stderr) => resolve({ code: error ? error.code : 0, out: stdout, err: stderr }));
      });
    oldAndNew(s.db);
    send(s.db, { samples: [{ metric: 'steps', start: at(10), end: at(11), value: 500, source: 'Forerunner' }] }, 'garmin');

    assert.match((await hale('retention')).out, /^Everything is kept\. Nothing is removed while no number of days is set\.\n$/);
    assert.match((await hale('retention', '--apply')).out, /^Everything is kept\./);
    assert.equal(count(s.db, 'samples'), 16);

    const set = await hale('retention', '90');
    assert.match(set.out, /kept for 90 days\. What is older is removed once a day; the day values stay\.\nNothing has been removed yet\. To do it now: node hale retention --apply\n$/);
    const applied = await hale('retention', '--apply');
    assert.match(applied.out, /\nRemoved now: 13 samples, 1 workouts, 1 events, 1 provider_daily, 1 provider_scores, 1 sync_runs, 1 raw \(everything before \d{4}-\d\d-\d\d\)\.\n$/);
    assert.equal(dayValue(s.db, '2026-06-01', 'steps'), 4000);
    assert.equal(JSON.parse((await hale('retention', '--json')).out).removed.samples, 13);
    assert.match((await hale('help')).out, /retention \[days\|forever\] \[--apply\]/);

    const asked = await hale('forget', 'fitbit');
    assert.notEqual(asked.code, 0);
    assert.match(asked.err + asked.out, /This deletes everything fitbit delivered.*To go ahead: node hale forget fitbit --yes/);
    assert.equal(count(s.db, 'samples', "provider = 'fitbit'"), 2);
    const done = await hale('forget', 'fitbit', '--yes');
    assert.match(done.out, /^Removed from fitbit: 2 samples, 1 workouts, 1 events, 1 sync_runs, 1 raw, 2 sources\. 1 day worked out again\.\nThe connection and the send link of this provider are left alone/);
    assert.equal(dayValue(s.db, '2026-12-04', 'steps'), 500);
  } finally {
    s.close();
  }
});
