// "From your data": what Olna itself can say about a person from their measurements, for the
// profile. Their usual bedtime and sleep, their resting heart rate and HRV and where those are
// heading, a typical week of training, VO2max and weight, and the devices that measure. It is
// worked out here from the day values, with no model in between, so it is the same every time
// and says only what the numbers say.
//
// Each line belongs to an area (permissions.js), and a caller gets only the lines of the areas
// it may read: a key for the profile alone does not learn the person's sleep from it.
import { syncStatus } from './archive.js';
import { mayRead } from './permissions.js';
import { listedSessions, series, today } from './query.js';
import { addDays, hhmm, hm } from './time.js';
import { restartOf } from './switches.js';

// How far back "usually" looks, and what a trend compares it with.
export const USUAL_DAYS = 30;
const BEFORE_DAYS = 90;
const TRAINING_WEEKS = 4;
// Fewer values than this say nothing about what is usual.
const MIN_NIGHTS = 5;
const MIN_DAYS = 7;

const mean = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);
const values = (db, metric, from, to) => series(db, metric, from, to, { fill: true }).map((r) => r.value);
const one = (x) => (Math.round(x * 10) / 10).toLocaleString('en-US');
const whole = (x) => Math.round(x).toLocaleString('en-US');
const signed = (x, text = one) => `${x >= 0 ? '+' : '-'}${text(Math.abs(x))}`;
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

function sleepLine(db, from, to) {
  const nights = values(db, 'sleep_min', from, to);
  if (nights.length < MIN_NIGHTS) return null;
  const onset = mean(values(db, 'sleep_onset', from, to));
  const wake = mean(values(db, 'sleep_wake', from, to));
  const times = onset != null && wake != null ? `usually asleep around ${hhmm(onset)} and awake around ${hhmm(wake)}, ` : '';
  return `Sleep: ${times}${hm(mean(nights))} asleep on average (${plural(nights.length, 'night')} in the last ${USUAL_DAYS} days).`;
}

// Resting heart rate and HRV now, and against the three months before.
function heartLine(db, from, to) {
  const beforeFrom = addDays(from, -BEFORE_DAYS);
  const beforeTo = addDays(from, -1);
  const parts = [];
  // Another device since the days it would be compared with: those numbers are not its own.
  const switched = (metric) => {
    const s = restartOf(db, metric, to);
    return s && s.day > beforeFrom ? s : null;
  };
  const rhr = values(db, 'resting_hr', from, to);
  if (rhr.length >= MIN_DAYS) {
    const before = switched('resting_hr') ? [] : values(db, 'resting_hr', beforeFrom, beforeTo);
    const change = before.length >= MIN_DAYS * 2 ? `, ${signed(mean(rhr) - mean(before), whole)} bpm against the ${BEFORE_DAYS} days before` : '';
    parts.push(`resting heart rate ${whole(mean(rhr))} bpm${change}`);
  }
  // SDNN and RMSSD are not the same number: the kind with the most readings is used, and only
  // compared with itself.
  const sdnn = values(db, 'hrv', from, to);
  const rmssd = values(db, 'hrv_rmssd', from, to);
  const [kind, hrv] = rmssd.length > sdnn.length ? ['hrv_rmssd', rmssd] : ['hrv', sdnn];
  if (hrv.length >= MIN_DAYS) {
    const before = switched(kind) ? [] : values(db, kind, beforeFrom, beforeTo);
    const change = before.length >= MIN_DAYS * 2 ? `, ${signed(((mean(hrv) - mean(before)) / mean(before)) * 100, whole)}% against the ${BEFORE_DAYS} days before` : '';
    parts.push(`HRV (${kind === 'hrv' ? 'SDNN' : 'RMSSD'}) ${whole(mean(hrv))} ms${change}`);
  }
  if (parts.length === 0) return null;
  const s = switched('resting_hr');
  const note = s ? ` Measured by another device since ${s.day} (${s.name}): numbers from before that day cannot be compared with these.` : '';
  return `Heart: ${parts.join('; ')} (averages over the last ${USUAL_DAYS} days).${note}`;
}

function trainingLine(db, to) {
  const from = addDays(to, -(TRAINING_WEEKS * 7 - 1));
  const sessions = listedSessions(db, from, to);
  if (sessions.length === 0) return null;
  const perWeek = (n) => one(n / TRAINING_WEEKS);
  const count = new Map();
  for (const s of sessions) count.set(s.type, (count.get(s.type) ?? 0) + 1);
  const types = [...count].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)).slice(0, 3).map(([type]) => type);
  const minutes = sessions.reduce((n, s) => n + s.minutes, 0);
  const strengthDays = new Set(sessions.filter((s) => s.strength === 1).map((s) => s.day)).size;
  return `Training: in a typical week of the last ${TRAINING_WEEKS} ${perWeek(sessions.length)} sessions (mostly ${types.join(', ')}), ${whole(minutes / TRAINING_WEEKS)} minutes, strength training on ${perWeek(strengthDays)} days.`;
}

// The latest value of a slow measure and how it moved since about months ago.
function latestLine(db, metric, label, unit, to, monthsAgo) {
  const last = db.get('SELECT day, value FROM daily WHERE metric = ? AND day <= ? ORDER BY day DESC LIMIT 1', metric, to);
  if (!last || last.day < addDays(to, -180)) return null;
  const then = db.get('SELECT day, value FROM daily WHERE metric = ? AND day <= ? ORDER BY day DESC LIMIT 1', metric, addDays(last.day, -monthsAgo * 30));
  const usable = then && then.day >= addDays(last.day, -monthsAgo * 30 - 60);
  const change = usable ? `, ${signed(last.value - then.value)} ${unit} since ${then.day}` : '';
  return `${label} ${one(last.value)} ${unit} on ${last.day}${change}`;
}

function devicesLine(db, now, quietToo) {
  const since = Math.floor(now) - USUAL_DAYS * 86400;
  const names = db
    .all("SELECT name, device_model, device_type FROM sources WHERE last_seen >= ? AND device_type NOT IN ('unknown', 'other') ORDER BY last_seen DESC", since)
    .map((s) => s.device_model || s.name)
    .filter(Boolean);
  const devices = [...new Set(names)].slice(0, 5);
  const quiet = quietToo ? syncStatus(db, now).filter((s) => s.quiet).map((s) => s.provider) : [];
  const parts = [];
  if (devices.length) parts.push(`Measured by: ${devices.join(', ')}.`);
  if (quiet.length) parts.push(`Nothing for two days or more from: ${quiet.join(', ')}.`);
  return parts.length ? parts.join(' ') : null;
}

// The lines this caller may read. Empty when there is nothing to say.
//   quiet  also name the sources that went quiet (the context says so under Freshness)
export function fromYourData(db, perm, { now = Date.now() / 1000, quiet = true } = {}) {
  const to = today(db, now);
  const from = addDays(to, -(USUAL_DAYS - 1));
  const lines = [];
  if (mayRead(perm, 'sleep')) lines.push(sleepLine(db, from, to));
  if (mayRead(perm, 'readings')) {
    lines.push(heartLine(db, from, to));
    const slow = [latestLine(db, 'vo2max', 'VO2max', 'ml/kg/min', to, 6), latestLine(db, 'weight', 'Weight', 'kg', to, 3)].filter(Boolean);
    if (slow.length) lines.push(`${slow.join('; ')}.`);
  }
  if (mayRead(perm, 'workouts')) lines.push(trainingLine(db, to));
  if (mayRead(perm, 'sources')) lines.push(devicesLine(db, now, quiet));
  return lines.filter(Boolean);
}
