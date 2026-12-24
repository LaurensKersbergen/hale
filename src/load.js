// What a day asked of the heart, worked out from every minute of heart rate, workout or not.
//
// A minute counts by how far heart rate was up its reserve, the room between resting and maximum
// heart rate, and weighs more the higher it was: the training impulse of Banister (TRIMP),
//   share x 0.64 e^(1.92 share) for men,  share x 0.86 e^(1.67 share) for women.
// Olna does not ask which, so it takes the middle of the two; they are 10 to 20 percent apart, and
// a person is only ever compared with themselves. A minute counts from light exercise up: 30
// percent of the reserve (American College of Sports Medicine). Below that a whole day of sitting
// would outweigh a run.
//
// Two numbers come from it:
//   cardio_load  the points of a day. Seven days of them are held against six weeks (LOAD).
//   strain       the same points on a scale that gets harder to climb, in percent. It has no top.
//
// The day values are not stored. What is stored is how many minutes a day had at each heart rate
// (heart_minutes), so a new maximum heart rate or an older night counts at once, for every day.
import { LOAD, STRAIN, loadRange } from '../public/metrics.js';
import { mean } from '../public/trend.js';
import { getProfile, maxHeartRate } from './intensity.js';
import { series } from './query.js';
import { addDays } from './time.js';

export const LOAD_DAILY = ['strain', 'cardio_load'];
const DAY = 86400000;
const LIGHT = 0.3;
// Between two readings at most this many minutes apart the heart rate went from the one to the
// other. A watch at rest measures every five to ten minutes.
const BRIDGE = 10;
// The resting heart rate that counts is the average of this many days. Someone without one gets a
// common value, and someone whose reserve is hardly there has a wrong maximum, so no load.
const RESTING_OVER = 60;
const RESTING_ELSE = 60;
const LEAST_RESERVE = 40;

// How many minutes a day had at each heart rate: { bpm: minutes }, from the readings of one
// source, [{ start, value }].
export function heartMinutes(readings) {
  const cells = new Map();
  for (const r of readings) {
    const m = Math.floor(r.start / 60);
    const cell = cells.get(m);
    if (cell) (cell.sum += r.value), cell.n++;
    else cells.set(m, { sum: r.value, n: 1 });
  }
  const out = {};
  const count = (bpm) => (out[Math.round(bpm)] = (out[Math.round(bpm)] || 0) + 1);
  let last = null;
  for (const [m, { sum, n }] of [...cells].sort((a, b) => a[0] - b[0])) {
    const v = sum / n;
    if (last && m - last.m <= BRIDGE) for (let i = last.m + 1; i < m; i++) count(last.v + ((v - last.v) * (i - last.m)) / (m - last.m));
    count(v);
    last = { m, v };
  }
  return out;
}

// What one minute at a share of the reserve is worth.
export const pointsOf = (share) => (share < LIGHT ? 0 : (share * (0.64 * Math.exp(1.92 * share) + 0.86 * Math.exp(1.67 * share))) / 2);

export function loadOf(minutes, resting, max) {
  let sum = 0;
  for (const [bpm, n] of Object.entries(minutes)) sum += n * pointsOf(Math.min(1, (bpm - resting) / (max - resting)));
  return Math.round(sum);
}

// Three hours at 80 percent of the reserve is 100, so only an exceptional day gets there: a hard hour
// is about 70. Half the points is well over half the strain.
const FULL = 180 * pointsOf(0.8);
const BEND = 15;
export const strainOf = (load) => Math.round((100 * Math.log1p(load / BEND)) / Math.log1p(FULL / BEND));

// [{ day, load, strain }] for every day with heart rate, oldest first. Empty without a maximum
// heart rate to go by: the person gave neither that nor a birth year.
export function loadDays(db, from, to) {
  const profile = getProfile(db);
  if (!profile.max_hr && !profile.birth_year) return [];
  const rows = db.all('SELECT day, minutes FROM heart_minutes WHERE day >= ? AND day <= ? ORDER BY day', from, to);
  if (!rows.length) return [];
  // The first days have no nights before them yet; they take the ones that came after.
  const rest = series(db, 'resting_hr', addDays(from, -RESTING_OVER), addDays(to, RESTING_OVER), { fill: true }).map((r) => ({ t: Date.parse(r.day), v: r.value }));
  let start = 0;
  let end = 0;
  let sum = 0;
  const restingOn = (t) => {
    while (end < rest.length && rest[end].t <= t) sum += rest[end++].v;
    while (start < end && rest[start].t <= t - RESTING_OVER * DAY) sum -= rest[start++].v;
    return end > start ? sum / (end - start) : rest[end]?.t <= t + RESTING_OVER * DAY ? rest[end].v : RESTING_ELSE;
  };
  const out = [];
  for (const { day, minutes } of rows) {
    const max = maxHeartRate(profile, day);
    const resting = restingOn(Date.parse(day));
    if (!max || max - resting < LEAST_RESERVE) continue;
    const load = loadOf(JSON.parse(minutes), resting, max);
    out.push({ day, load, strain: strainOf(load) });
  }
  return out;
}

// The same as day values of one kind: [{ day, value, night }], the way query.js gives them.
export const loadValues = (db, metric, from, to) => loadDays(db, from, to).map((r) => ({ day: r.day, value: metric === 'strain' ? r.strain : r.load, night: 0 }));

// Seven days against six weeks, both up to the day before: a day that is going on is not a day yet.
//   average  points a day over the seven days
//   lo, hi   what is usual: the edges of LOAD around the average of the six weeks, null until there
//            are enough days
//   ratio    the one divided by the other
//   level    1 when it is above that range, 2 when it is twice what the person is used to
// Someone who hardly moved for weeks doubles their load with one good walk. That is no reason to
// hold back, so a load that `enough` points a day covers is never too much.
export function cardioLoad(days, day, enough = 0) {
  const { average, usual, lo, hi } = loadRange(days.map((r) => ({ t: Date.parse(r.day), v: r.load })), Date.parse(day) - DAY);
  if (average == null) return null;
  const v = Math.round(average);
  const over = usual > 0 && v > Math.round(hi) && v > enough;
  return { average: v, usual, lo: lo == null ? null : Math.round(lo), hi: hi == null ? null : Math.round(hi), ratio: usual > 0 ? average / usual : null, level: !over ? 0 : average >= LOAD.double * usual ? 2 : 1 };
}
// The points a day that a target of minutes a week comes to, in the middle of moderate exercise.
export const loadOfMinutes = (minutesAWeek) => (minutesAWeek / 7) * pointsOf(0.5);

// What today can take: what the person did a day in the last two weeks, more after a good night and
// less after a bad one or when the load is high.
//   recovery  'good' (better than usual), 'usual', 'low', 'poor', or null when it is not known
export function strainToday(days, day, { recovery = null, level = 0 } = {}) {
  const now = days.find((r) => r.day === day);
  const before = days.filter((r) => r.day < day && r.day >= addDays(day, -STRAIN.span)).map((r) => r.strain);
  const usual = before.length >= STRAIN.least ? mean(before) : null;
  const factor = Math.min({ good: 1.1, low: 0.8, poor: 0.5 }[recovery] ?? 1, level ? 0.8 : Infinity);
  const middle = usual == null ? null : Math.round(usual * factor);
  return { value: now?.strain ?? null, usual, lo: middle == null ? null : Math.max(0, middle - STRAIN.reach), hi: middle == null ? null : middle + STRAIN.reach };
}

// --- how much sleep tonight asks for ---------------------------------------------------------

const MOST_DEBT = 90;
const MOST_STRAIN = 30;
const LEAST_NIGHTS = 4;
const five = (x) => Math.round(x / 5) * 5;

// The target, and what comes on top of it:
//   debt    what was missed in the last seven days, the newest counting most and more sleep than the
//           target paying some of it back, made up over four nights
//   strain  a minute for every percent today is above the person's own two weeks
// Someone who sleeps the same bit too short every night is asked for just that bit more.
//   nights  [{ day, value }] minutes asleep, naps included; strain { value, usual } of strainToday
export function sleepNeed(nights, day, goal, strain = null) {
  const recent = nights.filter((n) => n.day <= day && n.day > addDays(day, -7));
  if (recent.length < LEAST_NIGHTS) return null;
  const owed = recent.reduce((sum, n) => sum + (goal - n.value) * (1 - (Date.parse(day) - Date.parse(n.day)) / DAY / 7), 0);
  const debt = five(Math.min(MOST_DEBT, Math.max(0, owed / 4)));
  const more = strain?.value != null && strain.usual != null ? five(Math.min(MOST_STRAIN, Math.max(0, strain.value - strain.usual))) : 0;
  return { need: goal + debt + more, debt, strain: more };
}
