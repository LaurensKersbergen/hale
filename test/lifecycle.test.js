import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer, request } from 'node:http';
import { DatabaseSync } from 'node:sqlite';
import { existsSync, mkdtempSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SCHEMA_VERSION, openDb } from '../src/db.js';
import { RETRY_AFTER, createGate, prepareDatabases, stopServer } from '../src/lifecycle.js';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const tmp = () => mkdtempSync(join(tmpdir(), 'hale-life-'));
const KEY = 'lifecycle-owner-key-0123456789abcdef';

async function listen(handler) {
  const server = createServer(handler);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return { server, base: `http://127.0.0.1:${server.address().port}` };
}

test('until the databases are open, the server answers: up for the health check, 503 with Retry-After for the rest', async () => {
  const gate = createGate({ version: '9.9.9' });
  const { server, base } = await listen(gate);
  try {
    const health = await fetch(`${base}/healthz`);
    assert.equal(health.status, 200);
    assert.deepEqual(await health.json(), { ok: true, version: '9.9.9', starting: true });

    const status = await fetch(`${base}/api/status`);
    assert.equal(status.status, 503);
    assert.equal(status.headers.get('retry-after'), String(RETRY_AFTER));
    assert.match((await status.json()).error, /starting/);

    // An agent gets a JSON-RPC error for its own request, which it can read and retry on.
    const body = JSON.stringify({ jsonrpc: '2.0', id: 7, method: 'tools/call', params: { name: 'get_metrics' } });
    const mcp = await fetch(`${base}/mcp`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body });
    assert.equal(mcp.status, 503);
    assert.equal(mcp.headers.get('retry-after'), String(RETRY_AFTER));
    const rpc = await mcp.json();
    assert.deepEqual([rpc.jsonrpc, rpc.id, rpc.error.code, rpc.error.data], ['2.0', 7, -32000, { retry_after: RETRY_AFTER }]);
    // Also with the key in the address, and with a body that is not JSON.
    const odd = await (await fetch(`${base}/mcp/hale_r_x`, { method: 'POST', body: 'not json' })).json();
    assert.deepEqual([odd.id, odd.error.code], [null, -32000]);

    gate.open((req, res) => res.end('served'));
    assert.equal(await (await fetch(`${base}/api/status`)).text(), 'served');

    gate.stopping();
    const stopping = await fetch(`${base}/healthz`);
    assert.equal(stopping.status, 503);
    assert.equal((await fetch(`${base}/api/status`)).headers.get('retry-after'), String(RETRY_AFTER));
  } finally {
    server.close();
  }
});

test('stopping lets a request under way finish, takes no new ones, and then closes', async () => {
  let release;
  const held = new Promise((r) => (release = r));
  const gate = createGate({ version: '1' });
  gate.open(async (req, res) => {
    if (req.url === '/slow') await held;
    res.end('done');
  });
  const { server, base } = await listen(gate);
  const slow = fetch(`${base}/slow`).then((r) => r.text());
  await new Promise((r) => setTimeout(r, 50));
  let closedAt = null;
  const stopped = stopServer({ server, gate, close: () => (closedAt = Date.now()), graceMs: 5000 });
  await new Promise((r) => setTimeout(r, 50));
  // A new connection is refused.
  await assert.rejects(fetch(`${base}/fast`, { headers: { Connection: 'close' } }));
  assert.equal(closedAt, null, 'nothing is closed while a request is under way');
  release();
  assert.equal(await slow, 'done');
  const began = Date.now();
  await stopped;
  assert.ok(closedAt != null && Date.now() - began < 1000, 'and it closes as soon as that request is done');
});

test('a request that does not finish in time is cut off, and the databases are closed anyway', async () => {
  const gate = createGate({ version: '1' });
  gate.open(() => {});
  const { server, base } = await listen(gate);
  const hanging = fetch(`${base}/never`).catch((err) => err);
  await new Promise((r) => setTimeout(r, 50));
  let closed = false;
  const began = Date.now();
  await stopServer({ server, gate, close: () => (closed = true), graceMs: 300 });
  const ms = Date.now() - began;
  assert.ok(closed && ms >= 250 && ms < 2000, `stopped after ${ms} ms`);
  assert.ok((await hanging) instanceof Error, 'the caller sees the connection end, and can send again');
});

test('the databases are upgraded in a worker before the server serves from them', async () => {
  const dir = tmp();
  try {
    // One database of the current version that lost an index, and one from version 3.
    const admin = openDb(join(dir, 'hale.db'));
    admin.close();
    const member = join(dir, 'users', 'u0123456789ab', 'hale.db');
    openDb(member).close();
    const old = new DatabaseSync(member);
    old.exec("UPDATE settings SET value = '3' WHERE key = 'schema_version'; DROP INDEX samples_time;");
    old.close();

    const { finished } = prepareDatabases({ dataDir: dir });
    assert.deepEqual(await finished, [`${member}.before-upgrade`]);
    const after = new DatabaseSync(member);
    assert.equal(after.prepare("SELECT value FROM settings WHERE key = 'schema_version'").get().value, String(SCHEMA_VERSION));
    assert.ok(after.prepare("SELECT 1 FROM sqlite_master WHERE name = 'samples_time'").get());
    after.close();
    // Opening it again on the main thread finds nothing left to do.
    const again = openDb(member);
    assert.equal(again.copiedTo, null);
    again.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// The real server, as a host starts and stops it.
function boot(dir) {
  const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', 'server.js'], { cwd: ROOT, env: { PATH: process.env.PATH, PORT: '0', HOST: '127.0.0.1', DATA_DIR: dir, OWNER_KEY: KEY } });
  let out = '';
  const waiting = new Set();
  const read = (chunk) => {
    out += chunk;
    for (const wake of waiting) wake();
  };
  child.stdout.on('data', read);
  child.stderr.on('data', read);
  // Resolves with everything written so far once the pattern is in it.
  const seen = (pattern) =>
    new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`not seen: ${pattern}\n${out}`)), 10_000);
      const wake = () => {
        if (!pattern.test(out)) return;
        clearTimeout(timer);
        waiting.delete(wake);
        resolve(out);
      };
      waiting.add(wake);
      wake();
    });
  const exited = new Promise((resolve) => child.on('exit', (code, signal) => resolve({ code, signal })));
  return { child, seen, exited, output: () => out };
}

test('the server stops on SIGTERM: a send under way is stored, the databases are closed, and it ends with 0', async () => {
  const dir = tmp();
  const server = boot(dir);
  try {
    const port = /running on http:\/\/[^:]+:(\d+)/.exec(await server.seen(/Olna is running/))[1];
    await server.seen(/Olna is ready/);
    const base = `http://127.0.0.1:${port}`;
    const login = await fetch(`${base}/api/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ key: KEY }) });
    const cookie = login.headers.get('set-cookie').split(';')[0];
    const { token } = await (await fetch(`${base}/api/tokens`, { method: 'POST', headers: { cookie, 'Content-Type': 'application/json', Origin: base }, body: JSON.stringify({ name: 'iPhone', scope: 'write' }) })).json();
    assert.match(token, /^hale_w_/);

    // A phone is halfway through sending when the host says stop.
    const body = Buffer.from(JSON.stringify({ samples: [{ type: 'HKQuantityTypeIdentifierHeartRate', start: new Date(Date.now() - 3600_000).toISOString(), value: 61, unit: 'bpm', id: 'A' }] }));
    const answer = new Promise((resolve, reject) => {
      const req = request(`${base}/ingest`, { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', 'Content-Length': body.length } }, (res) => {
        let text = '';
        res.on('data', (c) => (text += c));
        res.on('end', () => resolve({ status: res.statusCode, text }));
      });
      req.on('error', reject);
      req.write(body.subarray(0, 20));
      setTimeout(() => {
        server.child.kill('SIGTERM');
        setTimeout(() => req.end(body.subarray(20)), 200);
      }, 100);
    });
    const { status, text } = await answer;
    assert.equal(status, 200, text);
    const { code, signal } = await server.exited;
    assert.deepEqual([code, signal], [0, null]);
    assert.match(server.output(), /SIGTERM: stopping/);
    // Closed properly: the write-ahead log is folded into the file and gone.
    assert.ok(!existsSync(join(dir, 'hale.db-wal')) || statSync(join(dir, 'hale.db-wal')).size === 0, 'no write-ahead log is left');
    const db = new DatabaseSync(join(dir, 'hale.db'));
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM samples WHERE metric = 'heart_rate'").get().n, 1, 'the send under way was stored');
    db.close();
  } finally {
    server.child.kill('SIGKILL');
    rmSync(dir, { recursive: true, force: true });
  }
});
