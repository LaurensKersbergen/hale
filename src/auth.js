import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';

const SESSION_DAYS = 30;
const TOKEN_RE = /^vt_(r|w)_[A-Za-z0-9_-]{43}$/;

const sha256 = (s) => createHash('sha256').update(s).digest('hex');
const safeEqual = (a, b) => {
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
  const sessionSecret = createHmac('sha256', ownerKey).update('vitals-session-v1').digest();
  const sign = (payload) => createHmac('sha256', sessionSecret).update(payload).digest('base64url');
  const failures = new Map();

  return {
    // Returns a session cookie value, or null. Throttled per client address.
    login(key, clientId, now = Date.now()) {
      const f = failures.get(clientId);
      if (f && f.count >= 8 && now - f.first < 15 * 60_000) return { error: 'throttled' };
      if (typeof key === 'string' && safeEqual(key, ownerKey)) {
        failures.delete(clientId);
        const exp = String(Math.floor(now / 1000) + SESSION_DAYS * 86400);
        return { session: `${exp}.${sign(exp)}`, maxAge: SESSION_DAYS * 86400 };
      }
      if (!f || now - f.first >= 15 * 60_000) failures.set(clientId, { count: 1, first: now });
      else f.count++;
      if (failures.size > 10_000) failures.clear();
      return { error: 'invalid' };
    },

    validSession(value, now = Date.now()) {
      if (typeof value !== 'string') return false;
      const [exp, mac] = value.split('.');
      if (!exp || !mac || !/^\d+$/.test(exp)) return false;
      return safeEqual(mac, sign(exp)) && Number(exp) * 1000 > now;
    },

    // Tokens are shown once; only their hash is stored.
    createToken(name, scope) {
      if (scope !== 'read' && scope !== 'write') throw new Error('scope must be "read" or "write"');
      const token = `vt_${scope === 'read' ? 'r' : 'w'}_${randomBytes(32).toString('base64url')}`;
      const cleanName = String(name || '').trim().slice(0, 40) || (scope === 'read' ? 'agent' : 'iPhone');
      const info = db.run('INSERT INTO tokens (name, scope, hash, created) VALUES (?, ?, ?, ?)', cleanName, scope, sha256(token), Math.floor(Date.now() / 1000));
      return { id: Number(info.lastInsertRowid), name: cleanName, scope, token };
    },

    listTokens() {
      return db.all('SELECT id, name, scope, created, last_used FROM tokens ORDER BY id');
    },

    revokeToken(id) {
      return db.run('DELETE FROM tokens WHERE id = ?', id).changes > 0;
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
