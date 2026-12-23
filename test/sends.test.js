import test from 'node:test';
import assert from 'node:assert/strict';
import { Agent, createServer, request } from 'node:http';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { openAccounts } from '../src/accounts.js';
import { createApp } from '../src/app.js';
import { eraseData } from '../src/archive.js';
import { buildExternalIndex, externalIndexDue, hasExternalIndex, openDb } from '../src/db.js';
import { ingest } from '../src/ingest.js';
import { startJob } from '../src/jobs.js';
import { startScheduler } from '../src/scheduler.js';
import { createSends, defaultWorkers } from '../src/sends.js';
import { takeTurn } from '../src/turns.js';

const OWNER_KEY = 'test-owner-key-0123456789';
const pause = (ms) => new Promise((r) => setTimeout(r, ms));
const T0 = Math.floor(Date.now() / 1000) - 400 * 86400;
const iso = (t) => new Date(t * 1000).toISOString().slice(0, 19) + '+00:00';
// n readings of heart rate, a minute apart, each with an id of its own.
const readings = (n, { from = 0, value = 60, id = 'r' } = {}) => ({
  samples: Array.from({ length: n }, (_, i) => ({ metric: 'heart_rate', start: iso(T0 + (from + i) * 60), end: iso(T0 + (from + i) * 60), value, source: 'Watch', id: `${id}-${from + i}` })),
});
const folder = () => mkdtempSync(join(tmpdir(), 'hale-sends-'));

// A server with several people that stores sends on real processes.
async function boot({ workers = 2, sends: sendOptions = {}, maxOpen } = {}) {
  const dataDir = folder();
  const sends = createSends({ workers, ...sendOptions });
  const accounts = openAccounts({ dataDir, ownerKey: OWNER_KEY, ...(maxOpen ? { maxOpen } : {}), onRemove: (file) => sends.forget(file) });
  const server = createServer(createApp({ accounts, sends, dataDir }));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const member = (name) => {
    const { key, user } = accounts.join(accounts.createInvitation().code, name, 'test', Date.now(), { consent: '1' });
    const handle = accounts.acquireById(user.id);
    const token = handle.auth.createToken('iPhone', 'write').token;
    const file = handle.db.path;
    handle.release();
    return { id: user.id, key, token, file };
  };
  const send = async (token, body, { kind = 'historical', gzip = true, headers = {} } = {}) => {
    const text = typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body);
    const res = await fetch(`${base}/ingest`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', 'x-hale-sync-type': kind, ...(gzip ? { 'content-encoding': 'gzip' } : {}), ...headers },
      body: gzip && !Buffer.isBuffer(text) ? gzipSync(text) : text,
    });
    return { status: res.status, headers: res.headers, json: await res.json() };
  };
  const count = (file, sql = 'SELECT COUNT(*) AS n FROM samples') => {
    const db = new DatabaseSync(file, { readOnly: true });
    try {
      return db.prepare(sql).get().n;
    } finally {
      db.close();
    }
  };
  return {
    accounts, sends, server, base, dataDir, member, send, count,
    async close() {
      server.closeAllConnections();
      await new Promise((r) => server.close(r));
      await sends.close();
      accounts.close();
      rmSync(dataDir, { recursive: true, force: true });
    },
  };
}

test('many people send at the same time, and each finds all of their own readings and nobody else\'s', async () => {
  // Fewer open databases than people, so they are closed and opened again under the sends.
  const s = await boot({ workers: 3, maxOpen: 4 });
  try {
    const people = Array.from({ length: 24 }, (_, i) => s.member(`Person ${i}`));
    const all = people.flatMap((p, i) => Array.from({ length: 4 }, (_, n) => s.send(p.token, readings(300, { from: n * 300, value: 40 + i }))));
    for (const r of await Promise.all(all)) {
      assert.equal(r.status, 200, r.json.error);
      assert.equal(r.json.received.heart_rate, 300);
      assert.equal(r.headers.get('accept-encoding'), 'gzip');
    }
    people.forEach((p, i) => {
      assert.equal(s.count(p.file), 1200);
      assert.equal(s.count(p.file, `SELECT COUNT(*) AS n FROM samples WHERE value != ${40 + i}`), 0);
      assert.equal(s.count(p.file, "SELECT COUNT(*) AS n FROM sync_runs WHERE status = 'ok'"), 4);
    });
    const state = s.sends.state();
    assert.equal(state.workers, 3);
    assert.deepEqual([state.ready, state.held, state.waiting], [0, 0, 0], 'nothing is left behind');
  } finally {
    await s.close();
  }
});

test('the server answers others while it stores a large send', async () => {
  const s = await boot({ workers: 1 });
  try {
    const anna = s.member('Anna');
    let stored = false;
    const large = s.send(anna.token, readings(60_000)).then((r) => ((stored = true), r));
    while (s.sends.state().ready === 0 && !stored) await pause(1);
    let slowest = 0;
    let asked = 0;
    while (!stored) {
      const began = performance.now();
      assert.equal((await fetch(`${s.base}/healthz`)).status, 200);
      slowest = Math.max(slowest, performance.now() - began);
      asked++;
    }
    assert.equal((await large).status, 200);
    // In the server itself it was one answer, after the whole send.
    assert.ok(asked > 10, `${asked} answers while it was stored, the slowest after ${Math.round(slowest)} ms`);
  } finally {
    await s.close();
  }
});

test('what is wrong with a send is said the same way from another process', async () => {
  const s = await boot({ workers: 1 });
  try {
    const { token, file } = s.member('Anna');
    const cases = [
      [await s.send(token, '{"samples": [', { gzip: false }), 400, /not valid JSON/],
      [await s.send(token, Buffer.from('not gzip')), 400, /not valid gzip/],
      [await s.send(token, gzipSync(Buffer.alloc(33 * 1024 * 1024, 32))), 413, /too large/],
      [await s.send(token, '{}', { gzip: false, headers: { 'content-encoding': 'zstd' } }), 415, /gzip/],
      [await s.send(token, { samples: 'many' }), 400, /samples/],
    ];
    for (const [r, status, message] of cases) {
      assert.equal(r.status, status);
      assert.match(r.json.error, message);
    }
    assert.equal((await s.send(token, readings(5))).status, 200, 'and the process goes on');
    assert.equal(s.count(file), 5);
  } finally {
    await s.close();
  }
});

test('a server with too much to do says when to come back', async () => {
  const s = await boot({ workers: 1, sends: { maxWaitMs: 300 } });
  try {
    const anna = s.member('Anna');
    const ben = s.member('Ben');
    const annas = s.accounts.acquireById(anna.id);
    // Somebody else is writing in Anna's file, for longer than a send waits.
    const done = await takeTurn(annas.db);
    const refused = await s.send(anna.token, readings(5));
    assert.equal(refused.status, 503);
    assert.match(refused.json.error, /send it again/);
    const wait = Number(refused.headers.get('retry-after'));
    assert.ok(Number.isInteger(wait) && wait >= 5 && wait <= 120, String(wait));
    assert.equal((await s.send(ben.token, readings(5))).status, 200, 'nobody else is held up by it');
    done();
    annas.release();
    assert.equal((await s.send(anna.token, readings(5))).status, 200);
    assert.equal(s.count(anna.file), 5, 'nothing of the refused send was stored, and all of the next');
  } finally {
    await s.close();
  }
});

test('sends wait outside the memory of the server until there is room, new data in front', async () => {
  const sends = createSends({ memory: 1000, maxWaitMs: 200 });
  const order = [];
  const first = await sends.admit(900, 'a');
  const enter = (name, bytes, who, options) => sends.admit(bytes, who, options).then((free) => (order.push(name), free));
  const history = enter('history', 400, 'b');
  const live = enter('live', 400, 'c', { live: true });
  await pause(20);
  assert.deepEqual(order, []);
  first();
  const free = [await live, await history];
  assert.deepEqual(order, ['live', 'history']);
  // Over a quarter of the room: this person waits, and somebody else goes past them.
  const more = enter('more of b', 100, 'b');
  const other = await enter('other', 100, 'd');
  await assert.rejects(more, (err) => err.status === 503 && Number(err.headers['Retry-After']) >= 5);
  assert.deepEqual(order, ['live', 'history', 'other']);
  // One more than may wait is told at once.
  const small = createSends({ memory: 10, maxWaitMs: 200, mostWaiting: 1 });
  const inside = await small.admit(10, 'a');
  const outside = small.admit(10, 'b');
  const began = performance.now();
  await assert.rejects(small.admit(10, 'c'), { status: 503 });
  assert.ok(performance.now() - began < 100);
  inside();
  (await outside)();
  // A send larger than all the room there is still gets in, once it is alone.
  for (const done of [...free, other]) done();
  (await sends.admit(5000, 'e'))();
  assert.equal(sends.state().held, 0);
});

test('a phone that is refused has sent all of its request, and can use the connection again', async () => {
  const s = await boot({ workers: 1, sends: { mostWaiting: 0 } });
  try {
    const { token } = s.member('Anna');
    const agent = new Agent({ keepAlive: true, maxSockets: 1 });
    const payload = Buffer.alloc(900_000, 32);
    const sockets = new Set();
    for (let i = 0; i < 3; i++) {
      const answer = await new Promise((resolve, reject) => {
        const req = request(`${s.base}/ingest`, { agent, method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-length': payload.length } }, (res) => res.resume().on('end', () => resolve(res)));
        req.on('socket', (socket) => sockets.add(socket)).on('error', reject).end(payload);
      });
      assert.equal(answer.statusCode, 503);
      assert.ok(Number(answer.headers['retry-after']) >= 5);
    }
    assert.equal(sockets.size, 1);
    agent.destroy();
  } finally {
    await s.close();
  }
});

test('new data goes in front of history, also of the same person', async () => {
  const s = await boot({ workers: 1 });
  try {
    const names = ['Anna', 'Ben', 'Cas', 'Dee'];
    const people = names.map((name) => s.member(name));
    const order = [];
    const sent = people.flatMap((p, i) => [0, 1].map((n) => s.send(p.token, readings(4000, { from: n * 4000 })).then(() => order.push(names[i]))));
    while (s.sends.state().ready < 8) await pause(1);
    // Dee is last in line with two sends of history, and one of them has the turn on the file.
    await s.send(people[3].token, readings(5, { from: 50_000 }), { kind: 'live' }).then(() => order.push('new'));
    assert.ok(order.length < 6, `new data came after ${order.join(', ')}`);
    await Promise.all(sent);
    assert.equal(s.count(people[3].file), 8005);
  } finally {
    await s.close();
  }
});

test('a process that dies takes one send with it, and the next is stored', async () => {
  const s = await boot({ workers: 1 });
  try {
    const anna = s.member('Anna');
    const lost = s.send(anna.token, readings(30_000));
    while (s.sends.state().pids.length === 0 || s.sends.state().ready === 0) await pause(1);
    process.kill(s.sends.state().pids[0], 'SIGKILL');
    const answer = await lost;
    assert.equal(answer.status, 503);
    assert.ok(Number(answer.headers.get('retry-after')) > 0);
    assert.equal((await s.send(anna.token, readings(30_000))).status, 200);
    assert.equal(s.count(anna.file), 30_000);
  } finally {
    await s.close();
  }
});

test('a phone that goes away while it sends leaves no room taken', async () => {
  const s = await boot({ workers: 1 });
  try {
    const { token } = s.member('Anna');
    const req = request(`${s.base}/ingest`, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-length': 100_000 } });
    req.on('error', () => {});
    req.write('{"samples": [');
    while (s.sends.state().held === 0) await pause(5);
    req.destroy();
    for (let i = 0; i < 200 && s.sends.state().held > 0; i++) await pause(5);
    assert.equal(s.sends.state().held, 0);
  } finally {
    await s.close();
  }
});

test('a person who is removed while their phone sends leaves no file behind', async () => {
  const s = await boot({ workers: 1 });
  try {
    const anna = s.member('Anna');
    assert.equal((await s.send(anna.token, readings(10))).status, 200);
    const sending = [s.send(anna.token, readings(20_000)), s.send(anna.token, readings(20_000, { from: 20_000 }))];
    while (s.sends.state().ready < 2) await pause(2);
    assert.equal(s.accounts.removeUser(anna.id), true);
    await Promise.all(sending);
    await pause(50);
    assert.equal(existsSync(join(anna.file, '..')), false);
    assert.equal((await s.send(anna.token, readings(5))).status, 401);
    assert.equal(existsSync(join(anna.file, '..')), false);
  } finally {
    await s.close();
  }
});

test('a job on a database and the sends into it take turns', async () => {
  const s = await boot({ workers: 1 });
  try {
    const anna = s.member('Anna');
    const handle = s.accounts.acquireById(anna.id);
    const job = startJob('test: write in slices', (function* () {
      for (let i = 0; i < 40; i++) {
        handle.db.tx(() => handle.db.setSetting('slices', handle.db.getSetting('slices', 0) + 1));
        yield 1;
      }
    })(), { owner: anna.id, db: handle.db });
    const sent = await Promise.all(Array.from({ length: 6 }, (_, i) => s.send(anna.token, readings(2000, { from: i * 2000 }))));
    await job.finished;
    assert.deepEqual(sent.map((r) => r.status), Array(6).fill(200));
    assert.equal(job.status, 'done', job.error);
    assert.equal(handle.db.getSetting('slices'), 40);
    handle.release();
    assert.equal(s.count(anna.file), 12_000);
  } finally {
    await s.close();
  }
});

test('the number of processes follows the processors and the memory there are', () => {
  const GB = 1024 ** 3;
  assert.equal(defaultWorkers({ processors: 10, bytes: 16 * GB }), 8);
  assert.equal(defaultWorkers({ processors: 4, bytes: 16 * GB }), 3);
  assert.equal(defaultWorkers({ processors: 32, bytes: GB }), 2);
  assert.equal(defaultWorkers({ processors: 1, bytes: GB / 4 }), 1);
  assert.ok(defaultWorkers() >= 1);
});

test('turns come in order, and one that comes too late is not waited for', async () => {
  const db = { path: '/somewhere/hale.db' };
  const order = [];
  const first = await takeTurn(db);
  const second = takeTurn(db).then((done) => (order.push('second'), done));
  const late = takeTurn(db, { maxWaitMs: 20 });
  const third = takeTurn(db).then((done) => (order.push('third'), done));
  assert.equal(await late, null);
  first();
  first();
  (await second)();
  (await third)();
  assert.deepEqual(order, ['second', 'third']);
  (await takeTurn(db))();
});

// --- the index on ids -----------------------------------------------------------------------

test('history goes in without the index on ids, removals work without it, and it is built once history is quiet', () => {
  const dir = folder();
  try {
    let db = openDb(join(dir, 'hale.db'));
    const now = Date.now() / 1000;
    assert.equal(hasExternalIndex(db), false);
    assert.equal(externalIndexDue(db, now), false, 'nothing to index');
    ingest(db, readings(50), { provider: 'iPhone', kind: 'historical' });
    ingest(db, readings(50), { provider: 'other', kind: 'live' });
    const remove = (ids) => ingest(db, { deleted: ids }, { provider: 'iPhone', kind: 'live' }).deleted;
    const left = (provider) => db.get('SELECT COUNT(*) AS n FROM samples WHERE provider = ?', provider).n;
    assert.equal(remove(['r-1', 'r-2', 'r-2', 'unknown']), 2);
    assert.deepEqual([left('iPhone'), left('other')], [48, 50], 'another provider keeps its reading with that id');

    db.close();
    db = openDb(join(dir, 'hale.db'));
    assert.equal(hasExternalIndex(db), false, 'opening it does not build the index');
    assert.equal(externalIndexDue(db, now + 3600), false, 'history came in an hour ago');
    assert.equal(externalIndexDue(db, now + 90_000), true);
    buildExternalIndex(db);
    assert.equal(externalIndexDue(db, now + 90_000), false);
    assert.equal(remove(['r-3', 'r-4']), 2);
    assert.deepEqual([left('iPhone'), left('other')], [46, 50]);
    const plan = db.all("EXPLAIN QUERY PLAN SELECT metric, day FROM samples WHERE provider = ? AND external_id IN (SELECT value FROM json_each(?))", 'iPhone', '["r-5"]').map((r) => r.detail).join('\n');
    assert.match(plan, /USING INDEX samples_external/);

    eraseData(db);
    assert.equal(hasExternalIndex(db), false, 'after erasing, history can come in fast again');
    db.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the daily round builds the index of whoever is done sending history, and of nobody else', async () => {
  const s = await boot({ workers: 1 });
  let scheduler;
  try {
    const [anna, ben, cas] = ['Anna', 'Ben', 'Cas'].map((name) => s.member(name));
    await s.send(anna.token, readings(50));
    await s.send(ben.token, readings(50));
    const old = s.accounts.acquireById(anna.id);
    old.db.run('UPDATE sync_runs SET started = started - 90000');
    old.release();
    scheduler = startScheduler({ people: s.accounts, sends: s.sends, secrets: null, upkeepAfter: 0, log: (line) => assert.fail(line) });
    const indexed = (file) => s.count(file, "SELECT COUNT(*) AS n FROM sqlite_master WHERE name = 'samples_external'");
    for (let i = 0; i < 400 && !indexed(anna.file); i++) await pause(5);
    await pause(50);
    assert.deepEqual([anna, ben, cas].map((p) => indexed(p.file)), [1, 0, 0]);
  } finally {
    scheduler?.stop();
    await s.close();
  }
});

test('the index is built in another process, next to a connection that is open', async () => {
  const s = await boot({ workers: 1 });
  try {
    const anna = s.member('Anna');
    await s.send(anna.token, readings(500));
    const handle = s.accounts.acquireById(anna.id);
    await s.sends.index(handle.db);
    assert.equal(hasExternalIndex(handle.db), true);
    assert.equal((await s.send(anna.token, { deleted: ['r-7', 'r-8'] }, { kind: 'live' })).json.deleted, 2);
    assert.equal(handle.db.get('SELECT COUNT(*) AS n FROM samples').n, 498);
    handle.release();
  } finally {
    await s.close();
  }
});

test('a database this version has prepared is opened again without writing to it', () => {
  const dir = folder();
  try {
    const file = join(dir, 'hale.db');
    openDb(file).close();
    const writer = new DatabaseSync(file);
    writer.exec('BEGIN IMMEDIATE');
    // Another connection is writing: anything openDb had to write would wait for it.
    const began = performance.now();
    const db = openDb(file);
    assert.ok(performance.now() - began < 1000);
    assert.equal(db.tryRun("INSERT INTO settings (key, value) VALUES ('x', '1')"), null, 'a write that may be left out does not wait');
    writer.exec('ROLLBACK');
    assert.equal(db.tryRun("INSERT INTO settings (key, value) VALUES ('x', '1')").changes, 1);
    writer.close();
    db.close();
    // One from another version is prepared again.
    const old = new DatabaseSync(file);
    old.exec('PRAGMA user_version = 0; DROP INDEX samples_time');
    old.close();
    const again = openDb(file);
    assert.ok(again.get("SELECT 1 AS yes FROM sqlite_master WHERE name = 'samples_time'"));
    again.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
