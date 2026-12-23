// Runs stored raw payloads through the parser again. Use it after the parser has learned to
// read more, or when the samples table has to be rebuilt: the raw archive holds what each
// source sent, byte for byte, so nothing has to be sent a second time.
import { ingest } from './ingest.js';
import { readRaw } from './archive.js';

const DAY = 86400;
const MAX_ERRORS = 5;

// "2026-12-04" -> epoch seconds at 00:00 UTC, or null when it is not a date.
export function dayStart(day) {
  if (typeof day !== 'string' || !/^\d{4}-\d\d-\d\d$/.test(day)) return null;
  const t = Date.parse(`${day}T00:00:00Z`);
  return Number.isNaN(t) ? null : t / 1000;
}

// Payloads that arrived on or after `since` and on or before `until` (both YYYY-MM-DD, UTC),
// from one provider or all, or exactly the raw ids given. In the order they arrived.
// store(body, options) is what stores a payload; the server hands it to another process.
export async function replay(db, { provider, since, until, ids, now, store = (body, options) => ingest(db, body, options) } = {}) {
  const where = [];
  const args = [];
  if (provider) (where.push('provider = ?'), args.push(String(provider)));
  if (since != null) {
    const t = dayStart(since);
    if (t == null) throw new RangeError('since must be a date like 2026-12-04.');
    (where.push('received >= ?'), args.push(t));
  }
  if (until != null) {
    const t = dayStart(until);
    if (t == null) throw new RangeError('until must be a date like 2026-12-04.');
    (where.push('received < ?'), args.push(t + DAY));
  }
  if (ids != null) {
    const list = [...new Set([].concat(ids).map(Number))].filter(Number.isInteger);
    where.push(`id IN (${list.map(() => '?').join(',') || 'NULL'})`);
    args.push(...list);
  }
  // Only the ids are listed up front; each payload is read when its turn comes, so a large
  // archive is never held in memory at once.
  const rows = db.all(`SELECT id FROM raw ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY received, id`, ...args);

  const result = { payloads: rows.length, ran: 0, failed: 0, errors: [], received: {} };
  for (const { id } of rows) {
    try {
      const raw = readRaw(db, id);
      // raw: false, because the payload is already stored; a second copy would only grow the archive.
      const out = await store(raw.body, { provider: raw.provider, kind: 'replay', raw: false, now: now ?? raw.received });
      for (const [kind, n] of Object.entries(out.received)) result.received[kind] = (result.received[kind] || 0) + n;
      // Readings for day values that retention has frozen are not stored again.
      if (out.skipped) {
        const so = result.skipped;
        result.skipped = { count: (so?.count || 0) + out.skipped.count, from: so && so.from < out.skipped.from ? so.from : out.skipped.from, to: so && so.to > out.skipped.to ? so.to : out.skipped.to };
      }
      result.ran++;
    } catch (err) {
      result.failed++;
      if (result.errors.length < MAX_ERRORS) result.errors.push({ id, error: String(err?.message || err).slice(0, 300) });
    }
    // Let the server answer other requests between payloads.
    await new Promise((r) => setImmediate(r));
  }
  return result;
}

// What the archive holds: for the owner to judge whether a replay is worth it.
export function rawSummary(db) {
  const row = (where = '', ...args) =>
    db.get(`SELECT COUNT(*) AS count, COALESCE(SUM(length(payload)), 0) AS bytes, COALESCE(SUM(bytes), 0) AS original_bytes, MIN(received) AS oldest, MAX(received) AS newest FROM raw ${where}`, ...args);
  const providers = db.all('SELECT provider FROM raw GROUP BY provider ORDER BY provider').map((p) => ({ provider: p.provider, ...row('WHERE provider = ?', p.provider) }));
  return { ...row(), providers };
}
