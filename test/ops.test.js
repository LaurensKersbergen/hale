import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { DatabaseSync } from 'node:sqlite';
import { existsSync, mkdtempSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openDb, SCHEMA_VERSION } from '../src/db.js';
import { listPriorities } from '../src/priorities.js';
import { createAuth } from '../src/auth.js';
import { createApp, VERSION } from '../src/app.js';
import { recordRun } from '../src/archive.js';
import { healthReport } from '../src/health.js';
import { listJobs, startJob } from '../src/jobs.js';
import { startScheduler } from '../src/scheduler.js';
import { railwayWithoutVolume, trustsProxy } from '../src/privileges.js';
import { ingest } from '../src/ingest.js';
import { intensitySteps, setProfile } from '../src/intensity.js';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const tmp = () => mkdtempSync(join(tmpdir(), 'hale-ops-'));
const NOW = Date.UTC(2026, 11, 4, 12, 0, 0) / 1000;

// Starts the real server as a separate process and hands back what it wrote and how it ended.
function start(env, { until = /Olna is running/, ms = 4000 } = {}) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', 'server.js'], { cwd: ROOT, env: { PATH: process.env.PATH, PORT: '0', HOST: '127.0.0.1', ...env } });
    let out = '';
    const done = (code) => resolve({ out, code, stop: () => child.kill() });
    const timer = setTimeout(() => done(null), ms);
    const read = (chunk) => {
      out += chunk;
      if (until.test(out)) {
        clearTimeout(timer);
        done(null);
      }
    };
    child.stdout.on('data', read);
    child.stderr.on('data', read);
    child.on('exit', (code) => {
      clearTimeout(timer);
      done(code);
    });
  });
}

test('choices for which source counts survive the upgrade that lets a choice name one device', () => {
  const dir = tmp();
  try {
    const file = join(dir, 'hale.db');
    openDb(file).close();
    // As version 5 had it.
    const old = new DatabaseSync(file);
    old.exec(`
      DROP TABLE priorities;
      CREATE TABLE priorities (metric TEXT NOT NULL DEFAULT '*', provider TEXT NOT NULL DEFAULT '*', device_type TEXT NOT NULL DEFAULT '*', rank INTEGER NOT NULL, PRIMARY KEY (metric, provider, device_type)) WITHOUT ROWID;
      INSERT INTO priorities VALUES ('*', 'iPhone', 'watch', 1), ('steps', 'fitbit', '*', 1);
      UPDATE settings SET value = '5' WHERE key = 'schema_version';
      PRAGMA user_version = 0;
    `);
    old.close();
    const db = openDb(file);
    assert.equal(db.copiedTo, `${file}.before-upgrade`);
    assert.deepEqual(listPriorities(db).map((r) => ({ ...r })), [
      { metric: '*', provider: 'iPhone', device_type: 'watch', device: '*', rank: 1 },
      { metric: 'steps', provider: 'fitbit', device_type: '*', device: '*', rank: 1 },
    ]);
    db.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a database from an older version is copied before it is changed, once', () => {
  const dir = tmp();
  try {
    const file = join(dir, 'hale.db');
    const old = new DatabaseSync(file);
    old.exec(`
      CREATE TABLE samples (metric TEXT NOT NULL, start INTEGER NOT NULL, end INTEGER NOT NULL, tz INTEGER NOT NULL, day TEXT NOT NULL, value REAL NOT NULL, source TEXT NOT NULL DEFAULT '', prio INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (metric, start, end, source)) WITHOUT ROWID;
      INSERT INTO samples VALUES ('steps', 1796367600, 1796371200, 60, '2026-12-04', 900, 'Apple Watch', 1);
    `);
    old.close();

    const db = openDb(file);
    assert.equal(db.copiedTo, `${file}.before-upgrade`);
    assert.equal(db.getSetting('schema_version'), SCHEMA_VERSION);
    db.close();
    // The copy is the database as it was: the old key, no provider column.
    const copy = new DatabaseSync(db.copiedTo, { readOnly: true });
    assert.deepEqual(copy.prepare('PRAGMA table_info(samples)').all().map((c) => c.name), ['metric', 'start', 'end', 'tz', 'day', 'value', 'source', 'prio']);
    assert.equal(copy.prepare('SELECT value FROM samples').get().value, 900);
    copy.close();

    // A database that is up to date is left alone, and so is a new one.
    rmSync(`${file}.before-upgrade`);
    const again = openDb(file);
    assert.equal(again.copiedTo, null);
    again.close();
    assert.equal(existsSync(`${file}.before-upgrade`), false);
    assert.equal(openDb(join(dir, 'new.db')).copiedTo, null);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('long work runs in slices, and a job that fails says so', async () => {
  const order = [];
  const job = startJob('count', (function* () {
    for (let i = 0; i < 3; i++) {
      order.push(`slice ${i}`);
      yield 10;
    }
  })());
  setImmediate(() => order.push('a request in between'));
  assert.equal(job.status, 'running');
  await job.finished;
  assert.deepEqual([job.status, job.done], ['done', 30]);
  assert.ok(order.indexOf('a request in between') < order.indexOf('slice 2'), order.join(', '));

  const broken = startJob('broken', (function* () {
    yield 1;
    throw new Error('disk full');
  })());
  await broken.finished;
  assert.deepEqual([broken.status, broken.error], ['failed', 'disk full']);
  assert.ok(listJobs().some((j) => j.name === 'broken' && !('finished' in j)));
});

test('the health report names what needs attention, and only that', () => {
  const db = openDb(':memory:');
  const report = (now = NOW) => healthReport({ db, dataDir: tmpdir(), file: ':memory:', version: VERSION, now });
  const clean = (r) => r.problems.filter((p) => !/disk|job/i.test(p));
  assert.deepEqual(clean(report()), []);
  assert.ok(report().disk.total_bytes > 0);

  recordRun(db, { provider: 'iPhone', kind: 'live', started: NOW - 3600, status: 'ok' });
  recordRun(db, { provider: 'owner', kind: 'import', started: NOW - 40 * 86400, status: 'ok' });
  assert.deepEqual(clean(report()), []);

  // Two days of silence from a source that was delivering is a problem; an import is not waited for.
  assert.deepEqual(clean(report(NOW + 3 * 86400)), ['Nothing has arrived from iPhone for 73 hours.']);
  // A source that said goodbye is not waited for either.
  recordRun(db, { provider: 'iPhone', cause: 'disconnect', started: NOW, status: 'disconnected' });
  assert.deepEqual(clean(report(NOW + 3 * 86400)), []);

  recordRun(db, { provider: 'Fitbit', kind: 'fetch', started: NOW - 7200, status: 'ok' });
  recordRun(db, { provider: 'Fitbit', kind: 'fetch', started: NOW - 60, status: 'error', error: 'HTTP 429' });
  db.run("INSERT INTO connections (provider, status, connected) VALUES ('google-health', 'reconnect', 1)");
  assert.deepEqual(clean(report()), ['The last delivery from Fitbit failed. See: node hale runs Fitbit', 'The connection to google-health needs a new sign-in.']);
  assert.equal(report().ok, false);
});

test('the health check says which version runs; the full report is for the owner', async () => {
  const db = openDb(':memory:');
  const auth = createAuth(db, 'test-owner-key-0123456789');
  const server = createServer(createApp({ db, auth, dataDir: tmpdir() }));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    assert.deepEqual(await (await fetch(`${base}/healthz`)).json(), { ok: true, version: VERSION });
    assert.match(VERSION, /^\d+\.\d+\.\d+$/);
    const agent = auth.createToken('Agent', 'read').token;
    assert.equal((await fetch(`${base}/api/health`)).status, 401);
    assert.equal((await fetch(`${base}/api/health`, { headers: { authorization: `Bearer ${agent}` } })).status, 403);
    assert.equal((await fetch(`${base}/api/jobs`, { headers: { authorization: `Bearer ${agent}` } })).status, 403);
    const login = await fetch(`${base}/api/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ key: 'test-owner-key-0123456789' }) });
    const cookie = login.headers.get('set-cookie').split(';')[0];
    const report = await (await fetch(`${base}/api/health`, { headers: { cookie } })).json();
    assert.deepEqual([report.version, report.schema_version, typeof report.uptime_seconds], [VERSION, SCHEMA_VERSION, 'number']);
  } finally {
    server.close();
  }
});

test('after a failed fetch the next try comes sooner than the usual wait', async () => {
  const db = openDb(':memory:');
  db.run("INSERT INTO connections (provider, status, connected) VALUES ('google-health', 'active', 1)");
  const at = [];
  const scheduler = startScheduler({ db, secrets: {}, every: 600, jitter: 0, random: () => 0, log: () => {}, sync: async () => (at.push(Date.now()), { ok: false, error: 'HTTP 503' }) });
  // The first run comes after min(every, 30 s) = 600 ms; the retry after a twelfth of that.
  await new Promise((r) => setTimeout(r, 900));
  scheduler.stop();
  assert.ok(at.length >= 2, `ran ${at.length} times`);
  assert.ok(at[1] - at[0] < 300, `retried after ${at[1] - at[0]} ms`);
});

test('Railway without a volume is recognised by its own variables, old and new', () => {
  const dir = tmp();
  try {
    assert.equal(railwayWithoutVolume({}, dir), false);
    assert.equal(railwayWithoutVolume({ RAILWAY_ENVIRONMENT_NAME: 'production' }, dir), true);
    assert.equal(railwayWithoutVolume({ RAILWAY_ENVIRONMENT: 'production' }, dir), true);
    assert.equal(railwayWithoutVolume({ RAILWAY_PROJECT_ID: 'p', RAILWAY_VOLUME_MOUNT_PATH: '/data' }, dir), false);
    // A data folder on a disk of its own counts as a volume, whatever the variables say.
    const mount = process.platform === 'darwin' ? '/dev' : '/proc';
    assert.notEqual(statSync(mount).dev, statSync('/').dev);
    assert.equal(railwayWithoutVolume({ RAILWAY_PROJECT_ID: 'p' }, mount), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a recount that was overtaken by a newer profile stops instead of writing old zones', () => {
  const db = openDb(':memory:');
  const iso = (t) => new Date(t * 1000).toISOString().slice(0, 19) + '+00:00';
  const samples = [];
  for (let d = 0; d < 6; d++) samples.push({ metric: 'heart_rate', start: iso(NOW - d * 86400), value: 150 });
  ingest(db, { samples }, { now: NOW });
  setProfile(db, { max_hr: 180 });
  const stale = intensitySteps(db, undefined, 2);
  stale.next();
  setProfile(db, { max_hr: 230 });
  assert.equal(stale.next().done, true);
  // 150 bpm is vigorous against 180 and only moderate against 230: every day has the new answer.
  assert.deepEqual(db.all("SELECT DISTINCT value FROM daily WHERE metric = 'intensity_vigorous_min'").map((r) => r.value), [0]);
});

test('on a host without a volume the server refuses to start and says why', async () => {
  const dir = tmp();
  try {
    const refused = await start({ DATA_DIR: dir, RAILWAY_ENVIRONMENT: 'production' });
    assert.equal(refused.code, 1);
    assert.match(refused.out, /No volume is attached.*Attach a volume mounted at \/data/);
    assert.equal(existsSync(join(dir, 'hale.db')), false);

    const allowed = await start({ DATA_DIR: dir, RAILWAY_ENVIRONMENT: 'production', HALE_ALLOW_EPHEMERAL: '1', LOG_FORMAT: 'json' });
    allowed.stop();
    // With LOG_FORMAT=json every line is one object a collector can read.
    const line = JSON.parse(allowed.out.trim().split('\n').find((l) => l.includes('Olna is running')));
    assert.deepEqual([line.level, line.version], ['info', VERSION]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('started as root, the server hands its data to an ordinary user and becomes that user', { skip: process.getuid?.() !== 0 && 'needs root, as on a host that mounts the disk as root' }, async () => {
  const dir = tmp();
  try {
    // A link in the data folder that points elsewhere is not a way to be handed that file.
    const outside = join(tmp(), 'not-yours');
    writeFileSync(outside, 'x');
    symlinkSync(outside, join(dir, 'link'));
    const run = await start({ DATA_DIR: dir, HALE_DROP_TO: 'nobody', LOG_FORMAT: 'json' }, { until: /Olna is ready/ });
    assert.equal(statSync(outside).uid, 0);
    run.stop();
    const nobody = 65534;
    assert.equal(JSON.parse(run.out.trim().split('\n').find((l) => l.includes('Olna is running'))).user, nobody);
    for (const name of ['hale.db', 'owner-key', 'master-key']) assert.equal(statSync(join(dir, name)).uid, nobody, name);
    assert.equal(statSync(dir).uid, nobody);
    // Its files stay closed to everyone else.
    assert.equal(statSync(join(dir, 'owner-key')).mode & 0o077, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the forwarded address is trusted on Railway by default, and TRUST_PROXY decides either way', () => {
  // Not on Railway: only when asked for.
  assert.equal(trustsProxy({}), false);
  assert.equal(trustsProxy({ TRUST_PROXY: '1' }), true);
  // On Railway a proxy is always in front, so it is on unless it is turned off.
  for (const name of ['RAILWAY_ENVIRONMENT_NAME', 'RAILWAY_ENVIRONMENT', 'RAILWAY_PROJECT_ID']) {
    assert.equal(trustsProxy({ [name]: 'x' }), true, name);
    assert.equal(trustsProxy({ [name]: 'x', TRUST_PROXY: '0' }), false, name);
  }
  assert.equal(trustsProxy({ TRUST_PROXY: '0' }), false);
});
