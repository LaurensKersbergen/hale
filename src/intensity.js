// Active minutes worked out from heart rate, so the cardio pillar does not depend on how one
// brand defines an "exercise minute". Every wearable reports heart rate the same way; what
// each calls exercise, zone or intensity minutes it does not.
//
// A minute counts when its average heart rate reaches the moderate zone:
//   moderate  64% of maximum heart rate or more
//   vigorous  77% of maximum heart rate or more
// These are the intensity ranges of the American College of Sports Medicine (Guidelines for
// Exercise Testing and Prescription). Maximum heart rate is the user's own number when they
// gave one, otherwise 208 - 0.7 x age (Tanaka et al., J Am Coll Cardiol, 2001).
//
// What this cannot see: a device that only samples every few minutes at rest reports few
// minutes of a brisk walk it did not record as a workout. Minutes from heart rate are
// therefore a floor, and usually lower than a brand's own count.
import { frozenValues, oneSourceOf, recompute } from './aggregate.js';
import { heartMinutes } from './load.js';
import { INTENSITY_DAILY } from './metrics.js';
import { listPriorities } from './priorities.js';

export const MODERATE = 0.64;
export const VIGOROUS = 0.77;

export const PROFILE_LIMITS = { birth_year: [1900, 2025], max_hr: [100, 230] };
const MINUTES_FROM = ['auto', 'heart_rate', 'device'];

// What Hale knows about the person, as far as a calculation needs it. All optional.
export function getProfile(db) {
  return { birth_year: null, max_hr: null, exercise_minutes_from: 'auto', ...db.getSetting('profile', {}) };
}

export function setProfile(db, input, { later = null } = {}) {
  const next = getProfile(db);
  for (const [key, [min, max]] of Object.entries(PROFILE_LIMITS)) {
    if (!(key in (input || {}))) continue;
    if (input[key] == null || input[key] === '') {
      next[key] = null;
      continue;
    }
    const n = Number(input[key]);
    if (!Number.isInteger(n) || n < min || n > max) throw new RangeError(`${key} must be a whole number between ${min} and ${max}`);
    next[key] = n;
  }
  if (input?.exercise_minutes_from != null) {
    if (!MINUTES_FROM.includes(input.exercise_minutes_from)) throw new RangeError(`exercise_minutes_from must be one of ${MINUTES_FROM.join(', ')}`);
    next.exercise_minutes_from = input.exercise_minutes_from;
  }
  const before = getProfile(db);
  db.setSetting('profile', next);
  // The zones moved, so every day with heart rate is counted again: at once, or by whoever
  // passed "later", in slices between requests.
  if (before.birth_year !== next.birth_year || before.max_hr !== next.max_hr) {
    if (later) later(intensitySteps(db));
    else recomputeIntensity(db);
  }
  return next;
}

// Maximum heart rate on a given day, or null when nothing is known to base it on.
export function maxHeartRate(profile, day) {
  if (profile.max_hr) return profile.max_hr;
  if (!profile.birth_year) return null;
  const age = Number(day.slice(0, 4)) - profile.birth_year;
  return age >= 5 && age <= 110 ? Math.round(208 - 0.7 * age) : null;
}

// Minutes in the moderate zone or above, and in the vigorous zone, from readings of one
// source: [{ start, value }]. A minute is judged by the average of its readings.
export function activeMinutes(readings, maxHr) {
  const minutes = new Map();
  for (const r of readings) {
    const m = Math.floor(r.start / 60);
    const cell = minutes.get(m);
    if (cell) (cell.sum += r.value), cell.n++;
    else minutes.set(m, { sum: r.value, n: 1 });
  }
  let active = 0;
  let vigorous = 0;
  for (const { sum, n } of minutes.values()) {
    const share = sum / n / maxHr;
    if (share >= MODERATE) active++;
    if (share >= VIGOROUS) vigorous++;
  }
  return { active, vigorous };
}

// The heart rate of a day or a session comes from one source: two devices averaged together
// would also smooth away the peaks.
export const oneSource = (rows, prefs) => oneSourceOf('heart_rate', rows, prefs);

// Works out the active minutes of the given days again (all days with heart rate when none
// are given) and stores them as day values. Without a maximum heart rate there is nothing to
// measure against, and the day values are removed. A generator: it yields the number of days
// done after every slice, so a long recount can share the server with requests.
//
// The minutes at each heart rate (load.js) are counted from the same readings. They need no
// maximum, so days that are given get them without a profile as well.
//
// Frozen day values (frozenValues) are left out of all of it: their heart rate is gone, so
// those active minutes keep the zones they were counted with, also when the profile is cleared.
export function* intensitySteps(db, days, slice = 40) {
  const profile = getProfile(db);
  const prefs = listPriorities(db);
  const list = days ? [...days] : db.all("SELECT DISTINCT day FROM samples INDEXED BY samples_day WHERE metric = 'heart_rate'").map((r) => r.day);
  const marks = INTENSITY_DAILY.map(() => '?').join(',');
  const remove = (day) => db.run(`DELETE FROM daily WHERE day = ? AND metric IN (${marks})`, day, ...INTENSITY_DAILY);
  const upsert = (day, metric, value) =>
    db.run('INSERT INTO daily (day, metric, value) VALUES (?, ?, ?) ON CONFLICT(day, metric) DO UPDATE SET value = excluded.value', day, metric, value);

  if (!profile.max_hr && !profile.birth_year) {
    if (!days) db.run(`DELETE FROM daily WHERE metric IN (${marks}) AND NOT EXISTS (SELECT 1 FROM frozen_daily f WHERE f.day = daily.day AND f.metric = daily.metric)`, ...INTENSITY_DAILY);
    if (!days) return;
  }
  const asStarted = JSON.stringify(profile);
  for (let i = 0; i < list.length; i += slice) {
    // The profile changed while this ran in slices: a newer count has taken over, and going
    // on would write day values for zones that no longer apply.
    if (i > 0 && JSON.stringify(getProfile(db)) !== asStarted) return;
    const part = list.slice(i, i + slice);
    // Asked again for every slice: retention may have run since the last one.
    const frozen = frozenValues(db);
    for (const day of part) {
      if (['heart_minutes', ...INTENSITY_DAILY].some((metric) => frozen(day, metric))) continue;
      const maxHr = maxHeartRate(profile, day);
      const rows = db.all(
        `SELECT s.start, s.value, s.source, so.provider, so.name, so.device_type, so.device_model
         FROM samples AS s INDEXED BY samples_day LEFT JOIN sources so ON so.id = s.source_id
         WHERE s.metric = 'heart_rate' AND s.day = ? AND s.unit IS NULL`,
        day,
      );
      const own = rows.length ? oneSource(rows, prefs) : [];
      if (own.length) db.run('INSERT INTO heart_minutes (day, minutes) VALUES (?, ?) ON CONFLICT(day) DO UPDATE SET minutes = excluded.minutes', day, JSON.stringify(heartMinutes(own)));
      else db.run('DELETE FROM heart_minutes WHERE day = ?', day);
      if (!own.length || !maxHr) {
        remove(day);
        continue;
      }
      const { active, vigorous } = activeMinutes(own, maxHr);
      upsert(day, 'intensity_min', active);
      upsert(day, 'intensity_vigorous_min', vigorous);
    }
    yield part.length;
  }
}

// The same, in one go.
export function recomputeIntensity(db, days) {
  let done = 0;
  for (const n of intensitySteps(db, days)) done += n;
  return done;
}

// Day values that exist since this version are worked out once for the readings that were
// already stored: RMSSD as a day value, and active minutes when a profile is set. Level 2 is the
// minutes at each heart rate, the newest days first: those are the ones people look at.
const DAYS_LEVEL = 2;
export function* backfillSteps(db, slice = 40) {
  const level = db.getSetting('derived_days', 0);
  if (level >= DAYS_LEVEL) return;
  if (level < 1) {
    const days = db.all("SELECT DISTINCT day FROM samples INDEXED BY samples_day WHERE metric = 'hrv_rmssd'").map((r) => r.day);
    for (let i = 0; i < days.length; i += slice) {
      recompute(db, new Map([['hrv_rmssd', new Set(days.slice(i, i + slice))]]));
      yield slice;
    }
  }
  yield* intensitySteps(db, db.all("SELECT DISTINCT day FROM samples INDEXED BY samples_day WHERE metric = 'heart_rate' ORDER BY day DESC").map((r) => r.day), slice);
  db.setSetting('derived_days', DAYS_LEVEL);
}

export function backfillDerived(db) {
  if (db.getSetting('derived_days', 0) >= DAYS_LEVEL) return false;
  for (const _ of backfillSteps(db)) void _;
  return true;
}
