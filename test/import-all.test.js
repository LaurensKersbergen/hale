import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { openDb } from '../src/db.js';
import { createAuth } from '../src/auth.js';
import { createApp } from '../src/app.js';
import { ingest } from '../src/ingest.js';
import { storeRaw } from '../src/archive.js';
import { replay } from '../src/replay.js';
import { importFile, importSummary, parseDevice, convertUnit } from '../public/import.js';
import { applyRetention, setRetention } from '../src/retention.js';

const WATCH = '&lt;&lt;HKDevice: 0x1&gt;, name:Apple Watch, manufacturer:Apple Inc., model:Watch, hardware:Watch7,5, software:10.1&gt;';
const when = (t) => `2026-11-20 ${t} +0100`;

// The pillar part is the fixture of the export tests in http.test.js; the rest is new.
const EXPORT_XML = `<?xml version="1.0" encoding="UTF-8"?>
<HealthData locale="nl_NL">
 <Record type="HKQuantityTypeIdentifierHeartRate" sourceName="Apple Watch van L" device="${WATCH}" unit="count/min" startDate="${when('08:00:00')}" endDate="${when('08:00:00')}" value="61"/>
 <Record type="HKQuantityTypeIdentifierOxygenSaturation" sourceName="Apple Watch van L" unit="%" startDate="${when('03:00:00')}" endDate="${when('03:00:00')}" value="0.97"/>
 <Record type="HKQuantityTypeIdentifierDistanceWalkingRunning" sourceName="iPhone van L" unit="km" startDate="${when('09:00:00')}" endDate="${when('09:30:00')}" value="1.5"/>
 <Record type="HKQuantityTypeIdentifierDietaryEnergyConsumed" sourceName="Eten" unit="kJ" startDate="${when('12:00:00')}" endDate="${when('12:00:00')}" value="418.4"/>
 <Record type="HKQuantityTypeIdentifierDietaryWater" sourceName="Eten" unit="gal" startDate="${when('12:10:00')}" endDate="${when('12:10:00')}" value="1"/>
 <Record type="HKCategoryTypeIdentifierMindfulSession" sourceName="Mindfulness" startDate="${when('07:00:00')}" endDate="${when('07:10:00')}" value="HKCategoryValueNotApplicable"/>
 <Record type="HKCategoryTypeIdentifierAppleStandHour" sourceName="Apple Watch van L" startDate="${when('10:00:00')}" endDate="${when('11:00:00')}" value="HKCategoryValueAppleStandHourStood"/>
 <Record type="HKCategoryTypeIdentifierAppleStandHour" sourceName="Apple Watch van L" startDate="${when('11:00:00')}" endDate="${when('12:00:00')}" value="HKCategoryValueAppleStandHourIdle"/>
 <Record type="HKQuantityTypeIdentifierStepCount" sourceName="Apple&#160;Watch van L" device="&lt;&lt;HKDevice: 0x1&gt;, name:Apple Watch, model:Watch&gt;" unit="count" startDate="${when('08:00:00')}" endDate="${when('08:10:00')}" value="900"/>
 <Record type="HKQuantityTypeIdentifierStepCount" sourceName="iPhone van L &amp; co" device="&lt;&lt;HKDevice: 0x2&gt;, name:iPhone, model:iPhone&gt;" unit="count" startDate="${when('08:00:00')}" endDate="${when('08:10:00')}" value="850"/>
 <Record type="HKQuantityTypeIdentifierBodyMass" sourceName="Weegschaal" unit="lb" startDate="${when('07:00:00')}" endDate="${when('07:00:00')}" value="176.37"/>
 <Record type="HKQuantityTypeIdentifierBodyFatPercentage" sourceName="Weegschaal" unit="%" startDate="${when('07:00:00')}" endDate="${when('07:00:00')}" value="0.182"/>
 <Record type="HKQuantityTypeIdentifierHeartRateVariabilitySDNN" sourceName="Apple Watch van L" unit="ms" startDate="${when('03:00:00')}" endDate="${when('03:01:00')}" value="64.2">
  <HeartRateVariabilityMetadataList><InstantaneousBeatsPerMinute bpm="55" time="03:00:01,00"/></HeartRateVariabilityMetadataList>
 </Record>
 <Record type="HKCategoryTypeIdentifierSleepAnalysis" sourceName="Apple Watch van L" startDate="2026-11-19 23:10:00 +0100" endDate="${when('02:00:00')}" value="HKCategoryValueSleepAnalysisAsleepCore"/>
 <Record type="HKCategoryTypeIdentifierSleepAnalysis" sourceName="Apple Watch van L" startDate="${when('02:00:00')}" endDate="${when('06:40:00')}" value="HKCategoryValueSleepAnalysisAsleepREM"/>
 <Workout workoutActivityType="HKWorkoutActivityTypeRunning" duration="30" durationUnit="min" totalDistance="5" totalDistanceUnit="km" totalEnergyBurned="310" totalEnergyBurnedUnit="kcal" sourceName="Apple Watch van L" startDate="2026-11-21 08:00:00 +0100" endDate="2026-11-21 08:30:00 +0100"/>
 <Workout workoutActivityType="HKWorkoutActivityTypeCycling" duration="60" durationUnit="min" sourceName="Apple Watch van L" startDate="2026-11-22 08:00:00 +0100" endDate="2026-11-22 09:00:00 +0100">
  <MetadataEntry key="HKIndoorWorkout" value="0"/>
  <WorkoutStatistics type="HKQuantityTypeIdentifierDistanceCycling" startDate="2026-11-22 08:00:00 +0100" endDate="2026-11-22 09:00:00 +0100" sum="7.1" unit="km"/>
  <WorkoutStatistics type="HKQuantityTypeIdentifierActiveEnergyBurned" startDate="2026-11-22 08:00:00 +0100" endDate="2026-11-22 09:00:00 +0100" sum="412" unit="kcal"/>
 </Workout>
 <Workout workoutActivityType="HKWorkoutActivityTypeTraditionalStrengthTraining" duration="47.5" durationUnit="min" sourceName="Apple Watch van L" startDate="2026-11-23 18:00:00 +0100" endDate="2026-11-23 18:47:30 +0100"/>
</HealthData>
`;

// Reads the export the way the importer does and stores what it sends, like an owner upload.
async function importInto(db, xml = EXPORT_XML) {
  return importFile(new Blob([xml]), { batchSize: 4, upload: async (batch) => ingest(db, batch, { provider: 'owner', kind: 'import' }) });
}

const pillarDays = (db) => db.all('SELECT day, metric, value FROM daily ORDER BY day, metric').map((r) => ({ ...r }));
const reading = (db, metric) => db.get('SELECT metric, value, unit, source FROM samples WHERE metric = ?', metric);

test('heart rate, a fraction of oxygen, a distance in km, food and a mindful session arrive in the unit of their kind', async () => {
  const db = openDb(':memory:');
  await importInto(db);
  const hr = reading(db, 'heart_rate');
  assert.equal(hr.value, 61);
  assert.equal(hr.unit, null, 'bpm is the unit of the kind, so nothing extra is stored');
  assert.equal(hr.source, 'Apple Watch van L');
  assert.ok(Math.abs(reading(db, 'spo2').value - 97) < 1e-9);
  assert.equal(reading(db, 'distance_walk_run').value, 1500);
  assert.ok(Math.abs(reading(db, 'dietary_energy').value - 100) < 1e-9);
  assert.deepEqual({ ...reading(db, 'mindful_min') }, { metric: 'mindful_min', value: 10, unit: null, source: 'Mindfulness' });
  // An unknown unit is kept with the reading and not guessed at.
  assert.deepEqual({ ...reading(db, 'dietary_water') }, { metric: 'dietary_water', value: 1, unit: 'gal', source: 'Eten' });
});

test('the device attribute is read, hardware id with its comma included', async () => {
  assert.deepEqual(parseDevice(WATCH), { type: 'watch', model: 'Watch7,5', manufacturer: 'Apple Inc.', software: '10.1' });
  assert.equal(parseDevice(undefined), undefined);
  const db = openDb(':memory:');
  await importInto(db);
  const row = db.get("SELECT device_type, device_model, manufacturer, software FROM sources WHERE device_model = 'Watch7,5'");
  assert.deepEqual({ ...row }, { device_type: 'watch', device_model: 'Watch7,5', manufacturer: 'Apple Inc.', software: '10.1' });
});

test('units the export commonly uses are converted and unknown ones pass through', () => {
  const T = 'HKQuantityTypeIdentifier';
  const check = (type, value, unit, want) => {
    const got = convertUnit(T + type, value, unit);
    assert.equal(got.unit, want.unit, `${type} ${unit}`);
    assert.ok(Math.abs(got.value - want.value) < 1e-6, `${type} ${unit}: ${got.value}`);
  };
  check('HeartRate', 60, 'count/min', { value: 60, unit: 'bpm' });
  check('RespiratoryRate', 14, 'count/min', { value: 14, unit: '/min' });
  check('DistanceWalkingRunning', 1, 'mi', { value: 1609.344, unit: 'm' });
  check('FlightsClimbed', 3, 'ft', { value: 0.9144, unit: 'm' });
  check('WalkingStepLength', 10, 'in', { value: 25.4, unit: 'cm' });
  check('LeanBodyMass', 100, 'lb', { value: 45.359237, unit: 'kg' });
  check('ActiveEnergyBurned', 4.184, 'kJ', { value: 1, unit: 'kcal' });
  check('ActiveEnergyBurned', 5, 'Cal', { value: 5, unit: 'kcal' });
  check('BodyTemperature', 98.6, 'degF', { value: 37, unit: 'degC' });
  check('DietaryWater', 1, 'L', { value: 1000, unit: 'ml' });
  check('DietaryWater', 2, 'mL', { value: 2, unit: 'ml' });
  check('AppleExerciseTime', 1, 'hr', { value: 60, unit: 'min' });
  check('TimeInDaylight', 120, 's', { value: 2, unit: 'min' });
  check('Whatever', 7, 'furlong', { value: 7, unit: 'furlong' });
});

test('the pillar day values of the old fixture are unchanged', async () => {
  const db = openDb(':memory:');
  await importInto(db);
  const day = (metric) => db.get("SELECT value FROM daily WHERE metric = ? AND day = '2026-11-20'", metric)?.value;
  assert.equal(day('steps'), 900);
  assert.equal(Number(day('weight').toFixed(1)), 80.0);
  assert.equal(Number(day('body_fat').toFixed(1)), 18.2);
  assert.equal(day('hrv'), 64.2);
  assert.equal(day('sleep_min'), 450);
  assert.equal(day('sleep_onset'), -50);
  assert.equal(db.get("SELECT prio FROM samples WHERE metric = 'steps' AND value = 900").prio, 1);
});

test('a workout carries its energy and distance, from attributes or from its statistics', async () => {
  const db = openDb(':memory:');
  const totals = await importInto(db);
  assert.equal(totals.workouts, 3);
  const details = (type) => JSON.parse(db.get('SELECT details FROM workouts WHERE type = ?', type).details);
  assert.deepEqual(details('Running'), { energy_kcal: 310, distance_m: 5000 });
  const cycling = details('Cycling');
  assert.equal(cycling.energy_kcal, 412);
  assert.ok(Math.abs(cycling.distance_m - 7100) < 1e-6);
  assert.deepEqual(details('Traditional Strength Training'), {});
});

test('record types without a place in Hale are counted as skipped, and every kind is counted', async () => {
  const db = openDb(':memory:');
  const totals = await importInto(db);
  assert.equal(totals.skipped, 2);
  assert.deepEqual(totals.skippedKinds, { AppleStandHour: 2 });
  assert.equal(totals.kinds.StepCount, 2);
  assert.equal(totals.kinds.HeartRate, 1);
  assert.equal(totals.kinds.SleepAnalysis, 2);
  assert.equal(Object.values(totals.kinds).reduce((a, b) => a + b, 0), totals.samples);
  assert.equal(totals.samples, db.get('SELECT COUNT(*) AS n FROM samples').n);
});

test('replay after erasing the samples restores the same day values and stores no new raw rows', async () => {
  const db = openDb(':memory:');
  await importInto(db);
  const days = pillarDays(db);
  const samples = db.get('SELECT COUNT(*) AS n FROM samples').n;
  const rawRows = db.get('SELECT COUNT(*) AS n FROM raw').n;
  assert.ok(days.length > 0 && rawRows > 1);

  db.run('DELETE FROM samples');
  db.run('DELETE FROM daily');
  const out = await replay(db, { provider: 'owner', since: '2020-01-01' });
  assert.equal(out.failed, 0);
  assert.equal(out.ran, rawRows);
  assert.equal(out.received.heart_rate, 1);
  assert.deepEqual(pillarDays(db), days);
  assert.equal(db.get('SELECT COUNT(*) AS n FROM samples').n, samples);
  assert.equal(db.get('SELECT COUNT(*) AS n FROM raw').n, rawRows);
});

test('a broken payload is reported and the rest of the replay still runs', async () => {
  const db = openDb(':memory:');
  const at = Date.now() / 1000;
  const sample = (hour, value) => ({ samples: [{ type: 'HKQuantityTypeIdentifierHeartRate', start: `2026-11-20T0${hour}:00:00+01:00`, value }] });
  ingest(db, sample(1, 60), { provider: 'owner', now: at });
  storeRaw(db, 'owner', { samples: 'not a list' }, at + 1);
  ingest(db, sample(2, 62), { provider: 'owner', now: at + 2 });
  db.run('DELETE FROM samples');

  const out = await replay(db, { provider: 'owner' });
  assert.equal(out.payloads, 3);
  assert.equal(out.ran, 2);
  assert.equal(out.failed, 1);
  assert.equal(out.errors.length, 1);
  assert.match(out.errors[0].error, /samples/);
  assert.equal(db.get('SELECT COUNT(*) AS n FROM samples').n, 2);
  await assert.rejects(replay(db, { since: 'yesterday' }), /since/);
});

test('the replay route is for the owner: an agent token is refused, the owner is served', async () => {
  const OWNER_KEY = 'test-owner-key-0123456789';
  const db = openDb(':memory:');
  const server = createServer(createApp({ db, auth: createAuth(db, OWNER_KEY) }));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const call = (path, { method = 'GET', body, headers = {} } = {}) =>
      fetch(base + path, { method, headers: { ...(body ? { 'content-type': 'application/json' } : {}), ...headers }, body: body ? JSON.stringify(body) : undefined });
    const login = await call('/api/login', { method: 'POST', body: { key: OWNER_KEY } });
    const cookie = login.headers.get('set-cookie').split(';')[0];
    const owner = (path, opts = {}) => call(path, { ...opts, headers: { cookie } });
    const agent = async (scope) => ({ authorization: `Bearer ${(await (await owner('/api/tokens', { method: 'POST', body: { scope, name: scope } })).json()).token}` });

    await importInto(db);
    for (const scope of ['read', 'write']) {
      const headers = await agent(scope);
      assert.equal((await call('/api/replay', { method: 'POST', body: {}, headers })).status, 403, scope);
      assert.equal((await call('/api/raw', { headers })).status, 403, scope);
    }
    assert.equal((await call('/api/replay', { method: 'POST', body: {} })).status, 401);

    const raw = await (await owner('/api/raw')).json();
    assert.ok(raw.count > 1 && raw.bytes > 0 && raw.oldest <= raw.newest);
    assert.deepEqual(raw.providers.map((p) => p.provider), ['owner']);
    const done = await (await owner('/api/replay', { method: 'POST', body: { provider: 'owner', since: '2020-01-01' } })).json();
    assert.equal(done.ran, raw.count);
    assert.equal((await owner('/api/replay', { method: 'POST', body: { since: 'soon' } })).status, 400);
  } finally {
    server.close();
  }
});

test('the import result says what the server did not store', async () => {
  const db = openDb(':memory:');
  const first = await importInto(db);
  assert.equal(importSummary(first), 'Imported 13 measurements and 3 workouts.');
  // Retention removes the detail of November 2026. The same export, chosen again a year later.
  setRetention(db, 30, { confirm: true });
  applyRetention(db, { now: Date.UTC(2027, 10, 20) / 1000 });
  const again = await importInto(db);
  assert.equal(again.notStored > 0, true);
  assert.equal(again.notStored, db.get('SELECT SUM(skipped) AS n FROM sync_runs').n);
  assert.equal(importSummary(again), `Read 13 measurements and 3 workouts. ${again.notStored} measurements between 2026-11-20 and 2026-11-20 were not stored: retention removed the detail of those days, and their day values stay as they are. The rest is imported.`);
  assert.equal(importSummary({ samples: 0, workouts: 0 }), 'No relevant measurements found. Is this the export from the Health app?');
});
