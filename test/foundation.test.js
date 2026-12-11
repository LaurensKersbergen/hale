import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { dbFile, openDb, SCHEMA_VERSION } from '../src/db.js';
import { createAuth } from '../src/auth.js';
import { createApp } from '../src/app.js';
import { ingest, IngestError } from '../src/ingest.js';
import { exportLines, readRaw, snapshot, syncStatus } from '../src/archive.js';
import { listTypes, resolveType } from '../src/registry.js';
import { createSecrets, loadMasterKeys, weakKey } from '../src/secrets.js';

const NOW = Date.UTC(2026, 11, 4, 12, 0, 0) / 1000;
const at = (h, m = 0) => `2026-12-04T${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:00+01:00`;
const tmp = () => mkdtempSync(join(tmpdir(), 'hale-test-'));

test('a reading of any kind is kept, with its unit, and its kind is registered', () => {
  const db = openDb(':memory:');
  const out = ingest(
    db,
    {
      samples: [
        { metric: 'heart_rate', start: at(8), value: 61 },
        { type: 'HKQuantityTypeIdentifierOxygenSaturation', start: at(8, 5), value: 97, unit: '%' },
        { type: 'HKQuantityTypeIdentifierDietaryZinc', start: at(9), value: 4, unit: 'mg' },
        { metric: 'grip_strength', start: at(9, 30), value: 48, unit: 'kg', agg: 'max' },
        { metric: 'steps', start: at(8), end: at(9), value: 900 },
      ],
    },
    { now: NOW },
  );
  assert.deepEqual(out.received, { heart_rate: 1, spo2: 1, dietary_zinc: 1, grip_strength: 1, steps: 1 });

  const types = Object.fromEntries(listTypes(db).map((t) => [t.code, t]));
  assert.deepEqual([types.heart_rate.unit, types.heart_rate.agg, types.heart_rate.known], ['bpm', 'avg', 1]);
  assert.deepEqual([types.dietary_zinc.unit, types.dietary_zinc.agg, types.dietary_zinc.known], ['mg', 'sum', 0]);
  assert.deepEqual([types.grip_strength.unit, types.grip_strength.agg], ['kg', 'max']);

  // Only the pillar metrics get day values that Hale computes.
  assert.deepEqual(db.all('SELECT metric FROM daily').map((r) => r.metric), ['steps']);
  // A unit is stored with the reading only when it is not the unit of its kind.
  ingest(db, { samples: [{ metric: 'heart_rate', start: at(10), value: 1.1, unit: 'Hz' }] }, { now: NOW });
  assert.deepEqual(db.all("SELECT unit FROM samples WHERE metric = 'heart_rate' ORDER BY start").map((r) => r.unit), [null, 'Hz']);
});

test('one code has one meaning: SDNN and RMSSD are different kinds of HRV', () => {
  assert.equal(resolveType('HKQuantityTypeIdentifierHeartRateVariabilitySDNN').code, 'hrv');
  assert.equal(resolveType('HKQuantityTypeIdentifierHeartRateVariabilityRMSSD').code, 'hrv_rmssd');
  assert.equal(resolveType('Not a code'), null);
  assert.equal(resolveType('HKQuantityTypeIdentifierAppleSleepingBreathingDisturbances').code, 'apple_sleeping_breathing_disturbances');
});

test('every reading points at the device that measured it, per provider', () => {
  const db = openDb(':memory:');
  const watch = { type: 'watch', model: 'Watch7,5', manufacturer: 'Apple Inc.', software: '27.1' };
  ingest(db, { samples: [{ metric: 'heart_rate', start: at(8), value: 60, source: 'Watch of L', device: watch }, { metric: 'heart_rate', start: at(8, 1), value: 62, source: 'Watch of L', device: watch }] }, { now: NOW, provider: 'iPhone' });
  ingest(db, { samples: [{ metric: 'heart_rate', start: at(8), value: 59, source: 'Charge 6', device: { model: 'Charge 6' } }] }, { now: NOW, provider: 'Fitbit' });
  const sources = db.all('SELECT provider, name, device_type, device_model, manufacturer FROM sources ORDER BY provider').map((r) => ({ ...r }));
  assert.deepEqual(sources, [
    { provider: 'Fitbit', name: 'Charge 6', device_type: 'band', device_model: 'Charge 6', manufacturer: '' },
    { provider: 'iPhone', name: 'Watch of L', device_type: 'watch', device_model: 'Watch7,5', manufacturer: 'Apple Inc.' },
  ]);
  assert.equal(db.get('SELECT COUNT(DISTINCT source_id) AS n FROM samples').n, 2);
});

test('a record the source deleted is removed, and the day is worked out again', () => {
  const db = openDb(':memory:');
  const send = (body, provider = 'iPhone') => ingest(db, body, { now: NOW, provider });
  send({
    samples: [
      { metric: 'steps', start: at(8), end: at(9), value: 900, id: 'A' },
      { metric: 'steps', start: at(9), end: at(10), value: 400, id: 'B' },
    ],
    workouts: [{ type: 'Running', start: at(7), end: at(7, 40), id: 'W' }],
  });
  const steps = () => db.get("SELECT value FROM daily WHERE metric = 'steps'")?.value;
  assert.equal(steps(), 1300);

  // Another provider cannot overwrite what it did not send: its reading of the same hour sits next to it.
  send({ samples: [{ metric: 'steps', start: at(8), end: at(9), value: 5, id: 'A' }] }, 'Fitbit');
  assert.deepEqual(db.all("SELECT provider, value FROM samples WHERE start = (SELECT MIN(start) FROM samples) ORDER BY provider").map((r) => [r.provider, r.value]), [['Fitbit', 5], ['iPhone', 900]]);
  assert.equal(steps(), 1300);
  db.run("DELETE FROM samples WHERE provider = 'Fitbit'");

  // Another provider cannot remove what it did not send.
  assert.equal(send({ deleted: ['B', 'W'] }, 'Fitbit').deleted, undefined);
  assert.equal(steps(), 1300);

  const out = send({ deleted: ['B', 'W', 'unknown-id'] });
  assert.equal(out.deleted, 2);
  assert.equal(steps(), 900);
  assert.equal(db.get('SELECT COUNT(*) AS n FROM workouts').n, 0);
});

test('what a provider computed itself is kept apart from what Hale computes', () => {
  const db = openDb(':memory:');
  ingest(
    db,
    {
      samples: [{ metric: 'steps', start: at(8), end: at(9), value: 900 }],
      daily: [{ day: '2026-12-04', metric: 'steps', value: 1012, source: 'Charge 6' }, { day: 'yesterday', metric: 'steps', value: 1 }],
      scores: [{ day: '2026-12-04', category: 'readiness', value: 71, qualifier: 'good', components: { hrv: 0.6 }, source: 'Charge 6' }],
      events: [
        { category: 'sleep', type: 'main', start: '2026-12-03T23:10:00+01:00', end: at(6, 40), id: 'night-1', final: false, details: { minutes_asleep: 401 } },
      ],
    },
    { now: NOW, provider: 'Fitbit' },
  );
  assert.equal(db.get("SELECT value FROM daily WHERE metric = 'steps'").value, 900);
  assert.equal(db.get("SELECT value FROM provider_daily WHERE metric = 'steps'").value, 1012);
  assert.deepEqual({ ...db.get('SELECT category, value, qualifier, components FROM provider_scores') }, { category: 'readiness', value: 71, qualifier: 'good', components: '{"hrv":0.6}' });

  // The night belongs to the day it ends on, and is replaced when the provider sends it again.
  assert.deepEqual({ ...db.get('SELECT day, final FROM events') }, { day: '2026-12-04', final: 0 });
  ingest(db, { events: [{ category: 'sleep', type: 'main', start: '2026-12-03T23:10:00+01:00', end: at(7, 5), id: 'night-1', details: { minutes_asleep: 425 } }] }, { now: NOW, provider: 'Fitbit' });
  assert.deepEqual(db.all('SELECT final, details FROM events').map((r) => ({ ...r })), [{ final: 1, details: '{"minutes_asleep":425}' }]);
});

test('a workout keeps the details the source sent', () => {
  const db = openDb(':memory:');
  ingest(db, { workouts: [{ type: 'Running', start: at(7), end: at(7, 40), energy_kcal: 412, distance_m: 7100, avg_hr: 151, details: { indoor: false } }] }, { now: NOW });
  assert.deepEqual(JSON.parse(db.get('SELECT details FROM workouts').details), { indoor: false, energy_kcal: 412, distance_m: 7100, avg_hr: 151 });
  // Sending it again without details does not wipe them.
  ingest(db, { workouts: [{ type: 'Running', start: at(7), end: at(7, 40) }] }, { now: NOW });
  assert.equal(JSON.parse(db.get('SELECT details FROM workouts').details).energy_kcal, 412);
});

test('every payload is kept as it arrived, once, and every delivery is logged', () => {
  const db = openDb(':memory:');
  const body = { samples: [{ metric: 'steps', start: at(8), end: at(9), value: 900 }] };
  ingest(db, body, { now: NOW, provider: 'iPhone', kind: 'historical', cause: 'app_open', session: 'S1' });
  ingest(db, body, { now: NOW + 60, provider: 'iPhone' });
  ingest(db, {}, { now: NOW + 120, provider: 'iPhone' });
  assert.throws(() => ingest(db, { samples: 'nope' }, { now: NOW + 180, provider: 'iPhone' }), IngestError);

  assert.equal(db.get('SELECT COUNT(*) AS n FROM raw').n, 1);
  assert.deepEqual(readRaw(db, 1).body, body);
  // A payload that only removes records is kept as well, or a replay would bring them back.
  ingest(db, { deleted: ['gone'] }, { now: NOW + 90, provider: 'iPhone' });
  assert.equal(db.get('SELECT COUNT(*) AS n FROM raw').n, 2);
  db.run('DELETE FROM raw WHERE id = 2');
  db.run('DELETE FROM sync_runs WHERE id = 5');

  const runs = db.all('SELECT kind, cause, session, status, received, raw_id, error FROM sync_runs ORDER BY id').map((r) => ({ ...r }));
  assert.deepEqual(runs.map((r) => [r.kind, r.status, r.received]), [
    ['historical', 'ok', '{"steps":1}'],
    ['live', 'ok', '{"steps":1}'],
    ['live', 'ok', '{}'],
    ['live', 'error', '{}'],
  ]);
  assert.deepEqual([runs[0].cause, runs[0].session, runs[0].raw_id, runs[2].raw_id], ['app_open', 'S1', 1, null]);
  assert.match(runs[3].error, /must be an array/);

  const [status] = syncStatus(db, NOW + 200);
  assert.deepEqual([status.provider, status.runs, status.errors, status.quiet], ['iPhone', 4, 1, false]);
  assert.equal(syncStatus(db, NOW + 3 * 86400)[0].quiet, true);

  // Raw storage can be turned off.
  db.setSetting('raw_storage', 'off');
  ingest(db, { samples: [{ metric: 'steps', start: at(10), end: at(11), value: 5 }] }, { now: NOW });
  assert.equal(db.get('SELECT COUNT(*) AS n FROM raw').n, 1);
});

test('a database from before the archive is carried over without losing anything', () => {
  const dir = tmp();
  try {
    const file = join(dir, 'hale.db');
    const old = new DatabaseSync(file);
    old.exec(`
      CREATE TABLE samples (metric TEXT NOT NULL, start INTEGER NOT NULL, end INTEGER NOT NULL, tz INTEGER NOT NULL, day TEXT NOT NULL, value REAL NOT NULL, source TEXT NOT NULL DEFAULT '', prio INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (metric, start, end, source)) WITHOUT ROWID;
      CREATE INDEX samples_day ON samples (metric, day, start);
      CREATE TABLE workouts (start INTEGER NOT NULL, end INTEGER NOT NULL, tz INTEGER NOT NULL, day TEXT NOT NULL, type TEXT NOT NULL, strength INTEGER NOT NULL, minutes REAL NOT NULL, source TEXT NOT NULL DEFAULT '', PRIMARY KEY (start, type)) WITHOUT ROWID;
      CREATE TABLE daily (day TEXT NOT NULL, metric TEXT NOT NULL, value REAL NOT NULL, PRIMARY KEY (day, metric)) WITHOUT ROWID;
      CREATE TABLE tokens (id INTEGER PRIMARY KEY, name TEXT NOT NULL, scope TEXT NOT NULL, hash TEXT NOT NULL UNIQUE, created INTEGER NOT NULL, last_used INTEGER);
      CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL) WITHOUT ROWID;
      INSERT INTO samples VALUES ('steps', 1796367600, 1796371200, 60, '2026-12-04', 900, 'Apple Watch', 1);
      INSERT INTO workouts VALUES (1796364000, 1796366400, 60, '2026-12-04', 'Running', 0, 40, 'Apple Watch');
      INSERT INTO daily VALUES ('2026-12-04', 'steps', 900);
    `);
    old.close();

    const db = openDb(file);
    assert.equal(db.getSetting('schema_version'), SCHEMA_VERSION);
    assert.deepEqual({ ...db.get('SELECT value, unit, source_id, external_id, provider FROM samples') }, { value: 900, unit: null, source_id: 0, external_id: null, provider: '' });
    assert.equal(db.get('SELECT details FROM workouts').details, '{}');
    // And it keeps working: the same hour sent again replaces the old row.
    ingest(db, { samples: [{ metric: 'steps', start: '2026-12-04T08:00:00+01:00', end: '2026-12-04T09:00:00+01:00', value: 950, source: 'Apple Watch' }] }, { now: NOW });
    assert.equal(db.get("SELECT value FROM daily WHERE metric = 'steps'").value, 950);
    // Whoever sent the old reading again has adopted it: there is no second copy.
    assert.deepEqual(db.all('SELECT provider, value FROM samples').map((r) => [r.provider, r.value]), [['direct', 950]]);
    db.close();
    // Opening it a second time changes nothing.
    openDb(file).close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('each user has a database file of their own', () => {
  assert.equal(dbFile('/d'), join('/d', 'hale.db'));
  assert.equal(dbFile('/d', 'default'), join('/d', 'hale.db'));
  assert.equal(dbFile('/d', 'anna'), join('/d', 'users', 'anna', 'hale.db'));
  assert.throws(() => dbFile('/d', '../etc'), /user name/);
});

test('stored credentials are encrypted, and the master key can be replaced', () => {
  const dir = tmp();
  try {
    const generated = loadMasterKeys(dir, {});
    assert.equal(generated.generated, true);
    assert.equal(loadMasterKeys(dir, {}).current, generated.current);
    assert.throws(() => loadMasterKeys(dir, { MASTER_KEY: 'short' }), /at least 32/);

    const db = openDb(':memory:');
    const first = createSecrets({ current: 'a'.repeat(40) });
    const sealed = first.seal({ refresh_token: 'r-123' });
    assert.ok(!sealed.toString('latin1').includes('r-123'));
    assert.deepEqual(first.open(sealed), { value: { refresh_token: 'r-123' }, stale: false });
    db.run("INSERT INTO connections (provider, secret, connected) VALUES ('fitbit', ?, 1)", sealed);

    assert.throws(() => createSecrets({ current: 'b'.repeat(40) }).open(sealed), /cannot be decrypted/);
    const second = createSecrets({ current: 'b'.repeat(40), previous: ['a'.repeat(40)] });
    assert.equal(second.reseal(db), 1);
    assert.equal(second.reseal(db), 0);
    assert.deepEqual(createSecrets({ current: 'b'.repeat(40) }).open(db.get('SELECT secret FROM connections').secret).value, { refresh_token: 'r-123' });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a key that can be guessed is recognised', () => {
  assert.match(weakKey('short'), /shorter/);
  assert.match(weakKey('aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'), /too few/);
  assert.match(weakKey('your-secure-password-goes-here-1234'), /placeholder/);
  assert.equal(weakKey('Zk3v9QmT7xLp2RwN8sYb4HdC6fJg1AeU'), null);
});

async function boot() {
  const db = openDb(':memory:');
  const auth = createAuth(db, 'test-owner-key-0123456789');
  const server = createServer(createApp({ db, auth }));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const login = await fetch(`${base}/api/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ key: 'test-owner-key-0123456789' }) });
  const cookie = login.headers.get('set-cookie').split(';')[0];
  const owner = (path, { method = 'GET', body } = {}) =>
    fetch(base + path, { method, headers: { cookie, ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) }, body: body !== undefined ? JSON.stringify(body) : undefined });
  return { db, base, owner, close: () => server.close() };
}

test('the owner can take everything out: an export that needs no Hale, and a copy of the database', async () => {
  const s = await boot();
  const dir = tmp();
  try {
    const token = (await (await s.owner('/api/tokens', { method: 'POST', body: { scope: 'write', name: 'Fitbit' } })).json()).token;
    const sent = await fetch(`${s.base}/ingest`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'Content-Type': 'application/json', 'X-Hale-Sync-Type': 'historical', 'X-Hale-Sync-Cause': 'schedule' },
      body: JSON.stringify({ samples: [{ metric: 'steps', start: at(8), end: at(9), value: 900, source: 'Charge 6' }, { metric: 'heart_rate', start: at(8), value: 60, source: 'Charge 6' }] }),
    });
    assert.equal(sent.status, 200);

    // The provider is the name of the send link, and the headers say what kind of delivery it was.
    const { runs } = await (await s.owner('/api/sync-runs')).json();
    assert.deepEqual([runs[0].provider, runs[0].kind, runs[0].cause, runs[0].received], ['Fitbit', 'historical', 'schedule', { steps: 1, heart_rate: 1 }]);

    const status = await (await s.owner('/api/status')).json();
    assert.deepEqual([status.schema_version, status.retention_days, status.archive.readings, status.archive.kinds, status.archive.raw_payloads], [SCHEMA_VERSION, null, 2, 2, 1]);
    assert.deepEqual(status.sources.map((x) => [x.provider, x.name, x.device_type]), [['Fitbit', 'Charge 6', 'band']]);
    assert.equal(status.sync[0].quiet, false);

    const lines = gunzipSync(Buffer.from(await (await s.owner('/api/export?raw=1')).arrayBuffer())).toString('utf8').trim().split('\n').map((l) => JSON.parse(l));
    assert.equal(lines[0].row.format, 'hale-export-1');
    const tables = (name) => lines.filter((l) => l.table === name).map((l) => l.row);
    assert.equal(tables('samples').length, 2);
    assert.equal(tables('raw')[0].body.samples.length, 2);
    assert.ok(tables('metric_types').some((t) => t.code === 'heart_rate' && t.unit === 'bpm'));
    assert.ok(!JSON.stringify(lines).includes(token), 'keys are not part of an export');
    assert.equal([...exportLines(s.db)].filter((l) => l.includes('"table":"raw"')).length, 0);

    const copy = join(dir, 'copy.db');
    writeFileSync(copy, Buffer.from(await (await s.owner('/api/backup')).arrayBuffer()));
    const restored = openDb(copy);
    assert.equal(restored.get('SELECT COUNT(*) AS n FROM samples').n, 2);
    assert.equal(restored.get("SELECT value FROM daily WHERE metric = 'steps'").value, 900);
    restored.close();
    snapshot(s.db, join(dir, 'direct.db'));

    // A stored payload that cannot be read ends that download; the server keeps running.
    s.db.run("INSERT INTO raw (received, provider, sha256, bytes, payload) VALUES (1, 'x', 'broken', 3, x'00')");
    const quiet = console.error;
    console.error = () => {};
    await s.owner('/api/export?raw=1').then((r) => r.arrayBuffer()).catch(() => {});
    console.error = quiet;
    s.db.run("DELETE FROM raw WHERE sha256 = 'broken'");
    assert.equal((await s.owner('/api/status')).status, 200);

    // Neither is open to an agent or a source.
    assert.equal((await fetch(`${s.base}/api/export`, { headers: { authorization: `Bearer ${token}` } })).status, 403);
    assert.equal((await fetch(`${s.base}/api/backup`)).status, 401);

    assert.equal((await s.owner('/api/retention', { method: 'PUT', body: { days: 5 } })).status, 400);
    assert.deepEqual(await (await s.owner('/api/retention', { method: 'PUT', body: { days: 730, confirm: true } })).json(), { ok: true, retention_days: 730 });

    // What the owner uploads by hand is not kept a second time as a raw payload.
    await s.owner('/ingest', { method: 'POST', body: { samples: [{ metric: 'heart_rate', start: at(11), value: 64 }] } });
    assert.equal(s.db.get('SELECT COUNT(*) AS n FROM raw').n, 1);
    assert.deepEqual({ ...s.db.get('SELECT provider, kind, raw_id FROM sync_runs ORDER BY id DESC LIMIT 1') }, { provider: 'owner', kind: 'import', raw_id: null });

    // A source can disconnect itself; after that its key is worth nothing, and the log says why it went quiet.
    const phone = (await (await s.owner('/api/tokens', { method: 'POST', body: { scope: 'write', name: 'iPhone' } })).json()).token;
    assert.equal((await fetch(`${s.base}/api/token`, { method: 'DELETE' })).status, 401);
    assert.equal((await fetch(`${s.base}/api/token`, { method: 'DELETE', headers: { authorization: `Bearer ${phone}` } })).status, 200);
    assert.equal((await fetch(`${s.base}/ingest`, { method: 'POST', headers: { authorization: `Bearer ${phone}`, 'Content-Type': 'application/json' }, body: '{}' })).status, 401);
    assert.deepEqual({ ...s.db.get("SELECT status, cause FROM sync_runs WHERE provider = 'iPhone'") }, { status: 'disconnected', cause: 'disconnect' });

    // Erasing removes the archive as well; connections and settings stay.
    assert.equal((await s.owner('/api/data', { method: 'DELETE' })).status, 200);
    for (const table of ['samples', 'daily', 'raw', 'sync_runs', 'sources']) assert.equal(s.db.get(`SELECT COUNT(*) AS n FROM ${table}`).n, 0, table);
    assert.equal(s.db.getSetting('retention_days'), 730);
    assert.deepEqual(await (await s.owner('/api/tokens', { method: 'DELETE' })).json(), { ok: true, revoked: 1 });
  } finally {
    s.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
