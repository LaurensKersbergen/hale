// The record of what agents and keys read and wrote: who, when, how, what they asked for, and
// whether they got it. One row per MCP tool call, REST request or briefing link, in the
// database of the person whose data it is. A write also keeps what it takes to undo it: ids,
// or the numbers a setting had before (memory.js, agent-settings.js). What the person does on their own page is not written down.
//
// A row says what was asked, never what came back: the tool or address, the period, the
// codes of the kinds of readings and the category, the outcome and the size of the answer.
// No value, no text of an answer. It keeps the name a key or an agent had at the time, so
// the record outlives a revoked key.
import * as logger from './log.js';

// How long a row is kept, and how many at most: a key that calls without pause cannot fill
// the disk. Pruning runs with the daily housekeeping, and every so many rows in between.
export const KEEP_DAYS = 400;
export const MAX_ROWS = 100_000;
const TRIM_EVERY = 1000;
const MAX_SUMMARY = 200;

const DAY = /^\d{4}-\d\d-\d\d$/;
const CODE = /^[A-Za-z0-9_]{1,64}$/;
const NAME = /^[a-z][a-z0-9_]{0,63}$/;
const FIELD = (value, re) => (typeof value === 'string' && re.test(value) ? value : '?');
const yes = (value) => value === true || value === 'true' || value === '1';

// What a request asked for, in a few words, from the arguments of a tool or the query of an
// address. Whatever the caller wrote is only taken when it has the shape of a date, a number,
// a code or a name; anything else becomes "?".
export function summarize(args = {}) {
  if (!args || typeof args !== 'object') return '';
  const parts = [];
  const { from, to, end, days, date } = args;
  const last = to ?? end;
  if (date != null) parts.push(`day ${FIELD(date, DAY)}`);
  if (from != null) parts.push(`${FIELD(from, DAY)} to ${last != null ? FIELD(last, DAY) : 'today'}`);
  else if (days != null) parts.push(`${/^\d{1,9}$/.test(String(days)) ? Number(days) : '?'} days${last != null ? ` to ${FIELD(last, DAY)}` : ''}`);
  else if (last != null) parts.push(`to ${FIELD(last, DAY)}`);
  const codes = typeof args.metrics === 'string' ? args.metrics.split(',') : Array.isArray(args.metrics) ? args.metrics : [];
  const named = codes.map((c) => (typeof c === 'string' ? c.trim() : '')).filter(Boolean);
  if (named.length) parts.push(`metrics ${named.slice(0, 12).map((c) => FIELD(c, CODE)).join(', ')}${named.length > 12 ? ', ...' : ''}`);
  if (args.category != null) parts.push(`category ${FIELD(args.category, NAME)}`);
  const bucket = args.bucket ?? args.group;
  if (bucket != null) parts.push(`by ${FIELD(bucket, NAME)}`);
  if (yes(args.summary)) parts.push('summary');
  else if (yes(args.details)) parts.push('with details');
  return parts.join(', ').slice(0, MAX_SUMMARY);
}

// Who a caller is, for the record: { kind: 'key' | 'agent', ref, name }, or null for anyone
// who is not an agent or a key that reads (the person, a phone that sends).
export function readerOf(who) {
  const token = who?.token;
  if (!token || token.scope !== 'read') return null;
  if (token.grant != null) return { kind: 'agent', ref: Number(token.grant), name: token.name };
  return { kind: 'key', ref: Number(token.id), name: token.name };
}

const written = new WeakMap();

// Writes one row. Never throws: a full disk or a closed file loses a line of the record, not
// the answer the agent is waiting for.
//   entry  { how: 'mcp' | 'rest' | 'link', what, area, summary, outcome: 'ok' | 'refused' | 'error', bytes, undo }
//   undo   for a write that was made: what it takes to undo it (memory.js): ids, or for a
//          setting the numbers it had before (agent-settings.js), never text
export function record(db, reader, entry, now = Date.now()) {
  if (!db || !reader) return;
  try {
    db.run(
      'INSERT INTO access_log (at, kind, ref, name, how, what, area, summary, outcome, bytes, undo) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      Math.floor(now / 1000), reader.kind, reader.ref, String(reader.name ?? '').slice(0, 80), entry.how, String(entry.what).slice(0, 80), entry.area ?? null,
      String(entry.summary ?? '').slice(0, MAX_SUMMARY), entry.outcome, Math.max(0, Math.floor(entry.bytes ?? 0)), entry.undo ? JSON.stringify(entry.undo) : null,
    );
    const count = (written.get(db) ?? 0) + 1;
    written.set(db, count);
    if (count % TRIM_EVERY === 0) trim(db);
  } catch (err) {
    logger.warn('a line of the activity log could not be written', { reason: err.message });
  }
}

function trim(db) {
  db.run('DELETE FROM access_log WHERE id <= (SELECT id FROM access_log ORDER BY id DESC LIMIT 1 OFFSET ?)', MAX_ROWS);
}

// Removes what is older than KEEP_DAYS, and the oldest beyond MAX_ROWS. Answers how many went.
export function pruneActivity(db, now = Date.now()) {
  const before = db.get('SELECT COUNT(*) AS n FROM access_log').n;
  db.run('DELETE FROM access_log WHERE at < ?', Math.floor(now / 1000) - KEEP_DAYS * 86400);
  trim(db);
  return before - db.get('SELECT COUNT(*) AS n FROM access_log').n;
}

// The id a person uses for an agent or a key: "a3" for the third agent that signed in, "5" for
// key 5. The same numbers "node hale links" shows.
export const readerId = (kind, ref) => (kind === 'agent' ? `a${ref}` : String(ref));

// The newest rows first.
//   who     "a3" or "5": only that agent or key
//   since   for a key: only rows from this moment (epoch seconds). A key's number can be
//           given again after the newest key was revoked; its rows from before are not its own.
//   before  the id of a row: only older ones, for the next page
export function listActivity(db, { who = null, since = null, before = null, limit = 50 } = {}) {
  const where = [];
  const params = [];
  if (who != null) {
    const m = /^(a?)(\d{1,12})$/.exec(String(who));
    if (!m) return [];
    where.push('kind = ? AND ref = ?');
    params.push(m[1] ? 'agent' : 'key', Number(m[2]));
  }
  if (since != null) {
    where.push('at >= ?');
    params.push(since);
  }
  if (before != null) {
    where.push('id < ?');
    params.push(before);
  }
  const n = Math.min(Math.max(Math.floor(Number(limit)) || 50, 1), 500);
  const rows = db.all(`SELECT * FROM access_log${where.length ? ` WHERE ${where.join(' AND ')}` : ''} ORDER BY id DESC LIMIT ?`, ...params, n);
  return rows.map((r) => ({
    id: r.id,
    at: r.at,
    who: { kind: r.kind, id: readerId(r.kind, r.ref), name: r.name },
    how: r.how,
    what: r.what,
    area: r.area,
    summary: r.summary,
    outcome: r.outcome,
    bytes: r.bytes,
    // A write that can be undone (node hale undo <id>), and when it was.
    ...(r.undo ? { write: true, undone: r.undone ?? null } : {}),
  }));
}

// The outcome of an HTTP answer, for the record. null: not worth a row (too many requests).
export const outcomeOf = (status) => (status === 429 ? null : status < 400 ? 'ok' : status === 401 || status === 403 ? 'refused' : 'error');
