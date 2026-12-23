import { createHash } from 'node:crypto';
import { gunzipSync, gzipSync } from 'node:zlib';
import { DATA_TABLES, rebuildMemoryIndex, removeUpgradeCopy } from './db.js';
import { DEVICE_TYPES } from './registry.js';

const text = (v, max) => String(v ?? '').trim().slice(0, max);

// A device type from whatever the sender called it.
export function deviceType(raw, model = '') {
  const t = text(raw, 32).toLowerCase();
  if (DEVICE_TYPES.includes(t)) return t;
  const hint = `${t} ${model}`.toLowerCase();
  if (/watch/.test(hint)) return 'watch';
  if (/iphone|phone|pixel|galaxy s/.test(hint)) return 'phone';
  if (/ring/.test(hint)) return 'ring';
  if (/band|charge|inspire|luxe|tracker/.test(hint)) return 'band';
  if (/scale|aria/.test(hint)) return 'scale';
  return t ? 'other' : 'unknown';
}

// Gives every (provider, name, device, app) its row in sources and remembers the answer for
// the length of one ingest.
export function sourceResolver(db, provider, now) {
  const cache = new Map();
  const at = Math.round(now);
  return (name = '', device = null, app = '') => {
    const d = device && typeof device === 'object' ? device : {};
    const row = {
      name: text(name, 80),
      model: text(d.model, 100),
      type: deviceType(d.type, d.model || name),
      manufacturer: text(d.manufacturer, 100),
      software: text(d.software, 50),
      app: text(app, 100),
    };
    const key = `${row.name}\u0000${row.model}\u0000${row.app}`;
    if (cache.has(key)) return cache.get(key);
    // A reading that names its source but not the device belongs to the device already known
    // under that name, not to a second, emptier copy of it.
    if (row.model === '' && row.app === '') {
      const known = db.get('SELECT id FROM sources WHERE provider = ? AND name = ? ORDER BY last_seen DESC, id DESC LIMIT 1', provider, row.name);
      if (known) {
        db.run('UPDATE sources SET last_seen = ? WHERE id = ?', at, known.id);
        cache.set(key, known.id);
        return known.id;
      }
    }
    db.run(
      `INSERT INTO sources (provider, name, device_type, device_model, manufacturer, software, app_id, first_seen, last_seen)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(provider, name, device_model, app_id) DO UPDATE SET
         last_seen = excluded.last_seen,
         device_type = CASE WHEN excluded.device_type = 'unknown' THEN device_type ELSE excluded.device_type END,
         manufacturer = CASE WHEN excluded.manufacturer = '' THEN manufacturer ELSE excluded.manufacturer END,
         software = CASE WHEN excluded.software = '' THEN software ELSE excluded.software END`,
      provider, row.name, row.type, row.model, row.manufacturer, row.software, row.app, at, at,
    );
    const id = db.get('SELECT id FROM sources WHERE provider = ? AND name = ? AND device_model = ? AND app_id = ?', provider, row.name, row.model, row.app).id;
    cache.set(key, id);
    return id;
  };
}

// Keeps a payload exactly as it arrived. The same payload sent twice is stored once.
export function storeRaw(db, provider, body, now, kind = 'ingest') {
  const json = typeof body === 'string' ? body : JSON.stringify(body);
  const sha = createHash('sha256').update(json).digest('hex');
  db.run('INSERT INTO raw (received, provider, kind, sha256, bytes, payload) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(sha256) DO NOTHING', Math.round(now), provider, kind, sha, Buffer.byteLength(json), gzipSync(json));
  return db.get('SELECT id FROM raw WHERE sha256 = ?', sha).id;
}

export function readRaw(db, id) {
  const row = db.get('SELECT id, received, provider, kind, payload FROM raw WHERE id = ?', id);
  if (!row) return null;
  return { id: row.id, received: row.received, provider: row.provider, kind: row.kind, body: JSON.parse(gunzipSync(row.payload).toString('utf8')) };
}

export function recordRun(db, run) {
  const info = db.run(
    `INSERT INTO sync_runs (provider, kind, cause, session, started, ended, status, received, deleted, window_start, window_end, error, raw_id, skipped)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    run.provider, run.kind || 'live', text(run.cause, 40), text(run.session, 64), Math.round(run.started), Math.round(run.ended ?? run.started),
    run.status, JSON.stringify(run.received || {}), run.deleted || 0, run.window_start ?? null, run.window_end ?? null, run.error ? text(run.error, 500) : null, run.raw_id ?? null, run.skipped || 0,
  );
  return Number(info.lastInsertRowid);
}

// The newest delivery per provider, and whether it has gone quiet.
export function syncStatus(db, now = Date.now() / 1000, quietAfter = 48 * 3600) {
  return db
    .all(
      `SELECT provider, COUNT(*) AS runs, MAX(started) AS last_run,
              MAX(CASE WHEN status = 'ok' THEN started END) AS last_ok,
              SUM(CASE WHEN status = 'error' THEN 1 ELSE 0 END) AS errors
       FROM sync_runs GROUP BY provider ORDER BY provider`,
    )
    .map((r) => ({ ...r, quiet: r.last_ok == null || now - r.last_ok > quietAfter }));
}

export function eraseData(db) {
  db.tx(() => {
    for (const table of DATA_TABLES) db.run(`DELETE FROM ${table}`);
    db.run('DELETE FROM metric_types WHERE known = 0');
    db.run("UPDATE connections SET cursor = '{}', last_synced = NULL");
    // The day values are gone too, and with them the list of frozen ones (a data table), so
    // history can be sent again.
    db.run("DELETE FROM settings WHERE key IN ('last_sync', 'last_tz', 'data_until', 'retention_last')");
    // The memories are gone, so their words leave the search index as well.
    rebuildMemoryIndex(db);
  });
  // What comes next is most likely the whole history again, which goes in much faster without
  // the index on ids. It is built again afterwards. A download on this connection keeps it.
  try {
    db.raw.exec('DROP INDEX IF EXISTS samples_external');
  } catch {}
  // The copy from before an upgrade holds the readings that were just removed. It goes too.
  removeUpgradeCopy(db.path, { force: true });
  // The write-ahead log can still hold pages from before the removal. It is emptied now, or
  // as soon as a download that is still reading has finished (db.foldLog in db.js).
  db.foldLog();
}

// Removes every stored payload and keeps the readings that were read from them. The delivery
// log stays, without its pointers to the payloads. After this nothing can be replayed, and a
// record that was deleted at the source since it was sent is in no payload any more.
export function removeRaw(db) {
  const removed = db.tx(() => {
    db.run('UPDATE sync_runs SET raw_id = NULL WHERE raw_id IS NOT NULL');
    return Number(db.run('DELETE FROM raw').changes);
  });
  db.foldLog();
  return removed;
}

// access_log is the record of what agents and keys read (activity.js): it is about the person too.
// memories and profile_history are what agents and the person saved, and the profile text an
// agent replaced. The search index is left out: it is made from the memories.
const EXPORT_TABLES = ['metric_types', 'sources', 'samples', 'workouts', 'events', 'daily', 'heart_minutes', 'frozen_daily', 'provider_daily', 'provider_scores', 'priorities', 'sync_runs', 'profile', 'profile_history', 'memories', 'access_log'];

// Everything Hale holds about the user, one JSON object per line, in a format that needs no
// Hale to read: {"table": "...", "row": {...}}. Keys and credentials are left out.
export function* exportLines(db, { raw = false } = {}) {
  yield JSON.stringify({ table: 'export', row: { format: 'hale-export-1', schema_version: db.getSetting('schema_version', null), created: new Date().toISOString(), tables: [...EXPORT_TABLES, 'settings', ...(raw ? ['raw'] : [])] } }) + '\n';
  for (const table of EXPORT_TABLES) {
    for (const row of db.raw.prepare(`SELECT * FROM ${table}`).iterate()) yield JSON.stringify({ table, row }) + '\n';
  }
  for (const row of db.all("SELECT key, value FROM settings WHERE key NOT IN ('schema_version')")) {
    yield JSON.stringify({ table: 'settings', row: { key: row.key, value: JSON.parse(row.value) } }) + '\n';
  }
  if (raw) {
    for (const row of db.raw.prepare('SELECT id, received, provider, kind, payload FROM raw').iterate()) {
      yield JSON.stringify({ table: 'raw', row: { id: row.id, received: row.received, provider: row.provider, kind: row.kind, body: JSON.parse(gunzipSync(row.payload).toString('utf8')) } }) + '\n';
    }
  }
}

// A consistent copy of the whole database in one file, safe to take while the server runs.
export function snapshot(db, file) {
  db.raw.exec(`VACUUM INTO '${file.replace(/'/g, "''")}'`);
}
