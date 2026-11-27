import { METRICS, SLEEP_DAILY, SLEEP_STAGE } from './metrics.js';
import { dayStartLocal } from './time.js';

// Sum of an additive metric where several devices may have recorded the same
// activity (iPhone and Apple Watch both count steps). At every instant only one
// sample counts: the preferred source if known, otherwise the highest rate.
export function dedupedSum(samples) {
  if (samples.length === 0) return 0;
  const items = samples
    .map((s) => {
      const dur = Math.max(s.end - s.start, 1);
      return { s: s.start, e: s.start + dur, rate: s.value / dur, prio: s.prio || 0 };
    })
    .sort((a, b) => a.s - b.s);
  const points = [...new Set(items.flatMap((i) => [i.s, i.e]))].sort((a, b) => a - b);

  let total = 0;
  let next = 0;
  let active = [];
  for (let p = 0; p < points.length - 1; p++) {
    const from = points[p];
    const to = points[p + 1];
    while (next < items.length && items[next].s <= from) active.push(items[next++]);
    active = active.filter((i) => i.e > from);
    let best = null;
    for (const i of active) {
      if (!best || i.prio > best.prio || (i.prio === best.prio && i.rate > best.rate)) best = i;
    }
    if (best) total += best.rate * (to - from);
  }
  return total;
}

function mergeIntervals(intervals, maxGap = 0) {
  const sorted = intervals.map((i) => [i[0], i[1]]).sort((a, b) => a[0] - b[0]);
  const out = [];
  for (const cur of sorted) {
    const last = out[out.length - 1];
    if (last && cur[0] <= last[1] + maxGap) last[1] = Math.max(last[1], cur[1]);
    else out.push(cur);
  }
  return out;
}

const unionSeconds = (intervals) => mergeIntervals(intervals).reduce((n, [a, b]) => n + (b - a), 0);

const ASLEEP = [SLEEP_STAGE.asleep, SLEEP_STAGE.core, SLEEP_STAGE.deep, SLEEP_STAGE.rem];
const STAGED = [SLEEP_STAGE.core, SLEEP_STAGE.deep, SLEEP_STAGE.rem];

// Two trackers that record the same night disagree in the details, and merging them counts
// minutes that one of them saw as awake as sleep. So a night comes from one source: one that
// reports sleep stages before one that does not, then the Apple Watch, then the most sleep.
function oneSource(samples) {
  const sources = new Map();
  for (const s of samples) {
    if (!sources.has(s.source)) sources.set(s.source, []);
    sources.get(s.source).push(s);
  }
  if (sources.size < 2) return samples;
  const ranked = [...sources.values()]
    .map((own) => ({
      own,
      staged: own.some((s) => STAGED.includes(s.value)) ? 1 : 0,
      prio: Math.max(...own.map((s) => s.prio || 0)),
      asleep: unionSeconds(own.filter((s) => ASLEEP.includes(s.value)).map((s) => [s.start, s.end])),
    }))
    .sort((a, b) => b.staged - a.staged || b.prio - a.prio || b.asleep - a.asleep);
  // When no source recorded sleep itself, the time in bed from all of them is the estimate.
  return ranked[0].asleep > 0 ? ranked[0].own : samples;
}

// One night of sleep from raw stage samples. Overlapping samples are merged by taking the
// union of time, never the sum.
export function summarizeNight(day, all) {
  const samples = oneSource(all);
  const by = (stages) => samples.filter((s) => stages.includes(s.value)).map((s) => [s.start, s.end]);
  let asleep = by(ASLEEP);
  // Without a wearable only "in bed" exists; it is the best available estimate.
  if (asleep.length === 0) asleep = by([SLEEP_STAGE.inbed]);
  if (asleep.length === 0) return null;

  const blocks = mergeIntervals(asleep, 3600);
  const merged = mergeIntervals(asleep);
  const asleepIn = ([a, b]) => merged.reduce((n, [s, e]) => n + Math.max(0, Math.min(e, b) - Math.max(s, a)), 0);
  const main = blocks.reduce((best, b) => (asleepIn(b) > asleepIn(best) ? b : best), blocks[0]);

  const tz = samples[0].tz;
  const midnight = dayStartLocal(day);
  const awake = by([SLEEP_STAGE.awake]).map(([a, b]) => [Math.max(a, main[0]), Math.min(b, main[1])]).filter(([a, b]) => b > a);

  return {
    sleep_min: unionSeconds(asleep) / 60,
    sleep_deep_min: unionSeconds(by([SLEEP_STAGE.deep])) / 60,
    sleep_rem_min: unionSeconds(by([SLEEP_STAGE.rem])) / 60,
    sleep_awake_min: unionSeconds(awake) / 60,
    sleep_onset: (main[0] + tz * 60 - midnight) / 60,
    sleep_wake: (main[1] + tz * 60 - midnight) / 60,
  };
}

// Rebuilds the per-day values for every (metric, day) touched by an ingest.
export function recompute(db, touched) {
  const upsert = (day, metric, value) =>
    db.run(
      'INSERT INTO daily (day, metric, value) VALUES (?, ?, ?) ON CONFLICT(day, metric) DO UPDATE SET value = excluded.value',
      day,
      metric,
      value,
    );
  const remove = (day, metric) => db.run('DELETE FROM daily WHERE day = ? AND metric = ?', day, metric);

  for (const [metric, days] of touched) {
    const def = METRICS[metric];
    for (const day of days) {
      const rows = db.all('SELECT start, end, tz, value, prio, source FROM samples INDEXED BY samples_day WHERE metric = ? AND day = ? ORDER BY start', metric, day);
      if (def.kind === 'sleep') {
        const night = rows.length ? summarizeNight(day, rows) : null;
        for (const key of SLEEP_DAILY) {
          if (night) upsert(day, key, night[key]);
          else remove(day, key);
        }
        continue;
      }
      if (rows.length === 0) {
        remove(day, metric);
        continue;
      }
      let value;
      if (def.kind === 'sum') value = dedupedSum(rows);
      else if (def.kind === 'avg') {
        const unique = new Map(rows.map((r) => [`${r.start}|${r.value}`, r.value]));
        value = [...unique.values()].reduce((a, b) => a + b, 0) / unique.size;
      } else value = rows[rows.length - 1].value;
      upsert(day, metric, value);
    }
  }
}
