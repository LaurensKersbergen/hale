// The sums behind the charts, apart from any drawing: what a day, a week and a usual range are.
// Points are { t, v } with t in milliseconds and v null for "nothing measured".

export const DAY = 86400000;

export const mean = (list) => (list.length ? list.reduce((sum, v) => sum + v, 0) / list.length : null);
const spread = (list, middle) => Math.sqrt(mean(list.map((v) => (v - middle) ** 2)));
const known = (points) => points.filter((p) => p.v != null);

// Round tick values: 1, 2, 5 times a power of ten, so the axis reads "60, 70, 80" and not "61.3, 68.9".
export function niceTicks(min, max, count = 3) {
  if (min === max) {
    const pad = Math.abs(min) * 0.1 || 1;
    min -= pad;
    max += pad;
  }
  const raw = (max - min) / count;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 5, 10].map((m) => m * mag).find((s) => s >= raw * 0.999);
  const ticks = [];
  for (let v = Math.floor(min / step + 1e-9) * step; ; v += step) {
    ticks.push(Number(v.toFixed(10)));
    if (v >= max - step * 1e-6 || ticks.length > 8) return ticks;
  }
}

// The Monday a day belongs to.
export const weekOf = (t) => t - ((new Date(t).getUTCDay() + 6) % 7) * DAY;

// Days as weeks. What adds up over a day (steps) becomes the average day of that week, so a week
// that has only just begun does not look like a bad one. `total` adds the days up instead, for what
// is counted per week.
export function byWeek(points, agg) {
  const weeks = new Map();
  for (const p of points) {
    const t = weekOf(p.t);
    if (!weeks.has(t)) weeks.set(t, []);
    if (p.v != null) weeks.get(t).push(p.v);
  }
  const one = { total: (l) => l.reduce((sum, v) => sum + v, 0), last: (l) => l.at(-1), max: (l) => Math.max(...l), min: (l) => Math.min(...l) }[agg] || mean;
  return [...weeks].map(([t, list]) => ({ t, v: list.length ? one(list) : null }));
}

// The number of a tile, day by day: the average of the seven days up to each one, or their total.
// The line it makes ends on the number beside it.
export function rolling(points, { total = false, end } = {}) {
  const list = known(points);
  if (!list.length) return [];
  const out = [];
  for (let t = list[0].t + (total ? 6 * DAY : 0); t <= (end ?? list.at(-1).t); t += DAY) {
    const week = list.filter((p) => p.t > t - 7 * DAY && p.t <= t).map((p) => p.v);
    if (week.length) out.push({ t, v: total ? week.reduce((sum, v) => sum + v, 0) : mean(week) });
  }
  return out;
}

// What was usual at each point: the average of the readings in the `span` before it, and one
// standard deviation either side. The point itself is left out, so a bad day cannot widen the
// range it is held against. Null until there are `least` readings to go by.
//   restarts  moments from which it starts again (another device): a point is held only against
//             readings since the newest of them before it
export function usual(points, { span = 60 * DAY, least = 7, restarts = [] } = {}) {
  const list = known(points);
  return points.map(({ t }) => {
    const from = Math.max(t - span, ...restarts.filter((r) => r <= t));
    const before = list.filter((p) => p.t < t && p.t >= from).map((p) => p.v);
    if (before.length < least) return { t, lo: null, hi: null };
    const middle = mean(before);
    const wide = spread(before, middle);
    return { t, lo: middle - wide, hi: middle + wide };
  });
}

export const placeIn = (v, range) => (range?.lo == null || v == null ? null : v < range.lo ? 'below' : v > range.hi ? 'above' : 'in');

// A line joins readings that follow each other, also when they are a few days apart by nature
// (a weekly weigh-in). It stops where there is a hole much larger than the usual step.
export function strokes(points) {
  const list = known(points);
  const steps = list.slice(1).map((p, i) => p.t - list[i].t).sort((a, b) => a - b);
  const hole = (steps[Math.floor(steps.length / 2)] || 0) * 4;
  const out = [];
  list.forEach((p, i) => {
    if (!i || p.t - list[i - 1].t > hole) out.push([]);
    out.at(-1).push(p);
  });
  return out;
}
