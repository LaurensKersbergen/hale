import { METRICS, NIGHT_VALUES, HK_TO_METRIC, sleepStage, isStrength, normalizeWorkoutType, toCanonical } from './metrics.js';
import { parseDate, localDay } from './time.js';
import { dayValuesOf, frozenValues, recompute } from './aggregate.js';
import { createTally } from './counts.js';
import { recordRun, sourceResolver, storeRaw } from './archive.js';
import { recomputeIntensity } from './intensity.js';
import { registerType, resolveType } from './registry.js';

export class IngestError extends Error {}

const MAX_ITEMS = 200_000;
const MIN_EPOCH = Date.UTC(2000, 0, 1) / 1000;
const SLEEP_DAY_SHIFT = 6 * 3600;

const lines = (v) =>
  (Array.isArray(v) ? v.map(String) : String(v ?? '').split(/\r?\n/)).map((s) => s.trim()).filter((s) => s !== '');

// Shortcuts renders numbers in the phone's locale ("1.234", "72,5", "72 bpm").
export function parseNumber(raw, integer = false) {
  if (typeof raw === 'number') return raw;
  const m = /-?[\d.,]+/.exec(String(raw).replace(/[\s\u00a0\u202f']/g, ''));
  if (!m) return NaN;
  let s = m[0].replace(/[.,]+$/, '');
  const dots = (s.match(/\./g) || []).length;
  const commas = (s.match(/,/g) || []).length;
  if (dots && commas) {
    const decimal = s.lastIndexOf('.') > s.lastIndexOf(',') ? '.' : ',';
    s = s.split(decimal === '.' ? ',' : '.').join('').replace(',', '.');
  } else if (dots + commas > 1 || (integer && /^-?\d{1,3}[.,]\d{3}$/.test(s))) {
    s = s.replace(/[.,]/g, '');
  } else {
    s = s.replace(',', '.');
  }
  return Number(s);
}

function resolveMetric(name) {
  if (METRICS[name]) return name;
  return HK_TO_METRIC[name] || null;
}

// Turns any accepted payload into validated rows. Three shapes are accepted:
//  1. Shortcut:  { "steps": "12\n40", "steps_start": "<iso>\n<iso>", "steps_end": "..." }
//  2. Canonical: { "samples": [{metric,start,end,value,unit,source}], "workouts": [{type,start,end}] }
//  3. Quick log: { "workout": "strength" }   (from an "Apple Watch workout ends" automation)
// Which reading counts when two sources cover the same moment. Totals that Apple Health already
// merged across devices (sent by the iPhone app) win over raw samples; a Watch wins over a phone.
const sourcePriority = (source) => (source === 'Apple Health' ? 2 : /watch/i.test(source) ? 1 : 0);

export function normalize(body, { now = Date.now() / 1000, defaultTz = 0 } = {}) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new IngestError('Body must be a JSON object.');
  const samples = [];
  const workouts = [];
  const events = [];
  const daily = [];
  const scores = [];
  const warnings = [];
  const skipped = {};
  const looseDates = new Set();
  const skip = (metric) => (skipped[metric] = (skipped[metric] || 0) + 1);
  const maxEpoch = now + 2 * 86400;

  const extId = (id) => (id == null || id === '' ? null : String(id).slice(0, 100));
  const sourceName = (source) => String(source || '').slice(0, 80);

  const addSample = (metric, rawStart, rawEnd, rawValue, unit, source, extra = {}) => {
    const def = METRICS[metric];
    const start = parseDate(rawStart, defaultTz);
    if (!start) throw new IngestError(`${metric}: cannot read date "${String(rawStart).slice(0, 40)}". Use ISO 8601, e.g. 2026-11-27T07:12:33+01:00.`);
    if (start.loose) looseDates.add(metric);
    const end = rawEnd == null || rawEnd === '' ? start : parseDate(rawEnd, defaultTz);
    if (!end) throw new IngestError(`${metric}: cannot read end date "${String(rawEnd).slice(0, 40)}". Use ISO 8601.`);
    const value = def.kind === 'sleep' ? sleepStage(rawValue) : toCanonical(metric, parseNumber(rawValue, def.integer), unit);
    const ok =
      value != null && Number.isFinite(value) && value >= 0 &&
      start.t >= MIN_EPOCH && start.t <= maxEpoch && end.t >= start.t && end.t - start.t <= 2 * 86400 &&
      (def.kind !== 'sleep' || end.t > start.t);
    if (!ok) return skip(metric);
    const src = String(source || '').slice(0, 80);
    samples.push({
      metric,
      start: start.t,
      end: end.t,
      tz: start.tz,
      day: localDay(start.t, start.tz, def.kind === 'sleep' ? SLEEP_DAY_SHIFT : 0),
      value,
      source: src,
      prio: sourcePriority(src),
      unit: null,
      external_id: extId(extra.id),
      device: extra.device || null,
      app: extra.app || '',
    });
  };

  // A reading of any other kind. It is kept as it was measured: nothing is derived from it.
  const addReading = (type, s) => {
    const start = parseDate(s.start, defaultTz);
    if (!start) throw new IngestError(`${type.code}: cannot read date "${String(s.start).slice(0, 40)}". Use ISO 8601, e.g. 2026-11-27T07:12:33+01:00.`);
    const end = s.end == null || s.end === '' ? start : parseDate(s.end, defaultTz);
    if (!end) throw new IngestError(`${type.code}: cannot read end date "${String(s.end).slice(0, 40)}". Use ISO 8601.`);
    const value = parseNumber(s.value);
    const ok = Number.isFinite(value) && start.t >= MIN_EPOCH && start.t <= maxEpoch && end.t >= start.t && end.t - start.t <= 2 * 86400;
    if (!ok) return skip(type.code);
    const unit = String(s.unit || '').trim().slice(0, 16);
    const src = sourceName(s.source);
    samples.push({
      metric: type.code,
      start: start.t,
      end: end.t,
      tz: start.tz,
      day: localDay(start.t, start.tz),
      value,
      source: src,
      prio: sourcePriority(src),
      unit: unit && unit !== type.unit ? unit : null,
      external_id: extId(s.id),
      device: s.device || null,
      app: s.app || '',
      type,
    });
  };

  const addWorkout = (w) => {
    const type = normalizeWorkoutType(w.type || w.workoutActivityType || 'Workout');
    let end = w.end != null ? parseDate(w.end, defaultTz) : null;
    let start = w.start != null ? parseDate(w.start, defaultTz) : null;
    const minutes = Number(w.minutes ?? w.duration_min ?? NaN);
    if (!start && !end) end = { t: Math.round(now), tz: defaultTz };
    if (!start) start = { t: end.t - (Number.isFinite(minutes) ? Math.round(minutes * 60) : 0), tz: end.tz };
    if (!end) end = { t: start.t + (Number.isFinite(minutes) ? Math.round(minutes * 60) : 0), tz: start.tz };
    if (start.t < MIN_EPOCH || start.t > maxEpoch || end.t < start.t) return skip('workouts');
    workouts.push({
      start: start.t,
      end: end.t,
      tz: start.tz,
      day: localDay(start.t, start.tz),
      type,
      strength: isStrength(type) ? 1 : 0,
      minutes: Number.isFinite(minutes) && minutes > 0 ? minutes : (end.t - start.t) / 60,
      source: String(w.source || '').slice(0, 80),
      external_id: extId(w.id),
      device: w.device || null,
      app: w.app || '',
      details: workoutDetails(w),
    });
  };

  const addEvent = (e) => {
    const category = String(e.category || '').toLowerCase();
    if (!/^[a-z][a-z_]{1,31}$/.test(category)) return skip('events');
    const start = parseDate(e.start, defaultTz);
    const end = e.end == null || e.end === '' ? start : parseDate(e.end, defaultTz);
    const details = JSON.stringify(e.details && typeof e.details === 'object' ? e.details : {});
    if (!start || !end || start.t < MIN_EPOCH || start.t > maxEpoch || end.t < start.t || details.length > 262144) return skip('events');
    events.push({
      category,
      type: String(e.type || '').slice(0, 60),
      start: start.t,
      end: end.t,
      tz: start.tz,
      // A night belongs to the day it ends on, like the sleep samples.
      day: localDay(category === 'sleep' ? end.t : start.t, start.tz),
      source: sourceName(e.source),
      external_id: extId(e.id) || '',
      final: e.final === false || e.final === 0 ? 0 : 1,
      details,
      device: e.device || null,
      app: e.app || '',
    });
  };

  const dayOf = (v) => (typeof v === 'string' && /^\d{4}-\d\d-\d\d$/.test(v) && !Number.isNaN(Date.parse(v + 'T00:00:00Z')) ? v : null);

  const addDaily = (d) => {
    const type = resolveType(d.metric, { unit: d.unit, agg: d.agg });
    const value = parseNumber(d.value);
    if (!type || !dayOf(d.day) || !Number.isFinite(value)) return skip('daily');
    daily.push({ day: d.day, metric: type.code, value, unit: String(d.unit || type.unit || '').slice(0, 16), source: sourceName(d.source), device: d.device || null, app: d.app || '', type });
  };

  const addScore = (c) => {
    const category = String(c.category || '').toLowerCase();
    const value = c.value == null ? null : parseNumber(c.value);
    const components = JSON.stringify(c.components && typeof c.components === 'object' ? c.components : {});
    if (!/^[a-z][a-z_]{1,31}$/.test(category) || !dayOf(c.day) || (value != null && !Number.isFinite(value)) || components.length > 65536) return skip('scores');
    scores.push({ day: c.day, category, value, qualifier: String(c.qualifier || '').slice(0, 32), components, source: sourceName(c.source), device: c.device || null, app: c.app || '' });
  };

  if (body.samples != null) {
    if (!Array.isArray(body.samples)) throw new IngestError('"samples" must be an array.');
    if (body.samples.length > MAX_ITEMS) throw new IngestError(`Too many samples in one request (max ${MAX_ITEMS}).`);
    for (const s of body.samples) {
      const name = s?.metric ?? s?.type;
      const metric = resolveMetric(name);
      if (metric) {
        addSample(metric, s.start, s.end, s.value, s.unit, s.source, s);
        continue;
      }
      const type = resolveType(name, { unit: s?.unit, agg: s?.agg });
      if (!type) {
        skip('unknown');
        continue;
      }
      addReading(type, s);
    }
  }

  for (const metric of Object.keys(METRICS)) {
    if (body[metric] == null || body[metric] === '') continue;
    const values = lines(body[metric]);
    if (values.length === 0) continue;
    const starts = lines(body[`${metric}_start`]);
    const ends = lines(body[`${metric}_end`]);
    const sources = lines(body[`${metric}_source`]);
    const kind = METRICS[metric].kind;
    if (starts.length !== values.length) {
      throw new IngestError(`${metric}: ${values.length} values but ${starts.length} start dates in "${metric}_start". Both must list the same samples, one per line.`);
    }
    if (ends.length && ends.length !== values.length) {
      throw new IngestError(`${metric}: ${values.length} values but ${ends.length} end dates in "${metric}_end".`);
    }
    if (kind === 'sleep' && !ends.length) throw new IngestError('sleep: "sleep_end" is required.');
    if (kind === 'sum' && !ends.length) warnings.push(`${metric}: no "${metric}_end" sent, so overlapping iPhone/Watch samples cannot be de-duplicated.`);
    if (values.length > MAX_ITEMS) throw new IngestError(`${metric}: too many samples in one request.`);
    const useSources = sources.length === values.length;
    for (let i = 0; i < values.length; i++) {
      addSample(metric, starts[i], ends[i], values[i], body[`${metric}_unit`], useSources ? sources[i] : '');
    }
  }

  if (body.workouts != null) {
    if (!Array.isArray(body.workouts)) throw new IngestError('"workouts" must be an array.');
    if (body.workouts.length > MAX_ITEMS) throw new IngestError('Too many workouts in one request.');
    for (const w of body.workouts) if (w && typeof w === 'object') addWorkout(w);
  }
  if (body.workout != null) {
    const w = typeof body.workout === 'string' ? { type: body.workout } : body.workout;
    if (!w || typeof w !== 'object') throw new IngestError('"workout" must be a type name or an object.');
    addWorkout({ ...w, end: w.end ?? w.at });
  }

  for (const [key, add] of [['events', addEvent], ['daily', addDaily], ['scores', addScore]]) {
    if (body[key] == null) continue;
    if (!Array.isArray(body[key])) throw new IngestError(`"${key}" must be an array.`);
    if (body[key].length > MAX_ITEMS) throw new IngestError(`Too many ${key} in one request.`);
    for (const item of body[key]) if (item && typeof item === 'object') add(item);
  }

  // Ids of records the source has removed since it sent them.
  let deleted = [];
  if (body.deleted != null) {
    if (!Array.isArray(body.deleted)) throw new IngestError('"deleted" must be an array of ids.');
    if (body.deleted.length > MAX_ITEMS) throw new IngestError('Too many deleted ids in one request.');
    deleted = [...new Set(body.deleted.map(extId).filter(Boolean))];
  }

  if (looseDates.size) {
    warnings.push(`${[...looseDates].join(', ')}: dates are not ISO 8601. They were read as local time, which loses seconds and the time zone. Set the date format to ISO 8601 for exact results.`);
  }
  if (skipped.sleep) warnings.push(`sleep: ${skipped.sleep} samples had an unrecognised stage or duration and were skipped.`);
  for (const [metric, n] of Object.entries(skipped)) {
    if (metric !== 'sleep') warnings.push(`${metric}: ${n} items skipped (invalid value or date range).`);
  }
  return { samples, workouts, events, daily, scores, deleted, warnings };
}

const WORKOUT_NUMBERS = ['energy_kcal', 'distance_m', 'avg_hr', 'max_hr', 'elevation_m'];

function workoutDetails(w) {
  const out = w.details && typeof w.details === 'object' && !Array.isArray(w.details) ? { ...w.details } : {};
  for (const key of WORKOUT_NUMBERS) {
    const n = Number(w[key]);
    if (w[key] != null && w[key] !== '' && Number.isFinite(n)) out[key] = n;
  }
  const json = JSON.stringify(out);
  return json.length > 262144 ? '{}' : json;
}

export function ingest(db, body, opts = {}) {
  const now = opts.now ?? Date.now() / 1000;
  const provider = String(opts.provider || 'direct').trim().slice(0, 40) || 'direct';
  const run = { provider, kind: opts.kind, cause: opts.cause, session: opts.session, started: now };
  const defaultTz = db.getSetting('last_tz', 0);

  let parsed;
  try {
    parsed = normalize(body, { now, defaultTz });
  } catch (err) {
    if (err instanceof IngestError) recordRun(db, { ...run, status: 'error', error: err.message });
    throw err;
  }
  const { deleted, warnings } = parsed;
  // A reading for a frozen day value is not stored: retention removed the other readings of
  // that day and metric, and a lone late one must not sit next to the kept day value. Only
  // such readings are left out. Everything else for an old day is stored like any other.
  const frozen = frozenValues(db);
  const left = [];
  const samples = parsed.samples.filter((s) => {
    if (!dayValuesOf(s.metric).some((metric) => frozen(s.day, metric))) return true;
    left.push(s.day);
    return false;
  });
  const skipped = left.length;
  const { workouts, events, daily, scores } = parsed;

  const touched = new Map();
  const received = {};
  let removed = 0;
  db.tx(() => {
    const count = (key, n = 1) => (received[key] = (received[key] || 0) + n);
    const heartRateDays = new Set();
    const touch = (metric, day) => {
      // Active minutes are counted from heart rate, so a day whose heart rate changed is counted again.
      if (metric === 'heart_rate') heartRateDays.add(day);
      // Only the pillar metrics, and what is measured during sleep, have day values that Hale computes itself.
      if (!METRICS[metric] && !Object.values(NIGHT_VALUES).includes(metric)) return;
      if (!touched.has(metric)) touched.set(metric, new Set());
      touched.get(metric).add(day);
    };
    // A payload that only removes records is kept too: replaying the others without it would bring them back.
    const anything = samples.length + workouts.length + events.length + daily.length + scores.length + deleted.length + skipped > 0;
    const rawId = anything && opts.raw !== false && db.getSetting('raw_storage', 'on') !== 'off' ? storeRaw(db, provider, body, now, opts.kind === 'import' ? 'import' : 'ingest') : null;
    const sourceOf = sourceResolver(db, provider, now);
    const registered = new Set();
    const register = (type) => {
      if (!type || type.known || registered.has(type.code)) return;
      registerType(db, type, now);
      registered.add(type.code);
    };

    const tally = createTally(db);
    // Removals first: a record that was deleted and sent again in one request stays.
    const mine = '(SELECT id FROM sources WHERE provider = ?)';
    // Readings go all at once: while history comes in there is no index on their ids (db.js),
    // and one pass over the table then finds all of them.
    if (deleted.length) {
      const theirs = 'provider = ? AND external_id IN (SELECT value FROM json_each(?))';
      const ids = JSON.stringify(deleted);
      const gone = db.all(`SELECT metric, day, source_id, COUNT(*) AS n FROM samples WHERE ${theirs} GROUP BY metric, day, source_id`, provider, ids);
      for (const row of gone) {
        touch(row.metric, row.day);
        tally.add(row.metric, row.source_id, -row.n);
      }
      if (gone.length) removed += Number(db.run(`DELETE FROM samples WHERE ${theirs}`, provider, ids).changes);
    }
    for (const id of deleted) {
      removed += Number(db.run(`DELETE FROM workouts WHERE external_id = ? AND source_id IN ${mine}`, id, provider).changes);
      removed += Number(db.run(`DELETE FROM events WHERE external_id = ? AND source_id IN ${mine}`, id, provider).changes);
    }

    for (const s of samples) {
      register(s.type);
      // A sample that is sent again from another time zone can move to a different local day;
      // the day it leaves has to be recalculated as well.
      const before = db.get("SELECT day, provider, source_id FROM samples WHERE metric = ? AND start = ? AND end = ? AND source = ? AND provider IN (?, '') ORDER BY provider DESC", s.metric, s.start, s.end, s.source, provider);
      if (before && before.day !== s.day) touch(s.metric, before.day);
      // A reading from before providers were recorded belongs to whoever sends it again.
      if (before && before.provider === '' && provider !== '') {
        db.run("UPDATE samples SET provider = ? WHERE metric = ? AND start = ? AND end = ? AND source = ? AND provider = ''", provider, s.metric, s.start, s.end, s.source);
      }
      const sourceId = sourceOf(s.source, s.device, s.app);
      db.run(
        `INSERT INTO samples (metric, start, end, tz, day, value, source, prio, unit, source_id, external_id, provider) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(metric, start, end, source, provider) DO UPDATE SET value = excluded.value, tz = excluded.tz, day = excluded.day, prio = excluded.prio,
           unit = excluded.unit, source_id = excluded.source_id, external_id = COALESCE(excluded.external_id, external_id)`,
        s.metric, s.start, s.end, s.tz, s.day, s.value, s.source, s.prio, s.unit, sourceId, s.external_id, provider,
      );
      // The same reading sent again is no new one, but it can come from another source now.
      if (before) tally.add(s.metric, before.source_id, -1);
      tally.add(s.metric, sourceId, 1);
      touch(s.metric, s.day);
      count(s.metric);
    }
    // Two providers can send the same session (same start and type). The one that delivered
    // it first stays its owner: only that provider updates it, and forgetting another provider
    // leaves it alone. Another provider may fill in details when the owner sent none. A
    // session from before sources were recorded (source_id 0) goes to whoever sends it again.
    const owned = `(workouts.source_id = 0 OR workouts.source_id IN ${mine})`;
    for (const w of workouts) {
      db.run(
        `INSERT INTO workouts (start, end, tz, day, type, strength, minutes, source, source_id, external_id, details) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(start, type) DO UPDATE SET
           end = CASE WHEN ${owned} THEN excluded.end ELSE end END,
           minutes = CASE WHEN ${owned} THEN excluded.minutes ELSE minutes END,
           source = CASE WHEN ${owned} THEN excluded.source ELSE source END,
           external_id = CASE WHEN ${owned} THEN COALESCE(excluded.external_id, external_id) ELSE external_id END,
           details = CASE WHEN excluded.details = '{}' OR (details != '{}' AND NOT ${owned}) THEN details ELSE excluded.details END,
           source_id = CASE WHEN ${owned} THEN excluded.source_id ELSE source_id END`,
        w.start, w.end, w.tz, w.day, w.type, w.strength, w.minutes, w.source, sourceOf(w.source, w.device, w.app), w.external_id, w.details,
        ...Array(6).fill(provider),
      );
      count('workouts');
    }
    for (const e of events) {
      db.run(
        `INSERT INTO events (category, type, start, end, tz, day, source_id, external_id, final, details, updated) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(category, source_id, external_id, type, start) DO UPDATE SET end = excluded.end, tz = excluded.tz, day = excluded.day,
           final = excluded.final, details = excluded.details, updated = excluded.updated`,
        e.category, e.type, e.start, e.end, e.tz, e.day, sourceOf(e.source, e.device, e.app), e.external_id, e.final, e.details, Math.round(now),
      );
      count('events');
    }
    for (const d of daily) {
      register(d.type);
      db.run(
        `INSERT INTO provider_daily (day, metric, source_id, value, unit, updated) VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(day, metric, source_id) DO UPDATE SET value = excluded.value, unit = excluded.unit, updated = excluded.updated`,
        d.day, d.metric, sourceOf(d.source, d.device, d.app), d.value, d.unit, Math.round(now),
      );
      count('daily');
    }
    for (const c of scores) {
      db.run(
        `INSERT INTO provider_scores (day, category, source_id, value, qualifier, components, updated) VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(day, category, source_id) DO UPDATE SET value = excluded.value, qualifier = excluded.qualifier, components = excluded.components, updated = excluded.updated`,
        c.day, c.category, sourceOf(c.source, c.device, c.app), c.value, c.qualifier, c.components, Math.round(now),
      );
      count('scores');
    }
    tally.write();
    recompute(db, touched);
    if (heartRateDays.size) recomputeIntensity(db, heartRateDays);

    // last_sync is when something last arrived; data_until is how far the data reaches. They
    // differ when an older export is imported, and the briefing must not read the days after
    // the export as days on which nothing happened.
    const newest = [...samples, ...workouts].reduce((a, s) => (!a || s.end > a.end ? s : a), null);
    if (newest) {
      const until = Math.min(newest.end, Math.round(now));
      if (until >= db.getSetting('data_until', 0)) {
        db.setSetting('data_until', until);
        db.setSetting('last_tz', newest.tz);
      }
      db.setSetting('last_sync', Math.round(now));
    }

    const spans = [...samples, ...workouts, ...events];
    // One pass, not Math.min(...spans): a send of 200k items is more arguments than a call takes.
    let lo = Infinity;
    let hi = -Infinity;
    for (const s of spans) {
      if (s.start < lo) lo = s.start;
      if (s.end > hi) hi = s.end;
    }
    recordRun(db, {
      ...run,
      ended: opts.now == null ? Date.now() / 1000 : now,
      status: 'ok',
      received,
      deleted: removed,
      window_start: spans.length ? lo : null,
      window_end: spans.length ? hi : null,
      raw_id: rawId,
      skipped,
    });
  });

  // Records the source deleted must not stay behind in the write-ahead log.
  if (removed) db.foldLog();

  const parts = Object.entries(received).map(([k, n]) => `${n} ${k}`);
  left.sort();
  const span = left[0] === left.at(-1) ? `on ${left[0]}` : `from ${left[0]} to ${left.at(-1)}`;
  const reason = skipped ? `${skipped} ${skipped === 1 ? 'record is' : 'records are'} for day values ${span} whose detail retention has removed. Not stored: those day values stay as they are.` : '';

  return {
    ok: true,
    received,
    ...(removed ? { deleted: removed } : {}),
    ...(skipped ? { skipped: { count: skipped, from: left[0], to: left.at(-1), reason } } : {}),
    warnings,
    message: parts.length
      ? `Synced ${parts.join(', ')}${removed ? `; removed ${removed}` : ''}.${reason ? ` ${reason}` : ''}`
      : removed
        ? `Removed ${removed} ${removed === 1 ? 'record' : 'records'}.${reason ? ` ${reason}` : ''}`
        : reason || 'Nothing to sync: the request contained no health samples.',
  };
}
