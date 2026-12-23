// A process that stores sends (sends.js). It gets one job at a time, and nobody else writes to
// that database meanwhile (turns.js).
import { existsSync } from 'node:fs';
import { HttpError, parseBody, unpack } from './body.js';
import { buildExternalIndex, openDb } from './db.js';
import { IngestError, ingest } from './ingest.js';

// Databases stay open for a while: closing one folds its write-ahead log into the file and
// waits for the disk, which is a waste when the same phone sends again a second later. Between
// sends an open database gives its memory back, so it costs little more than a file handle.
const MOST_OPEN = 128;
const IDLE_MS = 120_000;
const CACHE_KB = 8 * 1024;

// file -> { db, used, unfolded }; the one used longest ago comes first.
const open = new Map();

function shut(file) {
  const entry = open.get(file);
  if (!entry) return;
  open.delete(file);
  // Folded in here, because the server itself may be the last one to close this database, and
  // would then have to do it.
  entry.db.foldOnce();
  entry.db.close();
}

function databaseOf(file) {
  let entry = open.get(file);
  if (entry) open.delete(file);
  else {
    // Never makes a file: the person may have been removed while this was waiting.
    if (!existsSync(file)) throw new Error('The database of this person is gone.');
    entry = { db: openDb(file), unfolded: false };
    entry.db.raw.exec(`PRAGMA cache_size = -${CACHE_KB}`);
    // Trying again later is for the server itself: it is told when this did not work.
    const { db } = entry;
    db.foldLog = () => (entry.unfolded = !db.foldOnce());
  }
  entry.used = Date.now();
  entry.unfolded = false;
  open.set(file, entry);
  for (const old of open.keys()) {
    if (open.size <= MOST_OPEN) break;
    shut(old);
  }
  return entry;
}

const describe = (err) => {
  if (err instanceof HttpError) return { kind: 'http', status: err.status, message: err.message, headers: err.headers };
  return { kind: err instanceof IngestError ? 'ingest' : err instanceof RangeError ? 'range' : 'other', message: String(err?.message || err) };
};

const closeAll = () => {
  for (const file of [...open.keys()]) shut(file);
};
// Ctrl-C reaches every process of the terminal. The server says when to stop, after the last
// send is in, and when the server is gone there is nobody left to work for.
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => {});
process.on('disconnect', () => {
  closeAll();
  process.exit(0);
});

process.on('message', ({ id, op, file, ...job }) => {
  if (op === 'forget') return shut(file);
  if (op === 'close') {
    closeAll();
    process.exit(0);
  }
  const began = performance.now();
  try {
    let answer = null;
    // Read before the database is opened: a body that is not JSON needs no database.
    const body = op === 'store' ? (job.body ?? parseBody(unpack(job.bytes, job.encoding, job.limit))) : null;
    const entry = databaseOf(file);
    try {
      if (op === 'store') answer = ingest(entry.db, body, job.options);
      else buildExternalIndex(entry.db);
    } finally {
      entry.db.raw.exec('PRAGMA shrink_memory');
    }
    process.send({ id, result: { answer, ms: performance.now() - began }, unfolded: entry.unfolded });
  } catch (err) {
    process.send({ id, error: describe(err) });
  }
});

setInterval(() => {
  const before = Date.now() - IDLE_MS;
  for (const [file, entry] of open) if (entry.used < before) shut(file);
}, 15_000).unref();
