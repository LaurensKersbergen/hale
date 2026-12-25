import { isDevice } from '../public/devices.js';
import { DEVICE_RANK, DEVICE_TYPES } from './registry.js';
import { METRICS } from './metrics.js';

// Which source counts when several measured the same thing. A row names a metric, a provider,
// a device type and one device (public/devices.js), each of which can be '*' for "any". The most
// specific row that fits a source wins, and a lower rank is better. Without a fitting row the built-in order of device
// types in registry.js decides.

const KEYS = ['metric', 'provider', 'device_type', 'device'];

export const listPriorities = (db) => db.all('SELECT metric, provider, device_type, device, rank FROM priorities ORDER BY metric, rank, provider, device_type, device');

const fits = (row, metric, source) =>
  (row.metric === '*' || row.metric === metric) &&
  (row.provider === '*' || row.provider === (source.provider ?? '')) &&
  (row.device_type === '*' || row.device_type === (source.device_type ?? 'unknown')) &&
  ((row.device ?? '*') === '*' || isDevice(row.device, { name: source.name ?? '', device_model: source.device_model ?? '' }));

// Metric counts for most, then provider, then device type, then the device itself.
const specificity = (row) => (row.metric === '*' ? 0 : 8) + (row.provider === '*' ? 0 : 4) + (row.device_type === '*' ? 0 : 2) + ((row.device ?? '*') === '*' ? 0 : 1);

// The matching row, or null.
//   source  { provider, name, device_type, device_model }, as the sources table has them
export function matchRow(rows, metric, source) {
  let best = null;
  for (const row of rows) if (fits(row, metric, source) && (!best || specificity(row) > specificity(best))) best = row;
  return best;
}

// The rank of a source for a metric. Lower is better.
export function rankOf(rows, metric, source) {
  const row = matchRow(rows, metric, source);
  return row ? row.rank : DEVICE_RANK[source.device_type ?? 'unknown'] ?? DEVICE_RANK.unknown;
}

// The same, as a number to sort by. On equal ranks a source the user named beats one that only
// has its built-in rank, so "prefer steps garmin" works even when garmin is a band (rank 2) and
// something else is a watch (rank 1) and nobody gave the watch a row.
export function preference(rows, metric, source) {
  const row = matchRow(rows, metric, source);
  return row ? row.rank * 2 : (DEVICE_RANK[source.device_type ?? 'unknown'] ?? DEVICE_RANK.unknown) * 2 + 1;
}

// True when at least one row says something about this metric.
export const appliesTo = (rows, metric) => rows.some((r) => r.metric === '*' || r.metric === metric);

const key = (r) => KEYS.map((k) => r[k] ?? '*').join('\u0000');

// Checks a list from a caller and returns it in its stored form. Throws RangeError.
export function cleanPriorities(list) {
  if (!Array.isArray(list)) throw new RangeError('priorities must be a list of { metric, provider, device_type, device, rank }');
  if (list.length > 500) throw new RangeError('At most 500 priorities.');
  const seen = new Set();
  return list.map((raw, i) => {
    const row = { metric: raw?.metric ?? '*', provider: raw?.provider ?? '*', device_type: raw?.device_type ?? '*', device: raw?.device ?? '*', rank: raw?.rank };
    if (typeof row.metric !== 'string' || !(row.metric === '*' || /^[a-z][a-z0-9_]{1,62}$/.test(row.metric))) throw new RangeError(`priority ${i + 1}: metric must be * or a metric code`);
    if (typeof row.provider !== 'string' || row.provider === '' || row.provider.length > 80) throw new RangeError(`priority ${i + 1}: provider must be * or a provider name`);
    if (row.device_type !== '*' && !DEVICE_TYPES.includes(row.device_type)) throw new RangeError(`priority ${i + 1}: device_type must be * or one of ${DEVICE_TYPES.join(', ')}`);
    if (typeof row.device !== 'string' || row.device === '' || row.device.length > 200) throw new RangeError(`priority ${i + 1}: device must be * or the name of a device`);
    if (!Number.isInteger(row.rank) || row.rank < 1 || row.rank > 9999) throw new RangeError(`priority ${i + 1}: rank must be a whole number from 1 to 9999`);
    if (seen.has(key(row))) throw new RangeError(`priority ${i + 1}: the same metric, provider, device type and device is listed twice`);
    seen.add(key(row));
    return row;
  });
}

// Replaces the whole list. Returns the metrics whose day values may change: the ones named in
// the old or the new list, or every pillar metric when either mentions '*'.
export function replacePriorities(db, list) {
  const next = cleanPriorities(list);
  const before = listPriorities(db);
  db.tx(() => {
    db.run('DELETE FROM priorities');
    for (const r of next) db.run('INSERT INTO priorities (metric, provider, device_type, device, rank) VALUES (?, ?, ?, ?, ?)', r.metric, r.provider, r.device_type, r.device, r.rank);
  });
  const named = [...before, ...next].map((r) => r.metric);
  return named.includes('*') ? Object.keys(METRICS) : [...new Set(named)].filter((m) => METRICS[m]);
}

// A list with this entry first for its metric, the rows of that metric renumbered 1, 2, 3.
export function putFirst(list, entry) {
  const first = { metric: entry.metric, provider: entry.provider, device_type: entry.device_type ?? '*', device: entry.device ?? '*' };
  const rest = list.filter((r) => r.metric === first.metric && key(r) !== key(first)).sort((a, b) => a.rank - b.rank);
  const mine = [first, ...rest].map((r, i) => ({ metric: r.metric, provider: r.provider, device_type: r.device_type, device: r.device ?? '*', rank: i + 1 }));
  return [...list.filter((r) => r.metric !== first.metric), ...mine];
}
