import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHmac } from 'node:crypto';
import { createServer } from 'node:http';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';
import { openDb } from '../src/db.js';
import { createAuth, sha256 } from '../src/auth.js';
import { openAccounts } from '../src/accounts.js';
import { createApp } from '../src/app.js';
import { createSecrets } from '../src/secrets.js';
import { startScheduler } from '../src/scheduler.js';
import { listJobs, startJob } from '../src/jobs.js';
import { API, PROVIDER } from '../src/providers/google-health.js';
import { createFailureGate, createRateLimiter } from '../src/ratelimit.js';

const OWNER_KEY = 'test-owner-key-0123456789';
const iso = (d) => new Date(d).toISOString().slice(0, 19) + '+00:00';
const bearer = (t) => ({ authorization: `Bearer ${t}` });
// What /api/me says about who is signed in. Next to it there is the record of consent, where
// to reach them and how many passkeys they have; those have tests of their own in
// launch.test.js and passkeys.test.js.
const nameAndRole = ({ name, role, ...rest }) => {
  // An install of one person has no accounts: nowhere to be reached, and no passkeys.
  assert.deepEqual(Object.keys(rest), name === 'Owner' ? ['consent'] : ['consent', 'email', 'passkeys']);
  return { name, role };
};

// A server with several people, on a data folder of its own.
async function boot({ dataDir = mkdtempSync(join(tmpdir(), 'hale-accounts-')), app = {}, accounts: accountOptions = {}, adminConsent = true } = {}) {
  const accounts = openAccounts({ dataDir, ownerKey: OWNER_KEY, ...accountOptions });
  const secrets = createSecrets({ current: 'm'.repeat(40) });
  const server = createServer(createApp({ accounts, secrets, dataDir, trustProxy: false, ...app }));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = async (path, { method = 'GET', body, headers = {} } = {}) => {
    const res = await fetch(base + path, {
      method,
      headers: { ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...headers },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const bytes = Buffer.from(await res.arrayBuffer());
    const text = bytes.toString('utf8');
    const isJson = (res.headers.get('content-type') || '').startsWith('application/json');
    return { status: res.status, headers: res.headers, bytes, text, json: text && isJson ? JSON.parse(text) : null };
  };
  // Signs in with a key and answers a function that calls the server as that person.
  const signIn = async (key) => {
    const login = await call('/api/login', { method: 'POST', body: { key } });
    assert.equal(login.status, 200);
    const cookie = login.headers.get('set-cookie').split(';')[0];
    const as = (path, opts = {}) => call(path, { ...opts, headers: { ...opts.headers, cookie } });
    as.cookie = cookie;
    return as;
  };
  const admin = await signIn(OWNER_KEY);
  // The admin agrees to the storing of their own health data, as the page asks of them once
  // someone else is on the server. Without it the server stores and shows nothing for them.
  if (adminConsent) assert.equal((await admin('/api/consent', { method: 'POST', body: { consent: true } })).status, 200);
  // Invites and joins a member. Answers their key, their id and a way to call as them.
  const member = async (name) => {
    const invitation = (await admin('/api/admin/invitations', { method: 'POST', body: {} })).json;
    const joined = await call('/api/join', { method: 'POST', body: { code: invitation.code, name, consent: true } });
    assert.equal(joined.status, 201);
    const as = await signIn(joined.json.key);
    const id = (await admin('/api/admin/users')).json.users.find((u) => u.name === name).id;
    const token = async (scope) => (await as('/api/tokens', { method: 'POST', body: { scope, name: `${name} ${scope}` } })).json.token;
    return { name, id, key: joined.json.key, as, token, code: invitation.code };
  };
  const close = async () => {
    await new Promise((r) => server.close(r));
    accounts.close();
    rmSync(dataDir, { recursive: true, force: true });
  };
  return { dataDir, accounts, secrets, base, call, signIn, admin, member, close, stop: () => new Promise((r) => server.close(r)) };
}

// Steps with a number nobody else has, so a leak is easy to see in any answer.
const marked = (value) => ({ samples: [{ metric: 'steps', start: iso(Date.now() - 2 * 3600_000), end: iso(Date.now() - 3600_000), value, source: 'Watch' }] });

// How many readings with this value a downloaded backup holds. The number is stored as a
// number, so looking for its digits in the bytes of the file would never find it.
function stepsInBackup(bytes, value) {
  const dir = mkdtempSync(join(tmpdir(), 'hale-backup-check-'));
  try {
    writeFileSync(join(dir, 'hale.db'), bytes);
    const db = new DatabaseSync(join(dir, 'hale.db'), { readOnly: true });
    const n = db.prepare('SELECT COUNT(*) AS n FROM samples WHERE value = ?').get(value).n;
    db.close();
    return n;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const READ_ROUTES = ['/api/briefing', '/api/metrics?days=7', '/api/metrics?metrics=steps&days=30', '/api/workouts', '/api/readings?metrics=steps&days=7', '/api/sources', '/api/metric-types', '/api/sleep', '/api/events', '/api/workouts/stats'];
const OWNER_ROUTES = ['/api/status', '/api/changes', '/api/health', '/api/sync-runs', '/api/raw', '/api/jobs', '/api/priorities', '/api/profile', '/api/providers', '/api/me'];

test('an install of one person keeps working after the upgrade: same file, same keys, same session', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'hale-accounts-'));
  // What the previous version left behind: one database with a send key and an agent key.
  const before = openDb(join(dataDir, 'hale.db'));
  const oldAuth = createAuth(before, OWNER_KEY);
  const send = oldAuth.createToken('iPhone', 'write').token;
  const read = oldAuth.createToken('Agent', 'read').token;
  const session = oldAuth.login(OWNER_KEY, 'test').session;
  before.close();

  const s = await boot({ dataDir });
  try {
    assert.ok(existsSync(join(dataDir, 'system.db')));
    assert.equal((await s.call('/ingest', { method: 'POST', body: marked(4242), headers: bearer(send) })).status, 200);
    const briefing = await s.call('/api/briefing', { headers: bearer(read) });
    assert.equal(briefing.status, 200);
    assert.match(briefing.text, /4,?242/);
    // A browser that was signed in before the upgrade still is.
    assert.equal((await s.call('/api/status', { headers: { cookie: `hale_session=${session}` } })).status, 200);
    assert.deepEqual(nameAndRole((await s.admin('/api/me')).json), { name: 'Admin', role: 'admin' });
    // The data is where it always was, and nobody else has a folder.
    const file = new DatabaseSync(join(dataDir, 'hale.db'), { readOnly: true });
    assert.equal(file.prepare('SELECT COUNT(*) AS n FROM samples').get().n, 1);
    file.close();
    assert.equal(existsSync(join(dataDir, 'users')), false);
  } finally {
    await s.close();
  }
});

test('a member joins with a code that works once, and gets a key and a file of their own', async () => {
  const s = await boot();
  try {
    const invitation = (await s.admin('/api/admin/invitations', { method: 'POST', body: {} })).json;
    assert.match(invitation.code, /^[A-Z0-9]{5}(-[A-Z0-9]{5}){3}$/);
    assert.ok(invitation.expires - Date.now() / 1000 > 6.9 * 86400 && invitation.expires - Date.now() / 1000 <= 7 * 86400);

    // A name is needed, and asking for one does not use the code up.
    assert.equal((await s.call('/api/join', { method: 'POST', body: { code: invitation.code, name: '  ' } })).status, 400);
    assert.equal((await s.call('/api/join', { method: 'POST', body: { code: 'AAAAA-AAAAA-AAAAA-AAAAA', name: 'Eve' } })).status, 401);

    // The name is shown, never used as a place on disk.
    const joined = await s.call('/api/join', { method: 'POST', body: { code: invitation.code.toLowerCase(), name: '../../etc/passwd', consent: true } });
    assert.equal(joined.status, 201);
    assert.match(joined.json.key, /^hale_u_[A-Za-z0-9_-]{43}$/);
    const folders = readdirSync(join(s.dataDir, 'users'));
    assert.equal(folders.length, 1);
    assert.match(folders[0], /^u[0-9a-f]{12}$/);
    assert.ok(existsSync(join(s.dataDir, 'users', folders[0], 'hale.db')));
    assert.equal(existsSync(join(s.dataDir, 'etc')), false);

    // The same code a second time, by anyone.
    assert.equal((await s.call('/api/join', { method: 'POST', body: { code: invitation.code, name: 'Second' } })).status, 401);

    // The key signs in; it is nowhere on disk in readable form.
    const as = await s.signIn(joined.json.key);
    assert.deepEqual(nameAndRole((await as('/api/me')).json), { name: '../../etc/passwd', role: 'member' });
    const sys = new DatabaseSync(join(s.dataDir, 'system.db'), { readOnly: true });
    const dump = JSON.stringify([sys.prepare('SELECT * FROM users').all(), sys.prepare('SELECT * FROM invitations').all(), sys.prepare('SELECT * FROM token_index').all()]);
    sys.close();
    assert.equal(dump.includes(joined.json.key), false);
    assert.equal(dump.includes(joined.json.key.slice(7)), false);
    assert.equal(dump.includes(invitation.code.replaceAll('-', '')), false);

    const list = (await s.admin('/api/admin/invitations')).json.invitations;
    assert.equal(list.length, 1);
    assert.equal(list[0].used, true);
    assert.equal('code' in list[0] || 'code_hash' in list[0], false);
  } finally {
    await s.close();
  }
});

test('an invitation that has expired or was withdrawn lets nobody in', async () => {
  const s = await boot();
  try {
    // Made eight days ago, so it ran out yesterday.
    const old = s.accounts.createInvitation(Date.now() - 8 * 86400_000);
    assert.equal((await s.call('/api/join', { method: 'POST', body: { code: old.code, name: 'Late' } })).status, 401);
    assert.equal((await s.admin('/api/admin/invitations')).json.invitations.find((i) => i.id === old.id).expired, true);

    const withdrawn = (await s.admin('/api/admin/invitations', { method: 'POST', body: {} })).json;
    assert.equal((await s.admin('/api/admin/invitations', { method: 'DELETE', body: { id: withdrawn.id } })).status, 200);
    assert.equal((await s.call('/api/join', { method: 'POST', body: { code: withdrawn.code, name: 'Gone' } })).status, 401);
    assert.equal((await s.admin('/api/admin/users')).json.users.length, 1);
  } finally {
    await s.close();
  }
});

test('nobody reads another person\'s data: not a member, not the admin, through any route or tool', async () => {
  const s = await boot();
  try {
    const anna = await s.member('Anna');
    const ben = await s.member('Ben');
    const annaSend = await anna.token('write');
    const annaRead = await anna.token('read');
    const benRead = await ben.token('read');
    const adminRead = (await s.admin('/api/tokens', { method: 'POST', body: { scope: 'read', name: 'Admin agent' } })).json.token;
    assert.equal((await s.call('/ingest', { method: 'POST', body: marked(734561), headers: bearer(annaSend) })).status, 200);

    // Anna sees her steps, by session and by key.
    assert.match((await anna.as('/api/readings?metrics=steps&days=7')).text, /734561/);
    assert.match((await s.call(`/mcp/${annaRead}`)).text, /734,?561/);

    const leak = /734[,.]?561/;
    const mcp = (name, args = {}) => ({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } });
    const tools = (await s.call('/mcp', { method: 'POST', body: { jsonrpc: '2.0', id: 1, method: 'tools/list' }, headers: bearer(benRead) })).json.result.tools.map((t) => t.name);
    assert.ok(tools.length > 3);

    for (const [who, as, key] of [['Ben', ben.as, benRead], ['the admin', s.admin, adminRead]]) {
      for (const path of [...READ_ROUTES, ...OWNER_ROUTES]) {
        // The same route, and the same route asked for someone else in every way a caller could try.
        for (const variant of [path, `${path}${path.includes('?') ? '&' : '?'}user=${anna.id}&user_id=${anna.id}&slug=x&workspace=${anna.id}`, path.replace('/api/', '/api/v1/')]) {
          const viaSession = await as(variant, { headers: { 'x-hale-user': String(anna.id), 'x-user-id': String(anna.id) } });
          assert.equal(viaSession.status, 200, `${who} ${variant}`);
          assert.doesNotMatch(viaSession.text, leak, `${who} ${variant}`);
          assert.doesNotMatch(viaSession.text, /Anna (read|write)/, `${who} ${variant}`);
        }
      }
      for (const path of READ_ROUTES) {
        const viaKey = await s.call(path, { headers: bearer(key) });
        assert.equal(viaKey.status, 200, `${who} key ${path}`);
        assert.doesNotMatch(viaKey.text, leak, `${who} key ${path}`);
      }
      for (const tool of tools) {
        const out = await s.call('/mcp', { method: 'POST', body: mcp(tool, { metrics: ['steps'], days: 30 }), headers: bearer(key) });
        assert.doesNotMatch(out.text, leak, `${who} tool ${tool}`);
      }
      assert.doesNotMatch((await s.call(`/mcp/${key}`)).text, leak);
      // The way out with everything in it, and the file itself.
      const exported = await as('/api/export?raw=1');
      assert.equal(exported.status, 200);
      assert.doesNotMatch(gunzipSync(exported.bytes).toString('utf8'), leak, `${who} export`);
      const backup = await as('/api/backup');
      assert.equal(backup.status, 200);
      assert.equal(stepsInBackup(backup.bytes, 734561), 0, `${who} backup`);
      assert.equal((await as('/api/status')).json.archive.readings, 0, `${who} status`);
    }

    // The same look at Anna's own backup does find her steps, so the check above can fail.
    assert.equal(stepsInBackup((await anna.as('/api/backup')).bytes, 734561), 1);

    // No address names a person: there is nothing to ask for by id.
    for (const path of [`/api/admin/users/${anna.id}`, `/api/admin/users/${anna.id}/export`, `/api/users/${anna.id}/briefing`, `/api/admin/export?user=${anna.id}`, `/api/admin/users/${anna.id}/tokens`, '/api/admin/tokens']) {
      assert.equal((await s.admin(path)).status, 404, path);
    }
    // What the admin does see of a person: that they exist, where to reach them and how much room they take.
    const people = (await s.admin('/api/admin/users')).json.users;
    assert.deepEqual(Object.keys(people[0]).sort(), ['bytes', 'created', 'email', 'id', 'last_delivery', 'name', 'role']);
    assert.ok(people.find((u) => u.name === 'Anna').last_delivery > 0);
    assert.doesNotMatch(JSON.stringify(people), leak);

    // Writing stays with the person too: erasing and revoking touch only their own.
    assert.equal((await ben.as('/api/data', { method: 'DELETE' })).status, 200);
    assert.equal((await s.admin('/api/data', { method: 'DELETE' })).status, 200);
    assert.equal((await ben.as('/api/tokens', { method: 'DELETE' })).status, 200);
    assert.equal((await s.admin('/api/tokens', { method: 'DELETE' })).status, 200);
    const annaTokens = (await anna.as('/api/status')).json.tokens;
    assert.equal((await ben.as(`/api/tokens/${annaTokens[0].id}`, { method: 'DELETE' })).status, 404);
    assert.match((await s.call('/api/readings?metrics=steps&days=7', { headers: bearer(annaRead) })).text, /734561/);
    assert.equal((await s.call('/api/briefing', { headers: bearer(benRead) })).status, 401);
  } finally {
    await s.close();
  }
});

test('a key and a session of two different people in one request do not add up', async () => {
  const s = await boot();
  try {
    const anna = await s.member('Anna');
    const ben = await s.member('Ben');
    const annaSend = await anna.token('write');
    const benRead = await ben.token('read');
    await s.call('/ingest', { method: 'POST', body: marked(734561), headers: bearer(annaSend) });

    // Ben's key with Anna's session: the key decides whose data, and it is a read key.
    const mixed = { ...bearer(benRead), cookie: anna.as.cookie };
    assert.doesNotMatch((await s.call('/api/readings?metrics=steps&days=7', { headers: mixed })).text, /734561/);
    assert.equal((await s.call('/api/status', { headers: mixed })).status, 403);
    assert.equal((await s.call('/api/export', { headers: mixed })).status, 403);
    // The admin's session with Anna's send key cannot read through it either.
    const adminMixed = { ...bearer(annaSend), cookie: s.admin.cookie };
    assert.equal((await s.call('/api/readings?metrics=steps&days=7', { headers: adminMixed })).status, 403);
    assert.equal((await s.call('/api/export', { headers: adminMixed })).status, 403);
    assert.equal((await s.call('/api/admin/users', { headers: adminMixed })).status, 403);
  } finally {
    await s.close();
  }
});

test('a member cannot reach the admin routes, and neither can a key', async () => {
  const s = await boot();
  try {
    const anna = await s.member('Anna');
    const adminRead = (await s.admin('/api/tokens', { method: 'POST', body: { scope: 'read' } })).json.token;
    const routes = [
      ['GET', '/api/admin/users'],
      ['DELETE', '/api/admin/users', { id: 1 }],
      ['GET', '/api/admin/invitations'],
      ['POST', '/api/admin/invitations', {}],
      ['DELETE', '/api/admin/invitations', { id: 1 }],
    ];
    for (const [method, path, body] of routes) {
      for (const p of [path, path.replace('/api/', '/api/v1/')]) {
        assert.equal((await anna.as(p, { method, body })).status, 403, `member ${method} ${p}`);
        assert.equal((await s.call(p, { method, body, headers: bearer(adminRead) })).status, 403, `key ${method} ${p}`);
        assert.equal((await s.call(p, { method, body })).status, 401, `nobody ${method} ${p}`);
      }
    }
    assert.equal((await s.admin('/api/admin/users')).json.users.length, 2);
    // The admin is not removed, by anyone.
    assert.equal((await s.admin('/api/admin/users', { method: 'DELETE', body: { id: 1 } })).status, 400);
    assert.equal((await s.admin('/api/account', { method: 'DELETE', body: { key: OWNER_KEY } })).status, 400);
    // A member's health answer has nothing about the server.
    const health = (await anna.as('/api/health')).json;
    assert.equal('server' in health, false);
    assert.equal(health.disk, null);
    const adminHealth = (await s.admin('/api/health')).json;
    assert.equal(adminHealth.server.people, 2);
    assert.ok(adminHealth.server.bytes > 0);
    assert.deepEqual(Object.keys(adminHealth.server).sort(), ['bytes', 'people']);
  } finally {
    await s.close();
  }
});

test('a session cannot be made from the owner key, another person\'s key, or a changed id', async () => {
  const s = await boot();
  try {
    const anna = await s.member('Anna');
    const ben = await s.member('Ben');
    const exp = String(Math.floor(Date.now() / 1000) + 3600);
    // What the admin could sign with what the admin holds.
    const adminSecret = createHmac('sha256', OWNER_KEY).update('hale-session-v1').digest();
    const forged = [
      `m.${anna.id}.${exp}.${createHmac('sha256', adminSecret).update(exp).digest('base64url')}`,
      `m.${anna.id}.${exp}.${createHmac('sha256', adminSecret).update(`m.${anna.id}.${exp}`).digest('base64url')}`,
      `m.${anna.id}.${exp}.${createHmac('sha256', OWNER_KEY).update(`m.${anna.id}.${exp}.${sha256(anna.key)}`).digest('base64url')}`,
      // Ben's own session with Anna's id in it.
      ben.as.cookie.replace('hale_session=', '').replace(`m.${ben.id}.`, `m.${anna.id}.`),
      `m.1.${exp}.x`,
      `m.${anna.id}.${exp}.`,
      'm.0.0.0',
    ];
    for (const value of forged) {
      assert.equal((await s.call('/api/status', { headers: { cookie: `hale_session=${value}` } })).status, 401, value.slice(0, 12));
    }
    // A member's key is not a bearer key, and an agent key does not sign in.
    assert.equal((await s.call('/api/briefing', { headers: bearer(anna.key) })).status, 401);
    assert.equal((await s.call('/api/login', { method: 'POST', body: { key: await anna.token('read') } })).status, 401);
  } finally {
    await s.close();
  }
});

test('a removed person is gone: file, keys, session, pairing code and what pointed at them', async () => {
  const s = await boot();
  try {
    const anna = await s.member('Anna');
    const ben = await s.member('Ben');
    const read = await anna.token('read');
    const send = await anna.token('write');
    await s.call('/ingest', { method: 'POST', body: marked(734561), headers: bearer(send) });
    const pairing = (await anna.as('/api/pairing', { method: 'POST', body: {} })).json;
    const folder = join(s.dataDir, 'users', readdirSync(join(s.dataDir, 'users')).find((f) => {
      const db = new DatabaseSync(join(s.dataDir, 'users', f, 'hale.db'), { readOnly: true });
      const n = db.prepare('SELECT COUNT(*) AS n FROM samples').get().n;
      db.close();
      return n > 0;
    }));

    assert.equal((await s.admin('/api/admin/users', { method: 'DELETE', body: { id: anna.id } })).status, 200);

    assert.equal(existsSync(folder), false);
    assert.equal((await anna.as('/api/status')).status, 401);
    assert.equal((await anna.as('/api/me')).status, 401);
    assert.equal((await s.call('/api/briefing', { headers: bearer(read) })).status, 401);
    assert.equal((await s.call(`/mcp/${read}`)).status, 401);
    assert.equal((await s.call('/ingest', { method: 'POST', body: marked(1), headers: bearer(send) })).status, 401);
    assert.equal((await s.call(`/ingest/${send}`, { method: 'POST', body: marked(1) })).status, 401);
    assert.equal((await s.call('/api/pair', { method: 'POST', body: { code: pairing.code } })).status, 401);
    assert.equal((await s.call('/api/login', { method: 'POST', body: { key: anna.key } })).status, 401);
    // Nothing was made again by those attempts.
    assert.equal(existsSync(folder), false);
    assert.equal((await s.admin('/api/admin/users', { method: 'DELETE', body: { id: anna.id } })).status, 404);

    const sys = new DatabaseSync(join(s.dataDir, 'system.db'));
    assert.equal(sys.prepare('SELECT COUNT(*) AS n FROM token_index WHERE user_id = ?').get(anna.id).n, 0);
    const row = sys.prepare('SELECT * FROM users WHERE id = ?').get(anna.id);
    assert.equal(row.key_hash, null);
    assert.equal(row.name, '');
    assert.ok(row.removed > 0);

    // An index row that still points at the removed person, or at the wrong person, opens nothing.
    sys.prepare("INSERT INTO token_index (hash, user_id, kind) VALUES (?, ?, 'token')").run(sha256(read), anna.id);
    assert.equal((await s.call('/api/briefing', { headers: bearer(read) })).status, 401);
    sys.prepare('UPDATE token_index SET user_id = ? WHERE hash = ?').run(ben.id, sha256(read));
    assert.equal((await s.call('/api/briefing', { headers: bearer(read) })).status, 401);
    sys.prepare('UPDATE token_index SET user_id = 1 WHERE hash = ?').run(sha256(read));
    assert.equal((await s.call('/api/briefing', { headers: bearer(read) })).status, 401);
    // And Ben's own key pointed at the admin does not read the admin's data.
    const benRead = await ben.token('read');
    sys.prepare('UPDATE token_index SET user_id = 1 WHERE hash = ?').run(sha256(benRead));
    assert.equal((await s.call('/api/briefing', { headers: bearer(benRead) })).status, 401);
    sys.close();
    assert.equal(existsSync(folder), false);

    // The next person does not get the old id.
    const cara = await s.member('Cara');
    assert.ok(cara.id > ben.id);
    assert.equal((await anna.as('/api/status')).status, 401);
  } finally {
    await s.close();
  }
});

test('a person removes their own account with their key, and only their own', async () => {
  const s = await boot();
  try {
    const anna = await s.member('Anna');
    const ben = await s.member('Ben');
    assert.equal((await anna.as('/api/account', { method: 'DELETE', body: {} })).status, 401);
    assert.equal((await anna.as('/api/account', { method: 'DELETE', body: { key: ben.key } })).status, 401);
    assert.equal((await anna.as('/api/account', { method: 'DELETE', body: { key: OWNER_KEY } })).status, 401);
    assert.equal((await s.call('/api/account', { method: 'DELETE', body: { key: anna.key } })).status, 401);
    assert.equal((await anna.as('/api/account', { method: 'DELETE', body: { key: anna.key }, headers: { origin: 'https://evil.example' } })).status, 403);
    assert.equal((await s.admin('/api/admin/users')).json.users.length, 3);

    const gone = await anna.as('/api/account', { method: 'DELETE', body: { key: anna.key } });
    assert.equal(gone.status, 200);
    assert.match(gone.headers.get('set-cookie'), /Max-Age=0/);
    assert.equal((await anna.as('/api/me')).status, 401);
    assert.deepEqual((await s.admin('/api/admin/users')).json.users.map((u) => u.name), ['Admin', 'Ben']);
    assert.equal(readdirSync(join(s.dataDir, 'users')).length, 1);
    assert.equal((await ben.as('/api/me')).status, 200);
  } finally {
    await s.close();
  }
});

test('a phone paired by a member sends into that member\'s file', async () => {
  const s = await boot();
  try {
    const anna = await s.member('Anna');
    const adminPairing = (await s.admin('/api/pairing', { method: 'POST', body: {} })).json;
    const pairing = (await anna.as('/api/pairing', { method: 'POST', body: {} })).json;
    assert.match(pairing.code, /^[A-Z0-9]{8}$/);
    const paired = await s.call('/api/pair', { method: 'POST', body: { code: pairing.code, name: 'iPhone' } });
    assert.equal(paired.headers.get('accept-encoding'), 'gzip', 'the phone may gzip from its first send');
    assert.equal(paired.status, 200);
    // The code worked once.
    assert.equal((await s.call('/api/pair', { method: 'POST', body: { code: pairing.code } })).status, 401);
    assert.equal((await s.call('/api/v1/ingest', { method: 'POST', body: marked(734561), headers: bearer(paired.json.token) })).status, 200);
    assert.equal((await anna.as('/api/status')).json.archive.readings, 1);
    assert.equal((await s.admin('/api/status')).json.archive.readings, 0);
    // The admin's own code still pairs the admin's phone.
    const own = await s.call('/api/pair', { method: 'POST', body: { code: adminPairing.code } });
    assert.equal(own.status, 200);
    assert.equal((await s.admin('/api/status')).json.tokens.length, 1);
    // The phone says goodbye with its own key.
    assert.equal((await s.call('/api/token', { method: 'DELETE', headers: bearer(paired.json.token) })).status, 200);
    assert.equal((await s.call('/ingest', { method: 'POST', body: marked(1), headers: bearer(paired.json.token) })).status, 401);
  } finally {
    await s.close();
  }
});

test('a provider sign-in lands with the person who started it, and the scheduler fetches for everyone', async () => {
  const s = await boot({ app: { publicUrl: 'https://hale.example' } });
  const env = { GOOGLE_CLIENT_ID: process.env.GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET: process.env.GOOGLE_CLIENT_SECRET };
  const realFetch = globalThis.fetch;
  process.env.GOOGLE_CLIENT_ID = 'client-1';
  process.env.GOOGLE_CLIENT_SECRET = 'secret-1';
  const answer = (body) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
  // Google, as far as connecting goes. Everything else is the real network (this server).
  globalThis.fetch = async (url, init) => {
    const href = String(url);
    if (href === API.tokenUrl) return answer({ access_token: 'access-1', refresh_token: 'refresh-1', expires_in: 3600, scope: 'openid email' });
    if (href === API.userinfoUrl) return answer({ email: 'anna@example.com' });
    if (href.startsWith(API.base)) return href.endsWith(API.identityPath) ? answer({ healthUserId: 'health-1' }) : answer({ dataPoints: [] });
    return realFetch(url, init);
  };
  try {
    const anna = await s.member('Anna');
    const ben = await s.member('Ben');
    const CALLBACK = '/api/providers/google-health/callback';
    // Starts a consent the way the page does. Answers the state and the cookie the browser got.
    const begin = async (person) => {
      const res = await person.as('/api/providers/google-health/connect', { method: 'POST', body: {} });
      const cookie = res.headers.get('set-cookie');
      assert.match(cookie, /^hale_connect=[\w-]{43}; HttpOnly; SameSite=Lax; Path=\/api\/providers\/google-health; Max-Age=600; Secure$/);
      return { state: new URL(res.json.url).searchParams.get('state'), cookie: cookie.split(';')[0], start: res.json.start };
    };
    const connected = async (person) => (await person.as('/api/providers')).json.providers;

    assert.equal((await s.call(`${CALLBACK}?code=c&state=never-handed-out`, { headers: { cookie: ben.as.cookie } })).status, 400);

    // Anna starts a consent and hands the link to Ben. Ben finishes it at Google with his own
    // account and comes back in his own browser: nothing is connected, for either of them.
    let consent = await begin(anna);
    const stolen = await s.call(`${CALLBACK}?code=c&state=${consent.state}`, { headers: { cookie: ben.as.cookie } });
    assert.equal(stolen.status, 403);
    assert.match(stolen.text, /Nothing was connected/);
    assert.doesNotMatch(stolen.text, /Fitbit is connected/);
    assert.deepEqual(await connected(anna), []);
    assert.deepEqual(await connected(ben), []);
    // The refused attempt used the link up, also for the browser that started it.
    assert.equal((await s.call(`${CALLBACK}?code=c&state=${consent.state}&again=1`, { headers: { cookie: `${anna.as.cookie}; ${consent.cookie}` } })).status, 400);

    // Nobody's browser at all, and a browser with a cookie of another consent: refused.
    consent = await begin(anna);
    assert.equal((await s.call(`${CALLBACK}?code=c&state=${consent.state}`)).status, 403);
    consent = await begin(anna);
    const other = await begin(ben);
    assert.equal((await s.call(`${CALLBACK}?code=c&state=${consent.state}`, { headers: { cookie: `${ben.as.cookie}; ${other.cookie}` } })).status, 403);
    assert.deepEqual(await connected(anna), []);

    // The right browser, signed in as someone else (or signed out): refused as well.
    consent = await begin(anna);
    const wrongPerson = await s.call(`${CALLBACK}?code=c&state=${consent.state}&again=1`, { headers: { cookie: `${ben.as.cookie}; ${consent.cookie}` } });
    assert.equal(wrongPerson.status, 403);
    assert.match(wrongPerson.text, /Nothing was connected/);
    assert.deepEqual(await connected(anna), []);
    assert.deepEqual(await connected(ben), []);

    // The way it goes in Anna's own browser. Google sends her back from another site, so the
    // session cookie stays behind the first time; the page takes one step inside Hale and
    // then it comes along.
    consent = await begin(anna);
    const first = await s.call(`${CALLBACK}?code=c&state=${consent.state}`, { headers: { cookie: consent.cookie } });
    assert.equal(first.status, 200);
    assert.doesNotMatch(first.text, /Fitbit is connected/);
    assert.ok(first.text.includes(`href="${CALLBACK}?code=c&#38;state=${consent.state}&#38;again=1"`), first.text);
    assert.deepEqual(await connected(anna), []);
    const back = await s.call(`${CALLBACK}?code=c&state=${consent.state}&again=1`, { headers: { cookie: `${anna.as.cookie}; ${consent.cookie}` } });
    assert.equal(back.status, 200);
    assert.match(back.text, /Fitbit is connected/);
    assert.equal((await s.call(`${CALLBACK}?code=c&state=${consent.state}&again=1`, { headers: { cookie: `${anna.as.cookie}; ${consent.cookie}` } })).status, 400);

    // The link the command prints opens Google from a browser that is signed in, and from
    // no other.
    assert.equal(consent.start, 'https://hale.example/api/providers/google-health/start');
    assert.equal((await fetch(`${s.base}/api/providers/google-health/start`, { redirect: 'manual' })).status, 401);
    const viaLink = await fetch(`${s.base}/api/providers/google-health/start`, { redirect: 'manual', headers: { cookie: ben.as.cookie } });
    assert.equal(viaLink.status, 302);
    assert.ok(viaLink.headers.get('location').startsWith(API.authUrl));
    assert.match(viaLink.headers.get('set-cookie'), /^hale_connect=[\w-]{43}; HttpOnly; SameSite=Lax/);
    // The command cannot hand a cookie to a browser, so it prints that link and not Google's.
    const printed = await new Promise((resolve) => {
      execFile(process.execPath, ['--disable-warning=ExperimentalWarning', fileURLToPath(new URL('../hale.js', import.meta.url)), 'connect', 'fitbit'], { env: { PATH: process.env.PATH, HALE_URL: s.base, HALE_KEY: anna.key } }, (error, stdout) => resolve(stdout));
    });
    assert.match(printed, /browser where you are signed in to Olna/);
    assert.ok(printed.includes('  https://hale.example/api/providers/google-health/start\n'), printed);
    assert.doesNotMatch(printed, /accounts\.google\.com/);

    assert.equal((await anna.as('/api/providers')).json.providers[0].account, 'anna@example.com');
    assert.deepEqual((await ben.as('/api/providers')).json.providers, []);
    assert.deepEqual((await s.admin('/api/providers')).json.providers, []);
    assert.doesNotMatch((await s.admin('/api/health')).text, /anna@example\.com|google-health/);

    // A consent started by someone who was removed before Google answered goes nowhere.
    const late = await begin(ben);
    await s.admin('/api/admin/users', { method: 'DELETE', body: { id: ben.id } });
    assert.equal((await s.call(`${CALLBACK}?code=c&state=${late.state}&again=1`, { headers: { cookie: `${ben.as.cookie}; ${late.cookie}` } })).status, 403);
    assert.equal(readdirSync(join(s.dataDir, 'users')).length, 1);

    // The hourly round visits every person, each with their own database.
    const cara = await s.member('Cara');
    const row = s.accounts.acquireById(anna.id).db.get('SELECT secret FROM connections WHERE provider = ?', PROVIDER);
    const caraDb = s.accounts.acquireById(cara.id).db;
    caraDb.run("INSERT INTO connections (provider, account, status, secret, scopes, cursor, connected) VALUES (?, 'cara@example.com', 'active', ?, '', '{}', 1)", PROVIDER, row.secret);
    const visited = [];
    const scheduler = startScheduler({
      people: s.accounts,
      secrets: s.secrets,
      log: () => {},
      sync: async ({ db }) => {
        visited.push(db.get('SELECT account FROM connections').account);
        if (visited.length === 1) throw new Error('first person fails');
        return { ok: true };
      },
    });
    try {
      // One person's failure is reported and does not keep the next person waiting.
      assert.equal(await scheduler.tick(), 'failed');
      assert.deepEqual(visited, ['anna@example.com', 'cara@example.com']);
    } finally {
      scheduler.stop();
    }
  } finally {
    globalThis.fetch = realFetch;
    for (const [k, v] of Object.entries(env)) {
      if (v == null) delete process.env[k];
      else process.env[k] = v;
    }
    await s.close();
  }
});

test('jobs and their names stay with the person they work for', async () => {
  const s = await boot();
  try {
    const anna = await s.member('Anna');
    const ben = await s.member('Ben');
    // Changing the birth year counts active minutes again, as a job.
    await s.call('/ingest', { method: 'POST', body: { samples: [{ metric: 'heart_rate', start: iso(Date.now() - 3600_000), end: iso(Date.now() - 3600_000), value: 150, source: 'Watch' }] }, headers: bearer(await anna.token('write')) });
    const changed = await anna.as('/api/profile', { method: 'PUT', body: { birth_year: 1987 } });
    assert.equal(changed.status, 200);
    assert.equal(changed.json.recounting, true);
    assert.equal((await anna.as('/api/jobs')).json.jobs.length, 1);
    assert.deepEqual((await ben.as('/api/jobs')).json.jobs, []);
    assert.deepEqual((await s.admin('/api/jobs')).json.jobs.filter((j) => /active minutes/.test(j.name)), []);
    assert.deepEqual((await ben.as('/api/health')).json.jobs, []);
    assert.equal((await ben.as('/api/profile')).json.birth_year, null);
  } finally {
    await s.close();
  }
});

test('every /api route also answers under /api/v1', async () => {
  const s = await boot();
  try {
    assert.equal((await s.admin('/api/v1/status')).status, 200);
    assert.equal((await s.admin('/api/v1/me')).json.role, 'admin');
    assert.equal((await s.call('/api/v1/status')).status, 401);
    assert.equal((await s.call('/api/v1/login', { method: 'POST', body: { key: 'wrong' } })).status, 401);
    assert.equal((await s.admin('/api/v1/nothing-here')).status, 404);
    assert.equal((await s.admin('/api/v11/status')).status, 404);
    assert.match((await s.call('/openapi.json')).json.info.description, /\/api\/v1\//);
  } finally {
    await s.close();
  }
});

test('an install of one person answers under /api/v1 too, and has no admin routes', async () => {
  const db = openDb(':memory:');
  const auth = createAuth(db, OWNER_KEY);
  const server = createServer(createApp({ db, auth }));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const cookie = `hale_session=${auth.login(OWNER_KEY, 'test').session}`;
    const get = async (path, method = 'GET') => {
      const res = await fetch(base + path, { method, headers: { cookie, 'content-type': 'application/json' }, body: method === 'GET' ? undefined : '{}' });
      return { status: res.status, json: await res.json() };
    };
    assert.equal((await get('/api/v1/status')).status, 200);
    assert.deepEqual(nameAndRole((await get('/api/me')).json), { name: 'Owner', role: 'admin' });
    assert.equal((await get('/api/admin/users')).status, 404);
    assert.equal((await get('/api/join', 'POST')).status, 404);
    assert.equal((await get('/api/account', 'DELETE')).status, 400);
    assert.equal('server' in (await get('/api/health')).json, false);
  } finally {
    server.close();
  }
});

test('wrong keys and wrong codes are slowed down per address, with Retry-After', async () => {
  const s = await boot();
  try {
    const anna = await s.member('Anna');
    // The header is not believed here, so changing it does not give a fresh count.
    for (let i = 0; i < 8; i++) assert.equal((await s.call('/api/login', { method: 'POST', body: { key: 'nope' }, headers: { 'x-forwarded-for': `203.0.113.${i}` } })).status, 401);
    const locked = await s.call('/api/login', { method: 'POST', body: { key: 'nope' }, headers: { 'x-forwarded-for': '198.51.100.9' } });
    assert.equal(locked.status, 429);
    assert.ok(Number(locked.headers.get('retry-after')) > 0 && Number(locked.headers.get('retry-after')) <= 900);
    // An address over its own limit is refused before the key is compared, right key or not:
    // otherwise the answer would still tell a right guess from a wrong one.
    for (const key of [anna.key, OWNER_KEY]) {
      const refused = await s.call('/api/login', { method: 'POST', body: { key } });
      assert.equal(refused.status, 429);
      assert.ok(Number(refused.headers.get('retry-after')) > 0);
    }
    // From an address that guessed nothing, the right keys sign in.
    assert.ok(s.accounts.login(anna.key, 'another address').session);
    assert.ok(s.accounts.login(OWNER_KEY, 'another address').session);

    const invitation = (await s.admin('/api/admin/invitations', { method: 'POST', body: {} })).json;
    for (let i = 0; i < 5; i++) assert.equal((await s.call('/api/join', { method: 'POST', body: { code: `WRONG-WRONG-WRONG-WRON${i}`, name: 'Eve' } })).status, 401);
    const joinLocked = await s.call('/api/join', { method: 'POST', body: { code: 'WRONG-WRONG-WRONG-WRONG', name: 'Eve' } });
    assert.equal(joinLocked.status, 429);
    assert.ok(Number(joinLocked.headers.get('retry-after')) > 0);
    // The right code from that address is refused as well, and is not used up.
    assert.equal((await s.call('/api/join', { method: 'POST', body: { code: invitation.code, name: 'Eve' } })).status, 429);
    assert.equal((await s.admin('/api/admin/invitations')).json.invitations.find((i) => i.id === invitation.id).used, false);
    // The person with the right code gets in from their own address.
    assert.match(s.accounts.join(invitation.code, 'Eve', 'another address', Date.now(), { consent: '1' }).key, /^hale_u_/);

    // Removing an account asks for the key again. Wrong keys are counted. After too many the
    // right key from that address is refused too, and nothing is removed.
    for (let i = 0; i < 8; i++) assert.equal((await anna.as('/api/account', { method: 'DELETE', body: { key: 'nope' } })).status, 401);
    assert.equal((await anna.as('/api/account', { method: 'DELETE', body: { key: 'nope' } })).status, 429);
    const kept = await anna.as('/api/account', { method: 'DELETE', body: { key: anna.key } });
    assert.equal(kept.status, 429);
    assert.ok(Number(kept.headers.get('retry-after')) > 0);
    assert.equal((await anna.as('/api/me')).json.name, 'Anna');
  } finally {
    await s.close();
  }
});

test('behind a proxy the address comes from the header, and each address has its own count', async () => {
  const s = await boot({ app: { trustProxy: true } });
  try {
    const anna = await s.member('Anna');
    const attempt = (key, from) => s.call('/api/login', { method: 'POST', body: { key }, headers: { 'x-forwarded-for': from } });
    for (let i = 0; i < 8; i++) assert.equal((await attempt('nope', '203.0.113.1')).status, 401);
    assert.equal((await attempt('nope', '203.0.113.1')).status, 429);
    assert.equal((await attempt('nope', '203.0.113.2')).status, 401);
    // The right key signs in from the address that is under its limit. The address that is
    // over it is refused, right key or not.
    assert.equal((await attempt(OWNER_KEY, '203.0.113.2')).status, 200);
    assert.equal((await attempt(OWNER_KEY, '203.0.113.1')).status, 429);
    assert.equal((await attempt(anna.key, '203.0.113.1')).status, 429);

    // The same for removing an account: refused from the address that guessed, done from another.
    const remove = (key, from) => anna.as('/api/account', { method: 'DELETE', body: { key }, headers: { 'x-forwarded-for': from } });
    for (let i = 0; i < 8; i++) assert.equal((await remove('nope', '203.0.113.5')).status, 401);
    assert.equal((await remove(anna.key, '203.0.113.5')).status, 429);
    assert.equal((await remove(anna.key, '203.0.113.6')).status, 200);
  } finally {
    await s.close();
  }
});

test('wrong tries in total never refuse a right key or code, and an address over its own limit always is', () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'hale-accounts-'));
  const accounts = openAccounts({ dataDir, ownerKey: OWNER_KEY });
  try {
    const t0 = Date.now();
    const invite = () => accounts.createInvitation(t0).code;
    const anna = accounts.join(invite(), 'Anna', 'home', t0, { consent: '1' });
    // A hundred wrong tries, each from another address: the total is reached for all three.
    for (let i = 0; i < 100; i++) {
      accounts.login('nope', `login ${i}`, t0);
      accounts.join('WRONG-WRONG-WRONG-WRONG', 'Eve', `join ${i}`, t0, { consent: '1' });
      accounts.redeemPairing('WRONG234', 'x', t0, `pair ${i}`);
    }
    assert.equal(accounts.login('nope', 'new', t0).error, 'throttled');
    assert.equal(accounts.join('WRONG-WRONG-WRONG-WRONG', 'Eve', 'new', t0, { consent: '1' }).error, 'throttled');
    assert.equal(accounts.redeemPairing('WRONG234', 'x', t0, 'new').error, 'throttled');
    // The right values still go through, from an address that guessed nothing.
    assert.ok(accounts.login(anna.key, 'home', t0).session);
    assert.ok(accounts.login(OWNER_KEY, 'home', t0).session);
    assert.match(accounts.join(invite(), 'Ben', 'home', t0, { consent: '1' }).key, /^hale_u_/);
    const handle = accounts.acquireById(anna.user.id);
    const pairing = handle.auth.createPairing(t0).code;
    handle.release();
    assert.match(accounts.redeemPairing(pairing, 'iPhone', t0, 'home').token, /^hale_w_/);

    // An address that reached its own limit earlier is refused with the right value too,
    // until its window ends.
    const later = t0 + 16 * 60_000;
    for (let i = 0; i < 8; i++) assert.equal(accounts.login('nope', 'guesser', later).error, 'invalid');
    assert.deepEqual(accounts.login(anna.key, 'guesser', later + 1000), { error: 'throttled', retryAfter: 899 });
    assert.ok(accounts.login(anna.key, 'guesser', later + 15 * 60_000).session);
    for (let i = 0; i < 5; i++) assert.equal(accounts.join('WRONG-WRONG-WRONG-WRONG', 'Eve', 'guesser', later, { consent: '1' }).error, 'invalid');
    const code = accounts.createInvitation(later).code;
    assert.equal(accounts.join(code, 'Cas', 'guesser', later, { consent: '1' }).error, 'throttled');
    assert.match(accounts.join(code, 'Cas', 'guesser', later + 15 * 60_000, { consent: '1' }).key, /^hale_u_/);
  } finally {
    accounts.close();
    rmSync(dataDir, { recursive: true, force: true });
  }
});

test('one key has a limit of its own, and it does not slow anyone else', async () => {
  const s = await boot({ app: { rateLimit: 20 } });
  try {
    const anna = await s.member('Anna');
    const ben = await s.member('Ben');
    const annaRead = await anna.token('read');
    const benRead = await ben.token('read');
    const statuses = [];
    for (let i = 0; i < 25; i++) statuses.push((await s.call('/api/metric-types', { headers: bearer(annaRead) })).status);
    assert.equal(statuses.filter((x) => x === 200).length, 20);
    const refused = await s.call('/api/metric-types', { headers: bearer(annaRead) });
    assert.equal(refused.status, 429);
    assert.ok(Number(refused.headers.get('retry-after')) >= 1 && Number(refused.headers.get('retry-after')) <= 60);
    assert.equal((await s.call('/api/metric-types', { headers: bearer(benRead) })).status, 200);
  } finally {
    await s.close();
  }

  // The limit the server runs with leaves room for a phone that sends years of history.
  const limiter = createRateLimiter({ max: 6000 });
  const start = Date.now();
  for (let i = 0; i < 6000; i++) assert.equal(limiter.take('phone', start + i), 0);
  assert.ok(limiter.take('phone', start + 6000) > 0);
  assert.equal(limiter.take('phone', start + 60_000), 0);
  const gate = createFailureGate({ max: 2, maxTotal: 3, windowMs: 1000 });
  gate.fail('a', 0);
  gate.fail('a', 1);
  assert.equal(gate.wait('a', 2), 1);
  assert.equal(gate.wait('b', 2), 0);
  gate.fail('b', 3);
  assert.ok(gate.wait('c', 4) > 0);
  assert.equal(gate.wait('c', 1100), 0);
});

test('only so many databases stay open, and all are closed when the server stops', async () => {
  const s = await boot({ accounts: { maxOpen: 3 } });
  try {
    const people = [];
    for (const name of ['A', 'B', 'C', 'D', 'E']) people.push(await s.member(name));
    for (const p of people) assert.equal((await p.as('/api/status')).status, 200);
    await new Promise((r) => setTimeout(r, 50));
    assert.ok(s.accounts.openCount() <= 3, `open: ${s.accounts.openCount()}`);
    // A database that was closed is opened again when its person comes back.
    assert.deepEqual(nameAndRole((await people[0].as('/api/me')).json), { name: 'A', role: 'member' });
    assert.equal((await people[0].as('/api/status')).status, 200);
    assert.equal((await s.admin('/api/admin/users')).json.users.length, 6);
    // A download in progress keeps its database open until it is done.
    const exported = await people[1].as('/api/export');
    assert.equal(exported.status, 200);
    assert.ok(gunzipSync(exported.bytes).length > 0);
  } finally {
    await s.stop();
    s.accounts.close();
    assert.equal(s.accounts.openCount(), 0);
    rmSync(s.dataDir, { recursive: true, force: true });
  }
});

test('a person removed while work on their data is going on loses the file when that work lets go', async () => {
  // Room for one open database, so the removed person's database is under pressure to close
  // while the work still holds it.
  const s = await boot({ accounts: { maxOpen: 1 } });
  try {
    const anna = await s.member('Anna');
    const folder = join(s.dataDir, 'users', readdirSync(join(s.dataDir, 'users'))[0]);
    const busy = s.accounts.acquireById(anna.id);
    assert.equal(s.accounts.removeUser(anna.id), true);
    assert.equal(s.accounts.acquireById(anna.id), null);
    assert.equal((await anna.as('/api/status')).status, 401);
    assert.ok(existsSync(folder));
    // Other people come and go meanwhile. The work can still read its database.
    const ben = await s.member('Ben');
    assert.equal((await ben.as('/api/status')).status, 200);
    assert.equal((await s.admin('/api/status')).status, 200);
    assert.equal(busy.db.get('SELECT COUNT(*) AS n FROM samples').n, 0);
    assert.ok(existsSync(folder));
    busy.release();
    assert.equal(existsSync(folder), false);
    assert.ok(s.accounts.openCount() <= 2, `open: ${s.accounts.openCount()}`);
  } finally {
    await s.close();
  }
});

test('a removed person leaves no file behind when the server stops, or stopped, before the work let go', async () => {
  const s = await boot();
  const users = join(s.dataDir, 'users');
  try {
    const anna = await s.member('Anna');
    const annaFolder = join(users, readdirSync(users)[0]);
    const ben = await s.member('Ben');
    const benFolder = join(users, readdirSync(users).find((f) => join(users, f) !== annaFolder));
    // A job or a download holds each database while its person is removed.
    s.accounts.acquireById(anna.id);
    s.accounts.acquireById(ben.id);
    assert.equal(s.accounts.removeUser(anna.id), true);
    assert.ok(existsSync(annaFolder));

    // The server is killed: nothing lets go, nothing is tidied. The next start tidies, and
    // leaves the people who are still here alone.
    const next = openAccounts({ dataDir: s.dataDir, ownerKey: OWNER_KEY });
    try {
      assert.equal(existsSync(annaFolder), false);
      assert.ok(existsSync(join(benFolder, 'hale.db')));
      // A folder nobody on the list owns is left alone and counted for the admin.
      assert.equal('leftover_folders' in (await s.admin('/api/health')).json.server, false);
      mkdirSync(join(users, 'someone-put-this-here'));
      writeFileSync(join(users, 'someone-put-this-here', 'notes.txt'), 'keep');
      assert.equal((await s.admin('/api/health')).json.server.leftover_folders, 1);
      assert.equal('server' in (await ben.as('/api/health')).json, false);
    } finally {
      next.close();
    }
    assert.ok(existsSync(join(users, 'someone-put-this-here', 'notes.txt')));
    assert.ok(existsSync(join(s.dataDir, 'hale.db')));

    // The server stops in the ordinary way while Ben's database is still held.
    assert.equal(s.accounts.removeUser(ben.id), true);
    assert.ok(existsSync(benFolder));
    await s.stop();
    s.accounts.close();
    assert.equal(existsSync(benFolder), false);
    assert.deepEqual(readdirSync(users), ['someone-put-this-here']);
    assert.ok(existsSync(join(s.dataDir, 'hale.db')));
  } finally {
    rmSync(s.dataDir, { recursive: true, force: true });
  }
});

test('ten wrong pairing codes from a stranger do not take away anyone\'s code', async () => {
  const s = await boot();
  try {
    const anna = await s.member('Anna');
    const code = (await anna.as('/api/pairing', { method: 'POST', body: {} })).json.code;
    const adminCode = (await s.admin('/api/pairing', { method: 'POST', body: {} })).json.code;
    // Under the limit the right code works from the address wrong ones came from.
    for (let i = 0; i < 9; i++) assert.equal((await s.call('/api/pair', { method: 'POST', body: { code: 'WRONG234' } })).status, 401);
    assert.equal((await s.call('/api/pair', { method: 'POST', body: { code: adminCode } })).status, 200);
    assert.equal((await s.call('/api/pair', { method: 'POST', body: { code: 'WRONG234' } })).status, 401);
    const refused = await s.call('/api/pair', { method: 'POST', body: { code: 'WRONG234' } });
    assert.equal(refused.status, 429);
    // Over the limit that address is refused before the code is looked at, right code or not.
    assert.equal((await s.call('/api/pair', { method: 'POST', body: { code, name: 'iPhone' } })).status, 429);
    assert.equal((await anna.as('/api/status')).json.tokens.length, 0);
    // The code is not taken away: Anna's phone, on its own address, still pairs with it.
    const paired = s.accounts.redeemPairing(code, { toString: 1 }, Date.now(), 'the phone');
    assert.match(paired.token, /^hale_w_/);
    assert.equal((await anna.as('/api/status')).json.tokens.length, 1);

    // Counted per address: the wrong codes of one address do not count for another.
    const t0 = Date.now();
    for (let i = 0; i < 10; i++) assert.equal(s.accounts.redeemPairing('WRONG234', 'x', t0, 'address one').error, 'invalid');
    assert.equal(s.accounts.redeemPairing('WRONG234', 'x', t0, 'address one').error, 'throttled');
    assert.equal(s.accounts.redeemPairing('WRONG234', 'x', t0, 'address two').error, 'invalid');
  } finally {
    await s.close();
  }
});

test('one person\'s many jobs do not push out what another person still wants to read', async () => {
  // Owners nobody else in this file uses: the list of jobs is shared by the whole process.
  const [a, b] = [9001, 9002];
  const failed = startJob('broken for b', (function* () {
    yield 1;
    throw new Error('disk full');
  })(), { owner: b });
  let last;
  for (let i = 0; i < 25; i++) last = startJob(`job ${i} for a`, [1], { owner: a });
  await last.finished;
  assert.deepEqual(listJobs(b).map((j) => [j.name, j.status, j.error]), [['broken for b', 'failed', 'disk full']]);
  assert.equal(failed.status, 'failed');
  // Each person keeps their own last twenty.
  assert.deepEqual(listJobs(a).map((j) => j.name), Array.from({ length: 20 }, (_, i) => `job ${i + 5} for a`));
});

test('one person\'s queue of jobs does not hold up another person\'s job', async () => {
  const [ann, bob] = [9003, 9004];
  const order = [];
  const steps = function* (label, n) {
    for (let i = 0; i < n; i++) {
      order.push(label);
      yield 1;
    }
  };
  // Thirty profile changes by Ann, each asking for a recount of twenty slices.
  const asked = Array.from({ length: 30 }, (_, i) => startJob('count active minutes again', steps(`ann${i}`, 20), { owner: ann }));
  // The first runs. The second waits, and every later one takes its place instead of queueing.
  assert.equal(new Set(asked).size, 2);
  assert.deepEqual(listJobs(ann).map((j) => [j.name, j.status]), [['count active minutes again', 'running'], ['count active minutes again', 'waiting']]);
  assert.equal(asked[1], asked[29]);

  // Bob's retention starts at once and takes turns with Ann's job, slice by slice.
  const retention = startJob('apply retention', steps('bob', 5), { owner: bob });
  assert.equal(retention.status, 'running');
  await retention.finished;
  assert.equal(retention.status, 'done');
  assert.equal(asked[0].status, 'running');
  assert.equal(order.filter((label) => label.startsWith('ann')).length <= 6, true, order.join(' '));

  // Ann's jobs still run one at a time, and the one that waited did the newest work asked for.
  await Promise.all(asked.map((job) => job.finished));
  assert.deepEqual(order.slice(-21), ['ann0', ...Array(20).fill('ann29')]);
  assert.equal(order.includes('ann1'), false);
  assert.deepEqual(listJobs(ann).map((j) => [j.status, j.done]), [['done', 20], ['done', 20]]);
  // A job of the same name for someone else is not replaced.
  const other = startJob('count active minutes again', steps('bob2', 1), { owner: bob });
  assert.notEqual(other, asked[1]);
  await other.finished;
});

test('signing out ends the session on the server, for a member and for the admin', async () => {
  const s = await boot();
  try {
    const anna = await s.member('Anna');
    // Her other browser, signed in a little later.
    const second = (path) => s.call(path, { headers: { cookie: second.cookie } });
    second.cookie = `hale_session=${s.accounts.login(anna.key, 'other browser', Date.now() + 5000).session}`;
    assert.equal((await anna.as('/api/logout', { method: 'POST', body: {} })).status, 200);
    // The cookie that was signed out is worth nothing; her other browser stays signed in.
    assert.equal((await anna.as('/api/me')).status, 401);
    assert.equal((await second('/api/me')).status, 200);
    const adminToo = await s.signIn(OWNER_KEY);
    assert.equal((await adminToo('/api/logout', { method: 'POST', body: {} })).status, 200);
    assert.equal((await adminToo('/api/me')).status, 401);
    assert.equal(s.accounts.sessionUser(adminToo.cookie.split('=')[1]), null);
    // Signing in again right away gives a session that works, not the one that was ended.
    assert.equal((await (await s.signIn(OWNER_KEY))('/api/me')).status, 200);
    assert.equal((await (await s.signIn(anna.key))('/api/me')).json.name, 'Anna');
    // Signing out with no session, or with nonsense, is not an error and stores nothing.
    assert.equal((await s.call('/api/logout', { method: 'POST', body: {}, headers: { cookie: 'hale_session=made.up' } })).status, 200);
    // It holds after a restart.
    await s.stop();
    s.accounts.close();
    const again = await boot({ dataDir: s.dataDir });
    try {
      assert.equal((await again.call('/api/me', { headers: { cookie: anna.as.cookie } })).status, 401);
      assert.equal((await again.call('/api/me', { headers: { cookie: second.cookie } })).status, 200);
    } finally {
      await again.close();
    }
  } catch (err) {
    rmSync(s.dataDir, { recursive: true, force: true });
    throw err;
  }
});

test('a name is plain text of 1 to 40 characters, and no two people share one', async () => {
  const s = await boot();
  try {
    const invitation = (await s.admin('/api/admin/invitations', { method: 'POST', body: {} })).json;
    const join = (name, code = invitation.code) => s.call('/api/join', { method: 'POST', body: { code, name, consent: true } });
    // Not text, empty, only characters that do not show, too long: asked again, never a crash.
    for (const name of [{ toString: 1 }, 7, ['Anna'], null, '', '   ', '\u202e\u200b', 'x'.repeat(41)]) {
      const res = await join(name);
      assert.equal(res.status, 400, JSON.stringify(name));
      assert.match(res.json.error, /1 to 40 characters/);
    }
    // Only the admin is called the admin.
    for (const name of ['Admin', 'admin', ' ADMIN ', 'Ad\u200bmin', 'Owner', '\uff21dmin']) {
      const res = await join(name);
      assert.equal(res.status, 409, JSON.stringify(name));
      assert.match(res.json.error, /Choose another name/);
    }
    // None of that used the code up.
    assert.equal((await s.admin('/api/admin/invitations')).json.invitations[0].used, false);

    // Characters that turn the text around or hide in it are taken out.
    const joined = await join('  An\u202ena\u0007 \u2066B.\u2069 ');
    assert.equal(joined.status, 201);
    assert.equal(joined.json.name, 'Anna B.');
    // The second person who asks for a name gets a number after it.
    const more = async (name) => (await join(name, (await s.admin('/api/admin/invitations', { method: 'POST', body: {} })).json.code)).json.name;
    assert.equal(await more('ANNA b.'), 'ANNA b. 2');
    assert.equal(await more('Anna B.'), 'Anna B. 3');
    assert.equal(await more('y'.repeat(40)), 'y'.repeat(40));
    assert.equal(await more('y'.repeat(40)), `${'y'.repeat(38)} 2`);
    const names = (await s.admin('/api/admin/users')).json.users.map((u) => u.name);
    assert.equal(new Set(names.map((n) => n.toLowerCase())).size, names.length);
  } finally {
    await s.close();
  }
});

test('one slow account does not keep the hourly fetch from the other people', async () => {
  const s = await boot();
  try {
    const people = [];
    for (const name of ['Anna', 'Ben', 'Cara', 'Dirk']) {
      const person = await s.member(name);
      const handle = s.accounts.acquireById(person.id);
      handle.db.run("INSERT INTO connections (provider, account, status, secret, scopes, cursor, connected) VALUES (?, ?, 'active', 'x', '', '{}', 1)", PROVIDER, name);
      handle.release();
      people.push(person);
    }
    const visited = [];
    const lines = [];
    let running = 0;
    let most = 0;
    let finishAnna;
    let annaDone = false;
    const scheduler = startScheduler({
      people: s.accounts,
      secrets: s.secrets,
      log: (line) => lines.push(line),
      budget: 200,
      sync: async ({ db }) => {
        const account = db.get('SELECT account FROM connections').account;
        visited.push(account);
        most = Math.max(most, ++running);
        // Anna's provider does not answer until the test says so.
        if (account === 'Anna') await new Promise((resolve) => (finishAnna = resolve));
        else await new Promise((resolve) => setTimeout(resolve, 10));
        if (account === 'Anna') annaDone = true;
        running--;
        return { ok: true };
      },
    });
    try {
      const began = Date.now();
      assert.equal(await scheduler.tick(), 'ran');
      // Everyone had their turn while Anna's fetch was still waiting, two at a time at most.
      assert.deepEqual(visited, ['Anna', 'Ben', 'Cara', 'Dirk']);
      assert.equal(annaDone, false);
      assert.equal(most, 2);
      assert.ok(Date.now() - began < 2000, `the round took ${Date.now() - began} ms`);
      assert.equal(lines.length, 1);
      assert.match(lines[0], /taking more than/);
      // Her database stays open for the fetch that is still going on, until it is done.
      assert.equal(s.accounts.removeUser(people[0].id), true);
      const folders = readdirSync(join(s.dataDir, 'users')).length;
      finishAnna();
      await new Promise((resolve) => setTimeout(resolve, 20));
      assert.equal(annaDone, true);
      assert.equal(readdirSync(join(s.dataDir, 'users')).length, folders - 1);
    } finally {
      scheduler.stop();
    }
  } finally {
    await s.close();
  }
});

test('with one person on the server the hourly fetch waits for the fetch, as before', async () => {
  const s = await boot();
  try {
    s.accounts.acquireById(1).db.run("INSERT INTO connections (provider, account, status, secret, scopes, cursor, connected) VALUES (?, 'admin', 'active', 'x', '', '{}', 1)", PROVIDER);
    let finish;
    const lines = [];
    const scheduler = startScheduler({ people: s.accounts, secrets: s.secrets, log: (line) => lines.push(line), budget: 20, sync: () => new Promise((resolve) => (finish = () => resolve({ ok: true }))) });
    try {
      let outcome = null;
      const round = scheduler.tick().then((o) => (outcome = o));
      await new Promise((resolve) => setTimeout(resolve, 80));
      assert.equal(outcome, null);
      assert.equal(await scheduler.tick(), 'busy');
      finish();
      assert.equal(await round, 'ran');
      assert.deepEqual(lines, []);
    } finally {
      scheduler.stop();
    }
  } finally {
    await s.close();
  }
});

test('a second start finds the same people, keys and sessions', async () => {
  const first = await boot();
  const anna = await first.member('Anna');
  const read = await anna.token('read');
  await first.stop();
  first.accounts.close();

  const s = await boot({ dataDir: first.dataDir });
  try {
    assert.equal((await s.call('/api/briefing', { headers: bearer(read) })).status, 200);
    assert.equal((await s.call('/api/me', { headers: { cookie: anna.as.cookie } })).json.name, 'Anna');
    assert.equal((await (await s.signIn(anna.key))('/api/me')).json.role, 'member');
    // A key that lost its index row (a restored backup) is found again at start.
    const sys = new DatabaseSync(join(s.dataDir, 'system.db'));
    sys.prepare('DELETE FROM token_index').run();
    sys.close();
    assert.equal((await s.call('/api/briefing', { headers: bearer(read) })).status, 401);
  } finally {
    await s.stop();
    s.accounts.close();
  }
  const third = await boot({ dataDir: first.dataDir });
  try {
    assert.equal((await third.call('/api/briefing', { headers: bearer(read) })).status, 200);
  } finally {
    await third.close();
  }
});

test('the commands: users, invite and remove-user, and a member using their own key', async () => {
  const s = await boot();
  const CLI = fileURLToPath(new URL('../hale.js', import.meta.url));
  const hale = (args, env = { OWNER_KEY }) =>
    new Promise((resolve) => {
      execFile(process.execPath, ['--disable-warning=ExperimentalWarning', CLI, ...args], { env: { PATH: process.env.PATH, HALE_URL: s.base, ...env } }, (error, stdout, stderr) => resolve({ code: error ? error.code : 0, out: stdout, err: stderr }));
    });
  try {
    const invitation = JSON.parse((await hale(['invite', '--json'])).out);
    assert.match(invitation.code, /^[A-Z0-9]{5}(-[A-Z0-9]{5}){3}$/);
    assert.equal(invitation.link, `${s.base}/#join=${invitation.code}`);
    const shown = await hale(['invite']);
    assert.match(shown.out, /works once, for 7 days/);
    assert.match(shown.out, /Code +[A-Z0-9-]{23}\n/);

    const joined = (await s.call('/api/join', { method: 'POST', body: { code: invitation.code, name: 'Anna', consent: true } })).json;
    await s.call('/ingest', { method: 'POST', body: marked(734561), headers: bearer((await (await s.signIn(joined.key))('/api/tokens', { method: 'POST', body: { scope: 'write' } })).json.token) });

    const list = await hale(['users']);
    assert.match(list.out, /1 +Admin +admin/);
    assert.match(list.out, /2 +Anna +member +\d{4}-\d\d-\d\d +just now/);
    assert.match(list.out, /1 invitation not used yet/);
    assert.equal(JSON.parse((await hale(['users', '--json'])).out).users.length, 2);

    // A member runs the same commands with their own key and gets their own data.
    const own = await hale(['status', '--json'], { HALE_KEY: joined.key });
    assert.equal(JSON.parse(own.out).archive.readings, 1);
    assert.equal(JSON.parse((await hale(['status', '--json'])).out).archive.readings, 0);
    // No command of the admin shows a member's numbers.
    for (const command of [['briefing'], ['metrics'], ['sources'], ['runs'], ['raw'], ['users'], ['health'], ['links']]) {
      assert.doesNotMatch((await hale(command)).out, /734[,.]?561/, command[0]);
    }
    // A member is not the admin.
    const refused = await hale(['users'], { HALE_KEY: joined.key });
    assert.equal(refused.code, 1);
    assert.match(refused.err, /Only the admin/);
    assert.equal((await hale(['remove-user', 'Admin', '--yes'], { HALE_KEY: joined.key })).code, 1);

    const unsure = await hale(['remove-user', 'Anna']);
    assert.equal(unsure.code, 1);
    assert.match(unsure.err, /To go ahead: node hale remove-user Anna --yes/);
    assert.equal((await hale(['remove-user', 'Nobody', '--yes'])).code, 1);
    assert.match((await hale(['remove-user', 'Admin', '--yes'])).err, /The admin cannot be removed/);
    assert.match((await hale(['remove-user', 'anna', '--yes'])).out, /Removed Anna\./);
    assert.equal((await hale(['status'], { HALE_KEY: joined.key })).code, 1);
    assert.equal(JSON.parse((await hale(['users', '--json'])).out).users.length, 1);
  } finally {
    await s.close();
  }
});
