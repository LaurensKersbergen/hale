import { INTENSITY_DAILY, METRICS, NIGHT_VALUES, SLEEP_DAILY, SLEEP_STAGE } from './metrics.js';
import { addDays, dayStartLocal, localDay } from './time.js';
import { appliesTo, listPriorities, preference } from './priorities.js';

// The one rule for day values whose detail retention has removed: such a value is frozen. It
// is listed in frozen_daily by day and metric. Its readings are gone, so it can no longer be
// worked out. It is never computed again, overwritten or deleted, and no reading is stored
// for it. Everything that writes day values or stores readings asks here.
//
// Freezing is per day value, not per date: an old day without a frozen value takes readings
// and gets its day values like any other day. Returns (day, metric) => true when frozen.
export function frozenValues(db) {
  if (!db.get('SELECT 1 AS yes FROM frozen_daily LIMIT 1')) return () => false;
  return (day, metric) => Boolean(db.get('SELECT 1 AS yes FROM frozen_daily WHERE day = ? AND metric = ?', day, metric));
}

// The day values a reading of this metric feeds, by name.
export const dayValuesOf = (metric) => (metric === 'sleep' ? SLEEP_DAILY : metric === 'heart_rate' ? [...INTENSITY_DAILY, 'heart_minutes'] : METRICS[metric] ? [metric] : []);

// Sum of an additive metric where several devices may have recorded the same
// activity (iPhone and Apple Watch both count steps). At every instant only one
// sample counts: the preferred source (pref, from the priorities table, when there is one,
// else the ingest prio), then the highest rate.
export const dedupedSum = (samples) => dedupedPieces(samples).reduce((total, p) => total + p.amount, 0);

// The same merge as dedupedSum, as the pieces it adds up: { from, to, amount, tz, day } for
// every stretch of time, taken from the one sample that counts there. The hour buckets of a
// day are made from these, so they add up to the day value.
export function dedupedPieces(samples) {
  const pieces = [];
  if (samples.length === 0) return pieces;
  const items = samples
    .map((s) => {
      const dur = Math.max(s.end - s.start, 1);
      return { s: s.start, e: s.start + dur, rate: s.value / dur, prio: s.pref ?? (s.prio || 0), tz: s.tz, day: s.day };
    })
    .sort((a, b) => a.s - b.s);
  const points = [...new Set(items.flatMap((i) => [i.s, i.e]))].sort((a, b) => a - b);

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
    if (best) pieces.push({ from, to, amount: best.rate * (to - from), tz: best.tz, day: best.day });
  }
  return pieces;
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

// Sleep in the daytime, as a day value of its own. It stays part of sleep_min as well: the
// briefing reads that total and must not change because a nap is now told apart.
export const NAP_DAILY = 'sleep_nap_min';

// Core (light) sleep, as the source staged it. Sleep a source did not stage is in sleep_min only,
// so this can be less than sleep_min - deep - REM. Like the nap it is in none of the default
// tables, so those keep their columns.
export const CORE_DAILY = 'sleep_core_min';

// The night without its naps, which is what "last night" means. sleep_min has the naps as well.
export const NIGHT_DAILY = 'sleep_night_min';

const NAP_FROM = 9 * 3600;
const NAP_UNTIL = 20 * 3600;
const NAP_SHORTER_THAN = 3 * 3600;

const ASLEEP = [SLEEP_STAGE.asleep, SLEEP_STAGE.core, SLEEP_STAGE.deep, SLEEP_STAGE.rem];
const STAGED = [SLEEP_STAGE.core, SLEEP_STAGE.deep, SLEEP_STAGE.rem];

// Two trackers that record the same night disagree in the details, and merging them counts
// minutes that one of them saw as awake as sleep. So a night comes from one source: one that
// reports sleep stages before one that does not, then the Apple Watch, then the most sleep.
// A source the user prefers (pref) is taken before all of those. Two devices can share a name:
// the one that is preferred is then a source of its own.
function oneSource(samples) {
  const sources = new Map();
  for (const s of samples) {
    const key = `${rankIn(s)}\u0000${s.source}`;
    if (!sources.has(key)) sources.set(key, []);
    sources.get(key).push(s);
  }
  if (sources.size < 2) return samples;
  const ranked = [...sources.values()]
    .map((own) => ({
      own,
      pref: Math.max(...own.map((s) => s.pref ?? 0)),
      staged: own.some((s) => STAGED.includes(s.value)) ? 1 : 0,
      prio: Math.max(...own.map((s) => s.prio || 0)),
      asleep: unionSeconds(own.filter((s) => ASLEEP.includes(s.value)).map((s) => [s.start, s.end])),
    }))
    .sort((a, b) => b.pref - a.pref || b.staged - a.staged || b.prio - a.prio || b.asleep - a.asleep);
  // When no source recorded sleep itself, the time in bed from all of them is the estimate.
  return ranked[0].asleep > 0 ? ranked[0].own : samples;
}

// The blocks of sleep in the samples that count towards one day: the main block, and which of
// the others are naps. A nap is a block other than the main one that starts and ends between
// 09:00 and 20:00 local time on one day and is shorter than three hours. A night cut in two
// by an hour awake is not a nap: its second half starts before 09:00.
function sleepBlocks(all) {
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
  const clock = (t) => (((t + tz * 60) % 86400) + 86400) % 86400;
  const isNap = (b) => b !== main && b[1] - b[0] < NAP_SHORTER_THAN && clock(b[0]) >= NAP_FROM && clock(b[1]) <= NAP_UNTIL && clock(b[1]) > clock(b[0]);
  // Seconds of nap per calendar day. Sleep that starts after 18:00 counts towards the next
  // day, so a nap between 18:00 and 20:00 sits among the samples of the day after its own.
  const naps = new Map();
  for (const b of blocks.filter(isNap)) {
    const own = localDay(b[0], tz);
    naps.set(own, (naps.get(own) || 0) + asleepIn(b));
  }
  return { by, asleep, main, tz, naps };
}

// Minutes of nap per calendar day in the sleep samples that count towards one day.
export function napsByDay(all) {
  const found = all.length ? sleepBlocks(all) : null;
  return new Map([...(found?.naps ?? [])].map(([day, seconds]) => [day, seconds / 60]));
}

// One night of sleep from raw stage samples. Overlapping samples are merged by taking the
// union of time, never the sum. The nap value holds the naps taken on this calendar day; an
// evening nap of the day before is in sleep_min here, as it always was, but is a nap of its
// own day (napsByDay).
export function summarizeNight(day, all) {
  const found = sleepBlocks(all);
  if (!found) return null;
  const { by, asleep, main, tz, naps } = found;
  const midnight = dayStartLocal(day);
  const napSeconds = naps.get(day) || 0;
  const allNaps = [...naps.values()].reduce((a, b) => a + b, 0);
  const awake = by([SLEEP_STAGE.awake]).map(([a, b]) => [Math.max(a, main[0]), Math.min(b, main[1])]).filter(([a, b]) => b > a);

  return {
    sleep_min: unionSeconds(asleep) / 60,
    [NIGHT_DAILY]: (unionSeconds(asleep) - allNaps) / 60,
    sleep_deep_min: unionSeconds(by([SLEEP_STAGE.deep])) / 60,
    sleep_rem_min: unionSeconds(by([SLEEP_STAGE.rem])) / 60,
    [CORE_DAILY]: unionSeconds(by([SLEEP_STAGE.core])) / 60,
    sleep_awake_min: unionSeconds(awake) / 60,
    sleep_onset: (main[0] + tz * 60 - midnight) / 60,
    sleep_wake: (main[1] + tz * 60 - midnight) / 60,
    // Only a day with a nap has this value: no value means no nap, not a nap of zero minutes.
    ...(napSeconds > 0 ? { [NAP_DAILY]: napSeconds / 60 } : {}),
  };
}

// How much a sample is wanted, higher is better: the configured preference first, the ingest
// prio as the tie-breaker. The archive merge in read.js must agree with the daily totals here.
export const samplePref = (prefs, metric, r) => (1e6 - preference(prefs, metric, r)) * 10 + Math.min(r.prio || 0, 9);
// The configured preference in a pref, without the tie-breaker.
const rankIn = (r) => Math.floor((r.pref ?? 0) / 10);

// The samples of one metric on one day. With priorities that apply, each sample also carries
// pref (higher is better): the configured preference first, the ingest prio as the tie-breaker.
function dayRows(db, metric, day, prefs) {
  if (!appliesTo(prefs, metric)) return db.all('SELECT start, end, tz, value, prio, source FROM samples INDEXED BY samples_day WHERE metric = ? AND day = ? ORDER BY start', metric, day);
  const rows = db.all(
    `SELECT s.start, s.end, s.tz, s.value, s.prio, s.source, so.provider, so.name, so.device_type, so.device_model
     FROM samples AS s INDEXED BY samples_day LEFT JOIN sources so ON so.id = s.source_id
     WHERE s.metric = ? AND s.day = ? ORDER BY s.start`,
    metric, day,
  );
  for (const r of rows) r.pref = samplePref(prefs, metric, r);
  return rows;
}

// Averages and last readings have no overlap to settle, so with a preference only the
// preferred source's readings are used.
function preferred(rows) {
  if (!rows.length || rows[0].pref === undefined) return rows;
  const top = Math.max(...rows.map(rankIn));
  return rows.filter((r) => rankIn(r) === top);
}

// The readings of one source: the preferred one, and when the user has no preference the one
// with the most readings. Two devices averaged together would count the same moment twice, also
// when they share a name and the user prefers one of them.
export function oneSourceOf(metric, rows, prefs) {
  const bySource = new Map();
  const ranks = new Map();
  for (const r of rows) {
    const device = `${r.provider ?? ''}\u0000${r.source}\u0000${r.device_type}\u0000${r.device_model}`;
    if (!ranks.has(device)) ranks.set(device, preference(prefs, metric, r));
    const rank = ranks.get(device);
    const key = `${r.provider ?? ''}\u0000${r.source}\u0000${rank}`;
    if (!bySource.has(key)) bySource.set(key, { rows: [], rank });
    bySource.get(key).rows.push(r);
  }
  return [...bySource.values()].sort((a, b) => a.rank - b.rank || b.rows.length - a.rows.length)[0].rows;
}

// When the person was asleep in the night that ended on a day: { main, asleep } in epoch
// seconds, or null. Time in bed is not sleep, and a nap is not a night.
function nightOf(db, day, prefs) {
  const rows = dayRows(db, 'sleep', day, prefs);
  const found = rows.length ? sleepBlocks(rows) : null;
  if (!found || found.by(ASLEEP).length === 0 || found.main[1] - found.main[0] < NAP_SHORTER_THAN) return null;
  return { main: found.main, asleep: mergeIntervals(found.asleep) };
}

// A few heartbeats just before waking are not the heart rate of a night.
const LEAST_HEART_READINGS = 5;

// The average of the readings taken while asleep, from one source, or null when there are none.
// Time awake in the night is left out.
function nightValue(db, metric, night, prefs) {
  if (!night) return null;
  const from = NIGHT_VALUES[metric];
  const heart = from === 'heart_rate';
  const [start, end] = night.main;
  const rows = db
    .all(
      `SELECT s.start, s.end, s.value, s.source, so.provider, so.name, so.device_type, so.device_model
       FROM samples AS s LEFT JOIN sources so ON so.id = s.source_id
       WHERE s.metric = ? AND s.start >= ? AND s.start <= ? AND s.unit IS NULL`,
      // One reading can stand for the whole night and begin before it, like wrist temperature.
      from, heart ? start : start - 12 * 3600, end,
    )
    .filter((r) => night.asleep.some(([a, b]) => r.start <= b && r.end >= a));
  if (rows.length < (heart ? LEAST_HEART_READINGS : 1)) return null;
  const own = oneSourceOf(from, rows, prefs);
  if (heart && own.length < LEAST_HEART_READINGS) return null;
  return own.reduce((sum, r) => sum + r.value, 0) / own.length;
}

// Every day value to work out again. Sleep that changed moves the edges of the night, so what was
// measured in it is averaged again; a reading in the evening belongs to the day of waking up.
function withNights(touched) {
  const out = new Map([...touched].filter(([metric]) => METRICS[metric]).map(([metric, days]) => [metric, new Set(days)]));
  const add = (metric, day) => {
    if (!out.has(metric)) out.set(metric, new Set());
    out.get(metric).add(day);
  };
  for (const [metric, from] of Object.entries(NIGHT_VALUES)) {
    for (const day of touched.get('sleep') ?? []) add(metric, day);
    for (const day of touched.get(from) ?? []) add(metric, day), add(metric, addDays(day, 1));
  }
  return out;
}

// Rebuilds the per-day values for every (metric, day) touched by an ingest. Frozen day values
// are left as they are (frozenValues). heart_rate and the other kinds in NIGHT_VALUES may be
// among the touched ones: they have a value for the night only.
export function recompute(db, touched) {
  const prefs = listPriorities(db);
  const frozen = frozenValues(db);
  const upsert = (day, metric, value, night = 0) =>
    frozen(day, metric) ||
    db.run(
      'INSERT INTO daily (day, metric, value, night) VALUES (?, ?, ?, ?) ON CONFLICT(day, metric) DO UPDATE SET value = excluded.value, night = excluded.night',
      day,
      metric,
      value,
      night,
    );
  const remove = (day, metric) => frozen(day, metric) || db.run('DELETE FROM daily WHERE day = ? AND metric = ?', day, metric);

  const nights = new Map();
  const night = (day) => {
    if (!nights.has(day)) nights.set(day, nightOf(db, day, prefs));
    return nights.get(day);
  };

  for (const [metric, days] of withNights(touched)) {
    const def = METRICS[metric];
    if (def?.kind === 'sleep') {
      const rowsOf = new Map();
      const rows = (day) => {
        if (!rowsOf.has(day)) rowsOf.set(day, dayRows(db, metric, day, prefs));
        return rowsOf.get(day);
      };
      // The naps of a calendar day are among the samples of that day and, for a nap after
      // 18:00, of the next. So the day before a touched day gets its nap value again too.
      const napDays = new Set();
      for (const day of days) {
        napDays.add(day).add(addDays(day, -1));
        const made = rows(day).length ? summarizeNight(day, rows(day)) : null;
        for (const key of SLEEP_DAILY) {
          if (made) upsert(day, key, made[key]);
          else remove(day, key);
        }
        // A night frozen before these two were day values has none that could be marked frozen.
        // Its readings are gone, or half gone while retention runs, so it goes by the total.
        if (frozen(day, 'sleep_min')) continue;
        for (const key of [CORE_DAILY, NIGHT_DAILY]) {
          if (made) upsert(day, key, made[key]);
          else remove(day, key);
        }
      }
      for (const day of napDays) {
        if (frozen(day, NAP_DAILY)) continue;
        const minutes = (napsByDay(rows(day)).get(day) || 0) + (napsByDay(rows(addDays(day, 1))).get(day) || 0);
        if (minutes > 0) upsert(day, NAP_DAILY, minutes);
        else remove(day, NAP_DAILY);
      }
      continue;
    }
    for (const day of days) {
      if (frozen(day, metric)) continue;
      const asleep = metric in NIGHT_VALUES ? nightValue(db, metric, night(day), prefs) : null;
      if (asleep != null) {
        upsert(day, metric, asleep, 1);
        continue;
      }
      if (!def) {
        remove(day, metric);
        continue;
      }
      let rows = dayRows(db, metric, day, prefs);
      if (def.kind !== 'sum') rows = preferred(rows);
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

// Recomputes the day values of some pillar metrics after the priorities changed. Only days
// where more than one source reported can come out differently. Returns how many days it did.
export function recomputeFor(db, metrics) {
  const wanted = [...new Set(metrics)].filter((m) => METRICS[m] || Object.values(NIGHT_VALUES).includes(m));
  if (wanted.length === 0) return 0;
  const touched = new Map();
  let days = 0;
  db.tx(() => {
    for (const metric of wanted) {
      const rows = db.all(
        `SELECT day FROM samples INDEXED BY samples_day WHERE metric = ? GROUP BY day
         HAVING COUNT(DISTINCT source || '|' || COALESCE(source_id, 0)) > 1`,
        metric,
      );
      if (rows.length) touched.set(metric, new Set(rows.map((r) => r.day)));
      days += rows.length;
    }
    recompute(db, touched);
  });
  return days;
}

// Naps exist as a day value since version 2.3. For the nights that were already stored they
// are worked out once, in slices; the other sleep values come out as they were. Level 2 is
// the nap on its own calendar day, level 3 adds core sleep, level 4 the night without its naps
// and what was measured during it (NIGHT_VALUES). Day values that retention has frozen in the meantime are
// skipped by recompute, so this can share the server with a retention run.
export const NAPS_LEVEL = 4;
export function* napBackfillSteps(db, slice = 40) {
  if (db.getSetting('derived_naps', 0) >= NAPS_LEVEL) return;
  // The newest first: those are the ones people look at.
  const days = db.all("SELECT DISTINCT day FROM samples INDEXED BY samples_day WHERE metric = 'sleep' ORDER BY day DESC").map((r) => r.day);
  for (let i = 0; i < days.length; i += slice) {
    const part = days.slice(i, i + slice);
    db.tx(() => recompute(db, new Map([['sleep', new Set(part)]])));
    yield part.length;
  }
  db.setSetting('derived_naps', NAPS_LEVEL);
}
