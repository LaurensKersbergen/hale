import { METRICS, DAILY_METRICS, NIGHT_VALUES } from './metrics.js';
import { addDays, hhmm, localDay, weekdayIndex } from './time.js';
import { preference } from './priorities.js';
import { LOAD_DAILY, loadValues } from './load.js';
import { NIGHTS } from '../public/metrics.js';

export const MAX_DAYS = 1100;

export function today(db, now = Date.now() / 1000) {
  return localDay(now, db.getSetting('last_tz', 0));
}

export function clampDays(value, fallback) {
  const n = Math.floor(Number(value));
  if (!Number.isFinite(n) || n < 1) return fallback;
  return Math.min(n, MAX_DAYS);
}

export function validDay(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\d$/.test(value)) return false;
  // Date.parse accepts 31 February and moves it into March, so the day is compared after the round trip.
  const time = Date.parse(value + 'T00:00:00Z');
  return !Number.isNaN(time) && new Date(time).toISOString().slice(0, 10) === value;
}

// The day an agent asked for, or today when it asked for none. A day that cannot be read is an
// error: answering for today instead would let the agent report the wrong day's numbers.
export function requestedDay(db, value, name, now) {
  if (value == null || value === '') return today(db, now);
  if (!validDay(value)) throw new RangeError(`${name} must be a date as YYYY-MM-DD`);
  return value;
}

// A heart beats slower asleep than awake, so a day measured awake cannot stand among nights: it
// would read as a bad night. Where there are enough nights to go by, only nights count: as many
// as a usual range needs, within its span of the day. With fewer, such as from someone who wore
// the watch to bed once, every day stays.
// [{ day, night, ... }], oldest first, without the days measured awake that have those nights near.
export function nightsOnly(db, metric, rows, from, to) {
  const { span, least } = NIGHTS;
  const nights = db.all('SELECT day FROM daily WHERE metric = ? AND night = 1 AND day >= ? AND day <= ? ORDER BY day', metric, addDays(from, -span), addDays(to, span)).map((r) => r.day);
  if (nights.length < least) return rows;
  let first = 0;
  return rows.filter((r) => {
    if (r.night) return true;
    while (nights[first] < addDays(r.day, -span)) first++;
    // The last of the nights it takes is near enough, or there are too few.
    return !(nights[first + least - 1] <= addDays(r.day, span));
  });
}

// The day values Hale computed for one metric: [{ day, value, night }], oldest first.
export function ownDays(db, metric, from, to) {
  if (LOAD_DAILY.includes(metric)) return loadValues(db, metric, from, to);
  const rows = db.all('SELECT day, value, night FROM daily WHERE metric = ? AND day >= ? AND day <= ? ORDER BY day', metric, from, to);
  return metric in NIGHT_VALUES ? nightsOnly(db, metric, rows, from, to) : rows;
}

// [{ day, value, night }] for one metric, inclusive range, oldest first.
// For a few vitals a provider's own day value is as good as one Hale would work out, and
// some providers send nothing else. Those fill the days Hale has no value of its own for.
const PROVIDER_FILLS = new Set(['resting_hr', 'hrv_rmssd']);

// Only the briefing asks for the fill: a table of day values stays what Hale computed, and
// what a provider computed is read as such (computed_by: provider).
export function series(db, metric, from, to, { fill = false } = {}) {
  const own = ownDays(db, metric, from, to);
  if (!fill || !PROVIDER_FILLS.has(metric)) return own;
  const theirs = db.all(
    `SELECT p.day, p.value, so.provider, so.device_type FROM provider_daily p LEFT JOIN sources so ON so.id = p.source_id
     WHERE p.metric = ? AND p.day >= ? AND p.day <= ? ORDER BY p.day, p.updated DESC`,
    metric, from, to,
  );
  if (theirs.length === 0) return own;
  const prefs = db.all('SELECT metric, provider, device_type, rank FROM priorities');
  const have = new Set(own.map((r) => r.day));
  const byDay = new Map(own.map((r) => [r.day, r]));
  const rankOfDay = new Map();
  for (const r of theirs) {
    if (have.has(r.day)) continue;
    const rank = preference(prefs, metric, r);
    if (!rankOfDay.has(r.day) || rank < rankOfDay.get(r.day)) {
      rankOfDay.set(r.day, rank);
      // Providers give these for the night, as Hale does.
      byDay.set(r.day, { day: r.day, value: r.value, night: 1 });
    }
  }
  return [...byDay.values()].sort((a, b) => (a.day < b.day ? -1 : 1));
}

// Two apps often save the same session: the app of the watch and Strava, for one. Sessions
// that overlap for at least half of the shorter one are listed once, under the name that says most.
function sameSession(a, b) {
  const overlap = Math.min(a.end, b.end) - Math.max(a.start, b.start);
  return overlap > 0 && overlap >= Math.min(a.end - a.start, b.end - b.start) / 2;
}

const says = (w) => (w.strength === 1 ? 2 : 0) + (/^(other|workout)$/i.test(w.type) ? 0 : 1);

// The stored sessions of a range of days, each listed once, oldest first, as rows.
export function listedSessions(db, from, to) {
  const sessions = [];
  for (const w of db.all(
    `SELECT w.day, w.start, w.end, w.tz, w.type, w.strength, w.minutes, w.details, so.provider
     FROM workouts w LEFT JOIN sources so ON so.id = w.source_id WHERE w.day >= ? AND w.day <= ? ORDER BY w.start`,
    from,
    to,
  )) {
    const last = sessions.at(-1);
    if (!last || !sameSession(last, w)) sessions.push(w);
    else if (says(w) > says(last) || (says(w) === says(last) && w.minutes > last.minutes)) sessions[sessions.length - 1] = w;
  }
  return sessions;
}

// With details: true each session also says who recorded it and carries the detail columns
// (energy_kcal, distance_m, avg_hr, max_hr, elevation_m, ...) the source sent.
export function workouts(db, from, to, { details = false } = {}) {
  return listedSessions(db, from, to).map((w) => ({
    day: w.day,
    start_time: hhmm((w.start + w.tz * 60) / 60),
    type: w.type,
    strength: w.strength === 1,
    minutes: Math.round(w.minutes),
    ...(details ? { source: w.provider ?? '', details: JSON.parse(w.details || '{}') } : {}),
  }));
}

export function display(metric, value) {
  if (value == null) return null;
  if (metric === 'sleep_onset' || metric === 'sleep_wake') return hhmm(value);
  const decimals = METRICS[metric]?.decimals ?? 0;
  return Number(value.toFixed(decimals));
}

// Table of daily values, or per-day averages when grouped by week or month. Strain and cardio load
// are there for whoever names them.
export function metricsTable(db, { metrics, days = 14, end, group = 'day' } = {}) {
  const cols = (metrics && metrics.length ? metrics : DAILY_METRICS).filter((m) => DAILY_METRICS.includes(m) || LOAD_DAILY.includes(m));
  if (cols.length === 0) throw new RangeError(`Unknown metrics. Available: ${[...DAILY_METRICS, ...LOAD_DAILY].join(', ')}`);
  if (!['day', 'week', 'month'].includes(group)) throw new RangeError('group must be day, week or month');
  const to = requestedDay(db, end, 'end');
  const from = addDays(to, -(clampDays(days, 14) - 1));

  const bucket = (day) => (group === 'day' ? day : group === 'month' ? day.slice(0, 7) : addDays(day, -weekdayIndex(day)));
  const acc = new Map();
  for (const metric of cols) {
    for (const { day, value } of series(db, metric, from, to)) {
      const key = bucket(day);
      if (!acc.has(key)) acc.set(key, {});
      const cell = (acc.get(key)[metric] ??= { sum: 0, n: 0 });
      cell.sum += value;
      cell.n++;
    }
  }
  const rows = [...acc.keys()].sort().map((key) => {
    const row = { [group]: key };
    for (const metric of cols) {
      const cell = acc.get(key)[metric];
      row[metric] = cell ? display(metric, cell.sum / cell.n) : null;
    }
    return row;
  });
  return { from, to, group, columns: [group, ...cols], rows };
}

export function tableToCsv(table) {
  const head = table.columns.join(',');
  const body = table.rows.map((r) => table.columns.map((c) => r[c] ?? '').join(','));
  return [head, ...body].join('\n');
}
