// What was measured while the person slept, held against their own last 60 days. One place for it,
// so the briefing, the headline numbers and the chart on the page judge a night the same way.
import { DAY, mean, placeIn, usual } from '../public/trend.js';
import { NIGHTS, metric } from '../public/metrics.js';
import { NIGHT_VALUES } from './metrics.js';
import { series } from './query.js';
import { addDays } from './time.js';
import { restartOf } from './switches.js';

// The side on which a value is a sign of strain. The other side is no reason for advice.
const WORSE = { resting_hr: 'above', hrv: 'below', hrv_rmssd: 'below', respiratory_rate: 'above', spo2: 'below', wrist_temperature: 'above' };
// Someone whose nights are all alike has a very narrow range. A small step out of it is no alarm:
// far off is at least this much from the mean, for HRV as a share of it.
const FAR = { resting_hr: 3, hrv: 0.1, hrv_rmssd: 0.1, respiratory_rate: 1, spo2: 2, wrist_temperature: 0.5 };

// The newest night of a kind in the seven days up to `day`, or null when none was measured asleep:
//   day, v      the night, by the day it ended on, and its value as it is written
//   lo, hi      the usual range: the mean of the 60 days before it, one standard deviation either
//               side. Null until there are enough nights to go by; `nights` is how many there are
//   middle      the mean of those days
//   place       'below', 'in' or 'above' the usual range
//   average     the mean of the nights in those seven days
//   level       0, 1 when it is outside that range on the worse side, 2 when it is twice as far off
//   restart     the switch of device the usual range started again from, when that is why it is
//               short or missing: { day, name }
export function newestNight(db, code, day) {
  if (!(code in NIGHT_VALUES)) return null;
  const { exact } = metric(code);
  const round = (v) => Number(v.toFixed(exact));
  // A day measured awake says nothing about a night, so it is in none of these numbers.
  const rows = series(db, code, addDays(day, -66), day, { fill: true }).filter((r) => r.night);
  const last = rows.at(-1);
  if (!last || last.day < addDays(day, -6)) return null;
  // Rounded first, as the chart gets them, so both come to the same range.
  const points = rows.map((r) => ({ t: Date.parse(r.day), v: round(r.value) }));
  const { v, t } = points.at(-1);
  // Another device since: only its own nights say what is usual for it.
  const restart = restartOf(db, code, last.day);
  const from = Math.max(t - NIGHTS.span * DAY, restart ? Date.parse(restart.day) : -Infinity);
  const before = points.filter((p) => p.t < t && p.t >= from);
  const range = usual(points, { span: NIGHTS.span * DAY, least: NIGHTS.least, restarts: restart ? [Date.parse(restart.day)] : [] }).at(-1);
  const average = mean(rows.filter((r) => r.day >= addDays(day, -6)).map((r) => r.value));
  const found = { day: last.day, v, average, lo: null, hi: null, middle: null, place: null, level: 0, nights: before.length, restart: restart && Date.parse(restart.day) > t - NIGHTS.span * DAY ? restart : null };
  if (range.lo == null) return found;
  const [middle, sd] = [mean(before.map((p) => p.v)), (range.hi - range.lo) / 2];
  // Judged as written: a value that reads as the edge of the range is inside it.
  const place = placeIn(v, { lo: round(range.lo), hi: round(range.hi) });
  const enough = Math.abs(v - middle) >= FAR[code] * (code.startsWith('hrv') ? middle : 1);
  const far = enough && placeIn(v, { lo: round(middle - 2 * sd), hi: round(middle + 2 * sd) });
  return { ...found, lo: round(range.lo), hi: round(range.hi), middle, place, level: place !== WORSE[code] ? 0 : far === place ? 2 : 1 };
}
