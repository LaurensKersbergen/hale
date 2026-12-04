import { DatabaseSync } from 'node:sqlite';
import { existsSync, mkdirSync, renameSync } from 'node:fs';
import { dirname, join } from 'node:path';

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
  PRIMARY KEY (metric, start, end, source)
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
  PRIMARY KEY (start, type)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS workouts_day ON workouts (day);

CREATE TABLE IF NOT EXISTS daily (
  day    TEXT NOT NULL,
  metric TEXT NOT NULL,
  value  REAL NOT NULL,
  PRIMARY KEY (day, metric)
) WITHOUT ROWID;

CREATE TABLE IF NOT EXISTS tokens (
  id        INTEGER PRIMARY KEY,
  name      TEXT NOT NULL,
  scope     TEXT NOT NULL CHECK (scope IN ('read', 'write')),
  hash      TEXT NOT NULL UNIQUE,
  created   INTEGER NOT NULL,
  last_used INTEGER
);

CREATE TABLE IF NOT EXISTS settings (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
) WITHOUT ROWID;
`;

// Where the database lives in a data folder. A folder from before the project was
// called Hale holds vitals.db; it is carried over once, together with its journal.
export function dbFile(dataDir) {
  const file = join(dataDir, 'hale.db');
  const old = join(dataDir, 'vitals.db');
  if (!existsSync(file) && existsSync(old)) {
    for (const ext of ['-wal', '-shm', '']) if (existsSync(old + ext)) renameSync(old + ext, file + ext);
  }
  return file;
}

export function openDb(path) {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA foreign_keys = ON;');
  db.exec(SCHEMA);

  const stmts = new Map();
  const prep = (sql) => {
    let s = stmts.get(sql);
    if (!s) stmts.set(sql, (s = db.prepare(sql)));
    return s;
  };

  return {
    raw: db,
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
    getSetting(key, fallback = null) {
      const row = prep('SELECT value FROM settings WHERE key = ?').get(key);
      return row ? JSON.parse(row.value) : fallback;
    },
    setSetting(key, value) {
      prep('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(
        key,
        JSON.stringify(value),
      );
    },
    close: () => db.close(),
  };
}
