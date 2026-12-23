import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { openDb } from '../src/db.js';
import { createAuth } from '../src/auth.js';
import { createApp } from '../src/app.js';
import { ingest } from '../src/ingest.js';
import { buildBriefing } from '../src/briefing.js';
import { activeMinutes, backfillDerived, getProfile, maxHeartRate, setProfile } from '../src/intensity.js';
import { metricsTable } from '../src/query.js';
import { metricTypes } from '../src/read.js';
import { replacePriorities } from '../src/priorities.js';

const NOW = Date.UTC(2026, 11, 4, 20, 0, 0) / 1000;
const DAY = 86400;
const iso = (t) => new Date(t * 1000).toISOString().slice(0, 19) + '+00:00';
const dayOf = (t) => new Date(t * 1000).toISOString().slice(0, 10);
const noon = (daysAgo) => Math.floor(NOW / DAY) * DAY - daysAgo * DAY + 12 * 3600;

// One reading a minute: `minutes` of effort at `bpm` from noon, then an hour at rest.
function heartRate(daysAgo, minutes, bpm, source = 'Charge 6') {
  const start = noon(daysAgo);
  const out = [];
  for (let m = 0; m < minutes + 60; m++) out.push({ metric: 'heart_rate', start: iso(start + m * 60), value: m < minutes ? bpm : 62, source, device: { type: source === 'Charge 6' ? 'band' : 'watch' }, id: `${source}-${daysAgo}-${m}` });
  return out;
}

const pillar = (db, id) => buildBriefing(db, { now: NOW }).pillars.find((p) => p.id === id);

test('the heart rate zones follow the maximum heart rate, from age or as given', () => {
  assert.equal(maxHeartRate({ birth_year: 1986, max_hr: null }, '2026-12-04'), 180);
  assert.equal(maxHeartRate({ birth_year: 1986, max_hr: 192 }, '2026-12-04'), 192);
  assert.equal(maxHeartRate({ birth_year: null, max_hr: null }, '2026-12-04'), null);

  // With a maximum of 180: moderate from 116, vigorous from 139. Two readings in one minute are averaged.
  const at = (minute, value, second = 0) => ({ start: minute * 60 + second, value });
  assert.deepEqual(activeMinutes([at(1, 100), at(2, 116), at(3, 138), at(4, 139), at(5, 170), at(6, 100, 0), at(6, 140, 30)], 180), { active: 5, vigorous: 2 });
});

test('a wearable without exercise minutes or SDNN still fills cardio and recovery', () => {
  const db = openDb(':memory:');
  const send = (body) => ingest(db, body, { now: NOW, provider: 'Fitbit' });
  // A week of 40 minutes a day at 150 bpm, and five weeks of the provider's own day values.
  for (let d = 6; d >= 0; d--) send({ samples: heartRate(d, 40, 150) });
  const daily = [];
  for (let d = 40; d >= 0; d--) {
    daily.push({ day: dayOf(noon(d)), metric: 'resting_hr', value: d < 7 ? 61 : 55, source: 'Charge 6' });
    daily.push({ day: dayOf(noon(d)), metric: 'hrv_rmssd', value: d < 7 ? 40 : 50, source: 'Charge 6' });
  }
  send({ daily });

  // Heart rate alone says nothing without a maximum to compare it with; the briefing says how to give one.
  assert.match(pillar(db, 'cardio').summary, /^no exercise minutes yet: heart rate arrives, and with a birth year/);
  assert.equal(pillar(db, 'cardio').status, 'no_data');
  assert.equal(db.get("SELECT COUNT(*) AS n FROM daily WHERE metric = 'intensity_min'").n, 0);

  setProfile(db, { birth_year: 1986 });
  assert.deepEqual(db.all("SELECT value FROM daily WHERE metric = 'intensity_min'").map((r) => r.value), Array(7).fill(40));
  const cardio = pillar(db, 'cardio');
  assert.match(cardio.summary, /^280 exercise minutes \(counted from heart rate\) in the last 7 days \(target 150 in 7 days\)/);
  assert.equal(cardio.status, 'on_track');
  assert.equal(cardio.facts.exercise_min_from, 'heart_rate');

  // Recovery reads the provider's resting heart rate and the RMSSD kind of HRV, each against its own baseline.
  const recovery = pillar(db, 'recovery');
  assert.match(recovery.summary, /^HRV \(RMSSD\) last night 40 ms, below your usual 45–52 \(7-day average 40\); resting heart rate last night 61 bpm, above your usual 54–58 \(7-day average 61\)$/);
  assert.equal(recovery.status, 'off_track');
  assert.equal(recovery.facts.hrv_kind, 'rmssd');
  // Kinds without a reading of their own are listed too, with the number the briefing has.
  const told = Object.fromEntries(metricTypes(db).map((t) => [t.code, t.headline?.value]));
  assert.deepEqual([told.exercise_min, told.resting_hr, told.hrv_rmssd, told.hrv], [280, 61, 40, undefined]);

  // A table of day values stays Hale's own: the provider's resting heart rate is not slipped into it.
  assert.equal(metricsTable(db, { metrics: ['resting_hr'], days: 7, end: dayOf(NOW) }).rows.length, 0);

  // A higher maximum moves the zones, and every day is counted again: 150 bpm is vigorous against 180, only moderate against 230.
  setProfile(db, { max_hr: 230 });
  assert.equal(pillar(db, 'cardio').facts.exercise_min_7d, 280);
  assert.deepEqual(db.all("SELECT DISTINCT value FROM daily WHERE metric = 'intensity_vigorous_min'").map((r) => r.value), [0]);
  setProfile(db, { max_hr: null, birth_year: null });
  assert.equal(db.get("SELECT COUNT(*) AS n FROM daily WHERE metric LIKE 'intensity%'").n, 0);
});

test('with a device that counts exercise minutes nothing changes unless the user asks', () => {
  const db = openDb(':memory:');
  const send = (body) => ingest(db, body, { now: NOW, provider: 'iPhone' });
  setProfile(db, { birth_year: 1986 });
  for (let d = 6; d >= 0; d--) {
    send({ samples: [...heartRate(d, 20, 150, 'Apple Watch'), { metric: 'exercise_min', start: iso(noon(d)), end: iso(noon(d) + 3600), value: 35, source: 'Apple Health' }] });
  }
  assert.match(pillar(db, 'cardio').summary, /^245 exercise minutes in the last 7 days/);
  assert.equal(pillar(db, 'cardio').facts.exercise_min_from, undefined);

  setProfile(db, { exercise_minutes_from: 'heart_rate' });
  assert.match(pillar(db, 'cardio').summary, /^140 exercise minutes \(counted from heart rate\) in the last 7 days/);
  assert.equal(getProfile(db).birth_year, 1986);
  setProfile(db, { exercise_minutes_from: 'device' });
  assert.match(pillar(db, 'cardio').summary, /^245 exercise minutes/);
  assert.throws(() => setProfile(db, { exercise_minutes_from: 'guess' }), /one of auto, heart_rate, device/);

  // A device that has reported no minutes for a week is taken to be in a drawer: heart rate takes over by itself.
  setProfile(db, { exercise_minutes_from: 'auto' });
  db.run("DELETE FROM daily WHERE metric = 'exercise_min' AND day > ?", dayOf(noon(8)));
  db.run("INSERT INTO daily (day, metric, value) VALUES (?, 'exercise_min', 35)", dayOf(noon(8)));
  assert.match(pillar(db, 'cardio').summary, /^140 exercise minutes \(counted from heart rate\)/);
  assert.throws(() => setProfile(db, { max_hr: 20 }), /between 100 and 230/);
});

test('the heart rate of a day comes from one source, and follows deletions', () => {
  const db = openDb(':memory:');
  setProfile(db, { max_hr: 180 });
  ingest(db, { samples: heartRate(0, 30, 150, 'Apple Watch') }, { now: NOW, provider: 'iPhone' });
  ingest(db, { samples: heartRate(0, 10, 150, 'Charge 6') }, { now: NOW, provider: 'Fitbit' });
  const minutes = () => db.get("SELECT value FROM daily WHERE metric = 'intensity_min'")?.value;
  // Two devices on one wrist are not added up: the watch counts, by the built-in order.
  assert.equal(minutes(), 30);
  replacePriorities(db, [{ metric: 'heart_rate', provider: 'Fitbit', rank: 1 }]);
  ingest(db, { samples: heartRate(0, 10, 150, 'Charge 6').slice(0, 1) }, { now: NOW, provider: 'Fitbit' });
  assert.equal(minutes(), 10);
  ingest(db, { deleted: Array.from({ length: 4 }, (_, m) => `Charge 6-0-${m}`) }, { now: NOW, provider: 'Fitbit' });
  assert.equal(minutes(), 6);
});

test('readings stored before this version get their day values once', () => {
  const db = openDb(':memory:');
  setProfile(db, { max_hr: 180 });
  ingest(db, { samples: [...heartRate(0, 12, 150), { metric: 'hrv_rmssd', start: iso(noon(0)), value: 41 }] }, { now: NOW });
  db.run("DELETE FROM daily WHERE metric IN ('hrv_rmssd', 'intensity_min', 'intensity_vigorous_min')");
  assert.equal(backfillDerived(db), true);
  assert.deepEqual(db.all("SELECT metric, value FROM daily WHERE metric IN ('hrv_rmssd', 'intensity_min') ORDER BY metric").map((r) => [r.metric, r.value]), [['hrv_rmssd', 41], ['intensity_min', 12]]);
  assert.equal(backfillDerived(db), false);
});

test('after a change of device the HRV baseline starts again instead of comparing two kinds', () => {
  const db = openDb(':memory:');
  const samples = [];
  for (let d = 40; d >= 5; d--) samples.push({ metric: 'hrv', start: iso(noon(d)), value: 60, source: 'Apple Watch' });
  for (let d = 4; d >= 0; d--) samples.push({ metric: 'hrv_rmssd', start: iso(noon(d)), value: 35, source: 'Charge 6' });
  ingest(db, { samples }, { now: NOW });
  const recovery = pillar(db, 'recovery');
  assert.match(recovery.summary, /^HRV \(RMSSD\) 7-day average 35 ms; HRV now arrives as RMSSD, which cannot be compared with the earlier SDNN, so its baseline starts again \(0 of 14 days\)/);
  // 35 against 60 would have read as a collapse. It is not judged at all.
  assert.equal(recovery.status, 'info');
  assert.equal(recovery.facts.hrv_change_pct, null);
});

test('the profile is the owner\'s to change; agents read it', async () => {
  const db = openDb(':memory:');
  const auth = createAuth(db, 'test-owner-key-0123456789');
  const server = createServer(createApp({ db, auth }));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const login = await fetch(`${base}/api/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ key: 'test-owner-key-0123456789' }) });
    const cookie = login.headers.get('set-cookie').split(';')[0];
    const agent = auth.createToken('Agent', 'read').token;
    assert.equal((await fetch(`${base}/api/profile`)).status, 401);
    assert.equal((await fetch(`${base}/api/profile`, { headers: { authorization: `Bearer ${agent}` } })).status, 200);
    assert.equal((await fetch(`${base}/api/profile`, { method: 'PUT', headers: { authorization: `Bearer ${agent}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ birth_year: 1986 }) })).status, 403);
    const put = await fetch(`${base}/api/profile`, { method: 'PUT', headers: { cookie, 'Content-Type': 'application/json' }, body: JSON.stringify({ birth_year: 1986 }) });
    const fromAge = Math.round(208 - 0.7 * (new Date().getUTCFullYear() - 1986));
    // Counting again is left to a background job, so the answer does not wait for it.
    const { sections, updated, limits, ...numbers } = await put.json();
    assert.deepEqual(numbers, { birth_year: 1986, max_hr: null, exercise_minutes_from: 'auto', max_hr_used: fromAge, recounting: true });
    assert.deepEqual([Object.keys(sections), updated, limits], [['about', 'goals', 'health', 'preferences', 'other'], null, { section: 2000, total: 8000 }]);
    assert.equal((await fetch(`${base}/api/profile`, { method: 'PUT', headers: { cookie, 'Content-Type': 'application/json' }, body: JSON.stringify({ birth_year: 12 }) })).status, 400);
  } finally {
    server.close();
  }
});
