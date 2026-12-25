// Several people on one server. Each person has a database file of their own; this file
// keeps the short list of who they are in data/system.db, and hands out the right database
// for a request.
//
// The admin is whoever holds OWNER_KEY. Their data stays in data/hale.db, where it has always
// been. A member joins with an invitation code and gets a key of their own; their data lives
// in data/users/<slug>/hale.db. The slug is made here, never taken from what someone typed.
//
// Nothing here reads health data for someone else: the admin can list, invite and remove
// people, and hand out a reset code to someone who lost their key. Keys and codes are stored
// as hashes only. The server makes every key itself and shows it once, to whoever joins or
// redeems a reset code. Every time a key is replaced is written down, and the member sees it.
import { createHmac, randomBytes, randomInt } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync, readdirSync, rmSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { PAIRING_ALPHABET, PAIRING_MAX_FAILURES, PAIRING_TTL_MS, SESSION_DAYS, TOKEN_RE, createAuth, safeEqual, sha256, tidy } from './auth.js';
import { dbFile, openDb } from './db.js';
import { ACCESS_RE, REFRESH_RE, createClients, createGrants } from './oauth.js';
import { CHALLENGE_MINUTES, MAX_PASSKEYS, deviceName, toB64, verifyAssertion, verifyRegistration } from './passkeys.js';
import { createFailureGate } from './ratelimit.js';

const RESET_HOURS = 24;
const INVITATION_DAYS = 7;
const INVITATION_LENGTH = 20;
const MEMBER_KEY_RE = /^hale_u_[A-Za-z0-9_-]{43}$/;
// Wrong invitation codes are counted more strictly than wrong keys: nobody mistypes five times.
const JOIN_MAX_FAILURES = 5;
// The folder of a member is named by the server, always like this. Nothing else is ever deleted.
const MEMBER_SLUG_RE = /^u[0-9a-f]{12}$/;

const SCHEMA = `
CREATE TABLE IF NOT EXISTS users (
  id       INTEGER PRIMARY KEY AUTOINCREMENT, -- never used twice, so an old session cannot fit a new person
  slug     TEXT NOT NULL UNIQUE,              -- the folder under users/; made by the server
  name     TEXT NOT NULL,
  role     TEXT NOT NULL CHECK (role IN ('admin', 'member')),
  key_hash TEXT UNIQUE,                       -- empty for the admin, whose key is OWNER_KEY
  created  INTEGER NOT NULL,
  removed  INTEGER,
  consent_at      INTEGER,                    -- when this person agreed to the storing of their health data
  consent_version TEXT                        -- the version of the privacy statement they agreed to
);
CREATE TABLE IF NOT EXISTS invitations (
  id        INTEGER PRIMARY KEY AUTOINCREMENT,
  code_hash TEXT NOT NULL UNIQUE,
  created   INTEGER NOT NULL,
  expires   INTEGER NOT NULL,
  used_by   INTEGER,
  used_at   INTEGER
);
-- Which person a key or pairing code belongs to, so a request finds the right file without
-- opening every file. Only a pointer: the person's own database decides whether a key is valid.
CREATE TABLE IF NOT EXISTS token_index (
  hash    TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL,
  kind    TEXT NOT NULL DEFAULT 'token' CHECK (kind IN ('token', 'pairing')),
  expires INTEGER
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS token_index_user ON token_index (user_id);
-- Sessions that were signed out before they ran out. Only a hash, until the session would have ended.
CREATE TABLE IF NOT EXISTS ended_sessions (
  hash    TEXT PRIMARY KEY,
  expires INTEGER NOT NULL
) WITHOUT ROWID;
-- A code the admin made for a member who lost their key. Whoever redeems it gets a new key
-- for that member, once, within a day. One code per member at a time.
CREATE TABLE IF NOT EXISTS key_resets (
  id        INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id   INTEGER NOT NULL,
  code_hash TEXT NOT NULL UNIQUE,
  created   INTEGER NOT NULL,
  expires   INTEGER NOT NULL,
  used_at   INTEGER
);
-- Every time a member's key was replaced, and how: 'reset' with a code from the admin, 'self'
-- by the member while signed in. The member is shown this list.
CREATE TABLE IF NOT EXISTS key_changes (
  id      INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL,
  at      INTEGER NOT NULL,
  how     TEXT NOT NULL CHECK (how IN ('reset', 'self'))
);
-- Passkeys: the public half of a key pair a person's device made for this address. With it
-- the server checks that the device signed a challenge; nothing here can be used to sign in.
CREATE TABLE IF NOT EXISTS passkeys (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id    INTEGER NOT NULL,
  credential TEXT NOT NULL UNIQUE,              -- the number the device gave it, base64url
  public_key TEXT NOT NULL,                     -- SPKI, base64url
  algorithm  INTEGER NOT NULL,                  -- COSE: -7 ES256, -257 RS256, -8 EdDSA
  count      INTEGER NOT NULL DEFAULT 0,        -- how often the device says it was used
  name       TEXT NOT NULL,
  created    INTEGER NOT NULL,
  last_used  INTEGER
);
CREATE INDEX IF NOT EXISTS passkeys_user ON passkeys (user_id);
CREATE TABLE IF NOT EXISTS meta (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
) WITHOUT ROWID;
`;

// The name of a key: anything that is not text counts as no name.
const cleanName = (name) => tidy(name).slice(0, 40);
// The name of a person: text of 1 to 40 characters, or null.
const personName = (name) => {
  const clean = tidy(name);
  return clean && clean.length <= 40 ? clean : null;
};
// How two names are compared: capitals and look-alike forms of a letter do not make a new name.
const nameKey = (name) => name.normalize('NFKC').toLowerCase();
// Names that say "the one who runs this server". Only the admin has one.
const RESERVED_NAMES = new Set(['admin', 'administrator', 'owner']);
// An e-mail address as it is kept: without spaces around it, in small letters. Null when it
// is not one. It is only checked for its shape: whether it is theirs shows when it is used.
const EMAIL_RE = /^[^\s@<>"',;:]{1,64}@[^\s@<>"',;:]{1,190}\.[^\s@<>"',;:.]{2,24}$/;
export const cleanEmail = (email) => {
  const clean = typeof email === 'string' ? email.trim().toLowerCase() : '';
  return clean.length <= 254 && EMAIL_RE.test(clean) ? clean : null;
};
const cleanCode = (code) => (typeof code === 'string' ? code : '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 64);
const randomCode = (length) => Array.from({ length }, () => PAIRING_ALPHABET[randomInt(PAIRING_ALPHABET.length)]).join('');

// The size of a database with the files SQLite keeps next to it.
function fileBytes(path) {
  let total = 0;
  for (const ext of ['', '-wal', '-shm']) {
    try {
      total += statSync(path + ext).size;
    } catch {}
  }
  return total;
}

// dataDir   the data folder
// ownerKey  the admin's key
// adminUser which file in the data folder is the admin's ("default": data/hale.db)
// maxOpen   how many databases are kept open at once; the least recently used one that
//           nothing is working on is closed first
// onRemove  called with the path of a removed person's database once the file is gone, for
//           whoever else has it open
export function openAccounts({ dataDir, ownerKey, adminUser = 'default', maxOpen = 16, onOpen = null, onRemove = null }) {
  mkdirSync(dataDir, { recursive: true });
  const systemFile = join(dataDir, 'system.db');
  const sys = new DatabaseSync(systemFile);
  // secure_delete: a removed name, key hash or code is overwritten in the file, not just
  // marked as free space.
  sys.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA secure_delete = ON;');
  sys.exec(SCHEMA);
  // A list of people from before consent was recorded gets the two columns for it.
  const userColumns = sys.prepare('PRAGMA table_info(users)').all().map((c) => c.name);
  if (!userColumns.includes('consent_at')) sys.exec('ALTER TABLE users ADD COLUMN consent_at INTEGER');
  if (!userColumns.includes('consent_version')) sys.exec('ALTER TABLE users ADD COLUMN consent_version TEXT');
  // The address to reach a person at about their account. Empty for whoever joined without one.
  if (!userColumns.includes('email')) sys.exec('ALTER TABLE users ADD COLUMN email TEXT');
  const stmts = new Map();
  const prep = (sql) => {
    let s = stmts.get(sql);
    if (!s) stmts.set(sql, (s = sys.prepare(sql)));
    return s;
  };
  const get = (sql, ...p) => prep(sql).get(...p);
  const all = (sql, ...p) => prep(sql).all(...p);
  const run = (sql, ...p) => prep(sql).run(...p);
  const seconds = (ms) => Math.floor(ms / 1000);
  // Call this after anything is removed from the list: it folds the write-ahead log into the
  // file and empties it, so what was removed is in neither. Nothing reads from this database
  // across requests, so there is no reader to wait for.
  const settle = () => {
    try {
      sys.exec('PRAGMA wal_checkpoint(TRUNCATE)');
    } catch {}
  };

  // Sessions of members are signed with a secret that only this server has. It is not made
  // from OWNER_KEY, so holding the admin's key is not enough to make a member's session.
  let secret = get("SELECT value FROM meta WHERE key = 'session_secret'")?.value;
  if (!secret) {
    secret = randomBytes(32).toString('base64url');
    run("INSERT INTO meta (key, value) VALUES ('session_secret', ?)", secret);
  }
  const sign = (payload) => createHmac('sha256', secret).update(payload).digest('base64url');

  // The admin is the first row. The file they use follows adminUser, as it did before.
  const adminFile = dbFile(dataDir, adminUser);
  if (!get("SELECT id FROM users WHERE role = 'admin'")) {
    run("INSERT INTO users (slug, name, role, created) VALUES (?, 'Admin', 'admin', ?)", adminUser, seconds(Date.now()));
  } else {
    run("UPDATE users SET slug = ? WHERE role = 'admin'", adminUser);
  }

  const active = (row) => (row && row.removed == null ? row : null);
  const userById = (id) => active(get('SELECT * FROM users WHERE id = ?', id));
  const admin = () => get("SELECT * FROM users WHERE role = 'admin'");
  const listUsers = () => all('SELECT * FROM users WHERE removed IS NULL ORDER BY id');
  const fileOf = (user) => (user.role === 'admin' ? adminFile : dbFile(dataDir, user.slug));

  // The folder of a removed person can outlive the removal: work was still going on in it
  // when the server stopped. It goes at the next start and at the next stop.
  function sweepRemoved() {
    for (const row of all("SELECT slug FROM users WHERE removed IS NOT NULL AND role = 'member'")) {
      if (!MEMBER_SLUG_RE.test(row.slug)) continue;
      try {
        rmSync(join(dataDir, 'users', row.slug), { recursive: true, force: true });
      } catch {}
    }
  }
  sweepRemoved();

  // Folders under users/ that belong to nobody on the list. They are counted for the admin
  // and left alone: the server cannot know what someone put there.
  function leftoverFolders() {
    let names;
    try {
      names = readdirSync(join(dataDir, 'users'));
    } catch {
      return 0;
    }
    const known = new Set(all('SELECT slug FROM users').map((row) => row.slug));
    return names.filter((name) => !known.has(name)).length;
  }

  // --- open databases ---------------------------------------------------------------------
  // id -> { db, auth, refs, doomed }. A Map keeps the order of insertion, so the first entry
  // is the one used longest ago.
  const open = new Map();
  // Databases of removed people that someone still holds.
  const doomed = new Set();
  let closed = false;
  // Signs and checks the admin's session, the way an install of one person does.
  let adminBase = null;

  const index = (hash, userId) => run("INSERT INTO token_index (hash, user_id, kind) VALUES (?, ?, 'token') ON CONFLICT(hash) DO NOTHING", hash, userId);

  // The same functions createAuth gives, for one person's keys, with the index kept in step.
  function authFor(user, db) {
    // Only the token functions are used. Sessions and sign-in are handled further down, so
    // the second argument matters for the admin alone.
    const base = createAuth(db, user.role === 'admin' ? ownerKey : secret);
    if (user.role === 'admin') adminBase = base;
    return {
      createToken(name, scope, options) {
        const token = base.createToken(name, scope, options);
        index(sha256(token.token), user.id);
        return token;
      },
      listTokens: () => base.listTokens(),
      limitToken: (id, change) => base.limitToken(id, change),
      revokeToken(id) {
        const row = db.get('SELECT hash FROM tokens WHERE id = ?', id);
        const done = base.revokeToken(id);
        if (row) run('DELETE FROM token_index WHERE hash = ? AND user_id = ?', row.hash, user.id);
        settle();
        return done;
      },
      revokeAllTokens() {
        // Only the keys: what an agent got by signing in is listed here too, and ends elsewhere.
        for (const row of db.all('SELECT hash FROM tokens')) run('DELETE FROM token_index WHERE hash = ? AND user_id = ?', row.hash, user.id);
        settle();
        return base.revokeAllTokens();
      },
      checkToken: (token) => base.checkToken(token),
      // One code at a time per person, as before; the code itself is kept as a hash.
      createPairing(now = Date.now()) {
        run("DELETE FROM token_index WHERE kind = 'pairing' AND (user_id = ? OR expires <= ?)", user.id, now);
        let code;
        do code = randomCode(8);
        while (get('SELECT 1 AS x FROM token_index WHERE hash = ?', sha256(`pair:${code}`)));
        run("INSERT INTO token_index (hash, user_id, kind, expires) VALUES (?, ?, 'pairing', ?)", sha256(`pair:${code}`), user.id, now + PAIRING_TTL_MS);
        settle();
        return { code, expires_in: PAIRING_TTL_MS / 1000 };
      },
    };
  }

  // One person's agents that signed in through OAuth, with the index kept in step. A token
  // leaves the index when it ends, so the index does not grow with every hour an agent works.
  function grantsFor(user, db) {
    return createGrants(db, {
      index: (hash, expires) => run("INSERT INTO token_index (hash, user_id, kind, expires) VALUES (?, ?, 'token', ?) ON CONFLICT(hash) DO NOTHING", hash, user.id, expires * 1000),
      unindex(hashes) {
        for (const hash of hashes) run('DELETE FROM token_index WHERE hash = ? AND user_id = ?', hash, user.id);
        settle();
      },
    });
  }

  function shut(entry) {
    try {
      entry.db.close();
    } catch {}
    if (entry.doomed) {
      doomed.delete(entry);
      rmSync(dirname(entry.doomed), { recursive: true, force: true });
      onRemove?.(entry.doomed);
    }
  }

  function evict() {
    for (const [id, entry] of open) {
      if (open.size <= maxOpen) break;
      if (entry.refs > 0 || entry.pinned) continue;
      open.delete(id);
      shut(entry);
    }
  }

  // Hands out a person's database. Whoever takes it gives it back with release(), and it is
  // not closed while someone still holds it.
  function acquire(user) {
    if (closed) throw new Error('The server is stopping.');
    let entry = open.get(user.id);
    if (!entry) {
      const db = openDb(fileOf(user));
      entry = { db, auth: authFor(user, db), grants: grantsFor(user, db), refs: 0, pinned: user.role === 'admin', doomed: null };
      open.set(user.id, entry);
      if (onOpen) onOpen(db, user);
    } else {
      open.delete(user.id);
      open.set(user.id, entry);
    }
    entry.refs++;
    evict();
    let held = true;
    return {
      db: entry.db,
      auth: entry.auth,
      grants: entry.grants,
      user,
      release() {
        if (!held) return;
        held = false;
        entry.refs--;
        if (entry.refs === 0 && entry.doomed) shut(entry);
        else {
          // Open but unused, it keeps its file and gives back the pages it read. That is what
          // makes it cheap to keep hundreds of them open.
          if (entry.refs === 0 && !entry.pinned && !closed) entry.db.raw.exec('PRAGMA shrink_memory');
          evict();
        }
      },
    };
  }

  // The admin's database stays open: it is the one an install of one person uses all day.
  const adminHandle = acquire(admin());
  adminHandle.release();

  // Keys made before this version, or restored from a backup, are found again at start.
  function indexTokens() {
    for (const user of listUsers()) {
      const handle = acquire(user);
      try {
        for (const row of handle.db.all('SELECT hash FROM tokens')) index(row.hash, user.id);
        for (const row of handle.grants.hashes()) run("INSERT INTO token_index (hash, user_id, kind, expires) VALUES (?, ?, 'token', ?) ON CONFLICT(hash) DO NOTHING", row.hash, user.id, row.expires * 1000);
      } finally {
        handle.release();
      }
    }
  }
  indexTokens();

  // --- signing in -------------------------------------------------------------------------
  const loginGate = createFailureGate();
  const joinGate = createFailureGate({ max: JOIN_MAX_FAILURES });
  const resetGate = createFailureGate({ max: JOIN_MAX_FAILURES });
  const pairingGate = createFailureGate({ max: PAIRING_MAX_FAILURES, windowMs: PAIRING_TTL_MS });

  const wasEnded = (session) => Boolean(get('SELECT 1 AS x FROM ended_sessions WHERE hash = ?', sha256(session)));
  const memberMac = (user, exp) => sign(`m.${user.id}.${exp}.${user.key_hash}`);

  // What the admin sees of a member's reset code: that one is open, was used or ran out,
  // and since when. Null when there never was one.
  function resetState(userId, now = Date.now()) {
    const row = get('SELECT created, expires, used_at FROM key_resets WHERE user_id = ? ORDER BY id DESC LIMIT 1', userId);
    if (!row) return null;
    if (row.used_at != null) return { state: 'used', at: row.used_at };
    return row.expires > seconds(now) ? { state: 'open', at: row.created, expires: row.expires } : { state: 'expired', at: row.expires };
  }

  function memberByKey(key) {
    if (typeof key !== 'string' || !MEMBER_KEY_RE.test(key)) return null;
    const user = active(get('SELECT * FROM users WHERE key_hash = ?', sha256(key)));
    return user && user.role === 'member' ? user : null;
  }

  // A session for someone the server just recognised, by their key or by a passkey.
  function sessionFor(user, now = Date.now()) {
    const maxAge = SESSION_DAYS * 86400;
    if (user.role === 'admin') {
      let made = adminBase.login(ownerKey, 'verified', now);
      for (let later = 1000; wasEnded(made.session); later += 1000) made = adminBase.login(ownerKey, 'verified', now + later);
      return { ...made, user: admin() };
    }
    // A session is named by the second it ends. One that was signed out a moment ago
    // must not come back, so a new one then ends a second later.
    let exp = seconds(now) + maxAge;
    let session;
    while (wasEnded((session = `m.${user.id}.${exp}.${memberMac(user, String(exp))}`))) exp++;
    return { session, maxAge, user };
  }

  // --- passkeys -----------------------------------------------------------------------------
  // A challenge is made up here, handed out once and used once, within a few minutes. It
  // says what it is for: 'create' for the signed-in person who asked, 'get' for whoever
  // answers with a passkey this server knows.
  const challenges = new Map();
  const MAX_CHALLENGES = 5000;
  function newChallenge(kind, userId, now) {
    for (const [key, value] of challenges) if (value.expires <= now || challenges.size >= MAX_CHALLENGES) challenges.delete(key);
    const challenge = randomBytes(32).toString('base64url');
    challenges.set(challenge, { kind, userId, expires: now + CHALLENGE_MINUTES * 60_000 });
    return challenge;
  }
  // The challenge inside what a browser sent back, taken out of the list: it never works twice.
  function takeChallenge(sent, kind, now) {
    let challenge = null;
    try {
      challenge = JSON.parse(Buffer.from(String(sent?.client_data ?? ''), 'base64url').toString('utf8')).challenge;
    } catch {}
    const known = typeof challenge === 'string' ? challenges.get(challenge) : null;
    if (!known) return null;
    challenges.delete(challenge);
    return known.kind === kind && known.expires > now ? { challenge, userId: known.userId } : null;
  }
  // What the device knows a person by: made from their number and the server's secret, so it
  // says nothing about them.
  const userHandle = (user) => createHmac('sha256', secret).update(`passkey-user:${user.id}`).digest('base64url');
  const passkeyGate = createFailureGate();
  const TOO_LONG = 'This took too long. Try again.';
  // Checks an answer made with a passkey and says whose it is. Wrong answers are counted
  // per address, like wrong keys.
  //   { user, passkey } | { error: 'throttled', retryAfter } | { error: 'invalid', message }
  function checkPasskey(sent, { origin, rpId }, client, now) {
    const own = passkeyGate.blocked(client, now);
    if (own) return { error: 'throttled', retryAfter: own };
    const refuse = (message) => {
      const wait = passkeyGate.wait(client, now);
      if (wait) return { error: 'throttled', retryAfter: wait };
      passkeyGate.fail(client, now);
      return { error: 'invalid', message };
    };
    const given = takeChallenge(sent, 'get', now);
    if (!given) return refuse(TOO_LONG);
    const row = typeof sent?.id === 'string' ? get('SELECT * FROM passkeys WHERE credential = ?', sent.id) : null;
    const user = row ? userById(row.user_id) : null;
    if (!user) return refuse('Olna does not know this passkey. Sign in with your key, or ask for a reset code.');
    const checked = verifyAssertion(sent, { publicKey: row.public_key, algorithm: row.algorithm }, { challenge: given.challenge, origin, rpId });
    if (checked.error) return refuse(checked.error);
    passkeyGate.pass(client);
    run('UPDATE passkeys SET count = ?, last_used = ? WHERE id = ?', Math.max(row.count, checked.count), seconds(now), row.id);
    return { user, passkey: row.id };
  }

  const api = {
    multi: true,
    systemFile,
    // OAuth clients that registered themselves are known to the server, not to one person.
    clients: createClients({ get, all, run }),

    // A session cookie value for the right key, otherwise an error. The admin's session is
    // the same as on an install of one person, so it survives the upgrade.
    // Wrong keys are counted per address and in total. An address over its own limit is
    // refused before the key is compared, also with the right key. The total only refuses
    // wrong keys: what other addresses did never keeps the right key out.
    login(key, client, now = Date.now()) {
      const own = loginGate.blocked(client, now);
      if (own) return { error: 'throttled', retryAfter: own };
      const member = memberByKey(key);
      if (member) {
        loginGate.pass(client);
        return sessionFor(member, now);
      }
      if (typeof key === 'string' && safeEqual(key, ownerKey)) {
        loginGate.pass(client);
        return sessionFor(admin(), now);
      }
      const wait = loginGate.wait(client, now);
      if (wait) return { error: 'throttled', retryAfter: wait };
      loginGate.fail(client, now);
      return { error: 'invalid' };
    },

    // The person a session cookie belongs to, or null. A removed person has no session.
    sessionUser(value, now = Date.now()) {
      if (typeof value !== 'string') return null;
      if (wasEnded(value)) return null;
      const parts = value.split('.');
      if (parts.length === 2) return adminBase.validSession(value, now) ? admin() : null;
      if (parts.length !== 4 || parts[0] !== 'm' || !/^\d+$/.test(parts[1]) || !/^\d+$/.test(parts[2])) return null;
      const user = userById(Number(parts[1]));
      if (!user || user.role !== 'member' || !user.key_hash) return null;
      return safeEqual(parts[3], memberMac(user, parts[2])) && Number(parts[2]) * 1000 > now ? user : null;
    },

    // Signing out ends the session here too, not only in the browser. True when there was one.
    endSession(value, now = Date.now()) {
      if (!api.sessionUser(value, now)) return false;
      const parts = value.split('.');
      run('DELETE FROM ended_sessions WHERE expires <= ?', seconds(now));
      run('INSERT INTO ended_sessions (hash, expires) VALUES (?, ?) ON CONFLICT(hash) DO NOTHING', sha256(value), Number(parts.length === 2 ? parts[0] : parts[2]));
      settle();
      return true;
    },

    // Who a request is from. An agent key or send key comes first; a session counts next to
    // it only when it is the same person's.
    //   { owner, token, user, db, auth, grants, release }; db is null when nobody was recognised.
    // resource is set only where an OAuth access token may be used. Such a token is found the
    // same way as a key: the index says whose file to look in, and that file decides.
    identify({ token, cookie, resource = null }) {
      const none = { owner: false, token: null, user: null, db: null, auth: null, grants: null, release() {} };
      const session = api.sessionUser(cookie);
      const isKey = typeof token === 'string' && TOKEN_RE.test(token);
      const isAccess = !isKey && resource != null && typeof token === 'string' && ACCESS_RE.test(token);
      if (isKey || isAccess) {
        const row = get("SELECT user_id FROM token_index WHERE hash = ? AND kind = 'token'", sha256(token));
        const user = row ? userById(row.user_id) : null;
        if (user) {
          const handle = acquire(user);
          const found = isKey ? handle.auth.checkToken(token) : handle.grants.checkAccess(token, resource);
          if (found) return { ...handle, owner: session?.id === user.id, token: found };
          handle.release();
        }
      }
      if (!session) return none;
      return { ...acquire(session), owner: true, token: null };
    },

    // The phone trades a pairing code for a send key of the person who made the code.
    // An address with too many wrong codes is refused before the code is looked at. Wrong
    // codes are counted per address; nobody's guessing takes away a code someone else is
    // about to use.
    //   allow(user)  false when this person may not get a send key now (no consent for health
    //                data yet). The code is then kept, so it still works once they may.
    redeemPairing(code, name, now = Date.now(), client = 'unknown', { allow = () => true } = {}) {
      if (pairingGate.blocked(client, now)) return { error: 'throttled' };
      const hash = sha256(`pair:${cleanCode(code)}`);
      const row = get("SELECT user_id, expires FROM token_index WHERE hash = ? AND kind = 'pairing'", hash);
      const user = row && now <= row.expires ? userById(row.user_id) : null;
      if (!user) {
        if (pairingGate.wait(client, now)) return { error: 'throttled' };
        pairingGate.fail(client, now);
        return { error: 'invalid' };
      }
      if (!allow(user)) return { error: 'consent' };
      run('DELETE FROM token_index WHERE hash = ?', hash);
      settle();
      const handle = acquire(user);
      try {
        return handle.auth.createToken(cleanName(name) || 'iPhone', 'write');
      } finally {
        handle.release();
      }
    },

    // A person's database for work that is not a request: the scheduler, a job, the page
    // Google sends the browser back to. Null for someone who is not here (any more).
    acquireById(id) {
      const user = id == null ? null : userById(id);
      return user ? acquire(user) : null;
    },

    // The database of the person an OAuth token belongs to, for the addresses where a client
    // trades in or hands back a token. Null when the token points at nobody who is here.
    acquireByToken(token) {
      if (typeof token !== 'string' || !(REFRESH_RE.test(token) || ACCESS_RE.test(token))) return null;
      const row = get("SELECT user_id FROM token_index WHERE hash = ? AND kind = 'token'", sha256(token));
      const user = row ? userById(row.user_id) : null;
      return user ? acquire(user) : null;
    },

    // Runs fn(db, user) for every person, in the order of the list. One person's failure does
    // not stop the round; it is handed to onError.
    //   concurrency  how many people are worked on at the same time (1: one after the other)
    //   budgetMs     how long the round waits for one person. After that it moves on and calls
    //                onSlow(user); the work itself goes on and keeps its database until it is
    //                done. With one person on the server there is nobody to move on to, so
    //                the round waits as it always did.
    async each(fn, onError = () => {}, { concurrency = 1, budgetMs = null, onSlow = () => {} } = {}) {
      const users = listUsers();
      const budget = users.length > 1 ? budgetMs : null;
      let next = 0;
      const worker = async () => {
        while (next < users.length) {
          const user = users[next++];
          // Someone may have been removed while the round was with the person before them.
          if (closed || !userById(user.id)) continue;
          const handle = acquire(user);
          const work = (async () => fn(handle.db, user))().catch((err) => onError(err, user)).finally(handle.release);
          if (budget == null) {
            await work;
            continue;
          }
          let timer;
          const late = await Promise.race([work.then(() => false), new Promise((resolve) => (timer = setTimeout(resolve, budget, true)))]);
          clearTimeout(timer);
          if (late) onSlow(user);
        }
      };
      await Promise.all(Array.from({ length: Math.max(1, Math.min(concurrency, users.length)) }, worker));
    },

    // --- the admin's side: people, never their data -----------------------------------------
    // Name, role, when they joined, when something last arrived and how big the file is.
    // The time of the last delivery is the only thing read from a person's own file.
    listPeople() {
      return listUsers().map((user) => {
        const handle = acquire(user);
        try {
          const person = { id: user.id, name: user.name, role: user.role, email: user.email ?? null, created: user.created, last_delivery: handle.db.getSetting('last_sync', null), bytes: fileBytes(fileOf(user)) };
          // Only there when a reset code was ever made for them.
          const reset = resetState(user.id);
          return reset ? { ...person, reset } : person;
        } finally {
          handle.release();
        }
      });
    },

    serverSummary() {
      const users = listUsers();
      const summary = { people: users.length, bytes: users.reduce((sum, user) => sum + fileBytes(fileOf(user)), fileBytes(systemFile)) };
      // Only there when there is something to look at.
      const leftover = leftoverFolders();
      return leftover ? { ...summary, leftover_folders: leftover } : summary;
    },

    // A code that lets one person join, once, within seven days. Shown now and never again.
    createInvitation(now = Date.now()) {
      run('DELETE FROM invitations WHERE expires < ?', seconds(now) - 30 * 86400);
      const code = randomCode(INVITATION_LENGTH);
      const expires = seconds(now) + INVITATION_DAYS * 86400;
      const info = run('INSERT INTO invitations (code_hash, created, expires) VALUES (?, ?, ?)', sha256(`invite:${code}`), seconds(now), expires);
      settle();
      return { id: Number(info.lastInsertRowid), code: code.match(/.{5}/g).join('-'), expires };
    },

    listInvitations(now = Date.now()) {
      return all('SELECT i.id, i.created, i.expires, i.used_at, u.name AS used_by FROM invitations i LEFT JOIN users u ON u.id = i.used_by ORDER BY i.id').map((row) => ({
        id: row.id,
        created: row.created,
        expires: row.expires,
        used: row.used_at != null,
        used_at: row.used_at,
        used_by: row.used_at != null ? row.used_by || '' : null,
        expired: row.used_at == null && row.expires <= seconds(now),
      }));
    },

    deleteInvitation(id) {
      const done = run('DELETE FROM invitations WHERE id = ?', Number(id)).changes > 0;
      settle();
      return done;
    },

    // Joining: a valid code and a name make a new person, and the key they sign in with.
    // The key is returned once and only its hash is kept.
    // An address with too many wrong codes is refused before the code is looked at. Only
    // wrong codes are counted, and the wrong codes of other addresses never refuse a right one.
    // Two people can ask for the same name; the second one gets a number after it.
    // consent is the version of the privacy statement the person agreed to when they ticked
    // the box for health data. Without it nobody joins, and it is stored with the moment.
    // email is where the person can be reached about their account. It is kept when given;
    // with needEmail nobody joins without one. An address that is not one never joins.
    //   { key, user } | { error: 'throttled', retryAfter } | { error: 'name' } | { error: 'reserved' } | { error: 'email' } | { error: 'consent' } | { error: 'invalid' }
    join(code, name, client, now = Date.now(), { consent = null, email = null, needEmail = false } = {}) {
      const own = joinGate.blocked(client, now);
      if (own) return { error: 'throttled', retryAfter: own };
      const clean = personName(name);
      const given = cleanCode(code);
      const hash = sha256(`invite:${given}`);
      const valid = () => given.length === INVITATION_LENGTH && get('SELECT id FROM invitations WHERE code_hash = ? AND used_at IS NULL AND expires > ?', hash, seconds(now));
      if (!valid()) {
        const wait = joinGate.wait(client, now);
        if (wait) return { error: 'throttled', retryAfter: wait };
        joinGate.fail(client, now);
        return { error: 'invalid' };
      }
      // A name that cannot be used does not use the code up.
      if (!clean) return { error: 'name' };
      if (RESERVED_NAMES.has(nameKey(clean)) || nameKey(clean) === nameKey(admin().name)) return { error: 'reserved' };
      // Neither does an e-mail address that is missing or is not one.
      const given_email = email == null || email === '' ? null : cleanEmail(email);
      if ((email != null && email !== '' && !given_email) || (needEmail && !given_email)) return { error: 'email' };
      // No consent does not use the code up either.
      if (typeof consent !== 'string' || !consent) return { error: 'consent' };
      const key = `hale_u_${randomBytes(32).toString('base64url')}`;
      sys.exec('BEGIN IMMEDIATE');
      let id;
      try {
        const invitation = valid();
        if (!invitation) throw new Error('used');
        let slug;
        do slug = `u${randomBytes(6).toString('hex')}`;
        while (get('SELECT 1 AS x FROM users WHERE slug = ?', slug));
        const taken = new Set(listUsers().map((user) => nameKey(user.name)));
        let unique = clean;
        for (let n = 2; taken.has(nameKey(unique)); n++) unique = `${clean.slice(0, 40 - String(n).length - 1).trim()} ${n}`;
        id = Number(run("INSERT INTO users (slug, name, role, key_hash, email, created, consent_at, consent_version) VALUES (?, ?, 'member', ?, ?, ?, ?, ?)", slug, unique, sha256(key), given_email, seconds(now), seconds(now), consent.slice(0, 40)).lastInsertRowid);
        run('UPDATE invitations SET used_by = ?, used_at = ? WHERE id = ?', id, seconds(now), invitation.id);
        sys.exec('COMMIT');
      } catch (err) {
        sys.exec('ROLLBACK');
        if (err.message !== 'used') throw err;
        joinGate.fail(client, now);
        return { error: 'invalid' };
      }
      joinGate.pass(client);
      const user = userById(id);
      // Their database exists from the first moment, so the list of people shows a size.
      acquire(user).release();
      return { key, user };
    },

    // How many people are on this server.
    peopleCount: () => listUsers().length,

    // When a person agreed to the storing of their health data, and to which version of the
    // privacy statement: { at, version }, or null when there is no record of it.
    consentOf(user) {
      const row = user ? get('SELECT consent_at, consent_version FROM users WHERE id = ?', user.id) : null;
      return row?.consent_at != null ? { at: row.consent_at, version: row.consent_version } : null;
    },

    // Writes down that a person who was here before consent was asked has now given it.
    recordConsent(user, version, now = Date.now()) {
      run('UPDATE users SET consent_at = ?, consent_version = ? WHERE id = ? AND removed IS NULL', seconds(now), String(version).slice(0, 40), user.id);
      return api.consentOf(user);
    },

    // True when key is this member's own key.
    ownKey(user, key) {
      return Boolean(user?.key_hash) && typeof key === 'string' && safeEqual(sha256(key), user.key_hash);
    },

    // For a member who lost their key: a code that works once, within 24 hours. The code is
    // not a key and opens nothing by itself. Until someone redeems it nothing changes: the
    // member's key and sessions go on working. A new code takes the place of an older one.
    // Whoever redeems the code gets the new key, so an admin who keeps the code can get in.
    // That cannot stay hidden: the member's key stops working, and every replacement is in
    // keyChanges, which the member is shown.
    //   { id, name, code, expires } | false (no such person) | 'admin' (the admin's key is OWNER_KEY)
    createReset(id, now = Date.now()) {
      const user = userById(Number(id));
      if (!user) return false;
      if (user.role === 'admin') return 'admin';
      run('DELETE FROM key_resets WHERE (user_id = ? AND used_at IS NULL) OR expires < ?', user.id, seconds(now) - 30 * 86400);
      const code = randomCode(INVITATION_LENGTH);
      const expires = seconds(now) + RESET_HOURS * 3600;
      run('INSERT INTO key_resets (user_id, code_hash, created, expires) VALUES (?, ?, ?, ?)', user.id, sha256(`reset:${code}`), seconds(now), expires);
      settle();
      return { id: user.id, name: user.name, code: code.match(/.{5}/g).join('-'), expires };
    },

    // Takes back a code that was not used yet. True when there was one.
    withdrawReset(id) {
      const done = run('DELETE FROM key_resets WHERE user_id = ? AND used_at IS NULL', Number(id)).changes > 0;
      settle();
      return done;
    },

    // Trades a reset code for a new key, made here and returned once. The old key stops
    // working, and so does every session made with it, because a session is signed over the
    // hash of the key. The agents and sources they connected are not touched here; the
    // caller ends those with endAccess unless it was asked not to. Only wrong codes are
    // counted, and those of other addresses never refuse the right one.
    //   { key, user } | { error: 'throttled', retryAfter } | { error: 'invalid' }
    redeemReset(code, client, now = Date.now()) {
      const given = cleanCode(code);
      const hash = sha256(`reset:${given}`);
      const valid = () => given.length === INVITATION_LENGTH && get('SELECT id, user_id FROM key_resets WHERE code_hash = ? AND used_at IS NULL AND expires > ?', hash, seconds(now));
      const refuse = () => {
        const wait = resetGate.wait(client, now);
        if (wait) return { error: 'throttled', retryAfter: wait };
        resetGate.fail(client, now);
        return { error: 'invalid' };
      };
      // An address over its own limit is refused before the code is looked at.
      const own = resetGate.blocked(client, now);
      if (own) return { error: 'throttled', retryAfter: own };
      if (!valid()) return refuse();
      const key = `hale_u_${randomBytes(32).toString('base64url')}`;
      sys.exec('BEGIN IMMEDIATE');
      let user;
      try {
        const reset = valid();
        user = reset && userById(reset.user_id);
        if (!user || user.role !== 'member') throw new Error('used');
        run('UPDATE key_resets SET used_at = ? WHERE id = ?', seconds(now), reset.id);
        run('UPDATE users SET key_hash = ? WHERE id = ?', sha256(key), user.id);
        run("INSERT INTO key_changes (user_id, at, how) VALUES (?, ?, 'reset')", user.id, seconds(now));
        // A key is reset because it was lost or someone else had it: a passkey they added goes too.
        run('DELETE FROM passkeys WHERE user_id = ?', user.id);
        sys.exec('COMMIT');
      } catch (err) {
        sys.exec('ROLLBACK');
        if (err.message !== 'used') throw err;
        return refuse();
      }
      resetGate.pass(client);
      return { key, user: userById(user.id) };
    },

    // A member replaces their own key while signed in. The caller has checked the old key.
    // Every session ends with the old key; the caller signs the member in again.
    //   { key, user }
    changeKey(user, now = Date.now()) {
      const key = `hale_u_${randomBytes(32).toString('base64url')}`;
      sys.exec('BEGIN IMMEDIATE');
      try {
        run('UPDATE users SET key_hash = ? WHERE id = ?', sha256(key), user.id);
        run("INSERT INTO key_changes (user_id, at, how) VALUES (?, ?, 'self')", user.id, seconds(now));
        sys.exec('COMMIT');
      } catch (err) {
        sys.exec('ROLLBACK');
        throw err;
      }
      return { key, user: userById(user.id) };
    },

    // Ends everything that reaches this person's data without their key: agent keys, send
    // keys, connected agents and an open pairing code. For after a key was replaced because
    // someone else may have had it: a key or agent they made would otherwise go on working.
    //   { keys, agents }
    endAccess(user) {
      run("DELETE FROM token_index WHERE user_id = ? AND kind = 'pairing'", user.id);
      const handle = acquire(user);
      try {
        return { keys: handle.auth.revokeAllTokens(), agents: handle.grants.revokeAll() };
      } finally {
        handle.release();
      }
    },

    // --- the address to reach a person at ------------------------------------------------------
    emailOf: (user) => (user ? get('SELECT email FROM users WHERE id = ?', user.id)?.email ?? null : null),
    // Sets or clears it. Returns the address as kept, null when cleared, false when it is not one.
    setEmail(user, email) {
      const clean = email == null || email === '' ? null : cleanEmail(email);
      if (email != null && email !== '' && !clean) return false;
      run('UPDATE users SET email = ? WHERE id = ? AND removed IS NULL', clean, user.id);
      return clean;
    },

    // --- passkeys -------------------------------------------------------------------------------
    // True when someone on this server has a passkey: the sign-in page then offers it.
    anyPasskey: () => Boolean(get('SELECT 1 AS x FROM passkeys LIMIT 1')),
    listPasskeys: (user) => all('SELECT id, name, created, last_used FROM passkeys WHERE user_id = ? ORDER BY id', user.id),
    // What the browser needs to let a signed-in person make a passkey.
    passkeyCreation(user, { rpId }, now = Date.now()) {
      return {
        challenge: newChallenge('create', user.id, now),
        rp: { id: rpId, name: 'Olna' },
        user: { id: userHandle(user), name: api.emailOf(user) || user.name, display_name: user.name },
        exclude: all('SELECT credential FROM passkeys WHERE user_id = ?', user.id).map((row) => row.credential),
      };
    },
    // Keeps the passkey a signed-in person just made.
    //   { passkey: { id, name, created, last_used } } | { error: 'invalid', message } | { error: 'full' }
    addPasskey(user, sent, { origin, rpId }, { name = '', userAgent = '' } = {}, now = Date.now()) {
      const given = takeChallenge(sent, 'create', now);
      if (!given || given.userId !== user.id) return { error: 'invalid', message: TOO_LONG };
      const made = verifyRegistration(sent, { challenge: given.challenge, origin, rpId });
      if (made.error) return { error: 'invalid', message: made.error };
      if (get('SELECT COUNT(*) AS n FROM passkeys WHERE user_id = ?', user.id).n >= MAX_PASSKEYS) return { error: 'full' };
      if (get('SELECT 1 AS x FROM passkeys WHERE credential = ?', made.id)) return { error: 'invalid', message: 'This passkey is already here.' };
      const id = Number(run('INSERT INTO passkeys (user_id, credential, public_key, algorithm, count, name, created) VALUES (?, ?, ?, ?, ?, ?, ?)', user.id, made.id, made.publicKey, made.algorithm, made.count, cleanName(name) || deviceName(userAgent), seconds(now)).lastInsertRowid);
      return { passkey: get('SELECT id, name, created, last_used FROM passkeys WHERE id = ?', id) };
    },
    removePasskey(user, id) {
      const done = run('DELETE FROM passkeys WHERE id = ? AND user_id = ?', Number(id), user.id).changes > 0;
      settle();
      return done;
    },
    // The challenge for whoever wants to answer with a passkey. Anyone may ask.
    passkeyChallenge: (now = Date.now()) => newChallenge('get', null, now),
    // Signing in with a passkey: a session for the person it belongs to.
    //   { session, maxAge, user } | { error: 'throttled', retryAfter } | { error: 'invalid', message }
    passkeyLogin(sent, party, client, now = Date.now()) {
      const found = checkPasskey(sent, party, client, now);
      return found.error ? found : sessionFor(found.user, now);
    },
    // "Is it really you" for something that cannot be undone: an answer with one of this
    // person's own passkeys, made just now.
    //   true | { error: 'throttled', retryAfter } | { error: 'invalid', message }
    ownPasskey(user, sent, party, client, now = Date.now()) {
      const found = checkPasskey(sent, party, client, now);
      if (found.error) return found;
      return found.user.id === user.id ? true : { error: 'invalid', message: 'That passkey belongs to someone else.' };
    },

    // When this member's key was replaced and how, newest first.
    keyChanges: (id) => all('SELECT at, how FROM key_changes WHERE user_id = ? ORDER BY id DESC LIMIT 20', Number(id)),

    // Removes a person: their file, their keys and codes, and what pointed at them. The row
    // stays, without name or key, so the id is never given to someone else.
    //   true | false (no such person) | 'admin' (the admin is not removed)
    removeUser(id, now = Date.now()) {
      const user = userById(Number(id));
      if (!user) return false;
      if (user.role === 'admin') return 'admin';
      run("UPDATE users SET removed = ?, key_hash = NULL, name = '', email = NULL WHERE id = ?", seconds(now), user.id);
      run('DELETE FROM passkeys WHERE user_id = ?', user.id);
      run('DELETE FROM token_index WHERE user_id = ?', user.id);
      run('DELETE FROM key_resets WHERE user_id = ?', user.id);
      run('DELETE FROM key_changes WHERE user_id = ?', user.id);
      // The name and the hash of the key are gone from the file and from the log next to it.
      settle();
      const file = fileOf(user);
      const entry = open.get(user.id);
      if (entry) {
        open.delete(user.id);
        entry.doomed = file;
        doomed.add(entry);
        // Work that is still going on finishes first; the file goes when it lets go. If the
        // server stops before that, close() takes the file away.
        if (entry.refs === 0) shut(entry);
      } else {
        rmSync(dirname(file), { recursive: true, force: true });
        onRemove?.(file);
      }
      return true;
    },

    close() {
      if (closed) return;
      closed = true;
      for (const entry of open.values()) shut(entry);
      open.clear();
      for (const entry of [...doomed]) shut(entry);
      sweepRemoved();
      sys.close();
    },

    // For the tests: how many databases are open.
    openCount: () => open.size,
  };
  return api;
}
