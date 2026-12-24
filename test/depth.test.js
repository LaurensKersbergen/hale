import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDb, SCHEMA_VERSION } from '../src/db.js';
import { createAuth } from '../src/auth.js';
import { createApp } from '../src/app.js';
import { ingest } from '../src/ingest.js';
import { eraseData } from '../src/archive.js';
import { napBackfillSteps, summarizeNight } from '../src/aggregate.js';
import { setProfile } from '../src/intensity.js';
import { startJob } from '../src/jobs.js';
import { callTool, TOOLS } from '../src/mcp.js';
import { EVENTS_BUDGET_BYTES, events, readings, sleepNights } from '../src/read.js';
import { replay } from '../src/replay.js';
import { applyRetention, forgetSource, frozenStatus, retentionStatus, retentionSteps, setRetention } from '../src/retention.js';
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
  setRetention(db, 90, { confirm: true });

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
  setRetention(db, 90, { confirm: true });
  applyRetention(db, { now: NOW });
  assert.deepEqual([count(db, 'sync_runs'), count(db, 'raw')], [1, 1]);
});

test('the daily round of housekeeping starts retention only when it is set', () => {
  const db = openDb(':memory:');
  const started = [];
  const start = (name, steps) => (started.push(name), [...steps]);
  upkeep(db, start);
  assert.deepEqual(started, ['nights in stored readings']);
  setRetention(db, 365, { confirm: true });
  upkeep(db, start);
  assert.deepEqual(started, ['nights in stored readings', 'apply retention']);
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
  assert.deepEqual(sleepValues(), { sleep_awake_min: 0, sleep_core_min: 240, sleep_deep_min: 240, sleep_min: 480, sleep_night_min: 480, sleep_onset: -60, sleep_rem_min: 0, sleep_wake: 420 });

  send(db, { samples: [NAP] });
  // sleep_min is all sleep of the day, the nap included, as it was before naps were told apart;
  // onset and wake are still those of the night.
  assert.deepEqual(sleepValues(), { sleep_awake_min: 0, sleep_core_min: 240, sleep_deep_min: 240, sleep_min: 520, sleep_nap_min: 40, sleep_night_min: 480, sleep_onset: -60, sleep_rem_min: 0, sleep_wake: 420 });

  assert.equal(sleepNights(db, { from: '2026-12-04', to: '2026-12-04' }).nights[0].nap_min, 40);
  const text = callTool(db, 'get_sleep', { from: '2026-12-04', to: '2026-12-04' });
  assert.match(text, /\nday,night_min,sleep_min,deep_min,rem_min,awake_min,nap_min,onset,wake,/);
  assert.match(text, /\n2026-12-04,480,520,240,0,0,40,23:00,07:00/);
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

test('core sleep is what the source staged as core, and is in no default table', () => {
  const db = openDb(':memory:');
  send(db, { samples: [...NIGHT, NAP] });
  // The nap was not staged: it is in the total, and in none of the stages.
  const range = { from: '2026-12-04', to: '2026-12-04' };
  const [night] = sleepNights(db, range).nights;
  assert.deepEqual([night.sleep_min, night.core_min, night.deep_min, night.rem_min, night.nap_min], [520, 240, 240, 0, 40]);
  assert.deepEqual(readings(db, { metrics: ['sleep_core_min'], ...range }).rows, [{ day: '2026-12-04', sleep_core_min: 240 }]);
  assert.ok(!readings(db, range).columns.includes('sleep_core_min'));
  assert.doesNotMatch(callTool(db, 'get_metrics', { days: 3650 }), /sleep_core_min/);
  // It goes when the night goes.
  send(db, { deleted: ['n1', 'n2', 'nap'] });
  assert.equal(dayValue(db, '2026-12-04', 'sleep_core_min'), undefined);
});

test('core sleep in nights that were already stored is worked out once, but never for a frozen night', () => {
  const db = openDb(':memory:');
  // An hour of core sleep before each night's seven hours of unstaged sleep.
  oldNights(db, NOW, (t) => [{ metric: 'sleep', start: t - 3600, end: t, value: 'core', source: 'Watch' }]);
  const complete = allDaily(db);
  // As a database from the version before: naps are done, core sleep is not there.
  const asBefore = () => {
    db.run("DELETE FROM daily WHERE metric = 'sleep_core_min'");
    db.setSetting('derived_naps', 2);
  };
  asBefore();
  for (const _ of napBackfillSteps(db)) void _;
  assert.deepEqual(allDaily(db), complete);

  // Now retention has frozen every night and removed some readings, and is not done. Fifty
  // nights have lost readings, so core sleep worked out now would be too little, or nothing.
  asBefore();
  const before = allDaily(db);
  setRetention(db, 30, { confirm: true });
  const run = retentionSteps(db, { now: NOW, slice: 50 });
  assert.equal(run.next().value, 50);
  for (const _ of napBackfillSteps(db)) void _;
  assert.deepEqual(allDaily(db), before);
  assert.equal(count(db, 'daily', "metric = 'sleep_core_min'"), 0);
  // Such a night says it is not known, which is not the same as no core sleep.
  const { day } = db.get('SELECT day FROM daily ORDER BY day LIMIT 1');
  const [night] = sleepNights(db, { from: day, to: day }).nights;
  assert.deepEqual([night.sleep_min, night.core_min], [480, null]);
});

test('onset_at and wake_at say on which day a night began and ended', () => {
  const db = openDb(':memory:');
  send(db, {
    samples: [
      ...NIGHT,
      // To bed after midnight, on a phone in New York.
      { metric: 'sleep', start: '2026-12-02T00:20:00-05:00', end: '2026-12-02T07:05:00-05:00', value: 'asleep', source: 'Watch' },
      // Up before midnight and rounded to it: 23:59:40 is 00:00 of the next day in both.
      { metric: 'sleep', start: '2026-11-30T23:59:40+01:00', end: '2026-12-01T06:00:00+01:00', value: 'asleep', source: 'Watch' },
    ],
  });
  const { nights } = sleepNights(db, { from: '2026-12-01', to: '2026-12-04' });
  assert.deepEqual(nights.map((n) => [n.day, n.onset, n.onset_at, n.wake, n.wake_at]), [
    ['2026-12-01', '00:00', '2026-12-01 00:00', '06:00', '2026-12-01 06:00'],
    ['2026-12-02', '00:20', '2026-12-02 00:20', '07:05', '2026-12-02 07:05'],
    ['2026-12-04', '23:00', '2026-12-03 23:00', '07:00', '2026-12-04 07:00'],
  ]);
});

test('/api/workouts lists a range, and with details what each session holds', async () => {
  const s = await boot();
  try {
    send(s.db, {
      samples: Array.from({ length: 30 }, (_, i) => ({ metric: 'heart_rate', start: at(7, i), value: 140 + (i % 2) * 20, source: 'Watch' })),
      workouts: [
        { type: 'Running', start: at(7), end: at(7, 30), source: 'Watch', details: { distance_m: 5200 } },
        { type: 'Cycling', start: at(9, 0, '02'), end: at(10, 0, '02'), source: 'Watch', details: { avg_hr: 121, max_hr: 150 } },
        { type: 'Walking', start: at(9, 0, '20', '11'), end: at(9, 30, '20', '11'), source: 'Watch' },
      ],
    }, 'watch');
    const headers = await s.bearer('read', 'Website');
    const get = async (query) => (await s.call(`/api/workouts?${query}`, { headers })).json;

    // Without details the answer is what it was.
    const plain = await get('from=2026-12-01&to=2026-12-04');
    assert.deepEqual(plain, {
      from: '2026-12-01',
      to: '2026-12-04',
      workouts: [
        { day: '2026-12-02', start_time: '09:00', type: 'Cycling', strength: false, minutes: 60 },
        { day: '2026-12-04', start_time: '07:00', type: 'Running', strength: false, minutes: 30 },
      ],
    });
    assert.deepEqual(await get('from=2026-12-01&to=2026-12-04&details=false'), plain);

    const [ride, run] = (await get('from=2026-12-01&to=2026-12-04&details=true')).workouts;
    // The ride has the source's own numbers, the run what its heart rate readings show.
    assert.deepEqual([ride.heart.avg_hr, ride.heart.max_hr, ride.heart.hr_from], [121, 150, 'source']);
    assert.deepEqual([run.heart.avg_hr, run.heart.max_hr, run.heart.hr_from, run.details.distance_m], [150, 160, 'readings', 5200]);
    assert.deepEqual([run.start, run.end, run.start_time, run.source], [epoch(at(7)), epoch(at(7, 30)), '07:00', 'watch']);

    const refused = await s.call('/api/workouts?from=soon', { headers });
    assert.deepEqual([refused.status, refused.json.error], [400, 'from must be a date as YYYY-MM-DD']);
    // Days back from today still works, and is two weeks unless asked otherwise.
    const two = await get('');
    assert.equal(Math.round((Date.parse(two.to) - Date.parse(two.from)) / 86400000), 13);
    const hundred = await get('days=100');
    assert.equal(Math.round((Date.parse(hundred.to) - Date.parse(hundred.from)) / 86400000), 99);
  } finally {
    s.close();
  }
});

const MEAL = { category: 'meal', type: 'lunch', start: at(12, 30), id: 'meal-1', source: 'Health', details: { food: 'Lentil soup', dietary_energy_consumed_kcal: 420, dietary_protein_g: 24 } };
const FLOW = { category: 'menstrual_cycle', type: 'menstrual_flow', start: at(0), end: at(23, 59), id: 'flow-1', source: 'Health', details: { value: 3, label: 'medium', cycle_start: true } };

test('get_events shows meals and the cycle with their details', () => {
  const db = openDb(':memory:');
  send(db, { events: [MEAL, FLOW] }, 'iPhone');
  assert.equal(TOOLS.length, 16);
  assert.deepEqual(Object.keys(TOOLS.find((t) => t.name === 'get_events').inputSchema.properties), ['category', 'days', 'from', 'to', 'end']);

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
    assert.match(text, /\nShowing the newest 500 of 511 events, from 2026-11-01 on\. To see the others, ask for fewer days, an earlier to, or one category\.$/);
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
    assert.equal((await s.owner('/api/retention', { method: 'PUT', body: { days: 30, confirm: true } })).status, 200);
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
    setRetention(s.db, 365, { confirm: true });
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

    const set = await hale('retention', '90', '--yes');
    assert.match(set.out, /kept for 90 days\. What is older is removed once a day; the day values stay\.\nNothing has been removed yet\. To do it now: node hale retention --apply\n$/);
    const applied = await hale('retention', '--apply');
    assert.match(applied.out, /\nRemoved now: 13 samples, 1 workouts, 1 events, 1 provider_daily, 1 provider_scores, 1 sync_runs, 1 raw \(everything before \d{4}-\d\d-\d\d\)\.\n$/);
    assert.equal(dayValue(s.db, '2026-06-01', 'steps'), 4000);
    assert.equal(JSON.parse((await hale('retention', '--json')).out).removed.samples, 13);
    assert.match((await hale('help', 'retention')).out, /retention \[days\|forever\] \[--apply\]/);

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

// --- days that retention has frozen ---------------------------------------------------------

const allDaily = (db) => db.all('SELECT day, metric, value FROM daily ORDER BY day, metric');
// Two hundred nights and days with heart rate, the newest sixty days old, as epoch seconds
// counted back from the given moment.
function oldNights(db, now, extra = () => []) {
  const samples = [];
  for (let d = 0; d < 200; d++) {
    const t = Math.floor(now) - (60 + d) * 86400;
    samples.push({ metric: 'sleep', start: t, end: t + 7 * 3600, value: 'asleep', source: 'Watch' }, ...extra(t));
  }
  send(db, { samples }, 'watch', now - 50 * 86400);
}

test('a job that works through days in slices leaves the days retention removed in between alone', () => {
  const db = openDb(':memory:');
  setProfile(db, { max_hr: 180 });
  oldNights(db, NOW, (t) => [{ metric: 'heart_rate', start: t, value: 150, source: 'Watch' }]);
  const before = allDaily(db);
  assert.deepEqual([count(db, 'daily', "metric = 'sleep_min'"), count(db, 'daily', "metric = 'intensity_min'")], [200, 200]);
  setRetention(db, 30, { confirm: true });

  // Both jobs list their days first. Retention then removes every reading before they go on.
  db.setSetting('derived_naps', 0);
  const naps = napBackfillSteps(db);
  let recount = null;
  setProfile(db, { max_hr: 185 }, { later: (steps) => (recount = steps) });
  assert.equal(naps.next().value, 40);
  assert.equal(recount.next().value, 40);
  assert.equal(applyRetention(db, { now: NOW }).removed.samples, 400);
  for (const _ of naps) void _;
  for (const _ of recount) void _;

  // Not one day value is lost or changed: the days are frozen.
  assert.deepEqual(allDaily(db), before);
});

test('the day is frozen from the first slice of a retention run, not from its end', () => {
  const db = openDb(':memory:');
  oldNights(db, NOW);
  const before = allDaily(db);
  setRetention(db, 30, { confirm: true });
  // The nap job lists its two hundred days and does the first forty.
  db.setSetting('derived_naps', 0);
  const naps = napBackfillSteps(db);
  assert.equal(naps.next().value, 40);
  const run = retentionSteps(db, { now: NOW, slice: 50 });
  assert.equal(run.next().value, 50);
  // Halfway: fifty nights are gone, the run has not recorded anything yet.
  assert.equal(retentionStatus(db).last_run, null);
  for (const _ of naps) void _;
  assert.deepEqual(allDaily(db), before);
  for (const _ of run) void _;
  assert.deepEqual([count(db, 'samples'), allDaily(db).length], [0, before.length]);
});

test('jobs run one at a time, in the order they were started', async () => {
  const order = [];
  const steps = function* (name, fail = false) {
    for (let i = 0; i < 3; i++) {
      order.push(`${name}${i}`);
      if (fail && i === 1) throw new Error('stopped');
      yield 1;
    }
  };
  const a = startJob('a', steps('a'));
  const b = startJob('b', steps('b', true));
  const c = startJob('c', steps('c'));
  assert.deepEqual([a.status, b.status, c.status], ['running', 'waiting', 'waiting']);
  await Promise.all([a.finished, b.finished, c.finished]);
  assert.deepEqual(order, ['a0', 'a1', 'a2', 'b0', 'b1', 'c0', 'c1', 'c2']);
  // A job that fails does not hold up the ones behind it.
  assert.deepEqual([a.status, b.status, c.status], ['done', 'failed', 'done']);
});

test('housekeeping for real: telling naps apart and retention together lose no day value', async () => {
  const db = openDb(':memory:');
  const now = Date.now() / 1000;
  setProfile(db, { max_hr: 180 });
  oldNights(db, now, (t) => [{ metric: 'heart_rate', start: t, value: 150, source: 'Watch' }]);
  const before = allDaily(db);
  assert.equal(count(db, 'daily', "metric = 'sleep_min'"), 200);
  setRetention(db, 30, { confirm: true });
  db.setSetting('derived_naps', 0);

  // As after an upgrade: the nap job and retention from the daily round, and a recount of the
  // active minutes because the profile changed, all asked for at the same moment.
  const jobs = upkeep(db);
  setProfile(db, { max_hr: 185 }, { later: (steps) => jobs.push(startJob('count active minutes again', steps)) });
  assert.deepEqual(jobs.map((j) => j.name), ['nights in stored readings', 'apply retention', 'count active minutes again']);
  assert.deepEqual(jobs.slice(1).map((j) => j.status), ['waiting', 'waiting']);
  await Promise.all(jobs.map((j) => j.finished));
  assert.deepEqual(jobs.map((j) => j.status), ['done', 'done', 'done']);

  assert.equal(count(db, 'samples'), 0);
  assert.deepEqual(allDaily(db), before);
});

test('a replay or a reading sent again after retention does not touch a frozen day', async () => {
  const db = openDb(':memory:');
  const day2 = (h) => at(h, 0, '02', '11');
  // The steps of 2 November arrive in two deliveries: one that day, one with a later sync.
  send(db, { samples: [{ metric: 'steps', start: day2(8), end: day2(9), value: 9000, source: 'Watch', id: 'early' }] }, 'watch', epoch(day2(20)));
  send(db, {
    samples: [{ metric: 'steps', start: day2(22), end: day2(23), value: 500, source: 'Watch', id: 'late' }, { metric: 'steps', start: at(8, 0, '05', '11'), end: at(9, 0, '05', '11'), value: 700, source: 'Watch' }],
    workouts: [{ type: 'Running', start: day2(7), end: day2(7, 30), id: 'run' }],
    events: [{ category: 'meal', type: 'lunch', start: day2(12), id: 'meal' }],
    daily: [{ day: '2026-11-02', metric: 'steps', value: 9600, source: 'Watch' }],
    scores: [{ day: '2026-11-02', category: 'readiness', value: 70 }],
  }, 'watch', epoch(at(9, 0, '05', '11')));
  assert.equal(dayValue(db, '2026-11-02', 'steps'), 9500);
  setRetention(db, 30, { confirm: true });
  assert.equal(applyRetention(db, { now: NOW }).before_day, '2026-11-04');
  assert.equal(dayValue(db, '2026-11-02', 'steps'), 9500);

  // The first payload is too old and gone; the second is replayed. Its steps of 2 November
  // are for a frozen day value and skipped. The rest is read again, also the workout, the
  // event and the provider values of that day: nothing of theirs is frozen.
  const replayed = await replay(db, {});
  assert.deepEqual([replayed.ran, replayed.received, replayed.skipped], [1, { steps: 1, workouts: 1, events: 1, daily: 1, scores: 1 }, { count: 1, from: '2026-11-02', to: '2026-11-02' }]);
  assert.equal(dayValue(db, '2026-11-02', 'steps'), 9500);
  assert.equal(dayValue(db, '2026-11-05', 'steps'), 700);

  // The source sends one reading of that day again: not stored, and it says why.
  const again = send(db, { samples: [{ metric: 'steps', start: day2(22), end: day2(23), value: 500, source: 'Watch', id: 'late' }] }, 'watch');
  assert.deepEqual(again.received, {});
  assert.equal(again.skipped.count, 1);
  assert.deepEqual([again.skipped.from, again.skipped.to], ['2026-11-02', '2026-11-02']);
  assert.match(again.skipped.reason, /^1 record is for day values on 2026-11-02 whose detail retention has removed\. Not stored: those day values stay as they are\.$/);
  assert.equal(again.message, again.skipped.reason);
  assert.equal(dayValue(db, '2026-11-02', 'steps'), 9500);
  // Removing a record of a frozen day changes nothing either.
  send(db, { deleted: ['late', 'early'] }, 'watch');
  assert.equal(dayValue(db, '2026-11-02', 'steps'), 9500);
  assert.equal(count(db, 'samples', "day < '2026-11-04'"), 0);
  for (const table of ['workouts', 'events', 'provider_daily', 'provider_scores']) assert.equal(count(db, table, "day < '2026-11-04'"), 1, table);

  // Keeping everything again does not thaw a day: its readings are still gone.
  setRetention(db, null);
  send(db, { samples: [{ metric: 'steps', start: day2(22), end: day2(23), value: 500, source: 'Watch' }] }, 'watch');
  assert.equal(dayValue(db, '2026-11-02', 'steps'), 9500);
  // Erasing all data does: the day values are gone as well, so history can be sent again.
  eraseData(db);
  send(db, { samples: [{ metric: 'steps', start: day2(22), end: day2(23), value: 500, source: 'Watch' }] }, 'watch');
  assert.equal(dayValue(db, '2026-11-02', 'steps'), 500);
});

test('clearing the profile keeps the active minutes of frozen days', () => {
  const db = openDb(':memory:');
  setProfile(db, { max_hr: 180 });
  send(db, { samples: [{ metric: 'heart_rate', start: at(10, 0, '01', '06'), value: 150, source: 'Watch' }] }, 'watch', HALF_A_YEAR_AGO);
  send(db, { samples: [{ metric: 'heart_rate', start: at(10), value: 150, source: 'Watch' }] }, 'watch');
  setRetention(db, 90, { confirm: true });
  applyRetention(db, { now: NOW });
  const minutes = () => ['2026-06-01', '2026-12-04'].map((day) => [dayValue(db, day, 'intensity_min'), dayValue(db, day, 'intensity_vigorous_min')]);
  assert.deepEqual(minutes(), [[1, 1], [1, 1]]);

  // Without a maximum heart rate there is nothing to count with: the days that can be counted
  // again lose their minutes, the frozen day keeps what it had.
  setProfile(db, { max_hr: null });
  assert.deepEqual(minutes(), [[1, 1], [undefined, undefined]]);
  // New zones: the frozen day still holds the count of the zones it was made with.
  setProfile(db, { max_hr: 230 });
  assert.deepEqual(minutes(), [[1, 1], [1, 0]]);
});

test('forgetting a source says how many frozen days may still hold its numbers', async () => {
  const s = await boot();
  try {
    oldAndNew(s.db);
    send(s.db, { samples: [{ metric: 'steps', start: at(10), end: at(11), value: 500, source: 'Forerunner' }] }, 'garmin');
    // Before any retention there are no frozen days, and nothing is said about them.
    const none = forgetSource(s.db, { provider: 'garmin' });
    assert.deepEqual([none.frozen_days, 'frozen' in none], [0, false]);

    setRetention(s.db, 90, { confirm: true });
    applyRetention(s.db, { now: NOW });
    const done = (await s.owner('/api/sources/data', { method: 'DELETE', body: { provider: 'fitbit' } })).json;
    assert.deepEqual([done.frozen_days, done.recomputed_days], [1, 1]);
    assert.equal(done.frozen, 'The day values of at most 1 day may still include what this source measured. They stay as they are: retention removed the readings of those days, so they cannot be worked out again.');
    // The day of this week is worked out again; the frozen day keeps its value.
    assert.deepEqual([dayValue(s.db, '2026-06-01', 'steps'), dayValue(s.db, '2026-12-04', 'steps')], [4000, undefined]);
  } finally {
    s.close();
  }
});

// --- freezing is per day value, not per date ------------------------------------------------

const frozenRows = (db) => db.all('SELECT day, metric FROM frozen_daily ORDER BY day, metric').map((r) => `${r.day} ${r.metric}`);
// One hour of steps per day, for the days from..to days before the given moment.
const stepsFor = (now, from, to) =>
  Array.from({ length: to - from + 1 }, (_, i) => ({ metric: 'steps', start: now - (from + i) * 86400 - 3600, end: now - (from + i) * 86400, value: 1000 + from + i, source: 'Watch' }));

test('history imported after retention ran and was set back to forever is stored whole', () => {
  const db = openDb(':memory:');
  send(db, { samples: stepsFor(NOW, 0, 9) }, 'watch');
  setRetention(db, 30, { confirm: true });
  assert.equal(applyRetention(db, { now: NOW }).removed.samples, 0);
  // Nothing was removed, so nothing is frozen.
  assert.deepEqual(frozenRows(db), []);
  setRetention(db, null);

  const imported = send(db, { samples: stepsFor(NOW, 10, 1095) }, 'owner');
  assert.deepEqual([imported.received, 'skipped' in imported], [{ steps: 1086 }, false]);
  assert.equal(count(db, 'daily', "metric = 'steps'"), 1096);
  assert.equal(count(db, 'samples'), 1096);
  // Forever freezes nothing new.
  assert.equal(applyRetention(db, { now: NOW }), null);
  assert.deepEqual(frozenRows(db), []);
});

test('a phone that was offline longer than the retention period still gets its day values', () => {
  const db = openDb(':memory:');
  send(db, { samples: stepsFor(NOW, 41, 60) }, 'watch', NOW - 41 * 86400);
  setRetention(db, 30, { confirm: true });
  assert.equal(applyRetention(db, { now: NOW }).removed.samples, 20);
  assert.equal(frozenRows(db).length, 20);

  // Forty days offline: days 31 to 40 are older than the period and have no day value yet.
  const late = send(db, { samples: stepsFor(NOW, 0, 40) }, 'watch');
  assert.deepEqual([late.received, 'skipped' in late], [{ steps: 41 }, false]);
  assert.equal(count(db, 'daily', "metric = 'steps'"), 61);
  const day35 = new Date((NOW - 35 * 86400 - 3600) * 1000).toISOString().slice(0, 10);
  assert.equal(dayValue(db, day35, 'steps'), 1035);

  // The next run removes that detail and freezes the day values it gave.
  const before = allDaily(db);
  assert.equal(applyRetention(db, { now: NOW }).removed.samples, 10);
  assert.equal(frozenRows(db).length, 30);
  assert.deepEqual(allDaily(db), before);
  // Now those days are frozen too: the same readings sent again are skipped and counted.
  const again = send(db, { samples: stepsFor(NOW, 31, 40) }, 'watch');
  assert.deepEqual([again.received, again.skipped.count], [{}, 10]);
  assert.deepEqual(allDaily(db), before);
});

test('only the frozen day value turns readings away: another metric of that day is stored', () => {
  const db = openDb(':memory:');
  setProfile(db, { max_hr: 180 });
  oldAndNew(db);
  setRetention(db, 90, { confirm: true });
  applyRetention(db, { now: NOW });
  assert.deepEqual(frozenRows(db), ['2026-06-01 heart_minutes', '2026-06-01 intensity_min', '2026-06-01 intensity_vigorous_min', '2026-06-01 steps']);

  const late = send(db, {
    samples: [
      { metric: 'steps', start: at(20, 0, '01', '06'), end: at(21, 0, '01', '06'), value: 50, source: 'Charge' },
      { metric: 'heart_rate', start: at(20, 0, '01', '06'), value: 170, source: 'Charge' },
      { metric: 'resting_hr', start: at(6, 0, '01', '06'), value: 52, source: 'Charge' },
      { metric: 'sleep', start: at(0, 0, '01', '06'), end: at(6, 0, '01', '06'), value: 'asleep', source: 'Charge' },
      { metric: 'steps', start: at(8, 0, '02', '06'), end: at(9, 0, '02', '06'), value: 3000, source: 'Charge' },
    ],
    workouts: [{ type: 'Running', start: at(7, 0, '01', '06'), end: at(7, 30, '01', '06'), id: 'old-run' }],
    events: [{ category: 'meal', type: 'lunch', start: at(12, 0, '01', '06'), id: 'old-meal' }],
    daily: [{ day: '2026-06-01', metric: 'steps', value: 4100, source: 'Charge' }],
    scores: [{ day: '2026-06-01', category: 'readiness', value: 71 }],
  }, 'fitbit');
  // Steps and heart rate of 1 June have a frozen day value. The rest is stored.
  assert.deepEqual(late.received, { resting_hr: 1, sleep: 1, steps: 1, workouts: 1, events: 1, daily: 1, scores: 1 });
  assert.deepEqual([late.skipped.count, late.skipped.from, late.skipped.to], [2, '2026-06-01', '2026-06-01']);
  assert.match(late.message, /2 records are for day values on 2026-06-01 whose detail retention has removed\. Not stored: those day values stay as they are\.$/);
  assert.deepEqual(['steps', 'intensity_min', 'resting_hr', 'sleep_min'].map((m) => dayValue(db, '2026-06-01', m)), [4000, 0, 52, 360]);
  assert.equal(dayValue(db, '2026-06-02', 'steps'), 3000);
  for (const table of ['workouts', 'events', 'provider_daily', 'provider_scores']) assert.equal(count(db, table, "day = '2026-06-01'"), 1, table);

  // The delivery log keeps the count, and the health report adds up the last week of it.
  assert.equal(db.get('SELECT skipped FROM sync_runs ORDER BY id DESC LIMIT 1').skipped, 2);
  assert.deepEqual(frozenStatus(db, NOW), { frozen_values: 4, skipped_records: 2, skipped_over_days: 7 });
  assert.equal(frozenStatus(db, NOW + 8 * 86400).skipped_records, 0);
});

test('the health report counts skipped records without calling them a problem', async () => {
  const s = await boot();
  try {
    const now = Math.floor(Date.now() / 1000);
    ingest(s.db, { samples: stepsFor(now, 100, 100) }, { provider: 'watch', now: now - 99 * 86400 });
    ingest(s.db, { samples: stepsFor(now, 0, 0) }, { provider: 'watch', now });
    setRetention(s.db, 30, { confirm: true });
    applyRetention(s.db, { now });
    const reply = await s.owner('/api/ingest', { method: 'POST', body: { samples: stepsFor(now, 100, 100).map((x) => ({ ...x, start: new Date(x.start * 1000).toISOString(), end: new Date(x.end * 1000).toISOString() })) } });
    assert.deepEqual([reply.status, reply.json.received, reply.json.skipped.count], [200, {}, 1]);
    const health = (await s.owner('/api/health')).json;
    assert.deepEqual([health.retention.frozen_values, health.retention.skipped_records, health.retention.skipped_over_days], [1, 1, 7]);
    assert.equal(health.problems.some((p) => /skipped|frozen|not stored/i.test(p)), false, `${health.problems}`);
  } finally {
    s.close();
  }
});

test('an install from before day values were frozen one by one keeps what was frozen, and no more', () => {
  const dir = mkdtempSync(join(tmpdir(), 'hale-frozen-'));
  try {
    const file = join(dir, 'hale.db');
    let db = openDb(file);
    oldAndNew(db);
    // Schema 3, halfway through a run: a date is set, and one old day still has its steps.
    db.run("DELETE FROM samples WHERE metric = 'heart_rate'");
    db.run("INSERT INTO daily (day, metric, value) VALUES ('2026-05-30', 'steps', 7000), ('2026-05-30', 'sleep_min', 400), ('2026-05-30', 'intensity_min', 12)");
    db.setSetting('retention_last', { at: NOW - 86400, days: 90, before_day: '2026-09-01', removed: { samples: 1 } });
    db.setSetting('frozen_before', '2026-09-05');
    db.setSetting('schema_version', 3);
    db.close();

    db = openDb(file);
    assert.equal(db.getSetting('schema_version'), SCHEMA_VERSION);
    // 1 June still has its steps, so that value is not frozen. The values without detail are.
    assert.deepEqual(frozenRows(db), ['2026-05-30 intensity_min', '2026-05-30 sleep_min', '2026-05-30 steps']);
    assert.equal(db.getSetting('frozen_before', null), null);
    // The day that kept its readings is worked out again when one more arrives.
    send(db, { samples: [{ metric: 'steps', start: at(20, 0, '01', '06'), end: at(21, 0, '01', '06'), value: 50, source: 'Charge' }] }, 'fitbit');
    assert.equal(dayValue(db, '2026-06-01', 'steps'), 4050);
    assert.equal(send(db, { samples: [{ metric: 'steps', start: at(20, 0, '30', '05'), end: at(21, 0, '30', '05'), value: 50, source: 'Charge' }] }, 'fitbit').skipped.count, 1);
    assert.equal(dayValue(db, '2026-05-30', 'steps'), 7000);
    db.close();
    // Opening it again marks nothing more.
    db = openDb(file);
    assert.equal(frozenRows(db).length, 3);
    db.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('forgetting a provider says how many workouts went with it', async () => {
  const db = openDb(':memory:');
  const session = { type: 'Running', start: at(7), end: at(8) };
  send(db, { workouts: [{ ...session, id: 'a1', source: 'Watch' }] }, 'apple');
  send(db, { workouts: [{ ...session, id: 's1', source: 'Strava' }] }, 'strava');
  assert.equal('workouts' in forgetSource(db, { provider: 'strava' }), false);
  const done = forgetSource(db, { provider: 'apple' });
  assert.equal(done.removed.workouts, 1);
  assert.equal(done.workouts, '1 workout was removed. A workout is stored once, under the provider that sent it first, so one that another provider also sent is gone too. It comes back when that provider sends it again.');
});

// --- a workout two providers sent -----------------------------------------------------------

test('a workout stays with the provider that delivered it first', async () => {
  const db = openDb(':memory:');
  const session = { type: 'Running', start: at(7), end: at(8) };
  const stored = () => db.all('SELECT w.end, w.minutes, w.source, w.external_id, w.details, so.provider FROM workouts w LEFT JOIN sources so ON so.id = w.source_id');
  send(db, { workouts: [{ ...session, id: 'a1', source: 'Watch' }] }, 'apple');
  // Strava sends the same session, a little longer and with a total the watch did not send.
  send(db, { workouts: [{ ...session, end: at(8, 5), id: 's1', source: 'Strava', energy_kcal: 400 }] }, 'strava');
  assert.deepEqual(stored().map((w) => ({ ...w })), [{ end: epoch(at(8)), minutes: 60, source: 'Watch', external_id: 'a1', details: '{"energy_kcal":400}', provider: 'apple' }]);
  // What the owner sent is not replaced by another provider, and the owner still updates it.
  send(db, { workouts: [{ ...session, id: 's1', source: 'Strava', energy_kcal: 999 }] }, 'strava');
  send(db, { workouts: [{ ...session, end: at(8, 10), id: 'a1', source: 'Watch', distance_m: 10000 }] }, 'apple');
  assert.deepEqual(stored().map((w) => ({ ...w })), [{ end: epoch(at(8, 10)), minutes: 70, source: 'Watch', external_id: 'a1', details: '{"distance_m":10000}', provider: 'apple' }]);

  // Only the owner can remove it: not the other provider's delete, not forgetting the other.
  send(db, { deleted: ['s1'] }, 'strava');
  assert.equal(forgetSource(db, { provider: 'strava' }).removed.workouts, 0);
  assert.equal(stored()[0].provider, 'apple');

  // The limit that is left: forgetting the owner removes it, though Strava sent it too.
  // Replaying what Strava sent brings it back, as Strava's.
  send(db, { workouts: [{ ...session, id: 's1', source: 'Strava', energy_kcal: 400 }] }, 'strava');
  assert.equal(forgetSource(db, { provider: 'apple' }).removed.workouts, 1);
  assert.equal(count(db, 'workouts'), 0);
  await replay(db, { provider: 'strava' });
  assert.deepEqual(stored().map((w) => [w.provider, w.external_id, w.details]), [['strava', 's1', '{"energy_kcal":400}']]);
});

// --- retention has to be confirmed ----------------------------------------------------------

test('a number of days saved before removing existed is not acted on until it is confirmed', async () => {
  const s = await boot();
  try {
    const CLI = fileURLToPath(new URL('../hale.js', import.meta.url));
    const hale = (...args) =>
      new Promise((resolve) => {
        execFile(process.execPath, ['--disable-warning=ExperimentalWarning', CLI, ...args], { env: { PATH: process.env.PATH, HALE_URL: s.base, OWNER_KEY } }, (error, stdout, stderr) => resolve({ code: error ? error.code : 0, out: stdout, err: stderr }));
      });
    oldAndNew(s.db);
    const before = sizes(s.db);
    // As the previous version left it: a number, and nothing that says it was meant to delete.
    s.db.setSetting('retention_days', 30);

    assert.equal(applyRetention(s.db, { now: NOW }), null);
    assert.deepEqual([...retentionSteps(s.db, { now: NOW })], []);
    assert.deepEqual(upkeep(s.db, (name) => name), ['nights in stored readings']);
    const applied = await s.owner('/api/retention/apply', { method: 'POST', body: {} });
    assert.deepEqual([applied.status, applied.json.applied], [200, false]);
    assert.match(applied.json.message, /^Retention is set to 30 days but not confirmed; nothing is removed until you confirm\./);
    assert.deepEqual(sizes(s.db), before);

    const status = (await s.owner('/api/status')).json;
    assert.deepEqual([status.retention_days, status.retention_confirmed], [30, false]);
    const health = (await s.owner('/api/health')).json;
    assert.deepEqual([health.ok, health.retention.days, health.retention.confirmed], [false, 30, false]);
    assert.ok(health.problems.includes('Retention is set to 30 days but not confirmed; nothing is removed until you confirm. To confirm: node hale retention 30 --yes. To keep everything: node hale retention forever'), `${health.problems}`);
    assert.equal((await hale('retention')).out, 'Retention is set to 30 days but not confirmed; nothing is removed until you confirm.\nTo confirm: node hale retention 30 --yes. To keep everything: node hale retention forever\n');
    assert.match((await hale('retention', '--apply')).out, /^Retention is set to 30 days but not confirmed/);
    assert.deepEqual(sizes(s.db), before);

    // Setting a number of days asks for the confirmation, over HTTP and on the command line.
    const refused = await s.owner('/api/retention', { method: 'PUT', body: { days: 90 } });
    assert.equal(refused.status, 400);
    assert.equal(refused.json.error, 'Keeping readings for 90 days removes readings, workouts, events, provider values, stored payloads and delivery log rows older than that, for good; only the day values stay. Send "confirm": true with the days to go ahead.');
    assert.equal((await s.owner('/api/retention', { method: 'PUT', body: { days: 90, confirm: 'yes' } })).status, 400);
    const asked = await hale('retention', '90');
    assert.notEqual(asked.code, 0);
    assert.equal(asked.err, 'This removes readings, workouts, events, provider values, stored payloads and delivery log rows older than 90 days: a first time within minutes, then once a day. It cannot be undone. The day values stay. To go ahead: node hale retention 90 --yes\n');
    assert.deepEqual([s.db.getSetting('retention_days'), (await s.owner('/api/status')).json.retention_confirmed], [30, false]);

    // Keeping everything needs no confirmation, and clears the old number.
    assert.equal((await hale('retention', 'forever')).out, 'Everything is kept. Nothing is removed while no number of days is set.\n');
    assert.deepEqual([(await s.owner('/api/status')).json.retention_days, (await s.owner('/api/health')).json.problems.filter((p) => /Retention/.test(p))], [null, []]);

    // Confirmed, it counts.
    assert.match((await hale('retention', '90', '--yes')).out, /kept for 90 days\./);
    assert.deepEqual([(await s.owner('/api/status')).json.retention_confirmed, JSON.parse((await hale('retention', '--json')).out).retention_confirmed], [true, true]);
    assert.equal((await s.owner('/api/retention/apply', { method: 'POST', body: {} })).json.applied, true);
    assert.equal(count(s.db, 'samples'), 2);
    // A confirmation is for the number it was given with.
    s.db.setSetting('retention_days', 30);
    assert.equal((await s.owner('/api/status')).json.retention_confirmed, false);
  } finally {
    s.close();
  }
});

// --- an answer with events has a size -------------------------------------------------------

test('get_events keeps an answer within its size, cuts large details and says so', async () => {
  const s = await boot();
  try {
    // Forty meals with 100 KB of details each: 4 MB, where one answer holds 256 KB.
    const big = Array.from({ length: 40 }, (_, i) => ({ category: 'meal', type: 'dinner', start: at(8, i, '03'), id: `big-${i}`, details: { n: i, note: 'é' + 'x'.repeat(100_000) } }));
    send(s.db, { events: [...big, MEAL] }, 'iPhone');
    const read = await s.bearer('read', 'Agent');

    const got = await s.call('/api/events?category=meal&from=2026-12-01&to=2026-12-04', { headers: read });
    assert.equal(got.status, 200);
    assert.ok(got.text.length < EVENTS_BUDGET_BYTES, `${got.text.length}`);
    assert.deepEqual([got.json.events.length, got.json.total, got.json.capped, got.json.details_cut], [41, 41, false, 40]);
    const first = got.json.events[0].details;
    assert.deepEqual([first.cut, first.bytes, first.starts_with.length], [true, Buffer.byteLength(JSON.stringify(big[0].details)), 1000]);
    assert.ok(first.starts_with.startsWith('{"n":0,"note":"éxxx'));
    // A small one in the same answer is whole.
    assert.deepEqual(got.json.events.at(-1).details, MEAL.details);
    assert.equal(got.json.note, 'The details of 40 events are cut to their first 1000 characters, because one answer holds at most 256 KB of details. To get them whole, ask for a shorter range, such as one day and one category: an answer that fits is never cut. The export (node hale export) has everything.');

    const text = callTool(s.db, 'get_events', { category: 'meal', days: 4, end: '2026-12-04' });
    assert.ok(text.length < 50_000, `${text.length}`);
    assert.ok(text.includes(`,meal,dinner,iPhone,yes,"{""n"":0,""note"":""é${'x'.repeat(984)} ...[cut: ${first.bytes} bytes in full]"\n`));
    assert.match(text, /\nDetails that end in \[cut\] are shortened because they do not fit in one answer\. .*The export \(node hale export\) has everything\.$/);
    assert.match(text, /Lentil soup/);

    // The way to the rest: an answer that fits is never cut.
    s.db.run("DELETE FROM events WHERE external_id != 'big-0' AND external_id != 'meal-1'");
    const whole = events(s.db, { category: 'meal', from: '2026-12-03', to: '2026-12-03' });
    assert.deepEqual([whole.events.length, whole.details_cut, 'note' in whole], [1, 0, false]);
    assert.deepEqual(whole.events[0].details, big[0].details);
  } finally {
    s.close();
  }
});

test('events that are small but many are left out, oldest first, when they pass the size', () => {
  const db = openDb(':memory:');
  // Five hundred events of 2 KB: within the count, four times the size.
  const many = Array.from({ length: 500 }, (_, i) => ({ category: 'meal', type: 'snack', start: at(Math.floor(i / 60), i % 60, '03'), id: `snack-${i}`, details: { n: i, note: 'x'.repeat(2000) } }));
  send(db, { events: many }, 'iPhone');
  const got = events(db, { category: 'meal', from: '2026-12-03', to: '2026-12-03' });
  const bytes = got.events.reduce((sum, e) => sum + JSON.stringify(e.details).length, 0);
  assert.ok(bytes <= EVENTS_BUDGET_BYTES && bytes > EVENTS_BUDGET_BYTES - 4000, `${bytes}`);
  assert.deepEqual([got.total, got.capped, got.details_cut, got.events.at(-1).details.n], [500, true, 0, 499]);
  assert.ok(got.events.length > 100 && got.events.length < 500, `${got.events.length}`);
  assert.equal(got.note, `Showing the newest ${got.events.length} of 500 events, from 2026-12-03 on. To see the others, ask for fewer days, an earlier end, or one category.`);
  // An answer to an assistant is smaller still, and shortens the details before it leaves events out.
  const text = callTool(db, 'get_events', { category: 'meal', days: 2, end: '2026-12-04' });
  assert.ok(text.length < 50_000, `${text.length}`);
  const shown = Number(/Showing the newest (\d+) of 500 events/.exec(text)[1]);
  assert.ok(shown > 30 && text.split('\n').length === shown + 4, `${shown}`);
  assert.match(text, /""n"":499,/);
});

// --- a nap in the evening -------------------------------------------------------------------

test('a nap in the evening counts on its own day, and the nights stay what they were', () => {
  const db = openDb(':memory:');
  const sleepOf = (day) => Object.fromEntries(db.all("SELECT metric, value FROM daily WHERE day = ? AND metric LIKE 'sleep_%' ORDER BY metric", day).map((r) => [r.metric, r.value]));
  const nights = [
    { metric: 'sleep', start: at(23, 0, '01'), end: at(6, 0, '02'), value: 'asleep', source: 'Watch', id: 'n1' },
    { metric: 'sleep', start: at(23, 0, '02'), end: at(6, 0, '03'), value: 'asleep', source: 'Watch', id: 'n2' },
  ];
  send(db, { samples: nights });
  const without = [sleepOf('2026-12-02'), sleepOf('2026-12-03')];
  assert.deepEqual(without.map((d) => [d.sleep_min, d.sleep_nap_min]), [[420, undefined], [420, undefined]]);

  // An hour of sleep from 18:30 on 2 December. Sleep after 18:00 counts towards the total of
  // the next day, as it always did; as a nap it belongs to the day it was taken on.
  send(db, { samples: [{ metric: 'sleep', start: at(18, 30, '02'), end: at(19, 30, '02'), value: 'asleep', source: 'Watch', id: 'evening' }] });
  assert.deepEqual(sleepOf('2026-12-02'), { ...without[0], sleep_nap_min: 60 });
  assert.deepEqual(sleepOf('2026-12-03'), { ...without[1], sleep_min: 480 });
  assert.deepEqual(sleepNights(db, { from: '2026-12-02', to: '2026-12-03' }).nights.map((n) => [n.day, n.sleep_min, n.nap_min, n.onset, n.wake]), [['2026-12-02', 420, 60, '23:00', '06:00'], ['2026-12-03', 480, null, '23:00', '06:00']]);

  // A nap earlier that day adds to it, from the samples of its own day.
  send(db, { samples: [{ metric: 'sleep', start: at(13, 0, '02'), end: at(13, 30, '02'), value: 'asleep', source: 'Watch', id: 'noon' }] });
  assert.deepEqual([sleepOf('2026-12-02').sleep_nap_min, sleepOf('2026-12-02').sleep_min, sleepOf('2026-12-03').sleep_nap_min], [90, 450, undefined]);

  // Removed at the source, the evening nap leaves its own day again.
  send(db, { deleted: ['evening'] });
  assert.deepEqual([sleepOf('2026-12-02').sleep_nap_min, sleepOf('2026-12-03')], [30, without[1]]);

  // Nights that were stored before this are put right by the one-off job.
  send(db, { samples: [{ metric: 'sleep', start: at(18, 30, '02'), end: at(19, 30, '02'), value: 'asleep', source: 'Watch', id: 'evening' }] });
  db.run("DELETE FROM daily WHERE metric = 'sleep_nap_min'");
  db.run("INSERT INTO daily (day, metric, value) VALUES ('2026-12-03', 'sleep_nap_min', 60)");
  db.setSetting('derived_naps', 1);
  assert.deepEqual([...napBackfillSteps(db)], [2]);
  assert.deepEqual([sleepOf('2026-12-02').sleep_nap_min, sleepOf('2026-12-03').sleep_nap_min], [90, undefined]);
});

test('a read key limited to a few kinds reads those through REST, and nothing else', async () => {
  const s = await boot();
  try {
    send(s.db, {
      samples: [
        { metric: 'hrv', start: at(6, 30), value: 62, source: 'Watch' },
        { metric: 'resting_hr', start: at(6, 30), value: 51, source: 'Watch' },
        { metric: 'weight', start: at(7, 0), value: 74.2, source: 'Scale' },
        { metric: 'sleep', start: at(1, 0), end: at(2, 0), value: 'deep', source: 'Watch' },
      ],
      workouts: [{ type: 'Running', start: at(7), end: at(7, 30), source: 'Watch' }],
      events: [{ category: 'meal', type: 'lunch', start: at(12, 0), id: 'meal-1', details: { dietary_protein_g: 30 } }],
    }, 'watch');
    const made = await s.owner('/api/tokens', { method: 'POST', body: { scope: 'read', name: 'Website', limited_to: ['sleep', 'Workouts', 'hrv', ' resting_hr', 'hrv'] } });
    assert.equal(made.status, 201);
    assert.deepEqual(made.json.limited_to, ['sleep', 'workouts', 'hrv', 'resting_hr']);
    const headers = { authorization: `Bearer ${made.json.token}` };
    const get = (path) => s.call(path, { headers });

    // What it is limited to.
    const day = await get('/api/metrics?metrics=hrv,resting_hr,sleep_min&days=7&end=2026-12-04');
    assert.equal(day.status, 200);
    assert.equal(day.json.rows.at(-1).hrv, 62);
    assert.equal((await get('/api/sleep?days=7&end=2026-12-04')).status, 200);
    assert.equal((await get('/api/workouts?from=2026-12-01&to=2026-12-04&details=true')).json.workouts.length, 1);

    // Anything else is refused with a reason, also a metric that is not on the list.
    const weight = await get('/api/metrics?metrics=hrv,weight');
    assert.equal(weight.status, 403);
    assert.match(weight.json.error, /not weight/);
    assert.match((await get('/api/metrics?days=7')).json.error, /Name the metrics/);
    for (const path of ['/api/briefing', '/api/events', '/api/readings?metrics=hrv', '/api/sources', '/api/metric-types', '/api/workouts/stats', '/api/export', '/api/status']) {
      assert.equal((await get(path)).status, 403, path);
    }
    const mcp = await s.call('/mcp', { method: 'POST', body: { jsonrpc: '2.0', id: 1, method: 'tools/list' }, headers });
    assert.equal(mcp.status, 403);
    assert.equal((await s.call(`/mcp/${made.json.token}`)).status, 403);

    // A key limited to workouts reads no nights, and one limited to sleep no workouts.
    const runs = await s.owner('/api/tokens', { method: 'POST', body: { scope: 'read', name: 'Runs', limited_to: 'workouts' } });
    assert.equal((await s.call('/api/sleep', { headers: { authorization: `Bearer ${runs.json.token}` } })).status, 403);
    assert.equal((await s.call('/api/metrics?metrics=sleep_min', { headers: { authorization: `Bearer ${runs.json.token}` } })).status, 403);

    // The list shows the limit; an ordinary read key keeps reading everything.
    const listed = (await s.owner('/api/status')).json.tokens.find((t) => t.name === 'Website');
    assert.deepEqual(listed.limited_to, ['sleep', 'workouts', 'hrv', 'resting_hr']);
    const agent = await s.bearer('read', 'Agent');
    assert.equal((await s.call('/api/events', { headers: agent })).status, 200);
    assert.equal((await s.call('/api/metrics?metrics=weight', { headers: agent })).status, 200);

    // What cannot be made.
    for (const body of [
      { scope: 'write', name: 'x', limited_to: ['sleep'] },
      { scope: 'read', name: 'x', limited_to: [] },
      { scope: 'read', name: 'x', limited_to: ['sleep; DROP'] },
      { scope: 'read', name: 'x', limited_to: { sleep: true } },
    ]) {
      assert.equal((await s.owner('/api/tokens', { method: 'POST', body })).status, 400, JSON.stringify(body));
    }
  } finally {
    s.close();
  }
});
