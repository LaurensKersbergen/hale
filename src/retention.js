// What leaves the archive: readings older than the owner wants to keep, and everything one
// source delivered when the owner wants it gone.
//
// Retention removes the detail and keeps the summary. The day values in "daily" stay: they
// are small, and they are what a trend over years is read from. Nothing is removed while
// retention_days is not set and confirmed.
//
// A day value whose detail a run removes is frozen from the start of that run (frozen_daily,
// frozenValues in aggregate.js): it is final, and no reading is stored for it again. Only
// those are frozen. An old day that has no frozen value takes readings like any other day;
// the next run removes them and freezes the day values they gave.
import { recompute } from './aggregate.js';
import { createTally, kindsStored } from './counts.js';
import { recomputeIntensity } from './intensity.js';
import { METRICS, NIGHT_VALUES } from './metrics.js';
import { localDay } from './time.js';

const LAST_RUN = 'retention_last';
const CONFIRMED = 'retention_confirmed';
const SKIPPED_OVER = 7 * 86400;

// Removing is not undone, so a number of days only counts once the owner has confirmed it.
// The confirmation holds the number it was given for. A number saved by an earlier version,
// which removed nothing, has none and is not acted on.
export function retentionConfirmed(db) {
  const days = db.getSetting('retention_days', null);
  return days != null && db.getSetting(CONFIRMED, null) === days;
}

// The number of days that is acted on: null while nothing is set, or not confirmed.
export const retentionDays = (db) => (retentionConfirmed(db) ? db.getSetting('retention_days', null) : null);

// Sets how long readings are kept. A number of days needs confirm; null keeps everything.
export function setRetention(db, days, { confirm = false } = {}) {
  if (days != null && !(Number.isInteger(days) && days >= 30 && days <= 36500)) throw new RangeError('days must be a whole number from 30 to 36500, or null to keep everything.');
  if (days != null && confirm !== true) {
    throw new RangeError(`Keeping readings for ${days} days removes readings, workouts, events, provider values, stored payloads and delivery log rows older than that, for good; only the day values stay. Send "confirm": true with the days to go ahead.`);
  }
  db.setSetting('retention_days', days ?? null);
  db.setSetting(CONFIRMED, days ?? null);
  return days ?? null;
}

// What to tell the owner about a number of days that is set but not confirmed, or null.
export function unconfirmedNote(db) {
  const days = db.getSetting('retention_days', null);
  if (days == null || retentionConfirmed(db)) return null;
  return `Retention is set to ${days} days but not confirmed; nothing is removed until you confirm. To confirm: node hale retention ${days} --yes. To keep everything: node hale retention forever`;
}

// A slice of rows that are too old, per table. Readings go by whole local days, so a day is
// never left half removed; the delivery log and the payloads go by when they arrived.
function slices(db, beforeDay, before) {
  const metrics = kindsStored(db);
  const samples = metrics.map((metric) => (limit) =>
    db.tx(() => {
      const gone = db.all(
        `DELETE FROM samples WHERE (metric, start, end, source, provider) IN
           (SELECT metric, start, end, source, provider FROM samples INDEXED BY samples_day WHERE metric = ? AND day < ? LIMIT ?)
         RETURNING source_id`,
        metric, beforeDay, limit,
      );
      const tally = createTally(db);
      for (const r of gone) tally.add(metric, r.source_id, -1);
      tally.write();
      return { changes: gone.length };
    }));
  return [
    ['samples', samples],
    ['workouts', [(limit) => db.run('DELETE FROM workouts WHERE (start, type) IN (SELECT start, type FROM workouts WHERE day < ? LIMIT ?)', beforeDay, limit)]],
    ['events', [(limit) => db.run('DELETE FROM events WHERE id IN (SELECT id FROM events WHERE day < ? LIMIT ?)', beforeDay, limit)]],
    ['provider_daily', [(limit) => db.run('DELETE FROM provider_daily WHERE (day, metric, source_id) IN (SELECT day, metric, source_id FROM provider_daily WHERE day < ? LIMIT ?)', beforeDay, limit)]],
    ['provider_scores', [(limit) => db.run('DELETE FROM provider_scores WHERE (day, category, source_id) IN (SELECT day, category, source_id FROM provider_scores WHERE day < ? LIMIT ?)', beforeDay, limit)]],
    ['sync_runs', [(limit) => db.run('DELETE FROM sync_runs WHERE id IN (SELECT id FROM sync_runs WHERE started < ? LIMIT ?)', before, limit)]],
    // The same payload sent twice is stored once, under its first arrival. One that a
    // delivery in the log still points to is kept, so that delivery can still be replayed.
    ['raw', [(limit) => db.run('DELETE FROM raw WHERE id IN (SELECT id FROM raw WHERE received < ? AND id NOT IN (SELECT raw_id FROM sync_runs WHERE raw_id IS NOT NULL) LIMIT ?)', before, limit)]],
  ];
}

// Removes what is older than retention_days, a slice at a time. A generator: it yields the
// number of rows removed after every slice, so it can run as a job between requests. When it
// is done it records when it ran and what it removed (retentionStatus).
export function* retentionSteps(db, { now = Date.now() / 1000, slice = 5000 } = {}) {
  const days = retentionDays(db);
  if (days == null) return;
  const before = Math.floor(now - days * 86400);
  const beforeDay = localDay(before, db.getSetting('last_tz', 0));
  // Frozen before the first slice, not after the last: between slices a day can already have
  // lost its readings, and nothing may then work its day values out again.
  db.run('INSERT OR IGNORE INTO frozen_daily (day, metric) SELECT day, metric FROM daily WHERE day < ?', beforeDay);
  db.run("INSERT OR IGNORE INTO frozen_daily (day, metric) SELECT day, 'heart_minutes' FROM heart_minutes WHERE day < ?", beforeDay);
  const removed = {};
  for (const [table, steps] of slices(db, beforeDay, before)) {
    removed[table] = 0;
    for (const step of steps) {
      for (;;) {
        const n = Number(step(slice).changes);
        removed[table] += n;
        if (n > 0) yield n;
        if (n < slice) break;
      }
    }
  }
  db.setSetting(LAST_RUN, { at: Math.round(now), days, before_day: beforeDay, removed });
  // What was removed must not stay behind in the write-ahead log.
  db.foldLog();
}

// The same, in one go. Returns what was recorded, or null when nothing is to be removed.
export function applyRetention(db, opts = {}) {
  if (retentionDays(db) == null) return null;
  for (const _ of retentionSteps(db, opts)) void _;
  return db.getSetting(LAST_RUN, null);
}

// The setting and the last time it was acted on, for the health report and the CLI.
export function retentionStatus(db) {
  const last = db.getSetting(LAST_RUN, null);
  return {
    days: db.getSetting('retention_days', null),
    last_run: last?.at ?? null,
    removed_before: last?.before_day ?? null,
    removed: last?.removed ?? null,
    removed_total: last ? Object.values(last.removed).reduce((a, b) => a + b, 0) : null,
  };
}

// How many day values are frozen, and how many readings the last week of deliveries left out
// because they were for one. For the health report: counts, not a problem.
export function frozenStatus(db, now = Date.now() / 1000) {
  return {
    frozen_values: db.get('SELECT COUNT(*) AS n FROM frozen_daily').n,
    skipped_records: db.get('SELECT COALESCE(SUM(skipped), 0) AS n FROM sync_runs WHERE started >= ?', Math.floor(now - SKIPPED_OVER)).n,
    skipped_over_days: SKIPPED_OVER / 86400,
  };
}

// Removes everything one provider delivered, or one device of it (source_id): readings,
// workouts, events, what the provider computed itself, and its row in "sources". For a whole
// provider the payloads it sent and its delivery log go too; those are kept per provider, so
// they stay when only one device is forgotten. The day values the readings fed are worked out
// again from what the other sources measured.
//
// Frozen day values are the exception: their readings are gone, so nobody can tell what this
// source added to them. They stay, and the result says how many days that is at most.
//
// A workout is stored once, under the provider that sent it first. Forgetting that provider
// removes it, also when another provider sent the same session. The result says how many
// workouts went, so that is not silent.
//
// The connection and the send link are left alone: forgetting what a source sent is not the
// same as disconnecting it. A source that keeps sending fills the archive again.
export function forgetSource(db, { provider, source_id: sourceId = null } = {}) {
  if (typeof provider !== 'string' || provider.trim() === '') throw new RangeError('provider must be the name of a provider');
  if (sourceId != null && !Number.isInteger(sourceId)) throw new RangeError('source_id must be the id of a source');
  const name = provider.trim();
  const ids = db.all(`SELECT id FROM sources WHERE provider = ?${sourceId != null ? ' AND id = ?' : ''}`, ...(sourceId != null ? [name, sourceId] : [name])).map((r) => r.id);
  const whole = sourceId == null;
  if (!whole && ids.length === 0) throw new RangeError(`${name} has no source with id ${sourceId}.`);
  const known = ids.length > 0 || db.get('SELECT 1 AS yes FROM samples WHERE provider = ? LIMIT 1', name) || db.get('SELECT 1 AS yes FROM sync_runs WHERE provider = ? LIMIT 1', name) || db.get('SELECT 1 AS yes FROM raw WHERE provider = ? LIMIT 1', name);
  if (!known) {
    const others = db.all('SELECT DISTINCT provider FROM sources ORDER BY provider').map((r) => r.provider);
    throw new RangeError(`Nothing is stored from "${name}". Providers here: ${others.join(', ') || 'none yet'}`);
  }

  const list = ids.length ? ids.join(',') : 'NULL';
  // A reading names its provider itself; for a whole provider that also covers readings whose
  // source row is gone.
  const theirs = whole ? `(provider = ? OR source_id IN (${list}))` : `source_id IN (${list})`;
  const arg = whole ? [name] : [];
  const removed = {};
  let days = 0;
  db.tx(() => {
    const touched = new Map();
    const heartRateDays = new Set();
    const tally = createTally(db);
    for (const r of db.all(`SELECT metric, day, source_id, COUNT(*) AS n FROM samples WHERE ${theirs} GROUP BY metric, day, source_id`, ...arg)) {
      tally.add(r.metric, r.source_id, -r.n);
      if (r.metric === 'heart_rate') heartRateDays.add(r.day);
      if (!METRICS[r.metric] && !Object.values(NIGHT_VALUES).includes(r.metric)) continue;
      if (!touched.has(r.metric)) touched.set(r.metric, new Set());
      touched.get(r.metric).add(r.day);
    }
    const drop = (table, where, ...params) => (removed[table] = Number(db.run(`DELETE FROM ${table} WHERE ${where}`, ...params).changes));
    drop('samples', theirs, ...arg);
    tally.write();
    for (const table of ['workouts', 'events', 'provider_daily', 'provider_scores']) drop(table, `source_id IN (${list})`);
    if (whole) {
      drop('sync_runs', 'provider = ?', name);
      drop('raw', 'provider = ?', name);
    }
    drop('sources', `id IN (${list})`);
    recompute(db, touched);
    if (heartRateDays.size) recomputeIntensity(db, heartRateDays);
    // These days still had readings, so their day values were not frozen.
    days = new Set([...heartRateDays, ...[...touched.values()].flatMap((set) => [...set])]).size;
  });
  // What was removed must not stay behind in the write-ahead log.
  db.foldLog();
  const frozenDays = db.get('SELECT COUNT(DISTINCT day) AS n FROM frozen_daily').n;
  const workouts = removed.workouts;
  return {
    ok: true,
    provider: name,
    source_id: sourceId,
    removed,
    recomputed_days: days,
    // Every frozen day with a day value could hold something of this source: an upper limit.
    frozen_days: frozenDays,
    ...(frozenDays
      ? { frozen: `The day values of at most ${frozenDays} ${frozenDays === 1 ? 'day' : 'days'} may still include what this source measured. They stay as they are: retention removed the readings of those days, so they cannot be worked out again.` }
      : {}),
    ...(workouts
      ? { workouts: `${workouts} ${workouts === 1 ? 'workout was' : 'workouts were'} removed. A workout is stored once, under the provider that sent it first, so one that another provider also sent is gone too. It comes back when that provider sends it again.` }
      : {}),
    kept: whole
      ? 'The connection and the send link of this provider are left alone: it can still deliver, and what it sends from now on is stored again.'
      : 'The stored payloads and the delivery log are kept per provider, so they stay; so do the connection and the send link.',
  };
}
