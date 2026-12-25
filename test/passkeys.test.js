// Signing in without a key to save: a passkey made on the person's own device. And the
// e-mail address a person gives when they join, so whoever runs the service can reach them.
// The device is played here: it makes a key pair, and signs what a real one would sign.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, randomBytes, sign } from 'node:crypto';
import { createServer } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join as pathJoin } from 'node:path';
import { cleanEmail, openAccounts } from '../src/accounts.js';
import { createApp } from '../src/app.js';
import { deviceName, relyingParty, verifyAssertion, verifyRegistration } from '../src/passkeys.js';
import { createSecrets } from '../src/secrets.js';

const OWNER_KEY = 'test-owner-key-0123456789';
const sha256 = (data) => createHash('sha256').update(data).digest();
const b64 = (bytes) => Buffer.from(bytes).toString('base64url');
const u16 = (n) => Buffer.from([n >> 8, n & 255]);
const u32 = (n) => Buffer.from([n >>> 24, (n >> 16) & 255, (n >> 8) & 255, n & 255]);

// A device with one passkey for one address.
function device({ origin, rpId }, kind = 'ec') {
  const pair = kind === 'ec' ? generateKeyPairSync('ec', { namedCurve: 'prime256v1' }) : kind === 'rsa' ? generateKeyPairSync('rsa', { modulusLength: 2048 }) : generateKeyPairSync('ed25519');
  const algorithm = { ec: -7, rsa: -257, ed25519: -8 }[kind];
  const id = randomBytes(16);
  let count = 0;
  // flags: 1 the person was there, 4 the device checked it was them, 64 a new passkey follows.
  const authData = ({ attested = false, flags = 0x05, at = rpId } = {}) => Buffer.concat([sha256(at), Buffer.from([flags | (attested ? 0x40 : 0)]), u32(++count), ...(attested ? [Buffer.alloc(16), u16(id.length), id, Buffer.from('a0', 'hex')] : [])]);
  const clientData = (type, challenge, from = origin) => Buffer.from(JSON.stringify({ type, challenge, origin: from, crossOrigin: false }));
  return {
    id: b64(id),
    create: (challenge, { from } = {}) => ({ id: b64(id), public_key: b64(pair.publicKey.export({ format: 'der', type: 'spki' })), algorithm, authenticator_data: b64(authData({ attested: true })), client_data: b64(clientData('webauthn.create', challenge, from)) }),
    get(challenge, { from, flags, at, type = 'webauthn.get', spoil = false } = {}) {
      const auth = authData({ flags, at });
      const client = clientData(type, challenge, from);
      const signature = sign(kind === 'ed25519' ? null : 'sha256', Buffer.concat([auth, sha256(client)]), pair.privateKey);
      if (spoil) signature[signature.length - 1] ^= 1;
      return { id: b64(id), authenticator_data: b64(auth), client_data: b64(client), signature: b64(signature) };
    },
  };
}

async function boot(app = {}) {
  const dataDir = mkdtempSync(pathJoin(tmpdir(), 'hale-passkeys-'));
  const accounts = openAccounts({ dataDir, ownerKey: OWNER_KEY });
  const server = createServer(createApp({ accounts, secrets: createSecrets({ current: 'm'.repeat(40) }), dataDir, trustProxy: false, ...app }));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = async (path, { method = 'GET', body, cookie } = {}) => {
    const res = await fetch(base + path, { method, headers: { ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...(cookie ? { cookie } : {}) }, body: body !== undefined ? JSON.stringify(body) : undefined });
    const text = await res.text();
    return { status: res.status, cookie: res.headers.get('set-cookie')?.split(';')[0] ?? null, json: text.startsWith('{') ? JSON.parse(text) : null };
  };
  const as = (cookie) => (path, opts = {}) => call(path, { ...opts, cookie });
  const admin = as((await call('/api/login', { method: 'POST', body: { key: OWNER_KEY } })).cookie);
  await admin('/api/consent', { method: 'POST', body: { consent: true } });
  const invite = async () => (await admin('/api/admin/invitations', { method: 'POST', body: {} })).json.code;
  // Joins and signs in: { key, me }, me calls the server as that person.
  const join = async (name, email = `${name.toLowerCase()}@example.com`) => {
    const joined = await call('/api/join', { method: 'POST', body: { code: await invite(), name, email, consent: true } });
    assert.equal(joined.status, 201, JSON.stringify(joined.json));
    return { key: joined.json.key, me: as((await call('/api/login', { method: 'POST', body: { key: joined.json.key } })).cookie) };
  };
  // Makes a passkey for the signed-in person on a device, and gives the device back.
  const enrol = async (me, kind) => {
    const d = device(relyingParty(base), kind);
    const options = (await me('/api/passkeys/options', { method: 'POST', body: {} })).json;
    const made = await me('/api/passkeys', { method: 'POST', body: d.create(options.challenge) });
    assert.equal(made.status, 201, JSON.stringify(made.json));
    return Object.assign(d, { number: made.json.passkey.id });
  };
  const challenge = async () => (await call('/api/passkey/options', { method: 'POST', body: {} })).json.challenge;
  const close = async () => {
    await new Promise((r) => server.close(r));
    accounts.close();
    rmSync(dataDir, { recursive: true, force: true });
  };
  return { base, call, as, admin, invite, join, enrol, challenge, close, accounts };
}

test('an e-mail address is kept when someone joins, and a hosted service takes nobody in without one', async () => {
  assert.equal(cleanEmail('  Anna@Example.COM '), 'anna@example.com');
  for (const wrong of ['', 'anna', 'anna@', '@example.com', 'anna@example', 'a b@example.com', 'anna@example.com, bob@example.com', 'x'.repeat(250) + '@example.com', null, 7]) assert.equal(cleanEmail(wrong), null, String(wrong));

  const s = await boot({ hosted: true, legal: { privacy: () => ({ version: '1', open_decisions: 0 }), terms: () => ({}), security: () => ({}) } });
  try {
    assert.deepEqual((await s.call('/api/signin')).json, { passkeys: false, email: 'required' });
    const code = await s.invite();
    const without = await s.call('/api/join', { method: 'POST', body: { code, name: 'Anna', consent: true } });
    assert.equal(without.status, 400);
    assert.match(without.json.error, /e-mail address/);
    assert.equal((await s.call('/api/join', { method: 'POST', body: { code, name: 'Anna', email: 'not an address', consent: true } })).status, 400);
    // Neither used the code up.
    const joined = await s.call('/api/join', { method: 'POST', body: { code, name: 'Anna', email: ' Anna@Example.com ', consent: true } });
    assert.equal(joined.status, 201);
    const anna = s.as((await s.call('/api/login', { method: 'POST', body: { key: joined.json.key } })).cookie);
    assert.equal((await anna('/api/me')).json.email, 'anna@example.com');
    // The admin sees where to reach each person, and nothing of their data.
    assert.equal((await s.admin('/api/admin/users')).json.users.find((u) => u.name === 'Anna').email, 'anna@example.com');
    // It is theirs to change, and not to take away on a service that needs it.
    assert.equal((await anna('/api/account/email', { method: 'PUT', body: { email: 'anna@new.example' } })).json.email, 'anna@new.example');
    assert.equal((await anna('/api/account/email', { method: 'PUT', body: { email: 'nope' } })).status, 400);
    assert.equal((await anna('/api/account/email', { method: 'PUT', body: { email: '' } })).status, 400);
    assert.equal((await anna('/api/me')).json.email, 'anna@new.example');
    // A removed person's address goes with them.
    await anna('/api/account', { method: 'DELETE', body: { key: joined.json.key } });
    assert.doesNotMatch(JSON.stringify((await s.admin('/api/admin/users')).json), /anna@/);
  } finally {
    await s.close();
  }
});

test('on a server of your own the e-mail address is optional', async () => {
  const s = await boot();
  try {
    assert.equal((await s.call('/api/signin')).json.email, 'optional');
    const joined = await s.call('/api/join', { method: 'POST', body: { code: await s.invite(), name: 'Bo', consent: true } });
    assert.equal(joined.status, 201);
    const bo = s.as((await s.call('/api/login', { method: 'POST', body: { key: joined.json.key } })).cookie);
    assert.equal((await bo('/api/me')).json.email, null);
    assert.equal((await bo('/api/account/email', { method: 'PUT', body: { email: 'bo@example.com' } })).json.email, 'bo@example.com');
    assert.equal((await bo('/api/account/email', { method: 'PUT', body: { email: '' } })).json.email, null);
  } finally {
    await s.close();
  }
});

test('a passkey: made while signed in, then it signs in by itself', async () => {
  const s = await boot();
  try {
    const anna = await s.join('Anna');
    assert.equal((await s.call('/api/signin')).json.passkeys, false);
    const phone = await s.enrol(anna.me);
    assert.equal((await s.call('/api/signin')).json.passkeys, true);
    const list = (await anna.me('/api/passkeys')).json.passkeys;
    assert.deepEqual(Object.keys(list[0]).sort(), ['created', 'id', 'last_used', 'name']);
    assert.equal((await anna.me('/api/me')).json.passkeys, 1);

    // A session is named by the second it ends, so one made in the same second as another
    // of the same person is that same session. This one is made a second later.
    await new Promise((r) => setTimeout(r, 1100));
    const login = await s.call('/api/passkey/login', { method: 'POST', body: phone.get(await s.challenge()) });
    assert.equal(login.status, 200);
    assert.equal((await s.as(login.cookie)('/api/me')).json.name, 'Anna');
    assert.ok((await anna.me('/api/passkeys')).json.passkeys[0].last_used > 0);
    // Signing out ends that session on the server, like any other.
    await s.as(login.cookie)('/api/logout', { method: 'POST', body: {} });
    assert.equal((await s.as(login.cookie)('/api/me')).status, 401);

    // The other kinds of key a device may make work the same.
    for (const kind of ['rsa', 'ed25519']) {
      const d = await s.enrol(anna.me, kind);
      assert.equal((await s.call('/api/passkey/login', { method: 'POST', body: d.get(await s.challenge()) })).status, 200, kind);
    }
    // The admin can have one too, next to the owner key.
    const mac = await s.enrol(s.admin);
    const asAdmin = await s.call('/api/passkey/login', { method: 'POST', body: mac.get(await s.challenge()) });
    assert.equal((await s.as(asAdmin.cookie)('/api/me')).json.role, 'admin');
  } finally {
    await s.close();
  }
});

test('a passkey answer that is not right signs nobody in', async () => {
  const s = await boot();
  try {
    const anna = await s.join('Anna');
    const phone = await s.enrol(anna.me);
    const login = (body) => s.call('/api/passkey/login', { method: 'POST', body });
    const refused = async (body, why) => {
      const res = await login(body);
      assert.equal(res.status, 401, why);
      assert.equal(res.cookie, null, why);
    };
    // An answer works once.
    const once = phone.get(await s.challenge());
    assert.equal((await login(once)).status, 200);
    await refused(once, 'the same answer again');
    await refused(phone.get(b64(randomBytes(32))), 'a challenge the server never made');
    await refused(phone.get(await s.challenge(), { from: 'https://olna.evil.example' }), 'signed for another page');
    await refused(phone.get(await s.challenge(), { at: 'evil.example' }), 'signed for another address');
    await refused(phone.get(await s.challenge(), { flags: 0x01 }), 'the device did not check who it was');
    await refused(phone.get(await s.challenge(), { flags: 0x04 }), 'nobody was there');
    await refused(phone.get(await s.challenge(), { type: 'webauthn.create' }), 'an answer for making a passkey');
    await refused(phone.get(await s.challenge(), { spoil: true }), 'a signature that does not fit');
    // After eight wrong answers from one address, that address waits: also with the right one.
    const ninth = await login(device(relyingParty(s.base)).get(await s.challenge()));
    assert.equal(ninth.status, 429);
    assert.equal((await login(phone.get(await s.challenge()))).status, 429);
  } finally {
    await s.close();
  }
});

test('a passkey is made by the person who is signed in, for themselves, once', async () => {
  const s = await boot();
  try {
    const anna = await s.join('Anna');
    const phone = await s.enrol(anna.me);
    const login = (body) => s.call('/api/passkey/login', { method: 'POST', body });
    const refused = async (body, why) => assert.equal((await login(body)).status, 401, why);
    await refused(device(relyingParty(s.base)).get(await s.challenge()), 'a passkey this server does not know');
    // A challenge for making a passkey does not sign in, and the other way round.
    const options = (await anna.me('/api/passkeys/options', { method: 'POST', body: {} })).json;
    await refused(phone.get(options.challenge), 'a challenge that was for something else');
    const other = device(relyingParty(s.base));
    assert.equal((await anna.me('/api/passkeys', { method: 'POST', body: other.create(await s.challenge()) })).status, 400);
    // Making one needs a session, and the challenge of that same person.
    assert.equal((await s.call('/api/passkeys/options', { method: 'POST', body: {} })).status, 401);
    const bo = await s.join('Bo');
    const forAnna = (await anna.me('/api/passkeys/options', { method: 'POST', body: {} })).json.challenge;
    assert.equal((await bo.me('/api/passkeys', { method: 'POST', body: other.create(forAnna) })).status, 400);
    // The same passkey is not kept twice.
    const again = (await anna.me('/api/passkeys/options', { method: 'POST', body: {} })).json;
    assert.deepEqual(again.exclude, [phone.id]);
    assert.equal((await anna.me('/api/passkeys', { method: 'POST', body: phone.create(again.challenge) })).status, 400);
    // The passkey itself still works.
    assert.equal((await login(phone.get(await s.challenge()))).status, 200);
  } finally {
    await s.close();
  }
});

test('with a passkey a person can prove it is them: a backup key, removing a passkey, removing the account', async () => {
  const s = await boot();
  try {
    const anna = await s.join('Anna');
    const bo = await s.join('Bo');
    const phone = await s.enrol(anna.me);
    const bos = await s.enrol(bo.me);
    // Someone else's passkey proves nothing about Anna.
    const notHers = await anna.me('/api/account', { method: 'DELETE', body: { passkey: bos.get(await s.challenge()) } });
    assert.equal(notHers.status, 401);
    assert.match(notHers.json.error, /belongs to someone else\. Nothing was removed\./);
    // A key of her own, for someone who never saved the first one. The old key stops working.
    const made = await anna.me('/api/account/key', { method: 'POST', body: { passkey: phone.get(await s.challenge()) } });
    assert.equal(made.status, 200);
    assert.match(made.json.key, /^hale_u_/);
    assert.equal((await s.call('/api/login', { method: 'POST', body: { key: anna.key } })).status, 401);
    assert.equal((await s.call('/api/login', { method: 'POST', body: { key: made.json.key } })).status, 200);
    // The passkey outlives the new key.
    const session = await s.call('/api/passkey/login', { method: 'POST', body: phone.get(await s.challenge()) });
    const me = s.as(session.cookie);
    // Bo cannot remove Anna's passkey; Anna can.
    assert.equal((await bo.me(`/api/passkeys/${phone.number}`, { method: 'DELETE', body: {} })).status, 404);
    const second = await s.enrol(me);
    assert.equal((await me(`/api/passkeys/${second.number}`, { method: 'DELETE', body: {} })).status, 200);
    assert.equal((await s.call('/api/passkey/login', { method: 'POST', body: second.get(await s.challenge()) })).status, 401);
    // Removing the account with the passkey takes the passkey along.
    assert.equal((await me('/api/account', { method: 'DELETE', body: { passkey: phone.get(await s.challenge()) } })).status, 200);
    assert.equal((await s.call('/api/passkey/login', { method: 'POST', body: phone.get(await s.challenge()) })).status, 401);
    assert.equal((await bo.me('/api/me')).json.name, 'Bo');
  } finally {
    await s.close();
  }
});

test('a reset code ends the passkeys too: whoever had the account may have added one', async () => {
  const s = await boot();
  try {
    const anna = await s.join('Anna');
    const phone = await s.enrol(anna.me);
    const id = (await s.admin('/api/admin/users')).json.users.find((u) => u.name === 'Anna').id;
    const code = (await s.admin('/api/admin/users/reset', { method: 'POST', body: { id } })).json.code;
    assert.equal((await s.call('/api/reset', { method: 'POST', body: { code } })).status, 200);
    assert.equal((await s.call('/api/passkey/login', { method: 'POST', body: phone.get(await s.challenge()) })).status, 401);
  } finally {
    await s.close();
  }
});

test('what is checked, said in words a person can act on', () => {
  const party = { origin: 'https://olna.example', rpId: 'olna.example' };
  const d = device(party);
  const kept = verifyRegistration(d.create('abc'), { challenge: 'abc', ...party });
  assert.deepEqual(Object.keys(kept).sort(), ['algorithm', 'count', 'id', 'publicKey']);
  assert.deepEqual(verifyAssertion(d.get('xyz'), kept, { challenge: 'xyz', ...party }), { count: 2 });
  assert.match(verifyAssertion(d.get('xyz'), kept, { challenge: 'other', ...party }).error, /took too long/);
  assert.match(verifyAssertion(d.get('xyz', { flags: 0x01 }), kept, { challenge: 'xyz', ...party }).error, /screen lock/);
  assert.match(verifyRegistration({ ...d.create('abc'), algorithm: -999 }, { challenge: 'abc', ...party }).error, /does not take/);
  assert.match(verifyRegistration({ ...d.create('abc'), public_key: b64('not a key') }, { challenge: 'abc', ...party }).error, /cannot be read/);
  assert.match(verifyRegistration({ ...d.create('abc'), id: b64('another id') }, { challenge: 'abc', ...party }).error, /do not belong together/);
  assert.deepEqual(relyingParty('https://app.olna.example:8443/'), { origin: 'https://app.olna.example:8443', rpId: 'app.olna.example' });
  assert.equal(deviceName('Mozilla/5.0 (iPhone; CPU iPhone OS 19_0 like Mac OS X)'), 'iPhone');
  assert.equal(deviceName('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)'), 'Mac');
  assert.equal(deviceName(''), 'Passkey');
});
