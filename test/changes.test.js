import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../src/app.js';
import { createAuth } from '../src/auth.js';
import { openDb } from '../src/db.js';
import { ingest } from '../src/ingest.js';
import { startJob } from '../src/jobs.js';

const KEY = 'changes-test-owner-key-0123456789';

test('the revision changes with everything that is written, by this process or another, and with nothing else', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'hale-test-'));
  const file = join(dir, 'hale.db');
  const db = openDb(file);
  // Like a process that stores sends: another connection to the same file.
  const other = openDb(file);
  const auth = createAuth(db, KEY);
  const server = createServer(createApp({ db, auth }));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => {
    server.close();
    other.close();
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  const login = await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ key: KEY }) });
  const cookie = login.headers.get('set-cookie').split(';')[0];
  const get = async (path) => (await fetch(base + path, { headers: { cookie } })).json();
  const revision = async () => (await get('/api/changes')).revision;
  let last = await revision();
  assert.match(last, /^[\w-]{22}$/);
  const changed = async (what) => {
    const now = await revision();
    assert.notEqual(now, last, what);
    last = now;
    assert.equal(await revision(), last, `${what}: once`);
  };

  // Everything the page loads leaves it alone, or the page would load for ever.
  for (const path of ['/api/status', '/api/briefing', '/api/health', '/api/me', '/api/metrics?days=90', '/api/workouts?days=7', '/api/metric-types']) await get(path);
  assert.equal(await revision(), last, 'reading changes nothing');

  const steps = (value) => ({ samples: [{ metric: 'steps', start: Date.now() / 1000 - 60, end: Date.now() / 1000 - 30, value }] });
  ingest(other, steps(1));
  await changed('a send stored by another process');
  ingest(db, steps(2));
  await changed('a send stored here');
  const { id } = auth.createToken('iPhone', 'write');
  await changed('a new key');
  auth.revokeToken(id ?? db.get('SELECT id FROM tokens').id);
  await changed('a key that ended');
  await startJob('nothing', []).finished;
  await changed('a job');
});
