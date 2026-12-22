import { createHash, createHmac, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { createFailureGate } from './ratelimit.js';

export const SESSION_DAYS = 30;
export const PAIRING_TTL_MS = 10 * 60_000;
export const PAIRING_MAX_FAILURES = 10;
const LOGIN_WINDOW_MS = 15 * 60_000;
const LOGIN_MAX_FAILURES = 8;
// A client can claim any address in X-Forwarded-For, so wrong keys are also counted together.
const LOGIN_MAX_FAILURES_TOTAL = 100;
// No 0/O, 1/I/L or U, so a code can be read aloud and typed without doubt.
export const PAIRING_ALPHABET = 'ABCDEFGHJKMNPQRSTVWXYZ23456789';
// Keys made before the project was called Hale start with vt_ and stay valid.
export const TOKEN_RE = /^(?:hale|vt)_(r|w)_[A-Za-z0-9_-]{43}$/;

export const sha256 = (s) => createHash('sha256').update(s).digest('hex');
// Compares in the same time whatever the two values are.
export const safeEqual = (a, b) => {
  const x = createHash('sha256').update(a).digest();
  const y = createHash('sha256').update(b).digest();
  return timingSafeEqual(x, y);
};

// The owner key is the single human credential. It comes from OWNER_KEY or is
// generated on first start and kept next to the database.
export function loadOwnerKey(dataDir, env = process.env) {
  if (env.OWNER_KEY) {
    if (env.OWNER_KEY.length < 16) throw new Error('OWNER_KEY must be at least 16 characters.');
    return { key: env.OWNER_KEY, generated: false };
  }
  const file = join(dataDir, 'owner-key');
  if (existsSync(file)) return { key: readFileSync(file, 'utf8').trim(), generated: false };
  mkdirSync(dataDir, { recursive: true });
  const key = randomBytes(24).toString('base64url');
  writeFileSync(file, key + '\n', { mode: 0o600 });
  return { key, generated: true, file };
}

export function createAuth(db, ownerKey) {
  const sessionSecret = createHmac('sha256', ownerKey).update('hale-session-v1').digest();
  const sign = (payload) => createHmac('sha256', sessionSecret).update(payload).digest('base64url');
  const gate = createFailureGate({ max: LOGIN_MAX_FAILURES, maxTotal: LOGIN_MAX_FAILURES_TOTAL, windowMs: LOGIN_WINDOW_MS });
  let pairing = null;
  const pairingGate = createFailureGate({ max: PAIRING_MAX_FAILURES, windowMs: PAIRING_TTL_MS });
  // Sessions that were signed out before they ran out: hash -> the time they would have ended.
  // Kept in memory; a server with several people keeps them in its own database.
  const ended = new Map();

  return {
    // A short-lived, single-use code that the phone app trades for its own
    // write-only token. Only one code is valid at a time.
    createPairing(now = Date.now()) {
      let code = '';
      for (let i = 0; i < 8; i++) code += PAIRING_ALPHABET[randomInt(PAIRING_ALPHABET.length)];
      pairing = { code, expires: now + PAIRING_TTL_MS };
      return { code, expires_in: PAIRING_TTL_MS / 1000 };
    },

    // An address with too many wrong codes is refused before the code is looked at. Wrong
    // codes are counted per address, and other people's wrong guesses never take the code away.
    redeemPairing(code, name, now = Date.now(), client = 'unknown') {
      if (pairingGate.blocked(client, now)) return { error: 'throttled' };
      const given = (typeof code === 'string' ? code : '').toUpperCase().replace(/[^A-Z0-9]/g, '');
      if (!pairing || now > pairing.expires || !safeEqual(given, pairing.code)) {
        if (pairingGate.wait(client, now)) return { error: 'throttled' };
        pairingGate.fail(client, now);
        return { error: 'invalid' };
      }
      pairing = null;
      return this.createToken(name || 'iPhone', 'write');
    },

    // Returns a session cookie value or an error. Wrong keys are counted per client address
    // and in total. An address over its own limit is refused before the key is compared, also
    // with the right key. The total only refuses wrong keys: what other addresses did never
    // keeps the right key out.
    login(key, clientId, now = Date.now()) {
      const own = gate.blocked(clientId, now);
      if (own) return { error: 'throttled', retryAfter: own };
      if (typeof key === 'string' && safeEqual(key, ownerKey)) {
        gate.pass(clientId);
        // A session is named by the second it ends. One that was signed out a moment ago
        // must not come back, so a new one then ends a second later.
        let exp = Math.floor(now / 1000) + SESSION_DAYS * 86400;
        while (ended.has(sha256(`${exp}.${sign(String(exp))}`))) exp++;
        return { session: `${exp}.${sign(String(exp))}`, maxAge: SESSION_DAYS * 86400 };
      }
      const wait = gate.wait(clientId, now);
      if (wait) return { error: 'throttled', retryAfter: wait };
      gate.fail(clientId, now);
      return { error: 'invalid' };
    },

    validSession(value, now = Date.now()) {
      if (typeof value !== 'string') return false;
      const [exp, mac] = value.split('.');
      if (!exp || !mac || !/^\d+$/.test(exp)) return false;
      return safeEqual(mac, sign(exp)) && Number(exp) * 1000 > now && !ended.has(sha256(value));
    },

    // Signing out ends the session here too, not only in the browser.
    endSession(value, now = Date.now()) {
      if (!this.validSession(value, now)) return false;
      for (const [hash, exp] of ended) if (exp * 1000 <= now) ended.delete(hash);
      ended.set(sha256(value), Number(value.split('.')[0]));
      return true;
    },

    // Tokens are shown once; only their hash is stored.
    createToken(name, scope) {
      if (scope !== 'read' && scope !== 'write') throw new Error('scope must be "read" or "write"');
      const token = `hale_${scope === 'read' ? 'r' : 'w'}_${randomBytes(32).toString('base64url')}`;
      const cleanName = (typeof name === 'string' ? name : '').trim().slice(0, 40) || (scope === 'read' ? 'agent' : 'iPhone');
      const info = db.run('INSERT INTO tokens (name, scope, hash, created) VALUES (?, ?, ?, ?)', cleanName, scope, sha256(token), Math.floor(Date.now() / 1000));
      return { id: Number(info.lastInsertRowid), name: cleanName, scope, token };
    },

    listTokens() {
      return db.all('SELECT id, name, scope, created, last_used FROM tokens ORDER BY id');
    },

    revokeToken(id) {
      return db.run('DELETE FROM tokens WHERE id = ?', id).changes > 0;
    },

    revokeAllTokens() {
      return Number(db.run('DELETE FROM tokens').changes);
    },

    // Returns { id, name, scope } for a valid token, otherwise null.
    checkToken(token) {
      if (typeof token !== 'string' || !TOKEN_RE.test(token)) return null;
      const row = db.get('SELECT id, name, scope, last_used FROM tokens WHERE hash = ?', sha256(token));
      if (!row) return null;
      const now = Math.floor(Date.now() / 1000);
      if (!row.last_used || now - row.last_used > 60) db.run('UPDATE tokens SET last_used = ? WHERE id = ?', now, row.id);
      return { id: row.id, name: row.name, scope: row.scope };
    },
  };
}

// Characters that do not show, or that change the direction of the text around them: control
// characters, zero-width characters and the bidi marks and overrides. A name is plain text.
const HIDDEN = /[\u061c\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g;
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/g;
export const tidy = (name) => (typeof name === 'string' ? name : '').replace(HIDDEN, '').replace(CONTROL, ' ').replace(/\s+/g, ' ').trim();
