// Turns Google Health data points into what ingest() accepts. No network and no database
// here: points in, payload out. The field names come from the table in google-health.js.

// A night Google never marks as processed counts as final this long after it ended, so it
// cannot stay half a night for ever (the same rule Open Wearables uses, sleep_finality.py).
const NIGHT_FINAL_AFTER = 24 * 3600;

export const emptyPayload = () => ({ samples: [], workouts: [], events: [], daily: [], scores: [] });

const pad = (n) => String(n).padStart(2, '0');
const epoch = (time) => {
  const ms = Date.parse(time);
  return Number.isNaN(ms) ? null : ms / 1000;
};
// Google writes an offset as a duration in seconds: "3600s".
const offsetMinutes = (duration) => Math.round((parseFloat(duration) || 0) / 60);

// Google gives an instant in UTC and the offset next to it. Hale wants them as one ISO time
// with the offset in it, because the offset decides which local day a reading counts towards.
export function isoAt(time, utcOffset) {
  const t = epoch(time);
  if (t == null) return null;
  const off = offsetMinutes(utcOffset);
  const abs = Math.abs(off);
  return `${new Date((t + off * 60) * 1000).toISOString().slice(0, 19)}${off < 0 ? '-' : '+'}${pad(Math.floor(abs / 60))}:${pad(abs % 60)}`;
}

const dateOf = (d) => (d && Number(d.year) ? `${d.year}-${pad(d.month || 1)}-${pad(d.day || 1)}` : null);

const number = (raw) => {
  const n = typeof raw === 'string' ? Number(raw) : raw;
  return typeof n === 'number' && Number.isFinite(n) ? n : null;
};

const FORM_FACTOR = { FITNESS_BAND: 'band', WATCH: 'watch', PHONE: 'phone', RING: 'ring', CHEST_STRAP: 'chest_strap', SCALE: 'scale' };
const PLATFORM_NAME = { FITBIT: 'Fitbit', HEALTH_CONNECT: 'Health Connect', HEALTH_KIT: 'Apple Health', FIT: 'Google Fit' };

// Who measured a point: the device's own name when Google gives one, else the platform.
export function sourceOf(point) {
  const ds = point.dataSource && typeof point.dataSource === 'object' ? point.dataSource : {};
  const d = ds.device && typeof ds.device === 'object' ? ds.device : {};
  const model = String(d.displayName || '');
  const manufacturer = String(d.manufacturer || '');
  const type = FORM_FACTOR[d.formFactor] || (d.formFactor && d.formFactor !== 'FORM_FACTOR_UNSPECIFIED' ? 'other' : 'unknown');
  const source = model || [manufacturer, type === 'unknown' ? '' : type].filter(Boolean).join(' ') || PLATFORM_NAME[ds.platform] || 'Google Health';
  return { source, device: { type, model, manufacturer } };
}

// The value of a point in the registry's unit, or null. Zero is dropped: Google sends 0 for
// what a device does not measure, and a zero adds nothing to a total.
function valueOf(dataType, inner) {
  const n = number(inner[dataType.field]);
  return n == null || n <= 0 ? null : n * (dataType.scale || 1);
}

function mapReading(dataType, point, inner, out) {
  const value = valueOf(dataType, inner);
  const interval = inner.interval || {};
  const at = inner.sampleTime || {};
  const start = dataType.shape === 'interval' ? isoAt(interval.startTime, interval.startUtcOffset) : isoAt(at.physicalTime, at.utcOffset);
  const end = dataType.shape === 'interval' ? isoAt(interval.endTime, interval.endUtcOffset ?? interval.startUtcOffset) : start;
  if (value == null || !start || !end) return null;
  out.samples.push({ metric: dataType.metric, start, end, value, id: point.name, ...sourceOf(point) });
  return epoch(dataType.shape === 'interval' ? interval.endTime : at.physicalTime);
}

function mapDaily(dataType, point, inner, out) {
  const value = valueOf(dataType, inner);
  const day = dateOf(inner.date);
  if (value == null || !day) return null;
  out.daily.push({ day, metric: dataType.metric, value, id: point.name, ...sourceOf(point) });
  return Date.parse(`${day}T00:00:00Z`) / 1000;
}

// Hale's names for Google's stages. "core" is what Hale calls light sleep. A classic night
// (older trackers) only knows asleep, restless and awake; restless is not sleep.
const STAGE = { DEEP: 'deep', REM: 'rem', LIGHT: 'core', AWAKE: 'awake', ASLEEP: 'asleep', RESTLESS: 'awake' };

const minutesByStage = (summary) =>
  Object.fromEntries((Array.isArray(summary.stagesSummary) ? summary.stagesSummary : []).filter((s) => s && STAGE[s.type] && number(s.minutes) != null).map((s) => [`${s.type.toLowerCase()}_min`, number(s.minutes)]));

// A night is one event. Its stages follow as sleep samples only when the night is final:
// Google first publishes a night it is still working on, and the briefing would judge the
// part that is there as if it were the whole night.
function mapSleep(point, sleep, out, now) {
  const interval = sleep.interval || {};
  const end = epoch(interval.endTime);
  const start = isoAt(interval.startTime, interval.startUtcOffset);
  if (end == null || !start) return null;
  const meta = sleep.metadata || {};
  const summary = sleep.summary || {};
  const final = meta.processed === true || now >= end + NIGHT_FINAL_AFTER;
  const who = sourceOf(point);
  const details = { stages_type: sleep.type ?? null, processed: meta.processed ?? null, ...minutesByStage(summary) };
  for (const [key, field] of [['minutes_asleep', 'minutesAsleep'], ['minutes_in_bed', 'minutesInSleepPeriod'], ['minutes_awake', 'minutesAwake']]) {
    if (number(summary[field]) != null) details[key] = number(summary[field]);
  }
  out.events.push({
    category: 'sleep',
    type: meta.nap ? 'nap' : 'main',
    start,
    end: isoAt(interval.endTime, interval.endUtcOffset ?? interval.startUtcOffset),
    id: point.name,
    final,
    details,
    ...who,
  });
  if (final) {
    // Sample ids are cut at 100 characters, so a stage is named after the last part of the night's id.
    const night = String(point.name || '').split('/').pop();
    for (const stage of Array.isArray(sleep.stages) ? sleep.stages : []) {
      const offset = stage.startUtcOffset ?? interval.startUtcOffset;
      const from = isoAt(stage.startTime, offset);
      const to = isoAt(stage.endTime, stage.endUtcOffset ?? offset);
      if (!STAGE[stage.type] || !from || !to || epoch(stage.endTime) <= epoch(stage.startTime)) continue;
      out.samples.push({ metric: 'sleep', start: from, end: to, value: STAGE[stage.type], id: night ? `${night}:${epoch(stage.startTime)}` : undefined, ...who });
    }
  }
  return { end, final };
}

// "STRENGTH_TRAINING" becomes "Strength Training", the way Hale names workouts.
const workoutType = (raw) => String(raw || 'Workout').toLowerCase().split('_').filter(Boolean).map((w) => w[0].toUpperCase() + w.slice(1)).join(' ') || 'Workout';

function mapExercise(point, exercise, out) {
  const interval = exercise.interval || {};
  const start = isoAt(interval.startTime, interval.startUtcOffset);
  const end = isoAt(interval.endTime, interval.endUtcOffset ?? interval.startUtcOffset);
  if (!start || !end) return null;
  const m = exercise.metricsSummary || {};
  const scaled = (field, scale = 1) => (number(m[field]) == null ? undefined : number(m[field]) * scale);
  const active = parseFloat(exercise.activeDuration);
  const details = {};
  if (exercise.displayName) details.name = String(exercise.displayName);
  if (Number.isFinite(active)) details.active_min = Math.round((active / 60) * 10) / 10;
  if (number(m.steps) != null) details.steps = number(m.steps);
  if (number(m.activeZoneMinutes) != null) details.active_zone_min = number(m.activeZoneMinutes);
  out.workouts.push({
    type: workoutType(exercise.exerciseType),
    start,
    end,
    id: point.name,
    energy_kcal: scaled('caloriesKcal'),
    distance_m: scaled('distanceMillimeters', 0.001),
    avg_hr: scaled('averageHeartRateBeatsPerMinute'),
    elevation_m: scaled('elevationGainMillimeters', 0.001),
    details,
    ...sourceOf(point),
  });
  return epoch(interval.startTime);
}

// Adds the points of one data type to the payload. Returns where the next fetch of this type
// should start (epoch seconds), or null when the points gave no reason to move the cursor.
export function mapPoints(dataType, points, out, now) {
  let newest = null;
  let openNight = null;
  for (const point of points) {
    const inner = point && typeof point === 'object' ? point[dataType.key] : null;
    if (!inner || typeof inner !== 'object') continue;
    let at = null;
    if (dataType.shape === 'sleep') {
      const night = mapSleep(point, inner, out, now);
      if (!night) continue;
      at = night.end;
      // A night that is not final is fetched again until it is.
      if (!night.final && (openNight == null || night.end < openNight)) openNight = night.end;
    } else if (dataType.shape === 'exercise') at = mapExercise(point, inner, out);
    else if (dataType.shape === 'daily') at = mapDaily(dataType, point, inner, out);
    else at = mapReading(dataType, point, inner, out);
    if (at != null && (newest == null || at > newest)) newest = at;
  }
  if (newest == null) return null;
  // Never ahead of the clock, and never past a night that is still open.
  return Math.min(newest, now, openNight ?? Infinity);
}
