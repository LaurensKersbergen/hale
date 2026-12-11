// What a workout looked like from the inside, and what a period of training adds up to.
// A source sends a session as a start, an end and a few totals. The heart rate readings of
// that time are in the archive anyway, so the rest is worked out from them here: the average
// and the maximum, the minutes in each zone, and a curve short enough for an agent to read.
import { MODERATE, VIGOROUS, activeMinutes, getProfile, maxHeartRate } from './intensity.js';
import { preference } from './priorities.js';
import { csv, range } from './read.js';
import { hhmm } from './time.js';

const CURVE_POINTS = 60;
// A curve costs a few hundred characters. In a list only the newest sessions get one.
const CURVES_IN_A_LIST = 50;

// Two apps often save the same session. The rule is the one of workouts() in query.js: sessions
// that overlap for at least half of the shorter one are one session, under the name that says most.
function sameSession(a, b) {
  const overlap = Math.min(a.end, b.end) - Math.max(a.start, b.start);
  return overlap > 0 && overlap >= Math.min(a.end - a.start, b.end - b.start) / 2;
}
const says = (w) => (w.strength === 1 ? 2 : 0) + (/^(other|workout)$/i.test(w.type) ? 0 : 1);

function present(w) {
  return {
    day: w.day,
    start_time: hhmm((w.start + w.tz * 60) / 60),
    start: w.start,
    end: w.end,
    type: w.type,
    strength: w.strength === 1,
    minutes: Math.round(w.minutes),
    source: w.provider ?? '',
    details: JSON.parse(w.details || '{}'),
  };
}

// The sessions of a range of days, each listed once, oldest first.
function sessions(db, from, to) {
  const out = [];
  for (const w of db.all(
    `SELECT w.day, w.start, w.end, w.tz, w.type, w.strength, w.minutes, w.details, so.provider
     FROM workouts w LEFT JOIN sources so ON so.id = w.source_id WHERE w.day >= ? AND w.day <= ? ORDER BY w.start`,
    from, to,
  )) {
    const last = out.at(-1);
    if (!last || !sameSession(last, w)) out.push(w);
    else if (says(w) > says(last) || (says(w) === says(last) && w.minutes > last.minutes)) out[out.length - 1] = w;
  }
  return out.map(present);
}

// The heart rate of a session comes from one source, like the active minutes of a day: the
// preferred one, then the one with the most readings. Two devices averaged together would
// count a minute twice and smooth away the peaks.
function oneSource(rows, prefs) {
  const bySource = new Map();
  for (const r of rows) {
    const key = `${r.provider ?? ''}\u0000${r.source}`;
    if (!bySource.has(key)) bySource.set(key, { rows: [], rank: preference(prefs, 'heart_rate', { provider: r.provider ?? '', device_type: r.device_type ?? 'unknown' }) });
    bySource.get(key).rows.push(r);
  }
  return [...bySource.values()].sort((a, b) => a.rank - b.rank || b.rows.length - a.rows.length)[0].rows;
}

// At most 60 points of [minutes since the start, average bpm]. A stretch is never shorter
// than a minute, so a short session has fewer points, and a stretch without readings has none.
export function heartCurve(readings, start, end) {
  const step = Math.max(60, Math.ceil((end - start) / CURVE_POINTS));
  const cells = new Map();
  for (const r of readings) {
    // A reading at the very end of the session belongs to the last stretch.
    const i = Math.min(Math.floor((r.start - start) / step), CURVE_POINTS - 1);
    const cell = cells.get(i);
    if (cell) (cell.sum += r.value), cell.n++;
    else cells.set(i, { sum: r.value, n: 1 });
  }
  return [...cells.keys()].sort((a, b) => a - b).map((i) => [Math.floor((i * step) / 60), Math.round(cells.get(i).sum / cells.get(i).n)]);
}

// What the heart rate readings inside a session say. The source's own average and maximum
// count when it sent them: it saw every beat, the archive may hold a reading every few seconds.
//   { avg_hr, max_hr, hr_from, readings, max_hr_used, moderate_min, vigorous_min, curve }
// Without readings only the source's numbers are there; without a known maximum heart rate
// there is nothing to measure a zone against, and the zones are left out.
export function workoutHeart(db, w, { profile = getProfile(db), prefs = db.all('SELECT metric, provider, device_type, rank FROM priorities'), curve = true } = {}) {
  const rows = db.all(
    `SELECT s.start, s.value, s.source, so.provider, so.device_type
     FROM samples AS s INDEXED BY samples_time LEFT JOIN sources so ON so.id = s.source_id
     WHERE s.metric = 'heart_rate' AND s.start >= ? AND s.start <= ? AND s.unit IS NULL ORDER BY s.start`,
    w.start, w.end,
  );
  const own = rows.length ? oneSource(rows, prefs) : [];
  const reported = (key) => (Number.isFinite(w.details?.[key]) ? w.details[key] : null);
  const measured = own.length ? { avg_hr: Math.round(own.reduce((n, r) => n + r.value, 0) / own.length), max_hr: Math.round(Math.max(...own.map((r) => r.value))) } : {};
  const out = {
    avg_hr: reported('avg_hr') ?? measured.avg_hr ?? null,
    max_hr: reported('max_hr') ?? measured.max_hr ?? null,
    hr_from: reported('avg_hr') != null || reported('max_hr') != null ? 'source' : own.length ? 'readings' : null,
    readings: own.length,
  };
  const maxHr = maxHeartRate(profile, w.day);
  if (own.length && maxHr) {
    const { active, vigorous } = activeMinutes(own, maxHr);
    out.max_hr_used = maxHr;
    // activeMinutes counts moderate "or above"; here the two zones are told apart.
    out.moderate_min = active - vigorous;
    out.vigorous_min = vigorous;
  }
  if (own.length) out.curve = curve ? heartCurve(own, w.start, w.end) : null;
  return out;
}

// The sessions of a range with what their heart rate shows, for get_workouts with details.
export function workoutsDetailed(db, from, to) {
  const list = sessions(db, from, to);
  const shared = { profile: getProfile(db), prefs: db.all('SELECT metric, provider, device_type, rank FROM priorities') };
  return list.map((w, i) => ({ ...w, heart: workoutHeart(db, w, { ...shared, curve: i >= list.length - CURVES_IN_A_LIST }) }));
}

// One session, by the moment it started (epoch seconds) and, when two started at that moment,
// its type. Without a start it is the most recent one (of that type). Null when there is none.
export function workoutDetail(db, { start, type } = {}) {
  const latest = start == null || start === '';
  const at = latest ? null : /^\d{1,12}$/.test(String(start)) ? Number(start) : NaN;
  if (Number.isNaN(at)) throw new RangeError('start must be the start of the workout in epoch seconds');
  const where = [latest ? null : 'w.start = ?', type ? 'w.type = ?' : null].filter(Boolean);
  const row = db.get(
    `SELECT w.day, w.start, w.end, w.tz, w.type, w.strength, w.minutes, w.details, so.provider
     FROM workouts w LEFT JOIN sources so ON so.id = w.source_id ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY w.start DESC, w.type LIMIT 1`,
    ...[latest ? null : at, type ? String(type) : null].filter((v) => v != null),
  );
  if (!row) return null;
  const w = present(row);
  return { ...w, heart: workoutHeart(db, w), zones: { moderate_from: MODERATE, vigorous_from: VIGOROUS } };
}

const sum = (list, key) => {
  const known = list.map((w) => w.details[key]).filter((v) => Number.isFinite(v));
  return known.length ? Number(known.reduce((a, b) => a + b, 0).toFixed(1)) : null;
};
const longest = (list) => list.reduce((best, w) => (!best || w.minutes > best.minutes ? w : best), null);
const hardest = (list) => list.reduce((best, w) => (w.avg_hr != null && (!best || w.avg_hr > best.avg_hr) ? w : best), null);
const point = (w, key) => (w ? { day: w.day, type: w.type, [key]: w[key] } : null);

// What a period of training adds up to: per type the sessions, minutes, distance and energy
// (null when no session of that type had one), the longest session and the highest average
// heart rate, and the same for all types together.
export function workoutStats(db, a = {}) {
  const { from, to } = range(db, a, 30);
  const shared = { profile: getProfile(db), prefs: db.all('SELECT metric, provider, device_type, rank FROM priorities'), curve: false };
  const list = sessions(db, from, to).map((w) => ({ ...w, avg_hr: workoutHeart(db, w, shared).avg_hr }));
  const groups = new Map();
  for (const w of list) {
    if (!groups.has(w.type)) groups.set(w.type, []);
    groups.get(w.type).push(w);
  }
  const line = (own) => ({
    sessions: own.length,
    minutes: own.reduce((n, w) => n + w.minutes, 0),
    distance_m: sum(own, 'distance_m'),
    energy_kcal: sum(own, 'energy_kcal'),
    longest_min: longest(own)?.minutes ?? null,
    highest_avg_hr: hardest(own)?.avg_hr ?? null,
  });
  const types = [...groups].map(([type, own]) => ({ type, strength: own[0].strength, ...line(own) })).sort((x, y) => y.minutes - x.minutes || x.type.localeCompare(y.type));
  return { from, to, types, total: line(list), longest: point(longest(list), 'minutes'), highest_avg_hr: point(hardest(list), 'avg_hr') };
}

export function workoutStatsText(db, a = {}) {
  const s = workoutStats(db, a);
  if (s.types.length === 0) return `No workouts between ${s.from} and ${s.to}.`;
  const rows = [...s.types.map((t) => ({ ...t, strength: t.strength ? 'yes' : 'no' })), { type: 'all', strength: '', ...s.total }];
  const lines = [
    `${s.from} to ${s.to}. minutes, distance_m (metres) and energy_kcal are totals; empty means no session of that type had one. highest_avg_hr is in bpm.`,
    csv(['type', 'strength', 'sessions', 'minutes', 'distance_m', 'energy_kcal', 'longest_min', 'highest_avg_hr'], rows),
    `Longest session: ${s.longest.type} on ${s.longest.day}, ${s.longest.minutes} min.`,
  ];
  if (s.highest_avg_hr) lines.push(`Highest average heart rate: ${s.highest_avg_hr.avg_hr} bpm, ${s.highest_avg_hr.type} on ${s.highest_avg_hr.day}.`);
  return lines.join('\n');
}
