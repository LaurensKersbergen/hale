import { PILLAR_KINDS, metric as kindOf, metricName } from '../public/metrics.js';
import { DAILY_METRICS, LOAD_TYPES, METRICS, NIGHT_VALUES, SLEEP_DAILY, SLEEP_STAGE } from './metrics.js';
import { addDays, dayDiff, dayStartLocal, hhmm, weekdayIndex } from './time.js';
import { clampDays, display, metricsTable, nightsOnly, ownDays, requestedDay, today } from './query.js';
import { headlines } from './headlines.js';
import { getProfile } from './intensity.js';
import { LOAD_DAILY } from './load.js';
import { KNOWN_TYPES, listTypes } from './registry.js';
import { syncStatus } from './archive.js';
import { CORE_DAILY, NAP_DAILY, NIGHT_DAILY, dedupedPieces, samplePref } from './aggregate.js';
import { listPriorities, preference } from './priorities.js';

// What the agents read, shared by the MCP tools and the REST endpoints: the kinds that have
// data, any kind over any range in any bucket, nights of sleep, and who delivered what.

export const MAX_ROWS = 2000;
// A range with more readings than this for one metric is refused in a bucket below a day, so
// one request cannot pull the whole archive into memory.
const MAX_READINGS = 400000;
const MAX_METRICS = 12;
const BUCKETS = ['raw', '5min', '15min', 'hour', 'day', 'week', 'month'];
const STEP = { raw: 1, '5min': 300, '15min': 900, hour: 3600 };
// An event carries its details as JSON, so fewer of them fit in one answer than rows of numbers.
export const MAX_EVENTS = 500;
// One event can carry 256 KB of details, so the count alone does not bound an answer. The
// details of one answer together stay under this many bytes. When they would not, details
// larger than EVENT_DETAILS_BYTES are cut to their first EVENT_DETAILS_CHARS characters (at
// most that many bytes), and if that is still too much the oldest events are left out.
export const EVENTS_BUDGET_BYTES = 256 * 1024;
export const EVENT_DETAILS_BYTES = 4000;
const EVENT_DETAILS_CHARS = 1000;
// What one answer to an assistant may hold. Claude Code keeps the first 50,000 characters or
// 25,000 tokens of a tool's answer in the conversation, and rows of numbers take about a token
// per two characters. The REST endpoints have limits of their own (MAX_ROWS, MAX_EVENTS).
export const ANSWER_CHARS = 48_000;
// Every day value Hale computes. The nap, core sleep and the night without naps are in none of the default tables:
// asking for them by name, or /api/sleep, shows them.
const DAY_VALUES = [...DAILY_METRICS, NAP_DAILY, CORE_DAILY, NIGHT_DAILY, ...LOAD_DAILY];
const SOURCES_HELP = 'source must be best, all or the name of a provider';

const iso = (t) => (t == null ? null : new Date(t * 1000).toISOString().slice(0, 16) + 'Z');
const local = (t, tz, length = 16) => new Date((t + tz * 60) * 1000).toISOString().slice(0, length).replace('T', ' ');
// As precise as the kind is worth reading, whatever the bucket: 57 ms is never 57.25 ms in another
// answer. Parts of a day that adds up keep two decimals, so that together they are that day.
const roundFor = (metric, type, bucket) => {
  const digits = type?.agg === 'sum' && bucket in STEP ? 2 : kindOf(metric, type).exact;
  return (v) => Number(v.toFixed(digits));
};

function csvCell(v) {
  const s = v == null ? '' : String(v);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}
const csvLine = (columns, row) => columns.map((c) => csvCell(row[c])).join(',');
export const csv = (columns, rows) => [columns.join(','), ...rows.map((r) => csvLine(columns, r))].join('\n');

// The rows of a table that fit in one answer, from the start or, with newest, from the end.
// The columns and the lines around the table come out of the same room. At least one row is
// kept, cut when it is too long by itself.
export function fitRows(columns, rows, { newest = false, around = 1500 } = {}) {
  let room = ANSWER_CHARS - around - columns.join(',').length;
  const kept = [];
  for (const row of newest ? [...rows].reverse() : rows) {
    const line = csvLine(columns, row);
    if (kept.length > 0 && line.length + 1 > room) break;
    kept.push(line.length > room ? `${line.slice(0, room)} ...[cut]` : line);
    room -= line.length + 1;
  }
  if (newest) kept.reverse();
  return { text: [columns.join(','), ...kept].join('\n'), shown: kept.length };
}
// The line under a list that was cut to its newest rows. dayOf gives the day of a row.
function olderLeftOut(what, rows, shown, dayOf) {
  if (shown === rows.length) return [];
  const first = dayOf(rows[rows.length - shown]);
  const before = dayOf(rows[rows.length - shown - 1]);
  return [`Showing the newest ${shown} of ${rows.length} ${what}, from ${first} on. To see the earlier ones, ask again with to ${before}.`];
}

// --- the kinds that have data -------------------------------------------------------------

export function metricTypes(db) {
  const providers = new Map();
  for (const r of db.all('SELECT c.metric, so.provider FROM reading_counts c LEFT JOIN sources so ON so.id = c.source_id')) {
    if (!providers.has(r.metric)) providers.set(r.metric, new Set());
    providers.get(r.metric).add(r.provider || 'unknown');
  }
  const list = listTypes(db);
  // A pillar can stand on day values alone: exercise minutes counted from heart rate, or a resting
  // heart rate only the provider worked out. It is a kind with a number like the others.
  const pillars = [...KNOWN_TYPES, ...LOAD_TYPES].filter((t) => PILLAR_KINDS.includes(t.code) && !list.some((l) => l.code === t.code));
  const lead = headlines(db, [...list.map((t) => ({ ...t, last_day: t.last })), ...pillars], (code, from, to) => dayValues(db, code, from, to));
  const bare = pillars.filter((t) => lead.has(t.code)).map((t) => ({ ...t, readings: 0, ...(LOAD_DAILY.includes(t.code) ? loadSpan(db) : { first: null, last: null }) }));
  return [...list, ...bare].map((t) => ({
    code: t.code,
    name: metricName(t.code),
    unit: t.unit,
    agg: t.agg,
    category: t.category,
    first_day: t.first,
    last_day: t.last,
    readings: t.readings,
    providers: [...(providers.get(t.code) || [])].sort(),
    headline: lead.get(t.code) ?? null,
  }));
}

// The days there is heart rate for, and so strain and cardio load.
const loadSpan = (db) => db.get('SELECT MIN(day) AS first, MAX(day) AS last FROM heart_minutes');

// The values per day of one kind from its best source, as get_metrics gives them.
function dayValues(db, code, from, to) {
  return readings(db, { metrics: [code], from, to }).rows.filter((r) => typeof r[code] === 'number').map((r) => ({ day: r.day, value: r[code] }));
}

export function metricTypesText(db) {
  const list = metricTypes(db);
  if (list.length === 0) return 'No readings yet.';
  const rows = list.map((t) => ({ ...t, providers: t.providers.join('+'), headline: t.headline?.text }));
  return `${csv(['code', 'name', 'unit', 'agg', 'category', 'first_day', 'last_day', 'readings', 'providers', 'headline'], rows)}\n(agg is how readings add up to a day: sum, avg, max, min or last. headline is the number to give for a kind, with the period it covers; the briefing and the Olna page give the same one.)`;
}

// --- ranges ---------------------------------------------------------------------------------

export function range(db, a, fallbackDays) {
  if ((a.from ?? '') !== '' || (a.to ?? '') !== '') {
    const to = requestedDay(db, a.to, 'to');
    const from = (a.from ?? '') === '' ? addDays(to, -(fallbackDays - 1)) : requestedDay(db, a.from, 'from');
    if (from > to) throw new RangeError(`from must not be after to: ${from} is after ${to}`);
    if (dayDiff(to, from) > 3660) throw new RangeError('The range is limited to 10 years.');
    return { from, to };
  }
  const to = requestedDay(db, a.end, 'end');
  return { from: addDays(to, -(clampDays(a.days, fallbackDays) - 1)), to };
}

// --- readings -------------------------------------------------------------------------------

const typesOf = (db) => new Map([...db.all('SELECT code, unit, agg FROM metric_types'), ...LOAD_TYPES].map((t) => [t.code, t]));
const unitOfPillar = (code) => (code === 'sleep_onset' || code === 'sleep_wake' ? 'HH:MM' : code.startsWith('sleep_') || code.startsWith('intensity_') ? 'min' : null);

// The bucket a reading falls in, as a sortable label.
function bucketKey(bucket, s) {
  if (bucket === 'day') return s.day;
  if (bucket === 'week') return addDays(s.day, -weekdayIndex(s.day));
  if (bucket === 'month') return s.day.slice(0, 7);
  const t = s.start + s.tz * 60;
  const step = STEP[bucket];
  return new Date(Math.floor(t / step) * step * 1000).toISOString().slice(0, bucket === 'raw' ? 19 : 16).replace('T', ' ');
}

// Readings of one bucket become one value, the way the kind says.
function cell() {
  return { sum: 0, n: 0, max: -Infinity, min: Infinity, last: 0, at: -Infinity };
}
function take(c, value, at) {
  c.sum += value;
  c.n++;
  c.max = Math.max(c.max, value);
  c.min = Math.min(c.min, value);
  if (at >= c.at) [c.last, c.at] = [value, at];
}
// The same for the readings of one source on one day that the database added up (dayGroups).
function takeGroup(c, g) {
  c.sum += g.sum;
  c.n += g.n;
  c.max = Math.max(c.max, g.max);
  c.min = Math.min(c.min, g.min);
  if (g.at >= c.at) [c.last, c.at] = [g.last, g.at];
}
const settle = (c, agg) => (agg === 'avg' ? c.sum / c.n : c[agg]);

// Names the sources in a result so each gets a column of its own: the provider, or the
// provider and device when one provider has several.
function labeller(sources) {
  const perProvider = new Map();
  for (const s of sources.values()) perProvider.set(s.provider || 'unknown', (perProvider.get(s.provider || 'unknown') || 0) + 1);
  const taken = new Set();
  const labels = new Map();
  for (const [id, s] of sources) {
    const provider = s.provider || 'unknown';
    let label = perProvider.get(provider) > 1 ? `${provider}:${s.name || s.device_type || id}` : provider;
    if (taken.has(label)) label += `#${id}`;
    taken.add(label);
    labels.set(id, label);
  }
  return labels;
}

// Chooses one source for each day: the preferred one, then the one the ingest ranked higher,
// then the one with more readings.
function bestPerDay(rows, metric, prefs) {
  const byDay = new Map();
  for (const r of rows) {
    if (!byDay.has(r.day)) byDay.set(r.day, new Map());
    const own = byDay.get(r.day);
    if (!own.has(r.source_id)) own.set(r.source_id, { id: r.source_id, rank: preference(prefs, metric, r), prio: 0, n: 0 });
    const o = own.get(r.source_id);
    o.prio = Math.max(o.prio, r.prio || 0);
    o.n += r.n ?? 1;
  }
  const chosen = new Map();
  for (const [day, own] of byDay) {
    chosen.set(day, [...own.values()].sort((a, b) => a.rank - b.rank || b.prio - a.prio || b.n - a.n || a.id - b.id)[0].id);
  }
  return rows.filter((r) => chosen.get(r.day) === r.source_id);
}

// Readings of an additive kind as the pieces of the merge: one reading per stretch of time,
// valued for that stretch only.
function mergedPieces(rows, metric, prefs) {
  const byDay = new Map();
  for (const r of rows) {
    const pref = samplePref(prefs, metric, r);
    if (!byDay.has(r.day)) byDay.set(r.day, []);
    byDay.get(r.day).push({ ...r, pref });
  }
  const out = [];
  for (const [day, own] of byDay) {
    for (const p of dedupedPieces(own)) out.push({ start: p.from, end: p.to, tz: p.tz, day, value: p.amount, source_id: 0 });
  }
  return out;
}

// The readings of one kind added up per source and day by the database. A day value or a
// longer one needs no more than this, so years of heart rate never pass through memory.
function dayGroups(db, metric, agg, from, to) {
  const where = 'metric = ? AND day >= ? AND day <= ? AND unit IS NULL';
  const groups = db.all(
    `SELECT g.*, so.provider, so.name, so.device_type, so.device_model FROM (
       SELECT day, source_id, COUNT(*) AS n, SUM(value) AS sum, MAX(value) AS max, MIN(value) AS min, MAX(prio) AS prio, MAX(start) AS at
       FROM samples INDEXED BY samples_day WHERE ${where} GROUP BY day, source_id
     ) AS g LEFT JOIN sources so ON so.id = g.source_id ORDER BY g.day, g.source_id`,
    metric, from, to,
  );
  if (agg === 'last') {
    // With a single MAX() SQLite takes the other columns from the row that holds it.
    const last = new Map(
      db.all(`SELECT day, source_id, value, MAX(start) AS at FROM samples INDEXED BY samples_day WHERE ${where} GROUP BY day, source_id`, metric, from, to).map((r) => [`${r.day} ${r.source_id}`, r.value]),
    );
    for (const g of groups) g.last = last.get(`${g.day} ${g.source_id}`);
  }
  const otherUnit = db.get('SELECT COUNT(*) AS n FROM samples INDEXED BY samples_day WHERE metric = ? AND day >= ? AND day <= ? AND unit IS NOT NULL', metric, from, to).n;
  return { groups, otherUnit };
}

// Codes that look like one that does not exist.
function similar(code, known) {
  const plain = (c) => c.toLowerCase().replace(/[^a-z0-9]/g, '');
  const asked = plain(code);
  const close = asked.length < 3 ? [] : known.filter((k) => plain(k).includes(asked) || asked.includes(plain(k)));
  return close.length ? ` Did you mean ${close.slice(0, 5).join(' or ')}?` : '';
}

function checkArgs(db, a) {
  const bucket = a.bucket ?? a.group ?? 'day';
  if (!BUCKETS.includes(bucket)) throw new RangeError(`bucket must be one of ${BUCKETS.join(', ')}`);
  const source = a.source ?? 'best';
  if (typeof source !== 'string' || source === '') throw new RangeError(SOURCES_HELP);
  const computedBy = a.computed_by ?? 'hale';
  if (!['hale', 'provider'].includes(computedBy)) throw new RangeError('computed_by must be hale or provider');
  if (computedBy === 'provider' && bucket !== 'day') throw new RangeError('computed_by provider has day values only: use bucket day');
  if (!['best', 'all'].includes(source) && !db.get('SELECT 1 AS ok FROM sources WHERE LOWER(provider) = LOWER(?)', source)) {
    const known = db.all('SELECT DISTINCT provider FROM sources ORDER BY provider').map((r) => r.provider);
    throw new RangeError(`${SOURCES_HELP}. Providers here: ${known.join(', ') || 'none yet'}`);
  }
  const asked = a.metrics != null && a.metrics.length > 0;
  if (asked && (!Array.isArray(a.metrics) || a.metrics.some((m) => typeof m !== 'string'))) throw new RangeError('metrics must be a list of metric codes');
  if (asked && a.metrics.length > MAX_METRICS) throw new RangeError(`At most ${MAX_METRICS} metrics per request.`);
  return { bucket, source, computedBy, metrics: asked ? [...new Set(a.metrics)] : bucket in STEP ? DAILY_METRICS.filter((m) => !m.startsWith('sleep_')) : DAILY_METRICS };
}

// One table of readings, any kinds, any bucket. Returns { from, to, bucket, source, computed_by,
// units, columns, rows, total_rows, capped, left_out }.
export function readings(db, a = {}) {
  const { bucket, source, computedBy, metrics } = checkArgs(db, a);
  const { from, to } = range(db, a, bucket in STEP ? (bucket === 'hour' ? 3 : 1) : 14);
  const prefs = listPriorities(db);
  const types = typesOf(db);
  const out = new Map();
  const columns = [];
  const units = {};
  let leftOut = 0;
  const put = (key, column, value) => {
    if (!out.has(key)) out.set(key, {});
    out.get(key)[column] = value;
  };
  const addColumn = (c) => columns.includes(c) || columns.push(c);

  for (const metric of metrics) {
    if (computedBy === 'provider') {
      units[metric] = '';
      providerDay(db, metric, from, to, source, prefs, units, addColumn, put);
      continue;
    }
    const pillar = DAY_VALUES.includes(metric);
    const type = types.get(metric) || (pillar ? { code: metric, unit: unitOfPillar(metric), agg: metric.startsWith('intensity_') ? 'sum' : 'avg' } : null);
    if (!type) throw new RangeError(`Unknown metric "${metric}".${similar(metric, [...new Set([...types.keys(), ...DAY_VALUES])])} list_metrics shows the kinds that have data.`);
    units[metric] = type.unit;
    // The day values Hale computed for the pillars (steps, sleep_min, ...) are what the briefing
    // reads, so a day or longer bucket of the best source comes from them.
    if (pillar && source === 'best' && !(bucket in STEP)) {
      addColumn(metric);
      const acc = new Map();
      for (const r of ownDays(db, metric, from, to)) {
        const key = bucketKey(bucket, { day: r.day });
        if (!acc.has(key)) acc.set(key, cell());
        take(acc.get(key), r.value, Date.parse(r.day + 'T00:00:00Z'));
      }
      for (const [key, c] of acc) put(key, metric, display(metric, settle(c, type.agg)));
      continue;
    }
    if (LOAD_DAILY.includes(metric)) throw new RangeError(`${metric} is a day value Olna computes from heart rate: ask for it with source best and a bucket of a day or longer.`);
    if (metric.startsWith('sleep_')) throw new RangeError(`${metric} is a day value Olna computes: ask for it with source best and a bucket of a day or longer. get_sleep shows nights.`);
    if (metric === 'sleep' && !(bucket in STEP)) throw new RangeError('sleep holds the stages of each period. Use get_sleep for nights, or a bucket of raw to hour.');

    const grouped = !(bucket in STEP);
    const { groups, otherUnit } = grouped ? dayGroups(db, metric, type.agg, from, to) : {};
    const rows = grouped ? groups : db.all(
      `SELECT s.start, s.end, s.tz, s.day, s.value, s.prio, s.unit, s.source_id, so.provider, so.name, so.device_type, so.device_model
       FROM samples AS s INDEXED BY samples_day LEFT JOIN sources so ON so.id = s.source_id
       WHERE s.metric = ? AND s.day >= ? AND s.day <= ? ORDER BY s.start LIMIT ?`,
      metric, from, to, MAX_READINGS + 1,
    );
    if (!grouped && rows.length > MAX_READINGS) throw new RangeError(`More than ${MAX_READINGS} readings of ${metric} in this range. Use a shorter range, or a bucket of day, week or month.`);
    // A reading in another unit than its kind cannot be added to the others.
    const sameUnit = grouped ? rows : rows.filter((r) => r.unit == null);
    leftOut += grouped ? otherUnit : rows.length - sameUnit.length;
    let use = sameUnit;
    // Breathing rate and the like: a day has the average of the night that ended on it, when there
    // is one. The days without come from their readings.
    if (grouped && source === 'best' && metric in NIGHT_VALUES) {
      addColumn(metric);
      const byDay = new Map(bestPerDay(use, metric, prefs).map((g) => [g.day, { day: g.day, value: settle({ ...g, last: g.last }, type.agg), night: 0 }]));
      for (const r of ownDays(db, metric, from, to)) byDay.set(r.day, r);
      const acc = new Map();
      for (const r of nightsOnly(db, metric, [...byDay.values()].sort((a, b) => (a.day < b.day ? -1 : 1)), from, to)) {
        const key = bucketKey(bucket, { day: r.day });
        if (!acc.has(key)) acc.set(key, cell());
        take(acc.get(key), r.value, Date.parse(r.day));
      }
      for (const [key, c] of acc) put(key, metric, roundFor(metric, type, bucket)(settle(c, type.agg)));
      continue;
    }
    // Additive kinds below a day are cut from the same merge as the day value: each instant
    // counts once, from the preferred source recording it, so the hours add up to the day.
    const merged = source === 'best' && type.agg === 'sum' && bucket in STEP;
    if (merged) use = mergedPieces(use, metric, prefs);
    else if (source === 'best') use = bestPerDay(use, metric, prefs);
    else if (source !== 'all') use = use.filter((r) => (r.provider ?? '').toLowerCase() === source.toLowerCase());

    const labels = labeller(new Map(use.map((r) => [r.source_id, r])));
    const acc = new Map();
    for (const r of use) {
      const column = source === 'all' ? `${metric}@${labels.get(r.source_id)}` : metric;
      const key = bucketKey(bucket, r);
      if (!acc.has(column)) acc.set(column, new Map());
      if (!acc.get(column).has(key)) acc.get(column).set(key, cell());
      if (grouped) takeGroup(acc.get(column).get(key), r);
      else take(acc.get(column).get(key), r.value, r.start);
    }
    if (acc.size === 0 && source !== 'all') addColumn(metric);
    for (const column of [...acc.keys()].sort()) {
      addColumn(column);
      for (const [key, c] of acc.get(column)) put(key, column, roundFor(metric, type, bucket)(settle(c, type.agg)));
    }
  }

  const keys = [...out.keys()].sort();
  const label = bucket in STEP ? 'time' : bucket;
  const all = keys.map((k) => ({ [label]: k, ...out.get(k) }));
  const rows = all.slice(0, MAX_ROWS);
  return { from, to, bucket, source, computed_by: computedBy, units, columns: [label, ...columns], rows, total_rows: all.length, capped: all.length > rows.length, left_out: leftOut };
}

// What a provider computed for a day (provider_daily). Never mixed with Hale's own values.
function providerDay(db, metric, from, to, source, prefs, units, addColumn, put) {
  const rows = db.all(
    `SELECT d.day, d.value, d.unit, d.source_id, so.provider, so.name, so.device_type, so.device_model
     FROM provider_daily d LEFT JOIN sources so ON so.id = d.source_id WHERE d.metric = ? AND d.day >= ? AND d.day <= ?`,
    metric, from, to,
  );
  for (const r of rows) if (r.unit && !units[metric]) units[metric] = r.unit;
  let use = rows;
  if (source === 'best') {
    use = [];
    const days = new Map();
    for (const r of rows) {
      const rank = preference(prefs, metric, r);
      const have = days.get(r.day);
      if (!have || rank < have.rank || (rank === have.rank && r.source_id < have.row.source_id)) days.set(r.day, { rank, row: r });
    }
    use = [...days.values()].map((d) => d.row);
  } else if (source !== 'all') use = rows.filter((r) => (r.provider ?? '').toLowerCase() === source.toLowerCase());
  const labels = labeller(new Map(use.map((r) => [r.source_id, r])));
  if (use.length === 0) addColumn(metric);
  for (const r of use.sort((a, b) => a.source_id - b.source_id)) {
    const column = source === 'all' ? `${metric}@${labels.get(r.source_id)}` : metric;
    addColumn(column);
    put(r.day, column, roundFor(metric)(r.value));
  }
}

const unitText = (units) => {
  const list = Object.entries(units).filter(([m, u]) => u && m !== 'sleep').map(([m, u]) => `${m} in ${u}`);
  return list.length ? `. Units: ${list.join(', ')}` : '';
};

// Under a table: the number that stands for each kind in it, so nobody has to work out another
// average from the rows, and a word about a day that is not over. Only for a table that reaches
// today: about March the rows are the answer.
function toldAs(db, t) {
  if (t.to !== today(db) || t.bucket in STEP || (t.source ?? 'best') !== 'best' || t.computed_by === 'provider') return [];
  const codes = t.columns.slice(1).filter((c) => !/^sleep_./.test(c) || c === 'sleep_min');
  const types = typesOf(db);
  const kinds = codes.map((code) => types.get(code) ?? { code, unit: unitOfPillar(code) ?? '', agg: code.startsWith('intensity_') ? 'sum' : 'avg' }).map((x) => ({ ...x, last_day: null }));
  const lead = headlines(db, kinds, (code, from, to) => dayValues(db, code, from, to));
  const adding = kinds.filter((x) => x.agg === 'sum' && t.rows.at(-1)?.[x.code] != null).map((x) => x.code);
  const open = adding.length && (t.bucket ?? t.group) === 'day' && t.rows.at(-1).day === t.to ? [`${t.to} is not over: ${adding.join(', ')} so far.`] : [];
  return [...open, ...(lead.size ? [`Headline numbers, the same as in the briefing: ${[...lead].map(([code, l]) => `${metricName(code)} ${l.text}`).join('; ')}.`] : [])];
}

// The days a kind has values for at all, for an answer that has none of it.
function whenElse(db, metric, computedBy) {
  if (LOAD_DAILY.includes(metric)) {
    const profile = getProfile(db);
    if (!profile.max_hr && !profile.birth_year) return `${metric} (needs a birth year or a maximum heart rate, which the user can enter in Olna under Settings)`;
    const span = loadSpan(db);
    return span.first == null ? `${metric} (needs heart rate, never received)` : `${metric} (has data from ${span.first} to ${span.last})`;
  }
  const [table, from] = computedBy === 'provider' ? ['provider_daily', ''] : DAY_VALUES.includes(metric) ? ['daily', ''] : ['samples', ' INDEXED BY samples_day'];
  const { first, last } = db.get(`SELECT (SELECT MIN(day) FROM ${table}${from} WHERE metric = ?) AS first, (SELECT MAX(day) FROM ${table}${from} WHERE metric = ?) AS last`, metric, metric);
  return first == null ? `${metric} (never received)` : `${metric} (has data from ${first} to ${last})`;
}
// The kinds that were asked for by name and have nothing in the range.
function missingText(db, a, columns, rows) {
  if (!Array.isArray(a.metrics) || a.metrics.length === 0) return [];
  const empty = [...new Set(a.metrics)].filter((m) => !columns.some((c) => (c === m || c.startsWith(`${m}@`)) && rows.some((r) => r[c] != null)));
  return empty.length ? [`Nothing in this range for ${empty.map((m) => whenElse(db, m, a.computed_by)).join(', ')}.`] : [];
}
function noReadings(db, a, from, to) {
  const missing = missingText(db, a, [], []);
  const last = missing.length ? null : db.get('SELECT MAX(day) AS day FROM daily')?.day;
  return [`No data between ${from} and ${to}.`, ...missing, ...(last ? [`The newest day with data is ${last}.`] : [])].join(' ');
}

// The table of an answer, cut to what fits, and the line that says how to go on.
function tableLines(t) {
  const { text, shown } = fitRows(t.columns, t.rows, { around: t.bucket in STEP ? 1500 : 3500 });
  if (shown === t.total_rows) return [text];
  const last = String(t.rows[shown - 1][t.columns[0]]);
  // The last day shown may be there in part, so the next answer starts with it again.
  const next = last.length === 7 ? `${last}-01` : last.slice(0, 10);
  const more = next > t.from ? `To go on, ask again with from ${next} and to ${t.to}. For an overview` : 'To see more';
  return [text, `Showing the first ${shown} of ${t.total_rows} rows, up to ${last}. ${more}, ask for a shorter range (days, or from and to), a bigger bucket (hour, day, week, month) or fewer metrics.`];
}

const STAGE_NAME = Object.fromEntries(Object.entries(SLEEP_STAGE).map(([name, n]) => [n, name]));
const ADDED_UP = { sum: 'total', avg: 'average', max: 'highest', min: 'lowest', last: 'last value' };

// What a row of a week or a month holds: a total for steps, an average for heart rate.
function howAddedUp(db, t) {
  if (t.bucket !== 'week' && t.bucket !== 'month') return '';
  const kinds = new Map();
  for (const m of Object.keys(t.units)) {
    const how = ADDED_UP[db.get('SELECT agg FROM metric_types WHERE code = ?', m)?.agg ?? 'avg'];
    kinds.set(how, [...(kinds.get(how) || []), m]);
  }
  return `. Each ${t.bucket} is the ${[...kinds].map(([how, list]) => `${how} of ${list.join(', ')}`).join('; the ')}. The first and last ${t.bucket} count only the days inside the range`;
}

export function readingsText(db, a = {}) {
  const t = readings(db, a);
  if (t.rows.length === 0) return noReadings(db, a, t.from, t.to);
  const how = t.computed_by === 'provider' ? 'as computed by the provider' : t.source === 'best' ? 'from the best source for each day' : t.source === 'all' ? 'one column per source' : `from ${t.source} only`;
  const stages = t.columns.filter((c) => c === 'sleep' || c.startsWith('sleep@'));
  if (stages.length) t.rows = t.rows.map((r) => ({ ...r, ...Object.fromEntries(stages.filter((c) => r[c] != null).map((c) => [c, STAGE_NAME[r[c]] ?? r[c]])) }));
  const stageText = stages.length ? '. sleep is the stage that starts at that time (inbed, awake, core, deep, rem, or asleep when the source did not say which)' : '';
  const lines = [`${t.from} to ${t.to}, bucket ${t.bucket}, ${how}${unitText(t.units)}${stageText}${howAddedUp(db, t)}`, ...tableLines(t)];
  lines.push(...toldAs(db, t));
  if (t.left_out) lines.push(`${t.left_out} readings in another unit than their kind were left out.`);
  lines.push(...missingText(db, a, t.columns, t.rows));
  return lines.join('\n');
}

// Day values of the pillar metrics, with group for the per-day averages of a week or a month.
export function pillarText(db, a = {}) {
  const t = metricsTable(db, a);
  if (t.rows.length === 0) return noReadings(db, a, t.from, t.to);
  const units = Object.fromEntries(t.columns.slice(1).map((m) => [m, METRICS[m]?.unit ?? unitOfPillar(m)]));
  const note = t.group === 'day' ? '' : ` (per-day averages by ${t.group})`;
  return [`${t.from} to ${t.to}${note}${unitText(units)}`, ...tableLines({ ...t, total_rows: t.rows.length }), ...toldAs(db, t), ...missingText(db, a, t.columns, t.rows)].join('\n');
}

// --- sleep ----------------------------------------------------------------------------------

// Nights from Hale's own day values, each with what a provider reported for it. A report is
// not final while the provider may still add to it. onset and wake are clock times; onset_at and
// wake_at are the same moments with their date, in local time like a report's start and end.
// core_min and night_min are null for a night whose readings were removed before those were day values.
export function sleepNights(db, a = {}) {
  const { from, to } = range(db, a, 7);
  const nights = new Map();
  const night = (day) => {
    if (!nights.has(day)) nights.set(day, { day, sleep_min: null, night_min: null, deep_min: null, rem_min: null, core_min: null, awake_min: null, nap_min: null, onset: null, wake: null, onset_at: null, wake_at: null, provider_reports: [] });
    return nights.get(day);
  };
  const names = { sleep_min: 'sleep_min', [NIGHT_DAILY]: 'night_min', sleep_deep_min: 'deep_min', sleep_rem_min: 'rem_min', [CORE_DAILY]: 'core_min', sleep_awake_min: 'awake_min', [NAP_DAILY]: 'nap_min' };
  const wanted = [...SLEEP_DAILY, NAP_DAILY, CORE_DAILY, NIGHT_DAILY];
  for (const r of db.all(`SELECT day, metric, value FROM daily WHERE metric IN (${wanted.map(() => '?').join(',')}) AND day >= ? AND day <= ?`, ...wanted, from, to)) {
    const n = night(r.day);
    if (names[r.metric]) n[names[r.metric]] = Math.round(r.value);
    else {
      const name = r.metric === 'sleep_onset' ? 'onset' : 'wake';
      n[name] = hhmm(r.value);
      // Minutes from midnight of this day, negative before it. Rounded as hhmm does, so the two agree.
      n[`${name}_at`] = local(dayStartLocal(r.day) + Math.round(r.value) * 60, 0);
    }
  }
  for (const e of db.all(
    `SELECT e.day, e.type, e.start, e.end, e.tz, e.final, e.details, e.updated, so.provider, so.name
     FROM events e LEFT JOIN sources so ON so.id = e.source_id WHERE e.category = 'sleep' AND e.day >= ? AND e.day <= ? ORDER BY e.start`,
    from, to,
  )) {
    night(e.day).provider_reports.push({
      provider: e.provider ?? 'unknown',
      source: e.name ?? '',
      type: e.type,
      start: local(e.start, e.tz),
      end: local(e.end, e.tz),
      final: e.final === 1,
      updated: iso(e.updated),
      details: JSON.parse(e.details || '{}'),
    });
  }
  return { from, to, nights: [...nights.values()].sort((x, y) => x.day.localeCompare(y.day)) };
}

export function sleepText(db, a = {}) {
  const { from, to, nights } = sleepNights(db, a);
  if (nights.length === 0) {
    const last = db.get("SELECT MAX(day) AS day FROM daily WHERE metric = 'sleep_min'")?.day;
    return `No sleep between ${from} and ${to}.${last ? ` The newest night is ${last}.` : ''}`;
  }
  const rows = [];
  for (const n of nights) {
    const base = { day: n.day, night_min: n.night_min ?? n.sleep_min, sleep_min: n.sleep_min, deep_min: n.deep_min, rem_min: n.rem_min, awake_min: n.awake_min, nap_min: n.nap_min, onset: n.onset, wake: n.wake };
    if (n.provider_reports.length === 0) rows.push(base);
    for (const p of n.provider_reports) {
      rows.push({ ...base, provider: p.provider, type: p.type, start: p.start, end: p.end, final: p.final ? 'yes' : 'no', details: Object.keys(p.details).length ? JSON.stringify(p.details) : '' });
    }
  }
  const { text, shown } = fitRows(['day', 'night_min', 'sleep_min', 'deep_min', 'rem_min', 'awake_min', 'nap_min', 'onset', 'wake', 'provider', 'type', 'start', 'end', 'final', 'details'], rows, { newest: true });
  const lines = [`Nights from ${from} to ${to}. The first columns are Olna's own numbers from the stage readings (a night counts on the day you woke up, onset and wake are local times; night_min is the sleep of the night, the number to give for a night; nap_min is sleep in the daytime, between 09:00 and 20:00 and shorter than three hours; sleep_min is both together). The columns from provider are what a provider reported for that night.`, text, ...olderLeftOut('rows', rows, shown, (r) => r.day)];
  if (nights.some((n) => n.provider_reports.some((p) => !p.final))) lines.push('final = no: the provider may still change that night.');
  lines.push(...toldAs(db, { to, columns: ['day', 'sleep_min'], rows: [], group: 'day' }));
  return lines.join('\n');
}

// --- workouts -------------------------------------------------------------------------------

const DETAIL_COLUMNS = ['energy_kcal', 'distance_m', 'avg_hr', 'max_hr', 'elevation_m'];
// A source may send these with a dozen decimals: whole beats, and one decimal for the rest.
const shortDetail = (key, value) => (Number.isFinite(value) ? Number(value.toFixed(key.endsWith('_hr') ? 0 : 1)) : value);
// What Hale works out from the heart rate readings inside a session (see workouts.js).
const HEART_COLUMNS = ['moderate_min', 'vigorous_min', 'hr_curve'];

export function workoutsText(list, from, to, details) {
  if (list.length === 0) return `No workouts between ${from} and ${to}.`;
  const table = (columns, rows) => {
    const { text, shown } = fitRows(columns, rows, { newest: true });
    return [text, ...olderLeftOut('workouts', rows, shown, (r) => r.date)];
  };
  if (!details) return table(['date', 'start', 'type', 'minutes', 'strength'], list.map((w) => ({ date: w.day, start: w.start_time, type: w.type, minutes: w.minutes, strength: w.strength ? 'yes' : 'no' }))).join('\n');
  const rows = list.map((w) => {
    const more = Object.fromEntries(Object.entries(w.details).filter(([k]) => !DETAIL_COLUMNS.includes(k)));
    const heart = w.heart || {};
    return {
      date: w.day, start: w.start_time, type: w.type, minutes: w.minutes, strength: w.strength ? 'yes' : 'no', source: w.source,
      ...Object.fromEntries(DETAIL_COLUMNS.map((k) => [k, shortDetail(k, w.details[k] ?? heart[k])])),
      moderate_min: heart.moderate_min, vigorous_min: heart.vigorous_min,
      hr_curve: (heart.curve || []).map(([minute, bpm]) => `${minute}:${bpm}`).join(' '),
      more: Object.keys(more).length ? JSON.stringify(more) : '',
    };
  });
  const lines = table(['date', 'start', 'type', 'minutes', 'strength', 'source', ...DETAIL_COLUMNS, ...HEART_COLUMNS, 'more'], rows);
  if (list.some((w) => w.heart)) lines.push('avg_hr and max_hr are the source\'s own numbers when it sent them, otherwise worked out from the heart rate readings inside the session. moderate_min is minutes at 64 to 77% of maximum heart rate, vigorous_min at 77% or more (empty when no maximum heart rate is known). hr_curve is minute:bpm from the start of the session.');
  if (list.some((w) => w.heart && w.heart.curve == null && w.heart.readings > 0)) lines.push('The curve is shown for the newest sessions only. Ask for fewer days to see the others.');
  return lines.join('\n');
}

// --- sources --------------------------------------------------------------------------------

// Who delivered what: each provider with its devices, when it last delivered and whether it
// has gone quiet, and the scores providers reported for the last days.
export function sourcesReport(db, a = {}, now = Date.now() / 1000) {
  const { from, to } = range(db, a, 7);
  const status = new Map(syncStatus(db, now).map((s) => [s.provider, s]));
  const devices = db.all('SELECT id, provider, name, device_type, device_model, manufacturer, software, last_seen FROM sources ORDER BY provider, name');
  const names = [...new Set([...status.keys(), ...devices.map((d) => d.provider)])].sort();
  const providers = names.map((provider) => {
    const s = status.get(provider);
    const own = devices.filter((d) => d.provider === provider);
    return {
      provider,
      last_delivery: iso(s?.last_run),
      last_ok: iso(s?.last_ok),
      deliveries: s?.runs ?? 0,
      errors: s?.errors ?? 0,
      quiet: s ? s.quiet : true,
      devices: own.map((d) => ({ name: d.name, device_type: d.device_type, model: d.device_model, manufacturer: d.manufacturer, software: d.software, last_seen: iso(d.last_seen) })),
    };
  });
  const scores = db
    .all(
      `SELECT p.day, p.category, p.value, p.qualifier, p.components, so.provider
       FROM provider_scores p LEFT JOIN sources so ON so.id = p.source_id WHERE p.day >= ? AND p.day <= ? ORDER BY p.day, p.category`,
      from, to,
    )
    .map((p) => ({ day: p.day, category: p.category, provider: p.provider ?? 'unknown', value: p.value, qualifier: p.qualifier, components: JSON.parse(p.components || '{}') }));
  return { from, to, providers, scores };
}

// The devices of a provider as an assistant needs them: every name once, with the hardware seen
// under it, the last to deliver first. Apple Health gives the same watch a new app id now and
// then, and each of those is a source of its own in the archive (and in /api/sources).
function deviceList(devices) {
  const byName = new Map();
  for (const d of [...devices].sort((x, y) => (y.last_seen ?? '').localeCompare(x.last_seen ?? ''))) {
    // Names that look the same are the same: a soft hyphen or a no-break space does not show.
    const name = (d.name || '').normalize('NFKC').replace(/\u00ad/g, '').replace(/\s+/g, ' ').trim() || '(unnamed)';
    if (!byName.has(name)) byName.set(name, new Set());
    const hardware = [d.device_type !== 'unknown' ? d.device_type : '', d.model].filter(Boolean).join(' ');
    if (hardware) byName.get(name).add(hardware);
  }
  return [...byName].map(([name, hardware]) => (hardware.size ? `${name}: ${[...hardware].join(' / ')}` : name)).join('; ');
}

export function sourcesText(db, a = {}, now) {
  const r = sourcesReport(db, a, now);
  if (r.providers.length === 0) return 'Nothing has delivered data yet.';
  const rows = r.providers.map((p) => ({ ...p, quiet: p.quiet ? 'yes' : 'no', devices: deviceList(p.devices) }));
  const lines = [csv(['provider', 'last_delivery', 'last_ok', 'deliveries', 'errors', 'quiet', 'devices'], rows)];
  const quiet = r.providers.filter((p) => p.quiet).map((p) => p.provider);
  if (quiet.length) lines.push(`Nothing has arrived for two days (or ever) from: ${quiet.join(', ')}. Their latest numbers may be old.`);
  if (r.scores.length) lines.push(`Scores the providers computed, ${r.from} to ${r.to} (their own scale, not comparable between providers):`, csv(['day', 'category', 'provider', 'value', 'qualifier'], r.scores));
  return lines.join('\n');
}

// --- events ---------------------------------------------------------------------------------

// Things that are more than one number: a meal with its nutrients, an entry in the cycle log,
// a night as a provider summarised it. The newest come first when there are more than fit.
// The answer has a budget in bytes as well as in events (EVENTS_BUDGET_BYTES): details that
// were cut are { cut: true, bytes, starts_with }, and "note" says how to get them whole.
export function events(db, a = {}) {
  const { from, to } = range(db, a, 30);
  const category = a.category == null || a.category === '' ? null : String(a.category).toLowerCase();
  if (category && !/^[a-z][a-z_]{1,31}$/.test(category)) throw new RangeError('category must be a name such as meal, menstrual_cycle or sleep');
  const where = `e.day >= ? AND e.day <= ?${category ? ' AND e.category = ?' : ''}`;
  const params = category ? [from, to, category] : [from, to];
  const total = db.get(`SELECT COUNT(*) AS n FROM events e WHERE ${where}`, ...params).n;

  // The sizes first, newest first, so that large details are never read into memory only to
  // be thrown away.
  const sizes = db.all(`SELECT LENGTH(CAST(e.details AS BLOB)) AS bytes FROM events e WHERE ${where} ORDER BY e.start DESC, e.id DESC LIMIT ?`, ...params, MAX_EVENTS).map((r) => r.bytes);
  const cutting = sizes.reduce((sum, n) => sum + n, 0) > EVENTS_BUDGET_BYTES;
  let keep = sizes.length;
  if (cutting) {
    let used = 0;
    keep = 0;
    for (const bytes of sizes) {
      used += Math.min(bytes, EVENT_DETAILS_BYTES);
      if (keep > 0 && used > EVENTS_BUDGET_BYTES) break;
      keep++;
    }
  }
  const rows = db.all(
    `SELECT e.category, e.type, e.start, e.end, e.tz, e.day, e.final, so.provider, so.name, LENGTH(CAST(e.details AS BLOB)) AS bytes,
            CASE WHEN LENGTH(CAST(e.details AS BLOB)) > ? THEN SUBSTR(e.details, 1, ?) ELSE e.details END AS details
     FROM events e LEFT JOIN sources so ON so.id = e.source_id WHERE ${where} ORDER BY e.start DESC, e.id DESC LIMIT ?`,
    cutting ? EVENT_DETAILS_BYTES : Number.MAX_SAFE_INTEGER, EVENT_DETAILS_CHARS, ...params, keep,
  );
  let detailsCut = 0;
  const list = rows.reverse().map((e) => {
    const cut = cutting && e.bytes > EVENT_DETAILS_BYTES;
    if (cut) detailsCut++;
    return {
      day: e.day,
      category: e.category,
      type: e.type,
      start: local(e.start, e.tz),
      end: local(e.end, e.tz),
      provider: e.provider ?? 'unknown',
      source: e.name ?? '',
      final: e.final === 1,
      details: cut ? { cut: true, bytes: e.bytes, starts_with: e.details } : JSON.parse(e.details || '{}'),
    };
  });
  const categories = category ? [category] : db.all('SELECT DISTINCT category FROM events ORDER BY category').map((r) => r.category);
  const capped = total > list.length;
  const notes = [];
  if (capped) notes.push(`Showing the newest ${list.length} of ${total} events, from ${list[0].day} on. To see the others, ask for fewer days, an earlier end, or one category.`);
  if (detailsCut) {
    notes.push(
      `The details of ${detailsCut} ${detailsCut === 1 ? 'event are' : 'events are'} cut to their first ${EVENT_DETAILS_CHARS} characters, because one answer holds at most ${EVENTS_BUDGET_BYTES / 1024} KB of details. ` +
        'To get them whole, ask for a shorter range, such as one day and one category: an answer that fits is never cut. The export (node hale export) has everything.',
    );
  }
  return { from, to, category, categories, events: list, total, capped, details_cut: detailsCut, ...(notes.length ? { note: notes.join(' ') } : {}) };
}

export function eventsText(db, a = {}) {
  const r = events(db, a);
  const what = r.category ? `events of category ${r.category}` : 'events';
  if (r.events.length === 0) {
    const others = db.all('SELECT DISTINCT category FROM events ORDER BY category').map((c) => c.category);
    return `No ${what} between ${r.from} and ${r.to}.${others.length ? ` Categories that have events: ${others.join(', ')}.` : ''}`;
  }
  const columns = ['day', 'start', 'end', 'category', 'type', 'provider', 'final', 'details'];
  const head = `${r.from} to ${r.to}, ${what}. start and end are local times; details are as the source sent them.`;
  // Details are whole when everything fits. Otherwise each event gets an equal share of the
  // answer, and the oldest are left out when even that is too much.
  const table = (limit) => {
    let cut = 0;
    const rows = r.events.map((e) => {
      const already = e.details.cut === true && typeof e.details.starts_with === 'string' && Number.isInteger(e.details.bytes);
      const json = already ? e.details.starts_with : Object.keys(e.details).length ? JSON.stringify(e.details) : '';
      const short = json.length > limit;
      if (already || short) cut++;
      const text = short ? json.slice(0, limit) : json;
      return { ...e, final: e.final ? 'yes' : 'no', details: already || short ? `${text} ...[cut: ${already ? e.details.bytes : Buffer.byteLength(json)} bytes in full]` : text };
    });
    return { ...fitRows(columns, rows, { newest: true }), cut };
  };
  let t = table(Infinity);
  if (t.shown < r.events.length || t.text.endsWith(' ...[cut]')) t = table(Math.max(EVENT_DETAILS_CHARS, Math.floor((ANSWER_CHARS / r.events.length) * 0.7)));
  const lines = [head, t.text];
  if (t.shown < r.total) {
    const first = r.events[r.events.length - t.shown];
    lines.push(`Showing the newest ${t.shown} of ${r.total} events, from ${first.day} on. To see the others, ask for fewer days, an earlier to, or one category.`);
  }
  if (t.cut) lines.push('Details that end in [cut] are shortened because they do not fit in one answer. A shorter range, such as one day and one category, leaves more room for each. The export (node hale export) has everything.');
  return lines.join('\n');
}
