import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// Credentials Hale holds for other services (a refresh token for a provider) are encrypted
// before they are stored, so a copy of the database alone does not give access to the account.
//
// The master key comes from MASTER_KEY, or is generated on first use and kept next to the
// database. To replace it: set the new key as MASTER_KEY and the old one as
// MASTER_KEY_PREVIOUS, and start the server once; everything is re-encrypted on start.

const MIN_LENGTH = 32;

const derive = (key) => createHash('sha256').update(`hale-master-v1:${key}`).digest();

export function loadMasterKeys(dataDir, env = process.env) {
  const previous = env.MASTER_KEY_PREVIOUS ? [env.MASTER_KEY_PREVIOUS] : [];
  if (env.MASTER_KEY) {
    if (env.MASTER_KEY.length < MIN_LENGTH) throw new Error(`MASTER_KEY must be at least ${MIN_LENGTH} characters.`);
    return { current: env.MASTER_KEY, previous, generated: false };
  }
  const file = join(dataDir, 'master-key');
  if (existsSync(file)) return { current: readFileSync(file, 'utf8').trim(), previous, generated: false };
  mkdirSync(dataDir, { recursive: true });
  const key = randomBytes(32).toString('base64url');
  writeFileSync(file, key + '\n', { mode: 0o600 });
  return { current: key, previous, generated: true, file };
}

export function createSecrets({ current, previous = [] }) {
  const key = derive(current);
  const older = previous.map(derive);

  const open = (blob, k) => {
    const buf = Buffer.from(blob);
    if (buf.length < 30 || buf[0] !== 1) throw new Error('Not an encrypted value.');
    const decipher = createDecipheriv('aes-256-gcm', k, buf.subarray(1, 13));
    decipher.setAuthTag(buf.subarray(13, 29));
    return Buffer.concat([decipher.update(buf.subarray(29)), decipher.final()]).toString('utf8');
  };

  return {
    // Returns a Buffer: version byte, 12-byte nonce, 16-byte tag, ciphertext.
    seal(value) {
      const iv = randomBytes(12);
      const cipher = createCipheriv('aes-256-gcm', key, iv);
      const body = Buffer.concat([cipher.update(JSON.stringify(value), 'utf8'), cipher.final()]);
      return Buffer.concat([Buffer.from([1]), iv, cipher.getAuthTag(), body]);
    },

    // Returns { value, stale }; stale means it was sealed with an older key.
    open(blob) {
      try {
        return { value: JSON.parse(open(blob, key)), stale: false };
      } catch (err) {
        for (const k of older) {
          try {
            return { value: JSON.parse(open(blob, k)), stale: true };
          } catch {}
        }
        throw new Error('A stored credential cannot be decrypted with the current master key.', { cause: err });
      }
    },

    // Seals everything that is still under an older key with the current one. Returns how many.
    reseal(db) {
      let n = 0;
      for (const row of db.all('SELECT provider, secret FROM connections WHERE secret IS NOT NULL')) {
        const { value, stale } = this.open(row.secret);
        if (!stale) continue;
        db.run('UPDATE connections SET secret = ? WHERE provider = ?', this.seal(value), row.provider);
        n++;
      }
      return n;
    },
  };
}

// A fresh random value fit for OWNER_KEY or MASTER_KEY.
export const newKey = () => randomBytes(32).toString('base64url');

// Whether a key someone typed themselves is good enough for a server on the internet.
export function weakKey(key) {
  if (typeof key !== 'string' || key.length < 24) return 'shorter than 24 characters';
  if (new Set(key).size < 10) return 'made of too few different characters';
  if (/^(change[-_ ]?me|your[-_ ]|password|secret|example|test|admin)/i.test(key)) return 'a placeholder';
  return null;
}
