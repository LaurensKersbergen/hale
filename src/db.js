import { DatabaseSync } from 'node:sqlite';
import { existsSync, mkdirSync, renameSync, rmSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { KNOWN_TYPES } from './registry.js';
import * as logger from './log.js';

const SCHEMA = `
CREATE TABLE IF NOT EXISTS samples (
  metric TEXT NOT NULL,
  start  INTEGER NOT NULL,          -- epoch seconds
  end    INTEGER NOT NULL,
  tz     INTEGER NOT NULL,          -- UTC offset in minutes at the time of the sample
  day    TEXT NOT NULL,             -- local calendar day the sample counts towards
  value  REAL NOT NULL,
  source TEXT NOT NULL DEFAULT '',
  prio   INTEGER NOT NULL DEFAULT 0, -- 1 = Apple Watch, preferred when sources overlap
  unit   TEXT,                      -- only set when it differs from the unit of the metric type
  source_id   INTEGER NOT NULL DEFAULT 0,
  external_id TEXT,                 -- the id the source itself gave this reading
  provider    TEXT NOT NULL DEFAULT '', -- who delivered it; part of the key, so one provider cannot overwrite another's reading
  PRIMARY KEY (metric, start, end, source, provider)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS samples_day ON samples (metric, day, start);

CREATE TABLE IF NOT EXISTS workouts (
  start    INTEGER NOT NULL,
  end      INTEGER NOT NULL,
  tz       INTEGER NOT NULL,
  day      TEXT NOT NULL,
  type     TEXT NOT NULL,
  strength INTEGER NOT NULL,
  minutes  REAL NOT NULL,
  source   TEXT NOT NULL DEFAULT '',
  source_id   INTEGER NOT NULL DEFAULT 0,
  external_id TEXT,
  details  TEXT NOT NULL DEFAULT '{}', -- JSON: energy_kcal, distance_m, avg_hr, max_hr, ...
  PRIMARY KEY (start, type)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS workouts_day ON workouts (day);

CREATE TABLE IF NOT EXISTS daily (
  day    TEXT NOT NULL,
  metric TEXT NOT NULL,
  value  REAL NOT NULL,
  PRIMARY KEY (day, metric)
) WITHOUT ROWID;

-- Day values that retention left behind when it removed their detail. Such a value is final:
-- it is never computed again, overwritten or deleted, and no reading is stored for it.
CREATE TABLE IF NOT EXISTS frozen_daily (
  day    TEXT NOT NULL,
  metric TEXT NOT NULL,             -- the metric of the day value, as in daily
  PRIMARY KEY (day, metric)
) WITHOUT ROWID;

CREATE TABLE IF NOT EXISTS tokens (
  id        INTEGER PRIMARY KEY,
  name      TEXT NOT NULL,
  scope     TEXT NOT NULL CHECK (scope IN ('read', 'write')),
  hash      TEXT NOT NULL UNIQUE,
  created   INTEGER NOT NULL,
  last_used INTEGER,
  limited_to TEXT,                   -- a read key for a website: JSON list of what it may read; NULL reads everything
  areas      TEXT,                   -- an agent key: JSON list of the areas it may read (permissions.js); NULL reads everything
  writes     TEXT                    -- an agent key: JSON list of what it may write, such as ["memory"]; NULL writes nothing
);

CREATE TABLE IF NOT EXISTS settings (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
) WITHOUT ROWID;

-- The archive: everything a source sends is kept, also what the briefing does not use.

-- Where a reading came from. "provider" is who delivered it (the name of the send link or
-- connection), the other columns describe the device or app that measured it.
CREATE TABLE IF NOT EXISTS sources (
  id           INTEGER PRIMARY KEY,
  provider     TEXT NOT NULL,
  name         TEXT NOT NULL DEFAULT '',
  device_type  TEXT NOT NULL DEFAULT 'unknown', -- watch, band, ring, phone, scale, ... (see registry.js)
  device_model TEXT NOT NULL DEFAULT '',
  manufacturer TEXT NOT NULL DEFAULT '',
  software     TEXT NOT NULL DEFAULT '',
  app_id       TEXT NOT NULL DEFAULT '',
  first_seen   INTEGER NOT NULL,
  last_seen    INTEGER NOT NULL,
  UNIQUE (provider, name, device_model, app_id)
);

-- Every kind of reading that has ever arrived, with its unit and how a day of it adds up.
CREATE TABLE IF NOT EXISTS metric_types (
  code       TEXT PRIMARY KEY,
  unit       TEXT NOT NULL DEFAULT '',
  agg        TEXT NOT NULL DEFAULT 'avg' CHECK (agg IN ('sum', 'avg', 'max', 'min', 'last')),
  category   TEXT NOT NULL DEFAULT 'other',
  known      INTEGER NOT NULL DEFAULT 0,       -- 1 = from the built-in list, 0 = first seen in a payload
  first_seen INTEGER
) WITHOUT ROWID;

-- Things with a beginning and an end that are more than one number: a night as the provider
-- summarised it, a meal, a cycle. Workouts keep their own table.
CREATE TABLE IF NOT EXISTS events (
  id          INTEGER PRIMARY KEY,
  category    TEXT NOT NULL,                   -- sleep, meal, menstrual_cycle, activity, ...
  type        TEXT NOT NULL DEFAULT '',
  start       INTEGER NOT NULL,
  end         INTEGER NOT NULL,
  tz          INTEGER NOT NULL,
  day         TEXT NOT NULL,
  source_id   INTEGER NOT NULL DEFAULT 0,
  external_id TEXT NOT NULL DEFAULT '',
  final       INTEGER NOT NULL DEFAULT 1,      -- 0 while the provider may still add to it
  details     TEXT NOT NULL DEFAULT '{}',
  updated     INTEGER NOT NULL,
  UNIQUE (category, source_id, external_id, type, start)
);
CREATE INDEX IF NOT EXISTS events_day ON events (category, day);

-- Day values a provider computed itself. Never mixed with "daily", which Hale computes.
CREATE TABLE IF NOT EXISTS provider_daily (
  day       TEXT NOT NULL,
  metric    TEXT NOT NULL,
  source_id INTEGER NOT NULL DEFAULT 0,
  value     REAL NOT NULL,
  unit      TEXT NOT NULL DEFAULT '',
  updated   INTEGER NOT NULL,
  PRIMARY KEY (day, metric, source_id)
) WITHOUT ROWID;

-- Scores a provider computed (readiness, sleep score, ...), stored as reported.
CREATE TABLE IF NOT EXISTS provider_scores (
  day        TEXT NOT NULL,
  category   TEXT NOT NULL,
  source_id  INTEGER NOT NULL DEFAULT 0,
  value      REAL,
  qualifier  TEXT NOT NULL DEFAULT '',
  components TEXT NOT NULL DEFAULT '{}',
  updated    INTEGER NOT NULL,
  PRIMARY KEY (day, category, source_id)
) WITHOUT ROWID;

-- Which source counts when several measured the same thing. '*' matches anything; the most
-- specific row wins, and a lower rank is preferred. Empty means the built-in order.
CREATE TABLE IF NOT EXISTS priorities (
  metric      TEXT NOT NULL DEFAULT '*',
  provider    TEXT NOT NULL DEFAULT '*',
  device_type TEXT NOT NULL DEFAULT '*',
  rank        INTEGER NOT NULL,
  PRIMARY KEY (metric, provider, device_type)
) WITHOUT ROWID;

-- One row per delivery or fetch: what arrived, when, and what went wrong.
CREATE TABLE IF NOT EXISTS sync_runs (
  id           INTEGER PRIMARY KEY,
  provider     TEXT NOT NULL,
  kind         TEXT NOT NULL DEFAULT 'live',   -- live, historical, import, fetch
  cause        TEXT NOT NULL DEFAULT '',       -- what started it: observer, app_open, schedule, ...
  session      TEXT NOT NULL DEFAULT '',       -- groups the requests of one sync
  started      INTEGER NOT NULL,
  ended        INTEGER,
  status       TEXT NOT NULL,                  -- ok, error
  received     TEXT NOT NULL DEFAULT '{}',     -- JSON: count per kind of record
  deleted      INTEGER NOT NULL DEFAULT 0,
  window_start INTEGER,
  window_end   INTEGER,
  error        TEXT,
  raw_id       INTEGER,
  skipped      INTEGER NOT NULL DEFAULT 0      -- records left out because their day value is frozen
);
CREATE INDEX IF NOT EXISTS sync_runs_provider ON sync_runs (provider, started);

-- The payload exactly as it arrived, gzipped. Parsing can be redone from this.
CREATE TABLE IF NOT EXISTS raw (
  id       INTEGER PRIMARY KEY,
  received INTEGER NOT NULL,
  provider TEXT NOT NULL,
  kind     TEXT NOT NULL DEFAULT 'ingest',
  sha256   TEXT NOT NULL UNIQUE,
  bytes    INTEGER NOT NULL,                   -- size before compression
  payload  BLOB NOT NULL
);

-- An account at a provider that Hale fetches from itself. "secret" is encrypted (secrets.js).
CREATE TABLE IF NOT EXISTS connections (
  provider    TEXT PRIMARY KEY,
  account     TEXT NOT NULL DEFAULT '',
  status      TEXT NOT NULL DEFAULT 'active',
  secret      BLOB,
  scopes      TEXT NOT NULL DEFAULT '',
  cursor      TEXT NOT NULL DEFAULT '{}',
  connected   INTEGER NOT NULL,
  last_synced INTEGER,
  last_error  TEXT
) WITHOUT ROWID;

-- An agent this person approved through OAuth sign-in: which client, for which address.
CREATE TABLE IF NOT EXISTS oauth_grants (
  id          INTEGER PRIMARY KEY AUTOINCREMENT, -- never used twice, so an old token cannot fit a new grant
  client_id   TEXT NOT NULL,
  client_name TEXT NOT NULL,
  resource    TEXT NOT NULL,                  -- the MCP address its tokens are for
  scope       TEXT NOT NULL DEFAULT 'read',
  created     INTEGER NOT NULL,
  last_used   INTEGER,
  declined    TEXT                            -- scopes the person said no to, space-separated: not asked for again
);
-- The tokens of a grant, as hashes. A refresh token that was traded in stays, marked spent,
-- so that seeing it a second time can end the grant.
CREATE TABLE IF NOT EXISTS oauth_tokens (
  hash     TEXT PRIMARY KEY,
  grant_id INTEGER NOT NULL,
  kind     TEXT NOT NULL CHECK (kind IN ('access', 'refresh')),
  expires  INTEGER NOT NULL,
  spent    INTEGER
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS oauth_tokens_grant ON oauth_tokens (grant_id);

-- What the person wrote about themselves for every agent they connect, one row per section
-- (profile.js). Created on its own like every table here, so an older file gets it when it
-- is opened. A section whose text was removed keeps its row with empty text, so the time of
-- the last change stays known.
CREATE TABLE IF NOT EXISTS profile (
  section TEXT PRIMARY KEY,           -- about, goals, health, preferences, other
  text    TEXT NOT NULL,
  updated INTEGER NOT NULL,           -- epoch seconds
  by_kind TEXT,                       -- who changed it last: owner, agent or key (NULL: the person, before agents could)
  by_name TEXT                        -- their name at the time
) WITHOUT ROWID;

-- The text of a profile section as it was before an agent changed it (memory.js), so the
-- person can undo the change. Gone after 30 days, and at once when the person writes the
-- section themselves: what they remove is then removed.
CREATE TABLE IF NOT EXISTS profile_history (
  id       INTEGER PRIMARY KEY,
  section  TEXT NOT NULL,
  text     TEXT NOT NULL,                   -- the text that was replaced
  replaced INTEGER NOT NULL,                -- epoch seconds
  by_kind  TEXT NOT NULL,                   -- who replaced it: agent or key
  by_ref   INTEGER,
  by_name  TEXT NOT NULL
);

-- What agents and the person saved about the person (memory.js): stable facts that build the
-- profile, and dated notes. A fact that replaces another names it in supersedes; the old one
-- stays, so the history shows and an undo brings it back. Forgetting marks a memory, and the
-- daily upkeep removes it for good after 30 days.
CREATE TABLE IF NOT EXISTS memories (
  id           INTEGER PRIMARY KEY,
  kind         TEXT NOT NULL CHECK (kind IN ('fact', 'note')),
  section      TEXT,                        -- for a fact: the profile section it belongs to
  text         TEXT NOT NULL,               -- plain text, one line
  day          TEXT NOT NULL,               -- the day it is about, in the person's time zone
  created      INTEGER NOT NULL,            -- epoch seconds
  updated      INTEGER NOT NULL,
  by_kind      TEXT NOT NULL,               -- who wrote it: owner, agent or key
  by_ref       INTEGER,                     -- oauth_grants.id or tokens.id; NULL for the person
  by_name      TEXT NOT NULL,               -- its name at the time
  supersedes   INTEGER,                     -- the id of the memory this one replaces
  forgotten_at INTEGER,                     -- set when forgotten; NULL while it counts
  forgotten_by TEXT                         -- who forgot it, by name
);
CREATE INDEX IF NOT EXISTS memories_day ON memories (kind, day);
CREATE INDEX IF NOT EXISTS memories_supersedes ON memories (supersedes) WHERE supersedes IS NOT NULL;

-- What agents and keys read (activity.js): one row per tool call, REST request or briefing
-- link. What was asked and how it went, never what came back. Kept for 400 days.
CREATE TABLE IF NOT EXISTS access_log (
  id      INTEGER PRIMARY KEY,
  at      INTEGER NOT NULL,                  -- epoch seconds
  kind    TEXT NOT NULL,                     -- agent (signed in) or key
  ref     INTEGER NOT NULL,                  -- oauth_grants.id or tokens.id
  name    TEXT NOT NULL,                     -- its name at the time, so the row outlives it
  how     TEXT NOT NULL,                     -- mcp, rest or link
  what    TEXT NOT NULL,                     -- the tool or the address
  area    TEXT,                              -- the area it reads (permissions.js)
  summary TEXT NOT NULL DEFAULT '',          -- period, codes, category: what was asked for
  outcome TEXT NOT NULL,                     -- ok, refused or error
  bytes   INTEGER NOT NULL DEFAULT 0,        -- the size of the answer
  undo    TEXT,                              -- for a write: JSON with the ids it takes to undo it (memory.js), never the text
  undone  INTEGER                            -- when it was undone
);
CREATE INDEX IF NOT EXISTS access_log_reader ON access_log (kind, ref, id);
`;

export const SCHEMA_VERSION = 4;

// Tables that hold health data, as opposed to keys, settings and connections.
// The written profile is one of them: conditions and medication are health data. So are the
// memories agents saved, and the profile text they replaced.
export const DATA_TABLES = ['samples', 'workouts', 'daily', 'frozen_daily', 'events', 'provider_daily', 'provider_scores', 'sync_runs', 'raw', 'sources', 'profile', 'profile_history', 'memories'];

// The readings a day value is made from, as SQL over the name of the day value: the sleep
// values come from sleep, the active minutes from heart rate, the others from their own metric.
export const DETAIL_OF = (column) => `CASE WHEN ${column} LIKE 'sleep!_%' ESCAPE '!' THEN 'sleep' WHEN ${column} LIKE 'intensity!_%' ESCAPE '!' THEN 'heart_rate' ELSE ${column} END`;

// Columns added to tables that already existed in version 1, and the indexes on them.
// from: the schema version the file had when it was opened.
function migrate(db, from) {
  const has = (table, column) => db.prepare(`PRAGMA table_info(${table})`).all().some((c) => c.name === column);
  const add = (table, column, type) => {
    if (!has(table, column)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`);
  };
  add('samples', 'unit', 'TEXT');
  add('samples', 'source_id', 'INTEGER NOT NULL DEFAULT 0');
  add('samples', 'external_id', 'TEXT');
  add('workouts', 'source_id', 'INTEGER NOT NULL DEFAULT 0');
  add('workouts', 'external_id', 'TEXT');
  add('workouts', 'details', "TEXT NOT NULL DEFAULT '{}'");
  add('tokens', 'limited_to', 'TEXT');
  add('tokens', 'areas', 'TEXT');
  add('tokens', 'writes', 'TEXT');
  // The provider became part of the key of a reading. SQLite cannot change a key in place,
  // so the table is rebuilt once; readings from before keep an empty provider and are
  // adopted by the provider that sends them again.
  if (!has('samples', 'provider')) {
    db.exec(`
      BEGIN;
      CREATE TABLE samples_rebuilt (
        metric TEXT NOT NULL, start INTEGER NOT NULL, end INTEGER NOT NULL, tz INTEGER NOT NULL, day TEXT NOT NULL,
        value REAL NOT NULL, source TEXT NOT NULL DEFAULT '', prio INTEGER NOT NULL DEFAULT 0, unit TEXT,
        source_id INTEGER NOT NULL DEFAULT 0, external_id TEXT, provider TEXT NOT NULL DEFAULT '',
        PRIMARY KEY (metric, start, end, source, provider)
      ) WITHOUT ROWID;
      INSERT INTO samples_rebuilt (metric, start, end, tz, day, value, source, prio, unit, source_id, external_id, provider)
        SELECT metric, start, end, tz, day, value, source, prio, unit, source_id, external_id,
               COALESCE((SELECT provider FROM sources WHERE sources.id = samples.source_id), '')
        FROM samples;
      DROP TABLE samples;
      ALTER TABLE samples_rebuilt RENAME TO samples;
      COMMIT;
    `);
  }
  db.exec(`
    CREATE INDEX IF NOT EXISTS samples_day ON samples (metric, day, start);
    CREATE INDEX IF NOT EXISTS samples_external ON samples (external_id) WHERE external_id IS NOT NULL;
    CREATE INDEX IF NOT EXISTS samples_time ON samples (metric, start);
    CREATE INDEX IF NOT EXISTS workouts_external ON workouts (external_id) WHERE external_id IS NOT NULL;
    CREATE INDEX IF NOT EXISTS events_external ON events (external_id);
  `);
  add('sync_runs', 'skipped', 'INTEGER NOT NULL DEFAULT 0');
  add('profile', 'by_kind', 'TEXT');
  add('profile', 'by_name', 'TEXT');
  add('access_log', 'undo', 'TEXT');
  add('access_log', 'undone', 'INTEGER');
  add('oauth_grants', 'declined', 'TEXT');
  memorySearch(db);
  if (from < 4) freezeLeftBehind(db);
}

// Full-text search over the memories (FTS5), kept in step by triggers. The index holds the
// words of each memory, so it is health data like the memories: what is removed is removed
// from it too (memory.js rebuilds it after a removal). A SQLite without FTS5 gets no index,
// and memory.js ranks in JavaScript instead; triggers from a SQLite that had it are dropped,
// or no memory could be saved.
function memorySearch(db) {
  let fts = true;
  try {
    db.exec("CREATE VIRTUAL TABLE temp.fts5_probe USING fts5(x); DROP TABLE temp.fts5_probe;");
  } catch {
    fts = false;
  }
  if (!fts) {
    db.exec('DROP TRIGGER IF EXISTS memories_ai; DROP TRIGGER IF EXISTS memories_ad; DROP TRIGGER IF EXISTS memories_au;');
    return;
  }
  const had = db.prepare("SELECT 1 AS x FROM sqlite_master WHERE name = 'memories_fts'").get();
  db.exec(`
    CREATE VIRTUAL TABLE IF NOT EXISTS memories_fts USING fts5(text, content='memories', content_rowid='id', tokenize='porter unicode61 remove_diacritics 2');
    CREATE TRIGGER IF NOT EXISTS memories_ai AFTER INSERT ON memories BEGIN
      INSERT INTO memories_fts (rowid, text) VALUES (new.id, new.text);
    END;
    CREATE TRIGGER IF NOT EXISTS memories_ad AFTER DELETE ON memories BEGIN
      INSERT INTO memories_fts (memories_fts, rowid, text) VALUES ('delete', old.id, old.text);
    END;
    CREATE TRIGGER IF NOT EXISTS memories_au AFTER UPDATE OF text ON memories BEGIN
      INSERT INTO memories_fts (memories_fts, rowid, text) VALUES ('delete', old.id, old.text);
      INSERT INTO memories_fts (rowid, text) VALUES (new.id, new.text);
    END;
  `);
  // Memories saved while there was no index are added once.
  if (!had) db.exec("INSERT INTO memories_fts (memories_fts) VALUES ('rebuild')");
}

// True when this database has the full-text index of the memories.
export const hasMemoryIndex = (db) => Boolean(db.get("SELECT 1 AS x FROM sqlite_master WHERE type = 'table' AND name = 'memories_fts'"));

// After memories were removed for good, the index is written anew from what is left. A
// removal from FTS5 is a marker next to the old entry until the index is merged, so without
// this the words of a removed memory could stay in the file.
export function rebuildMemoryIndex(db) {
  if (hasMemoryIndex(db)) db.run("INSERT INTO memories_fts (memories_fts) VALUES ('rebuild')");
}

// Up to schema 3 every day before one date was frozen. Since schema 4 a day value is frozen
// on its own (frozen_daily). The day values before that date whose detail is gone are marked
// once; one that still has readings is not, and is frozen when retention removes them.
function freezeLeftBehind(db) {
  const setting = (key) => {
    const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(key);
    return row ? JSON.parse(row.value) : null;
  };
  const dates = [setting('frozen_before'), setting('retention_last')?.before_day].filter((d) => typeof d === 'string');
  if (dates.length === 0) return;
  db.prepare(
    `INSERT OR IGNORE INTO frozen_daily (day, metric)
     SELECT d.day, d.metric FROM daily d
     WHERE d.day < ? AND NOT EXISTS (SELECT 1 FROM samples s WHERE s.day = d.day AND s.metric = ${DETAIL_OF('d.metric')})`,
  ).run(dates.sort().at(-1));
  db.prepare("DELETE FROM settings WHERE key = 'frozen_before'").run();
}

// Where the database lives in a data folder. A folder from before the project was
// called Hale holds vitals.db; it is carried over once, together with its journal.
// Each user has a database file of their own. The first user's file sits directly in the
// data folder, where it has always been; any other user gets a folder under users/.
export function dbFile(dataDir, user = 'default') {
  if (user && user !== 'default') {
    if (!/^[a-z0-9][a-z0-9_-]{0,39}$/.test(user)) throw new Error('A user name is 1 to 40 characters: a-z, 0-9, - and _.');
    return join(dataDir, 'users', user, 'hale.db');
  }
  const file = join(dataDir, 'hale.db');
  const old = join(dataDir, 'vitals.db');
  if (!existsSync(file) && existsSync(old)) {
    for (const ext of ['-wal', '-shm', '']) if (existsSync(old + ext)) renameSync(old + ext, file + ext);
  }
  return file;
}

// The copy made before an upgrade holds everything from before it, also what the person has
// removed since. So it does not stay: after this many days the server takes it away.
export const UPGRADE_COPY_DAYS = 14;
export const upgradeCopyOf = (path) => `${path}.before-upgrade`;

// When the upgrade happened is also written in the database itself (UPGRADED_AT), by the
// server's own clock at that moment. The copy stays until both that time and the date on the
// file are UPGRADE_COPY_DAYS old: a file whose date is wrong, because it was copied or
// restored or the clock jumped, is then not taken away early.
export const UPGRADED_AT = 'upgraded_at';

// The copy next to a database: { path, bytes, made, remove_after } in epoch seconds, or null.
//   upgradedAt  the time of the upgrade as the database recorded it, when it did
export function upgradeCopy(path, upgradedAt = null) {
  if (!path || path === ':memory:') return null;
  try {
    const s = statSync(upgradeCopyOf(path));
    const made = Math.floor(s.mtimeMs / 1000);
    const from = Number.isFinite(upgradedAt) ? Math.max(made, upgradedAt) : made;
    return { path: upgradeCopyOf(path), bytes: s.size, made, remove_after: from + UPGRADE_COPY_DAYS * 86400 };
  } catch {
    return null;
  }
}

// Takes the copy away once it is older than UPGRADE_COPY_DAYS, or at once with force.
// True when a copy was removed.
export function removeUpgradeCopy(path, { now = Date.now() / 1000, force = false, upgradedAt = null } = {}) {
  const copy = upgradeCopy(path, upgradedAt);
  if (!copy || (!force && now < copy.remove_after)) return false;
  try {
    rmSync(copy.path, { force: true });
    return true;
  } catch {
    return false;
  }
}

// Before a database from an older version is changed, a copy of it is put next to it. An
// upgrade that goes wrong halfway then costs a file rename, not the data. Only the newest
// copy is kept, for UPGRADE_COPY_DAYS days. Returns the path of the copy, or null when none
// was needed or possible.
function copyBeforeUpgrade(db, path) {
  try {
    const has = (table) => Boolean(db.prepare("SELECT 1 AS x FROM sqlite_master WHERE type = 'table' AND name = ?").get(table));
    if (!has('samples')) return null;
    const row = has('settings') ? db.prepare("SELECT value FROM settings WHERE key = 'schema_version'").get() : null;
    const version = row ? Number(JSON.parse(row.value)) : 1;
    if (version >= SCHEMA_VERSION) return null;
    const copy = upgradeCopyOf(path);
    rmSync(copy, { force: true });
    db.exec(`VACUUM INTO '${copy.replace(/'/g, "''")}'`);
    return copy;
  } catch (err) {
    // No room for a copy must not keep the server down; say so and go on.
    logger.warn(`No copy could be made before the upgrade: ${err.message}`);
    return null;
  }
}

// How long a removal waits for a download that is still reading before it gives up on
// emptying the write-ahead log, and how often it looks again in that time.
const FOLD_GIVE_UP_MS = 10 * 60_000;
const FOLD_EVERY_MS = 250;

export function openDb(path) {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
  const existed = path !== ':memory:' && existsSync(path);
  const db = new DatabaseSync(path);
  const copiedTo = existed ? copyBeforeUpgrade(db, path) : null;
  // secure_delete: what is removed is overwritten with zeros in the file, not just marked as
  // free space. It has to be asked for on every connection.
  db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA foreign_keys = ON; PRAGMA secure_delete = ON;');
  db.exec(SCHEMA);
  const stored = db.prepare("SELECT value FROM settings WHERE key = 'schema_version'").get();
  migrate(db, stored ? Number(JSON.parse(stored.value)) : SCHEMA_VERSION);
  // The built-in kinds of readings are written to the database, so it describes itself.
  const seed = db.prepare(
    `INSERT INTO metric_types (code, unit, agg, category, known) VALUES (?, ?, ?, ?, 1)
     ON CONFLICT(code) DO UPDATE SET unit = excluded.unit, agg = excluded.agg, category = excluded.category, known = 1`,
  );
  for (const t of KNOWN_TYPES) seed.run(t.code, t.unit, t.agg, t.category);
  db.prepare("INSERT INTO settings (key, value) VALUES ('schema_version', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(String(SCHEMA_VERSION));

  const stmts = new Map();
  const prep = (sql) => {
    let s = stmts.get(sql);
    if (!s) stmts.set(sql, (s = db.prepare(sql)));
    return s;
  };
  const getSetting = (key, fallback = null) => {
    const row = prep('SELECT value FROM settings WHERE key = ?').get(key);
    return row ? JSON.parse(row.value) : fallback;
  };
  const setSetting = (key, value) => {
    prep('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, JSON.stringify(value));
  };
  // The moment of an upgrade is written down next to the copy it made.
  if (copiedTo) setSetting(UPGRADED_AT, Math.floor(Date.now() / 1000));
  // A copy from an upgrade long ago goes whenever the database is opened.
  else if (existed) removeUpgradeCopy(path, { upgradedAt: getSetting(UPGRADED_AT, null) });

  // --- the write-ahead log after a removal -------------------------------------------------
  // What is removed is overwritten in the file, but the write-ahead log next to it can still
  // hold the pages from before. Folding the log into the file and emptying it leaves no
  // second place where removed data sits. That cannot be done while something still reads
  // from this database, such as an export that is being downloaded.
  let closed = false;
  let fold = { pending: false, failed: null };
  let foldTimer = null;
  const foldNow = () => {
    if (path === ':memory:') return true;
    try {
      // busy is 1 when a reader on another connection kept the log from being emptied.
      return prep('PRAGMA wal_checkpoint(TRUNCATE)').get()?.busy === 0;
    } catch {
      // A reader on this connection: "database table is locked".
      return false;
    }
  };

  return {
    raw: db,
    path,
    copiedTo,
    all: (sql, ...params) => prep(sql).all(...params),
    get: (sql, ...params) => prep(sql).get(...params),
    run: (sql, ...params) => prep(sql).run(...params),
    tx(fn) {
      db.exec('BEGIN');
      try {
        const out = fn();
        db.exec('COMMIT');
        return out;
      } catch (err) {
        db.exec('ROLLBACK');
        throw err;
      }
    },
    getSetting,
    setSetting,
    // Call this after anything is removed: it empties the write-ahead log, so the removed
    // rows are in no file any more. True when that is done. While a download still reads,
    // it tries again until the reader is finished, for at most giveUpMs; after that it
    // says so once through onFail, and logState() keeps saying it until a later try works.
    foldLog({ everyMs = FOLD_EVERY_MS, giveUpMs = FOLD_GIVE_UP_MS, onFail = (message) => logger.warn(message) } = {}) {
      clearTimeout(foldTimer);
      foldTimer = null;
      if (closed) return true;
      if (foldNow()) {
        fold = { pending: false, failed: null };
        return true;
      }
      const until = Date.now() + giveUpMs;
      fold = { pending: true, failed: fold.failed };
      const again = () => {
        foldTimer = null;
        // Closing the database folds the log in as well.
        if (closed) return;
        if (foldNow()) fold = { pending: false, failed: null };
        else if (Date.now() < until) (foldTimer = setTimeout(again, everyMs)).unref();
        else {
          fold = { pending: false, failed: Math.floor(Date.now() / 1000) };
          onFail(`The write-ahead log of ${path} could not be emptied after a removal: something kept reading from the database. Removed rows may still be in that file until the next removal or restart.`);
        }
      };
      (foldTimer = setTimeout(again, everyMs)).unref();
      return false;
    },
    // { pending, failed }: pending while a try is still waiting for a reader; failed is the
    // time (epoch seconds) the last try gave up, or null.
    logState: () => ({ ...fold }),
    close() {
      closed = true;
      clearTimeout(foldTimer);
      db.close();
    },
  };
}
