import { METRICS, HK_TO_METRIC, sleepStage, isStrength, normalizeWorkoutType, toCanonical } from './metrics.js';
import { parseDate, localDay } from './time.js';
import { recompute } from './aggregate.js';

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
  const warnings = [];
  const skipped = {};
  const looseDates = new Set();
  const skip = (metric) => (skipped[metric] = (skipped[metric] || 0) + 1);
  const maxEpoch = now + 2 * 86400;

  const addSample = (metric, rawStart, rawEnd, rawValue, unit, source) => {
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
    });
  };

  if (body.samples != null) {
    if (!Array.isArray(body.samples)) throw new IngestError('"samples" must be an array.');
    if (body.samples.length > MAX_ITEMS) throw new IngestError(`Too many samples in one request (max ${MAX_ITEMS}).`);
    for (const s of body.samples) {
      const metric = resolveMetric(s?.metric ?? s?.type);
      if (!metric) {
        skip('unknown');
        continue;
      }
      addSample(metric, s.start, s.end, s.value, s.unit, s.source);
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

  if (looseDates.size) {
    warnings.push(`${[...looseDates].join(', ')}: dates are not ISO 8601. They were read as local time, which loses seconds and the time zone. Set the date format to ISO 8601 for exact results.`);
  }
  if (skipped.sleep) warnings.push(`sleep: ${skipped.sleep} samples had an unrecognised stage or duration and were skipped.`);
  for (const [metric, n] of Object.entries(skipped)) {
    if (metric !== 'sleep') warnings.push(`${metric}: ${n} items skipped (invalid value or date range).`);
  }
  return { samples, workouts, warnings };
}

export function ingest(db, body, opts = {}) {
  const now = opts.now ?? Date.now() / 1000;
  const defaultTz = db.getSetting('last_tz', 0);
  const { samples, workouts, warnings } = normalize(body, { now, defaultTz });

  const touched = new Map();
  const received = {};
  db.tx(() => {
    const touch = (metric, day) => {
      if (!touched.has(metric)) touched.set(metric, new Set());
      touched.get(metric).add(day);
    };
    for (const s of samples) {
      // A sample that is sent again from another time zone can move to a different local day;
      // the day it leaves has to be recalculated as well.
      const before = db.get('SELECT day FROM samples WHERE metric = ? AND start = ? AND end = ? AND source = ?', s.metric, s.start, s.end, s.source);
      if (before && before.day !== s.day) touch(s.metric, before.day);
      db.run(
        `INSERT INTO samples (metric, start, end, tz, day, value, source, prio) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(metric, start, end, source) DO UPDATE SET value = excluded.value, tz = excluded.tz, day = excluded.day, prio = excluded.prio`,
        s.metric, s.start, s.end, s.tz, s.day, s.value, s.source, s.prio,
      );
      touch(s.metric, s.day);
      received[s.metric] = (received[s.metric] || 0) + 1;
    }
    for (const w of workouts) {
      db.run(
        `INSERT INTO workouts (start, end, tz, day, type, strength, minutes, source) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(start, type) DO UPDATE SET end = excluded.end, minutes = excluded.minutes, source = excluded.source`,
        w.start, w.end, w.tz, w.day, w.type, w.strength, w.minutes, w.source,
      );
      received.workouts = (received.workouts || 0) + 1;
    }
    recompute(db, touched);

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
  });

  const parts = Object.entries(received).map(([k, n]) => `${n} ${k}`);
  return {
    ok: true,
    received,
    warnings,
    message: parts.length ? `Synced ${parts.join(', ')}.` : 'Nothing to sync: the request contained no health samples.',
  };
}
