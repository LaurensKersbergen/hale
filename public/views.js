import { nightsChart, timeOf, trendChart } from './chart.js';
import { DAY, byWeek, mean, placeIn, rolling, usual, weekOf } from './trend.js';
import { devicesOf } from './devices.js';
import { NIGHTS, RESTARTS, goalOf, loadRange, metric, minutesFromHeart, withUnit, writerFor } from './metrics.js';
import { api, state, refresh, addCleanup, num, plural, ago, bytes, dayText, hm, shiftDay, metricName, metricInText, providerName, page, pageHead, lazy, row, rowName, rowSub, savedMark, flash, more } from './core.js';
import { h, icon, busy, copyButton, copyField, openDialog, ask, confirmAction, tell, toast, slideMarks } from './ui.js';

// The parts of the page that show what the server holds beyond the daily briefing: readings,
// sources and deliveries, which source counts, the profile, keeping and leaving, Fitbit, the
// people on the server and the server itself. Every request goes through the same `api`
// (cookie session, same origin) and every element is built the same way.

const groupName = (code) => code.replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase());
const badge = (kind, text) => h('span', { cls: `badge ${kind}` }, h('span', { cls: 'badge-mark', 'aria-hidden': 'true' }), text);
// The parts of a page as a row of links: one is shown at a time.
const parts = (label, base, current, list) => h('nav', { cls: 'segmented', 'aria-label': label }, list.map(([id, text]) => h('a', { cls: 'seg', href: id ? `${base}/${id}` : base, 'aria-current': (current || '') === id ? 'page' : null }, text)));

// -------------------------------------------------------------------- data

const RANGES = [
  { days: 7, label: '7 days' },
  { days: 30, label: '30 days' },
  { days: 90, label: '90 days' },
  { days: 365, label: 'A year', week: true },
];
// The colour a kind of reading is drawn in: the one its pillar has on Today. Heart rate
// variability is recovery there; what belongs to no pillar keeps the accent.
const KINDS = { sleep: 'sleep', activity: 'activity', fitness: 'activity', running: 'activity', cycling: 'activity', heart: 'heart' };
const kindOf = (type) => (type.code.startsWith('hrv') ? 'recovery' : type.code === 'strain' ? 'heart' : KINDS[type.category] || 'other');
// What the person picked stays picked while the page redraws.
const view = { code: null, days: 30, source: 'best' };

// A value is held against its range as both are written, so "78.0" is never below "78.0–78.4".
const placeAs = (round, v, range) => (range?.lo == null || v == null ? null : placeIn(round(v), { lo: round(range.lo), hi: round(range.hi) }));

const today = () => state.briefing.date;
// A moment as the words above a chart: "Today", "Dec 5", "Dec 5, 14:00", "Week of Dec 5".
function momentText(t, step) {
  const label = new Date(t).toISOString();
  const day = new Date(t).toLocaleDateString('en-US', { timeZone: 'UTC', month: 'short', day: 'numeric' });
  if (step === 7 * DAY) return `Week of ${day}`;
  if (step < DAY) return `${label.slice(0, 10) === today() ? 'Today' : day}, ${label.slice(11, 16)}`;
  return label.slice(0, 10) === today() ? 'Today' : `${new Date(t).toLocaleDateString('en-US', { timeZone: 'UTC', weekday: 'short' })}, ${day}`;
}

// The days the person switched device, for the chart of one kind: a watch on everything a watch
// can measure, a scale on what a scale measures. On a chart of weeks it is the week of that day.
function switchesFor(type, week) {
  const list = (state.status.switches || []).filter((s) => s.restarts !== (type.category === 'body'));
  return {
    // The name of the device stands at the day, cut where it would crowd the chart.
    events: list.map((s) => ({ t: week ? weekOf(timeOf(s.day)) : timeOf(s.day), text: s.name.length > 18 ? `${s.name.slice(0, 17).trimEnd()}…` : s.name })),
    restarts: RESTARTS.includes(type.code) ? list.filter((s) => s.restarts).map((s) => timeOf(s.day)) : [],
    said: list.map((s) => ` You switched to ${s.name} on ${momentText(timeOf(s.day), DAY).replace(/^Today$/, 'today')}.`).join(''),
  };
}

const PLACE_SAID = { in: 'In your usual range', above: 'Above your usual range', below: 'Below your usual range' };

// A night goes by the day it ended on.
const nightText = (t) => (t === timeOf(today()) ? 'Last night' : `Night of ${momentText(t, DAY)}`);

// What the number above a chart covers while nobody points at a day: the words for the period of
// the headline number the server gives (see src/headlines.js).
function periodText({ period, t }, adds) {
  const { stopped, as_of } = state.briefing;
  const until = stopped ? ` up to ${momentText(timeOf(as_of), DAY)}` : '';
  if (period === 'average_7d') return `7-day average${until}`;
  if (period === 'night') return nightText(t);
  if (period === 'total_7d') return until ? `7 days${until}` : 'Last 7 days';
  return adds && t === timeOf(today()) ? 'Today so far' : momentText(t, DAY);
}
const headlineOf = (type, scale = 1) => type.headline && { v: type.headline.value * scale, period: type.headline.period, t: type.headline.day && timeOf(type.headline.day), aim: type.headline.target_range, usual: type.headline.usual && { lo: type.headline.usual.low * scale, hi: type.headline.usual.high * scale } };

// Whether the number at rest is the newest value in the chart, and not that of a week.
const restsOnNewest = (lead, range) => !range.week && ['night', 'latest'].includes(lead?.period);

// The line above a chart: the value and its moment. At the other side the one thing to hold it
// against, with a piece of how that looks in the chart: `against` is [mark, word, value].
const headline = (el, { value, unit, when, against }) =>
  el.replaceChildren(
    h('div', {}, h('div', { cls: 'chart-value' }, h('strong', {}, value), unit && h('span', {}, unit)), h('div', { cls: 'chart-when' }, when)),
    against ? h('div', { cls: 'chart-when chart-against' }, against[0] && h('span', { cls: `sign is-${against[0]}`, 'aria-hidden': 'true' }), against[1], ' ', h('b', {}, against[2])) : '',
  );

// The chart draws itself in once per visit to the page, not on every change of range.
let chartSeen = false;

// Puts a drawing in a box and draws it again when the box gets another width.
function fitted(cls, draw) {
  const host = h('div', { cls });
  let width = 0;
  const paint = (first) => {
    width = host.clientWidth;
    host.replaceChildren(draw(Math.max(260, Math.floor(width) || 640), first));
  };
  const watcher = new ResizeObserver(() => Math.abs(host.clientWidth - width) >= 4 && paint(false));
  addCleanup(() => watcher.disconnect());
  // Drawn once it is on the page, when its width is known.
  return { host, start: () => (paint(true), watcher.observe(host)) };
}

// Every value for whoever cannot see the chart. On screen the chart itself gives them, day by day.
const valuesTable = (name, heads, rows) =>
  h('div', { cls: 'visually-hidden' }, h('table', { cls: 'values' }, h('caption', {}, name),
    h('thead', {}, h('tr', {}, heads.map((text) => h('th', { scope: 'col' }, text)))),
    h('tbody', {}, rows.map(([first, ...rest]) => h('tr', {}, h('th', { scope: 'row' }, first), rest.map((text) => h('td', {}, text)))))));
const dayCell = (t, step) => (step < DAY ? momentText(t, step) : new Date(t).toLocaleDateString('en-US', { timeZone: 'UTC', month: 'short', day: 'numeric', ...(step === 7 * DAY ? { year: 'numeric' } : {}) }));

// The days of one kind, in the unit of the screen. Exercise minutes come from heart rate where no
// device counts them, and a day only the provider has a value for is filled with that one: the
// briefing counts both, so the chart shows them.
const FILLED = new Set(['resting_hr', 'hrv_rmssd']);
async function readingsOf(type, scale, days, bucket) {
  const best = view.source !== 'all';
  const code = best && type.code === 'exercise_min' && minutesFromHeart(state.briefing) ? 'intensity_min' : type.code;
  const get = (more) => api(`/api/readings?metrics=${encodeURIComponent(code)}&days=${days}&bucket=${bucket}${more}`);
  const [data, theirs] = await Promise.all([
    get(`&source=${view.source}`).catch((err) => (type.readings ? Promise.reject(err) : null)),
    best && FILLED.has(code) ? get('&computed_by=provider').catch(() => null) : null,
  ]);
  const { columns: [timeCol, ...cols], rows } = data || theirs;
  const own = new Set(rows.map((r) => r[timeCol]));
  const all = theirs && data ? [...rows, ...theirs.rows.filter((r) => !own.has(r[timeCol]))].sort((x, y) => (x[timeCol] < y[timeCol] ? -1 : 1)) : rows;
  return { cols, capped: data?.capped && data.total_rows, points: cols.map((c) => all.map((r) => ({ t: timeOf(r[timeCol]), v: typeof r[c] === 'number' ? r[c] * scale : null }))) };
}

// One kind of reading: what to draw, from the days the server gives. At rest the number above it is
// the headline number, the same as on Today and for an agent; under a pointer it is the day there.
async function readingChart(type, range, animate) {
  const end = timeOf(today());
  const kind = metric(type.code, type);
  const { name, adds } = kind;
  const weekly = kind.lead === 'total';
  const perDay = type.readings / Math.max(1, (timeOf(type.last_day) - timeOf(type.first_day)) / DAY + 1);
  // Hours only for what is measured all day long, like heart rate. The rest has a value a day.
  const hourly = range.days === 7 && !adds && perDay >= 12 && type.headline?.period !== 'night';
  const step = hourly ? 3600000 : range.week ? 7 * DAY : DAY;
  const every = view.source === 'all';
  const ask = (days) => readingsOf(type, kind.scale, days, hourly ? 'hour' : 'day');
  // Older days are only there to know what was usual, so without them the chart still works.
  const extra = hourly || every ? 0 : NIGHTS.span + 7;
  const { cols, points: given, capped } = await ask(range.days + extra).catch((err) => (extra ? ask(range.days) : Promise.reject(err)));
  const start = end - (range.days - 1) * DAY;
  // A day that is still going on has not added up yet, so it does not count in an average.
  // The edges of a range, for the days or weeks that are drawn.
  const edges = (list) => {
    const [lo, hi] = ['lo', 'hi'].map((side) => list.map((r) => ({ t: r.t, v: r[side] }))).map((l) => (range.week ? byWeek(l) : l).filter((p) => p.t >= weekOf(start) && (range.week || p.t >= start)));
    return lo.map((p, i) => ({ t: p.t, lo: p.v, hi: hi[i].v }));
  };
  const settled = (points) => {
    const known = points.filter((p) => p.v != null);
    const done = adds ? known.filter((p) => p.t !== end) : known;
    return done.length ? done : known;
  };
  // Cardio load is seven days against six weeks, so its line is those seven days, day after day, in
  // the range that goes with the six weeks. Days say little on their own: one run is a peak.
  const ranges = kind.load && !every ? given[0].filter((p) => p.t !== end).map((p) => loadRange(settled(given[0]), p.t)) : null;
  const days = ranges ? [ranges.map(({ t, average }) => ({ t, v: average }))] : given;
  const all = days.map((points) => (range.week ? byWeek(weekly ? points : settled(points), weekly ? 'total' : type.agg) : points));
  const since = range.week ? weekOf(start) : start;
  const inRange = (p) => p.t >= since;
  const series = all.map((points, i) => ({ name: cols[i].includes('@') ? providerName(cols[i].split('@')[1]) : name, points: points.filter(inRange), trend: kind.trend && all.length === 1 && !range.week && rolling(points).filter(inRange) }));
  if (!series.some((s) => s.points.some((p) => p.v != null))) return null;

  const single = series.length === 1;
  const bars = adds && single && !ranges;
  const points = series[0].points;
  const write = writerFor(kind, all.flatMap((list) => list.map((p) => p.v)));
  const round = (v) => Number(v.toFixed(write.digits));
  const perDayText = (per) => (per ? `${kind.unit ? `${kind.unit} ` : ''}a day` : kind.unit);
  // The unit of a value in the chart: a week of steps is its average day.
  const shown = perDayText(adds && range.week && !weekly);
  const values = series.flatMap((s) => (range.week ? s.points : settled(s.points)).map((p) => p.v)).filter((v) => v != null);
  const lead = !every && headlineOf(type, kind.scale);
  // What was measured asleep is told as nights, and held against as many nights as the briefing does.
  const nightly = lead?.period === 'night';
  const switched = switchesFor(type, range.week);
  // A trend with its readings around it is the comparison already.
  const trend = kind.trend && single && !range.week;
  // With too few nights for a usual range the server gives none, and the chart draws none.
  const restarted = switched.restarts.some((r) => r > end - NIGHTS.span * DAY);
  const band = ranges ? edges(ranges) : single && !hourly && !bars && !trend && (restarted || !(nightly && !lead.usual)) ? usual(all[0], { span: NIGHTS.span * DAY, least: range.week ? 4 : nightly ? NIGHTS.least : 7, restarts: switched.restarts }).filter(inRange) : [];
  // One thing to hold the readings against: the target, what was usual, or else the average. In
  // seven days that average is the headline number itself, so it is not named a second time.
  const goal = !every && goalOf(type.code, state.briefing.targets);
  const level = goal && (!goal.week || range.week) ? goal.v : null;
  const isLead = range.days === 7 && lead?.period === 'average_7d';
  const plain = !goal && !lead?.aim && !weekly && !trend && single && values.length > 2 && !band.some((b) => b.lo != null);
  const average = plain ? (isLead ? lead.v : mean(values)) : null;
  const averageName = range.week ? 'Year average' : `${range.days}-day average`;
  const rangeText = (b) => withUnit(`${write(b.lo)}–${write(b.hi)}`, shown);
  const last = points.findLastIndex((_, i) => series.some((s) => s.points[i]?.v != null));
  const still = (t) => (adds && !range.week && t === end ? 'Today so far' : weekly && range.week && t === weekOf(end) ? 'This week so far' : nightly && !range.week ? nightText(t) : momentText(t, step));

  // After a switch of device the usual range is not there yet: how long until it is.
  const least = range.week ? 4 : nightly ? NIGHTS.least : 7;
  const restartAt = Math.max(...switched.restarts.filter((r) => r <= end), -Infinity);
  const waiting = (t) => {
    if (!band.length || !restarted || t < restartAt) return null;
    const have = all[0].filter((p) => p.v != null && p.t >= restartAt && p.t < t).length;
    return have < least ? `in ${plural(least - have, range.week ? 'week' : nightly ? 'night' : 'day')}` : null;
  };
  const stat = h('div', { cls: 'chart-stat', 'aria-live': 'off' });
  const say = (chosen) => {
    const i = chosen ?? last;
    const rest = chosen == null && lead;
    const bandNow = rest ? lead.usual || (nightly ? null : band[i]) : band[i];
    const wait = bandNow?.lo == null && waiting(points[i].t);
    const against = goal ? (level != null || rest) && [level != null && !range.week ? 'average' : null, 'Target', goal.week && !range.week ? `${goal.text} in 7 days` : goal.text]
      : bandNow?.lo != null ? ['band', 'Usual', `${write(bandNow.lo)}–${write(bandNow.hi)}`]
      : wait ? [null, 'Usual range', wait]
      : rest && lead.aim ? [null, 'Target', withUnit(`${lead.aim.low}–${lead.aim.high}`, kind.unit)]
      : average != null && !(rest && isLead) && ['average', averageName, write(average)];
    if (single && rest) return headline(stat, { value: write(lead.v), unit: perDayText(adds && lead.period === 'average_7d'), when: periodText(lead, adds), against });
    const when = still(points[i].t);
    if (single) return headline(stat, { value: write(points[i].v), unit: shown, when, against });
    stat.replaceChildren(h('div', {},
      h('div', { cls: 'chart-values' }, series.map((s, n) => h('span', { cls: 'chart-value' }, h('span', { cls: `swatch s${n % 6}`, 'aria-hidden': 'true' }), h('strong', {}, write(s.points[i].v)), h('span', {}, s.name)))),
      h('div', { cls: 'chart-when' }, `${when}${shown ? ` · ${shown}` : ''}`)));
  };
  const words = (i) => {
    const place = single && placeAs(round, points[i].v, band[i]);
    return `${still(points[i].t)}: ${series.map((s) => `${single ? '' : `${s.name} `}${withUnit(write(s.points[i].v), shown)}`).join(', ')}${place ? `. ${PLACE_SAID[place]}, ${rangeText(band[i])}` : ''}`;
  };
  const by = hourly ? 'hour' : range.week ? 'week' : 'day';
  const [low, high] = [Math.min(...values), Math.max(...values)];
  const label = `${name}, last ${range.label.toLowerCase().replace(/^a /, '')}, one value per ${by}. Lowest ${write(low)}, highest ${withUnit(write(high), shown)}. Go through the values with the arrow keys; the same values are in the table that follows.${switched.said}`;
  say(null);
  const began = type.first_day ? timeOf(type.first_day) : points[0].t;
  const first = Math.max(since, Math.min(range.week ? weekOf(began) : began, points[0].t));
  const chart = fitted('chart-host', (width, fresh) => trendChart({
    series, form: bars ? 'bars' : 'line', from: first, to: hourly ? points.at(-1).t : range.week ? weekOf(end) : end, step, band, level: level ?? average, width, label, say: words, animate: fresh && animate, onPoint: say, onNewest: restsOnNewest(lead, range), events: switched.events,
  }));
  return {
    stat,
    chart,
    capped,
    table: valuesTable(`${name} by ${by}${shown ? `, in ${shown}` : ''}`, [{ hour: 'Hour', week: 'Week of', day: 'Day' }[by], ...series.map((s) => s.name)],
      points.map((p, i) => [dayCell(p.t, step), ...series.map((s) => write(s.points[i].v))])),
  };
}

// Sleep is a night, not a number: when it began and when it ended.
async function sleepChart(type, range, animate) {
  const end = timeOf(today());
  const { nights } = await api(`/api/sleep?days=${range.days + 6}`);
  const minutes = (stamp, t) => (timeOf(stamp) - t) / 60000;
  // The sleep of the night itself: a nap is not in the bar, so it is not in its number either.
  const all = nights.filter((n) => n.sleep_min != null && n.onset_at && n.wake_at).map((n) => ({ ...n, sleep_min: n.night_min ?? n.sleep_min, t: timeOf(n.day) })).map((n) => ({ ...n, onset: minutes(n.onset_at, n.t), wake: minutes(n.wake_at, n.t) }));
  const since = range.week ? weekOf(end - (range.days - 1) * DAY) : end - (range.days - 1) * DAY;
  const inRange = all.filter((n) => n.t >= since);
  if (!inRange.length) return null;
  const col = (key) => byWeek(all.map((n) => ({ t: n.t, v: n[key] })), 'avg');
  const weekly = range.week && { asleep: col('sleep_min'), onset: col('onset'), wake: col('wake') };
  const shown = range.week ? weekly.asleep.map((p, i) => ({ t: p.t, sleep_min: p.v, onset: weekly.onset[i].v, wake: weekly.wake[i].v })).filter((n) => n.t >= since) : inRange;
  const lead = headlineOf(type);
  const goal = goalOf('sleep', state.briefing.targets);
  const step = range.week ? 7 * DAY : DAY;
  const clock = (m) => new Date(Math.round(m) * 60000 + 40 * DAY).toISOString().slice(11, 16);
  const night = (t) => (range.week ? momentText(t, step) : nightText(t));
  const stat = h('div', { cls: 'chart-stat', 'aria-live': 'off' });
  const say = (chosen) => {
    const against = [null, 'Target', goal.text];
    if (chosen == null && lead) return headline(stat, { value: hm(lead.v), unit: 'asleep', when: periodText(lead), against });
    const n = shown[chosen ?? shown.length - 1];
    headline(stat, { value: hm(n.sleep_min), unit: range.week ? 'a night' : 'asleep', when: `${night(n.t)} · ${clock(n.onset)}–${clock(n.wake)}`, against });
  };
  say(null);
  const hours = shown.map((n) => n.sleep_min);
  const words = (i) => `${night(shown[i].t)}: ${hm(shown[i].sleep_min)} asleep, from ${clock(shown[i].onset)} to ${clock(shown[i].wake)}`;
  const label = `Sleep, last ${range.label.toLowerCase().replace(/^a /, '')}, one bar per ${range.week ? 'week' : 'night'}, from falling asleep to waking up. Lowest ${hm(Math.min(...hours))}, highest ${hm(Math.max(...hours))}. Go through the nights with the arrow keys; the same values are in the table that follows.${switchesFor(type, range.week).said}`;
  const from = Math.max(since, range.week ? weekOf(all[0].t) : all[0].t);
  const chart = fitted('chart-host', (width, fresh) => nightsChart({ nights: shown, from, to: range.week ? weekOf(end) : end, step, width, label, say: words, animate: fresh && animate, onPoint: say, onNewest: restsOnNewest(lead, range), events: switchesFor(type, range.week).events }));
  return {
    stat,
    chart,
    table: valuesTable(`Sleep by ${range.week ? 'week' : 'night'}`, [range.week ? 'Week of' : 'Day', 'Asleep', 'Fell asleep', 'Woke up'], shown.map((n) => [dayCell(n.t, step), hm(n.sleep_min), clock(n.onset), clock(n.wake)])),
  };
}

function dataBody(types, asked) {
  if (!types.length) {
    return h('div', { cls: 'empty' }, h('span', { cls: 'empty-mark' }, icon('data', 20)), h('h2', {}, 'No readings yet'), h('a', { cls: 'btn', href: '#/connections' }, 'Connect a source'));
  }
  if (asked && types.some((t) => t.code === asked)) view.code = asked;
  if (!types.some((t) => t.code === view.code)) view.code = (types.find((t) => t.code === 'heart_rate') || types[0]).code;

  const area = h('div', { cls: 'chart-area' });
  const kind = h('select', { name: 'kind', cls: 'select-title', 'aria-label': 'Kind of reading' });
  const groups = new Map();
  for (const t of types) groups.set(t.category || 'other', [...(groups.get(t.category || 'other') || []), t]);
  for (const [cat, list] of groups) kind.append(h('optgroup', { label: groupName(cat) }, list.map((t) => h('option', { value: t.code }, metricName(t.code)))));
  kind.value = view.code;
  const typeNow = () => types.find((t) => t.code === view.code);
  // Only a kind that two sources measured has anything to compare. A night has one source.
  const compares = (type) => type.providers.length > 1 && type.code !== 'sleep';
  const syncSource = () => compares(typeNow()) || (view.source = 'best');
  syncSource();
  const buttons = RANGES.map((r) => h('button', { cls: 'seg', type: 'button', 'aria-pressed': String(r.days === view.days), onclick: () => ((view.days = r.days), mark(), draw()) }, r.label));
  const mark = () => {
    // Where the mark is now, so it can slide from there.
    slideMarks(true);
    buttons.forEach((b, i) => b.setAttribute('aria-pressed', String(RANGES[i].days === view.days)));
    slideMarks();
  };
  kind.addEventListener('change', () => {
    view.code = kind.value;
    // The address names the kind, so a redraw and a bookmark show the same one.
    history.replaceState(null, '', `#/data/${view.code}`);
    syncSource();
    draw();
  });

  let ticket = 0;
  async function draw() {
    const mine = ++ticket;
    const type = typeNow();
    const range = RANGES.find((r) => r.days === view.days);
    // What is on screen stays, dimmed, until the new values are here: no jump to an empty box.
    if (area.firstChild) area.classList.add('is-loading');
    else area.replaceChildren(h('div', { cls: 'skeleton skeleton-chart', role: 'status', 'aria-label': 'Loading' }));
    let made;
    try {
      made = await (type.code === 'sleep' ? sleepChart : readingChart)(type, range, !chartSeen);
    } catch (err) {
      if (mine === ticket) {
        area.classList.remove('is-loading');
        area.replaceChildren(h('div', { cls: 'empty empty-small', role: 'alert' }, err.message, h('button', { cls: 'btn btn-small', type: 'button', onclick: draw }, 'Try again')));
      }
      return;
    }
    if (mine !== ticket) return;
    area.classList.remove('is-loading');
    area.dataset.kind = kindOf(type);
    if (!made) {
      const longer = RANGES[RANGES.indexOf(range) + 1];
      area.replaceChildren(h('div', { cls: 'empty empty-small', role: 'status' }, `No ${metricInText(view.code)} readings in the last ${range.label.toLowerCase().replace(/^a /, '')}.`, longer && h('button', { cls: 'btn btn-small', type: 'button', onclick: () => ((view.days = longer.days), mark(), draw()) }, `Show ${longer.label.toLowerCase()}`)));
      return;
    }
    chartSeen = true;
    area.replaceChildren(
      ...[
        made.stat,
        made.chart.host,
        compares(type) && h('button', { cls: 'btn btn-small btn-quiet chart-compare', type: 'button', id: 'compare-sources', 'aria-pressed': String(view.source === 'all'), onclick: () => ((view.source = view.source === 'all' ? 'best' : 'all'), draw()) }, 'Compare sources'),
        made.capped && h('p', { cls: 'notice is-warn' }, `Only part of this range is shown (${num(made.capped)} rows). Choose a shorter range.`),
        made.table,
      ].filter(Boolean),
    );
    made.chart.start();
  }
  draw();

  return h('div', { cls: 'stack' },
    h('div', { cls: 'toolbar' }, kind, h('div', { cls: 'segmented', role: 'group', 'aria-label': 'Range' }, buttons)),
    area,
  );
}

// `#/data/hrv` opens the page on that kind: the tiles on Today lead there.
export function renderData(code) {
  chartSeen = false;
  return page('data', pageHead('Data'), lazy(async () => (await api('/api/metric-types')).metrics, (types) => dataBody(types, code), 5));
}

// ----------------------------------------------------------------- sources

const RUN_KIND = { live: 'Live', historical: 'History', fetch: 'Fetch', import: 'Import', replay: 'Replay' };

// Removes everything one provider delivered. The connection stays: a source that keeps
// sending fills the archive again.
async function deleteDelivered(provider, button, close) {
  const name = providerName(provider);
  const sure = await confirmAction({
    title: `Delete all data from ${name}?`,
    body: `Its readings, workouts, stored payloads and delivery log are deleted. The day values are worked out again from your other sources. One thing stays: days whose detail retention has already removed keep their day values, and those may still include what ${name} measured. This cannot be undone. The connection stays: disconnect it first if it should stop sending.`,
    action: 'Delete data',
    danger: true,
  });
  if (!sure) return;
  await busy(button, async () => {
    try {
      const done = await api('/api/sources/data', { method: 'DELETE', body: { provider } });
      // The answer says for how many days at most a day value was kept as it was.
      if (done.frozen_days) await tell('Some day values stayed', done.frozen);
      close();
      toast(`Data from ${name} deleted`);
      await refresh(true);
    } catch (err) {
      toast(err.message, { error: true });
    }
  });
}

function providersPart() {
  const byProvider = new Map();
  for (const s of state.status.sources) {
    if (!byProvider.has(s.provider)) byProvider.set(s.provider, []);
    byProvider.get(s.provider).push(s);
  }
  if (!byProvider.size) return h('div', { cls: 'empty' }, h('span', { cls: 'empty-mark' }, icon('sources', 20)), h('h2', {}, 'Nothing has arrived yet'), h('a', { cls: 'btn', href: '#/connections' }, 'Connect a source'));
  const health = new Map((state.health?.providers || []).map((p) => [p.provider.toLowerCase(), p]));
  const rows = [...byProvider].map(([provider, devices]) => {
    const p = health.get(provider.toLowerCase());
    const [kind, text] = p?.disconnected ? ['', 'Disconnected'] : p?.quiet ? ['is-warn', `Quiet: last delivery ${ago(p.last_ok)}`] : p?.failing ? ['is-bad', 'Last delivery failed'] : ['is-ok', 'Delivering'];
    const name = providerName(provider);
    const names = devicesOf(devices).map((d) => d.label);
    const open = () => {
      const deleteBtn = h('button', { cls: 'btn btn-quiet-danger', type: 'button', 'aria-label': `Delete data from ${name}` }, 'Delete data');
      deleteBtn.addEventListener('click', () => deleteDelivered(provider, deleteBtn, () => sheet.close()));
      const sheet = openDialog(name, h('div', { cls: 'stack' },
        h('p', { cls: 'sheet-status' }, badge(kind, text)),
        h('ul', { cls: 'list devices' }, devicesOf(devices).sort((a, b) => b.last_seen - a.last_seen).map((d) => h('li', { cls: 'row' }, deviceParts(d)))),
      ), { actions: [deleteBtn] });
    };
    return h('li', { cls: 'row row-link source' },
      h('button', { cls: 'row-press', type: 'button', 'aria-label': `${name}, ${text}. Show devices`, onclick: open },
        h('span', { cls: 'row-main' }, h('span', { cls: 'row-name' }, name), h('span', { cls: 'row-sub' }, `${names.slice(0, 3).join(', ')}${names.length > 3 ? ` and ${names.length - 3} more` : ''}`)),
        // The row says it in a word; the sheet has the whole sentence.
        badge(kind, text.split(':')[0]),
        h('span', { cls: 'row-chevron' }, icon('chevron')),
      ),
    );
  });
  return h('ul', { cls: 'list' }, rows);
}

// How a device is told, wherever devices are listed: what sort of thing it is as a sign, its
// name, and what tells it from the others. The one in use has the dot of what is on.
//   through  say the source it sends through: for two that would read the same without it
const DEVICE_ICON = { watch: 'sources', band: 'band', ring: 'ring', phone: 'phone', scale: 'scale', headphones: 'headphones' };
const NOT_WORN = ['scale', 'bp_monitor', 'glucose_meter', 'thermometer'];
const isWorn = (type) => !NOT_WORN.includes(type);
function deviceParts(d, { through = false } = {}) {
  const now = (state.status.switches || []).filter((s) => isWorn(s.device_type) === isWorn(d.device_type)).at(-1);
  const used = now?.provider === d.provider && now.device_type === d.device_type && now.name === d.label;
  const kind = !['unknown', 'other'].includes(d.device_type) && groupName(d.device_type);
  const facts = [
    used && 'In use',
    // "Apple Watch Ultra 2" needs no "Watch" under it.
    kind && !d.label.toLowerCase().includes(kind.toLowerCase()) && kind,
    through && `through ${providerName(d.provider)}`,
    `last sent ${ago(d.last_seen)}`,
  ].filter(Boolean).join(' · ');
  return [
    h('span', { cls: `row-icon${used ? ' is-on' : ''}` }, icon(DEVICE_ICON[d.device_type] ?? 'pulse')),
    h('span', { cls: 'row-main' }, h('span', { cls: 'row-name' }, d.label), h('span', { cls: 'row-sub' }, facts.replace(/^./, (c) => c.toUpperCase()))),
  ];
}

// ---------------------------------------------------------- switching device

const WORN_FIRST = ['watch', 'band', 'ring', 'chest_strap', 'sleep_monitor', 'bike_computer', 'scale', 'bp_monitor', 'glucose_meter', 'thermometer', 'headphones', 'phone'];
const localDay = (epoch) => new Date(epoch * 1000).toLocaleDateString('en-CA');
const sinceText = (day) => (day === today() ? 'today' : dayText(day));

// Every device that sent data, the ones a person wears first, the newest of each sort on top.
function devicesToChoose() {
  const order = (d) => (WORN_FIRST.indexOf(d.device_type) + 1 || WORN_FIRST.length + 1);
  return devicesOf(state.status.sources).sort((a, b) => order(a) - order(b) || b.last_seen - a.last_seen);
}

// Step 1: which device. One press on a row goes on, to the next page of the same sheet.
export function openSwitchDevice() {
  const title = 'Which device do you use now?';
  const devices = devicesToChoose();
  const alike = (d) => devices.filter((o) => o.label === d.label).length > 1;
  const press = (d, i) => h('li', { cls: 'row-link' }, h('button', { cls: 'row-press', type: 'button', id: `switch-${i}`, onclick: () => confirmSwitch(sheet, d, () => sheet.show(title, list(), { from: 'back', focus: `#switch-${i}` })) },
    deviceParts(d, { through: alike(d) }),
    h('span', { cls: 'row-chevron' }, icon('chevron'))));
  const missing = () => more('It is not in the list',
    h('p', { cls: 'hint lead' }, 'A device shows up here once it has sent data. Wear it for a while, then open Olna on your iPhone, or connect its service under Connections.'),
    h('p', {}, h('a', { cls: 'btn btn-small', href: '#/connections' }, 'Connections')));
  const list = () => h('div', { cls: 'stack' },
    devices.length ? h('ul', { cls: 'list', id: 'switch-devices' }, devices.map(press)) : h('div', { cls: 'empty empty-small' }, 'No device has sent data yet.'),
    missing(),
  );
  const sheet = openDialog(title, list());
}

// Step 2: since when, and what it does, in three lines. The button does all of it at once.
function confirmSwitch(sheet, d, toList) {
  const name = d.label;
  const worn = isWorn(d.device_type);
  // A device that is new here started on the day it first sent data. One that was here all along
  // (going back to an old watch) starts today.
  const first = localDay(d.first_seen);
  const day = h('input', { type: 'date', id: 'switch-day', name: 'day', required: true, max: today(), value: first > shiftDay(today(), -60) && first <= today() ? first : today() });
  const error = h('p', { cls: 'error', role: 'alert' });
  const submit = h('button', { cls: 'btn btn-primary btn-block', type: 'submit', id: 'switch-go', form: 'switch-form' }, 'Switch');
  const form = h('form', { cls: 'stack', id: 'switch-form' },
    h('div', { cls: 'field' }, h('label', { cls: 'field-label', for: day.id }, 'Since'), day, h('p', { cls: 'hint' }, 'The first day you used it.'), error),
    h('ul', { cls: 'plain switch-does' },
      h('li', {}, icon('check', 16), h('span', {}, `${name} counts first for everything it measures.`)),
      worn && h('li', {}, icon('check', 16), h('span', {}, `Your usual ranges for heart rate, HRV and breathing start again from that day, so a new device is not mistaken for a change in you. They are back after ${NIGHTS.least} nights.`)),
      h('li', {}, icon('check', 16), h('span', {}, 'Your charts show the day you switched. Nothing is deleted.')),
    ),
  );
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    error.textContent = '';
    if (!day.value) return void (error.textContent = 'Choose the first day you used it.');
    busy(submit, async () => {
      try {
        const done = await api('/api/switches', { method: 'POST', body: { provider: d.provider, device_type: d.device_type, device: d.key || undefined, name, day: day.value } });
        sheet.close();
        const undo = async () => {
          try {
            await api('/api/priorities', { method: 'PUT', body: { priorities: done.before.priorities } });
            await api('/api/switches', { method: 'PUT', body: { switches: done.before.switches } });
            await refresh(true);
          } catch (err) {
            toast(err.message, { error: true });
          }
        };
        toast(`Switched to ${name}, since ${sinceText(done.switched.day)}.`, { undo });
        await refresh(true);
      } catch (err) {
        error.textContent = err.message;
      }
    });
  });
  sheet.show(`Switch to ${name}?`, form, { back: toList, actions: [submit], focus: '#switch-go' });
}

// The switches made so far, newest first, each with the way to take it back.
function switchesPart() {
  const list = [...(state.status.switches || [])].reverse();
  if (!list.length) return null;
  const item = (s) => {
    const remove = h('button', { cls: 'btn btn-small btn-quiet', type: 'button', 'aria-label': `Remove the switch to ${s.name}` }, 'Remove');
    remove.addEventListener('click', async () => {
      if (!(await confirmAction({ title: `Remove the switch to ${s.name}?`, body: `The day comes off your charts and your usual ranges look back past it again. ${s.name} keeps counting first: change that under Which counts.`, action: 'Remove' }))) return;
      busy(remove, async () => {
        try {
          await api('/api/switches', { method: 'PUT', body: { switches: state.status.switches.filter((x) => x.day !== s.day) } });
          toast(`Switch to ${s.name} removed`);
          await refresh(true);
        } catch (err) {
          toast(err.message, { error: true });
        }
      });
    });
    return row([rowName(s.name), rowSub(`In use since ${sinceText(s.day)}`)], remove);
  };
  return h('section', { cls: 'stack' }, h('h2', { cls: 'eyebrow' }, 'Switched device'), h('ul', { cls: 'list', id: 'switches' }, list.map(item)));
}

function deliveriesPart() {
  let limit = 20;
  const box = h('div', {}, h('div', { cls: 'skeleton', role: 'status', 'aria-label': 'Loading' }, Array.from({ length: 4 }, () => h('div', { cls: 'skeleton-row' }, h('span', {}), h('span', {})))));
  const load = async () => {
    const { runs } = await api(`/api/sync-runs?limit=${limit}`);
    const items = runs.map((r) => {
      const count = Object.values(r.received || {}).reduce((n, v) => n + (Number(v) || 0), 0);
      const failed = r.status === 'error';
      return h('li', { cls: 'row run' },
        h('div', { cls: 'row-main' },
          rowName(providerName(r.provider), h('span', { cls: 'muted' }, ` · ${RUN_KIND[r.kind] || r.kind}`)),
          rowSub([plural(count, 'record'), r.deleted > 0 && `${num(r.deleted)} removed`].filter(Boolean).join(' · ')),
          failed && h('div', { cls: 'run-error' }, `Failed: ${r.error || 'no reason given'}`),
        ),
        failed && badge('is-bad', 'Failed'),
        r.status === 'disconnected' && badge('', 'Disconnected'),
        h('time', { cls: 'run-when', datetime: new Date(r.started * 1000).toISOString(), title: new Date(r.started * 1000).toLocaleString('en-US') }, ago(r.started)),
      );
    });
    const moreBtn = h('button', { cls: 'btn', type: 'button' }, 'Show more');
    moreBtn.addEventListener('click', () => {
      limit += 40;
      busy(moreBtn, () => show());
    });
    box.replaceChildren(...[items.length ? h('ul', { cls: 'list' }, items) : h('div', { cls: 'empty empty-small' }, 'No deliveries yet.'), runs.length >= limit && h('div', { cls: 'more-row' }, moreBtn)].filter(Boolean));
  };
  const show = () => load().catch((err) => box.replaceChildren(h('div', { cls: 'empty empty-small', role: 'alert' }, err.message)));
  show();
  return box;
}

// When two sources measured the same thing, Hale counts one of them. Here the person says which.
function priorityPart() {
  return lazy(
    async () => ({ list: (await api('/api/priorities')).priorities, types: (await api('/api/metric-types')).metrics }),
    ({ list, types }, reload) => {
      const put = (next) => api('/api/priorities', { method: 'PUT', body: { priorities: next } });
      const plain = (rows) => rows.map((r) => ({ metric: r.metric, provider: r.provider, device_type: r.device_type, device: r.device, rank: r.rank }));
      // Every change here can be taken back: the list as it was is put back.
      const save = async (next, done) => {
        const before = plain(list);
        const res = await put(next);
        toast(`${done}${res.recomputed_days ? ` ${plural(res.recomputed_days, 'day')} counted again.` : ''}`, { undo: () => put(before).then(reload, (e) => toast(e.message, { error: true })) });
        reload();
      };
      const failed = (e) => toast(e.message, { error: true });
      const devices = new Map(devicesOf(state.status.sources).map((d) => [d.key, d.label]));
      const names = (code) => (code === '*' ? 'All kinds' : metricName(code));
      const metrics = [...new Set(list.map((r) => r.metric))];
      const current = metrics.map((m) => {
        const mine = list.filter((r) => r.metric === m).sort((a, b) => a.rank - b.rank);
        const reset = h('button', { cls: 'btn btn-small btn-quiet', type: 'button', 'aria-label': `Reset ${names(m)}` }, 'Reset');
        reset.addEventListener('click', () => busy(reset, () => save(list.filter((r) => r.metric !== m), `${names(m)} reset.`).catch(failed)));
        return row([rowName(names(m)), rowSub(mine.map((r, i) => `${i + 1}. ${r.provider === '*' ? 'any source' : providerName(r.provider)}${r.device !== '*' ? ` (${devices.get(r.device) ?? r.device})` : r.device_type !== '*' ? ` (${r.device_type})` : ''}`).join(', '))], reset);
      });

      const shared = types.filter((t) => t.providers.length > 0);
      const kind = h('select', { name: 'kind', id: 'priority-kind' }, shared.map((t) => h('option', { value: t.code }, `${metricName(t.code)}${t.providers.length > 1 ? ` (${t.providers.length} sources)` : ''}`)));
      const who = h('select', { name: 'provider', id: 'priority-provider' });
      const fill = () => who.replaceChildren(...(shared.find((t) => t.code === kind.value)?.providers || []).map((p) => h('option', { value: p }, providerName(p))));
      kind.addEventListener('change', fill);
      // Start on a kind where there is something to choose.
      const contested = shared.find((t) => t.providers.length > 1);
      if (contested) kind.value = contested.code;
      fill();
      const submit = h('button', { cls: 'btn btn-small', type: 'submit' }, 'Count first');
      const form = h('form', { cls: 'controls' },
        h('label', { cls: 'control', for: 'priority-kind' }, h('span', { cls: 'field-label' }, 'Kind'), kind),
        h('label', { cls: 'control', for: 'priority-provider' }, h('span', { cls: 'field-label' }, 'Source'), who),
        submit,
      );
      form.addEventListener('submit', (e) => {
        e.preventDefault();
        if (!kind.value || !who.value) return;
        // Same as `node hale prefer`: this provider is first for the kind, the others keep their order after it.
        const first = { metric: kind.value, provider: who.value, device_type: '*', device: '*' };
        const same = (r) => r.metric === first.metric && r.provider === first.provider && r.device_type === first.device_type && r.device === first.device;
        const rest = list.filter((r) => r.metric === first.metric && !same(r)).sort((a, b) => a.rank - b.rank);
        const mine = [first, ...rest].map((r, i) => ({ metric: r.metric, provider: r.provider, device_type: r.device_type, device: r.device, rank: i + 1 }));
        busy(submit, () => save([...plain(list.filter((r) => r.metric !== first.metric)), ...mine], `${providerName(who.value)} now counts first for ${metricInText(first.metric)}.`).catch(failed));
      });
      const resetAll = h('button', { cls: 'btn btn-small btn-quiet', type: 'button' }, 'Reset all');
      resetAll.addEventListener('click', async () => {
        if (await confirmAction({ title: 'Reset every choice?', body: 'Olna goes back to counting a watch before a band, and a band before a phone.', action: 'Reset all' })) busy(resetAll, () => save([], 'All choices reset.').catch(failed));
      });
      return h('div', { cls: 'stack' },
        shared.length ? form : null,
        current.length ? h('ul', { cls: 'list' }, current) : h('div', { cls: 'empty empty-small' }, 'No choices yet. Olna counts a watch before a band, and a band before a phone.'),
        current.length > 1 && h('div', { cls: 'more-row' }, resetAll),
      );
    },
  );
}

export function renderSources(part) {
  const current = ['deliveries', 'priority'].includes(part) ? part : '';
  const switchBtn = state.status.sources.length > 0 && h('button', { cls: 'btn btn-small', type: 'button', id: 'switch-device', onclick: openSwitchDevice }, 'Switch device');
  return page('sources', pageHead('Sources', switchBtn),
    parts('Sources', '#/sources', current, [['', 'Sources'], ['deliveries', 'Deliveries'], ['priority', 'Which counts']]),
    h('section', {}, h('h2', { cls: 'visually-hidden' }, current === 'deliveries' ? 'Deliveries' : current === 'priority' ? 'Which source counts' : 'Sources'), current === 'deliveries' ? deliveriesPart() : current === 'priority' ? priorityPart() : providersPart()),
    current === '' && switchesPart(),
  );
}

// ----------------------------------------------------------------- profile

const MINUTES = { auto: 'Automatic', heart_rate: 'Heart rate', device: 'The device' };

// What Hale needs to know about the person to count exercise minutes from heart rate.
export function profileSection() {
  const line = h('p', { cls: 'caption', role: 'status' });
  const job = h('p', { cls: 'notice', role: 'status', hidden: true });
  let timer = null;
  let seen = false;
  const watchJobs = () => {
    clearInterval(timer);
    const look = async () => {
      try {
        const running = (await api('/api/jobs')).jobs.filter((j) => j.status === 'running');
        if (running.length) seen = true;
        job.hidden = running.length === 0;
        job.textContent = running.map((j) => `Working in the background: ${j.name}${j.total ? `, ${num(j.done)} of ${num(j.total)}` : ''}…`).join(' ');
        if (!running.length) {
          clearInterval(timer);
          // Redraw only when a recount really finished, or the page would redraw itself forever.
          if (seen) refresh(true).catch(() => {});
        }
      } catch {
        clearInterval(timer);
      }
    };
    timer = setInterval(look, 1500);
    look();
  };
  addCleanup(() => clearInterval(timer));
  const body = lazy(
    async () => api('/api/profile'),
    (p) => {
      const hrNote = (x) => (x.max_hr_used ? `Heart rate zones count from ${x.max_hr_used} bpm.` : 'Without a birth year or a maximum, zones cannot be worked out.');
      line.textContent = hrNote(p);
      const field = (key, name, sub, limits) => {
        const saved = savedMark();
        const input = h('input', { type: 'number', inputmode: 'numeric', name: key, value: p[key] ?? '', 'aria-label': `${name}, ${sub}`, placeholder: 'Not set', ...limits });
        input.addEventListener('change', async () => {
          try {
            const res = await api('/api/profile', { method: 'PUT', body: { [key]: input.value === '' ? null : Number(input.value) } });
            line.textContent = hrNote(res);
            flash(saved, res.recounting ? 'Saved. Counting again' : 'Saved');
            if (res.recounting) watchJobs();
          } catch (err) {
            flash(saved, err.message, true);
            input.value = p[key] ?? '';
          }
        });
        return row([rowName(name), rowSub(sub)], saved, input);
      };
      const mSaved = savedMark();
      const from = h('select', { name: 'exercise_minutes_from', 'aria-label': 'Exercise minutes come from' }, Object.entries(MINUTES).map(([v, t]) => h('option', { value: v }, t)));
      from.value = p.exercise_minutes_from;
      from.addEventListener('change', async () => {
        try {
          await api('/api/profile', { method: 'PUT', body: { exercise_minutes_from: from.value } });
          flash(mSaved, 'Saved');
        } catch (err) {
          flash(mSaved, err.message, true);
        }
      });
      watchJobs();
      return h('div', { cls: 'stack' },
        h('ul', { cls: 'list' },
          field('birth_year', 'Birth year', 'used when no maximum is set', { min: 1900, max: 2025, step: 1 }),
          field('max_hr', 'Maximum heart rate', 'beats per minute', { min: 100, max: 230, step: 1 }),
        ),
        line,
        job,
        more('Advanced', h('ul', { cls: 'list' }, row([rowName('Exercise minutes'), rowSub('Automatic uses the device when it reports them.')], mSaved, from))),
      );
    },
    2,
  );
  return h('section', {}, h('h3', { cls: 'eyebrow' }, 'Heart rate'), body);
}

// --------------------------------------------------------- keeping and leaving

// The settings about how long things are kept and how they leave: the rows a person rarely
// needs. The export link is given, so its row and the box that changes it stay in step.
export function keepingRows(exportLink) {
  const s = state.status;
  const keep = h('select', { name: 'retention', 'aria-label': 'How long to keep readings' }, h('option', { value: 'all' }, 'Keep everything'), h('option', { value: 'days' }, 'Keep for a number of days'));
  const days = h('input', { type: 'number', name: 'retention_days', min: 30, max: 36500, step: 1, 'aria-label': 'Days to keep readings', value: s.retention_days ?? 365 });
  const sync = () => (days.hidden = keep.value === 'all');
  keep.value = s.retention_days == null ? 'all' : 'days';
  sync();
  keep.addEventListener('change', sync);
  const saved = savedMark();
  const save = h('button', { cls: 'btn btn-small', type: 'button' }, 'Save');
  save.addEventListener('click', async () => {
    const wanted = keep.value === 'all' ? null : Number(days.value);
    if (wanted != null && !(await confirmAction({ title: `Remove readings older than ${num(wanted)} days?`, body: 'Once a day, readings, workouts, events, original payloads and delivery log entries older than that are removed for good. The day values stay, so trends keep working.', action: 'Remove older readings', danger: true }))) return;
    busy(save, async () => {
      try {
        const res = await api('/api/retention', { method: 'PUT', body: wanted == null ? { days: null } : { days: wanted, confirm: true } });
        state.status.retention_days = res.retention_days;
        state.status.retention_confirmed = wanted != null;
        flash(saved, 'Saved');
      } catch (err) {
        flash(saved, err.message, true);
      }
    });
  });

  const raw = h('button', { cls: 'btn btn-small', type: 'button' }, s.raw_storage === 'off' ? 'Turn on' : 'Turn off');
  const rawText = (off) => `Holds ${plural(s.archive.raw_payloads, 'payload')}, ${bytes(s.archive.raw_bytes)}. ${off ? 'New payloads are not kept.' : 'Each delivery is kept as it arrived.'}`;
  const rawNote = h('div', { cls: 'row-sub', 'aria-live': 'polite' }, rawText(s.raw_storage === 'off'));
  raw.addEventListener('click', async () => {
    const turnOff = state.status.raw_storage !== 'off';
    // A payload holds every record as it was sent, also one that was deleted at the source
    // later. Turning this off can take the stored ones away too.
    let remove = false;
    if (turnOff && s.archive.raw_payloads > 0) {
      const answer = await ask({
        title: 'Stop keeping original payloads?',
        body: `${plural(s.archive.raw_payloads, 'payload')} ${s.archive.raw_payloads === 1 ? 'is' : 'are'} stored so far. Removing them is for good: nothing can be read again from them. Your readings stay either way.`,
        choices: [{ label: 'Stop and keep them', value: 'keep', quiet: true }, { label: 'Stop and remove them', value: 'remove', danger: true }],
      });
      if (answer == null) return;
      remove = answer === 'remove';
    }
    busy(raw, async () => {
      try {
        const res = await api('/api/raw-storage', { method: 'PUT', body: remove ? { enabled: false, remove: true } : { enabled: !turnOff } });
        state.status.raw_storage = res.raw_storage;
        if (remove) Object.assign(s.archive, { raw_payloads: 0, raw_bytes: 0 });
        raw.textContent = turnOff ? 'Turn on' : 'Turn off';
        rawNote.textContent = rawText(turnOff);
      } catch (err) {
        rawNote.textContent = err.message;
      }
    });
  });
  const rawBox = h('input', { type: 'checkbox', role: 'switch', cls: 'switch', id: 'export-raw' });
  rawBox.addEventListener('change', () => (exportLink.href = rawBox.checked ? '/api/export?raw=1' : '/api/export'));
  return [
    row([rowName('How long to keep readings'), rowSub(s.retention_days != null && !s.retention_confirmed ? 'A number of days was set earlier, but nothing is removed until you save it again here.' : 'Older readings are removed once a day. The day values stay, so trends keep working.')], saved, h('div', { cls: 'row-controls' }, keep, days, save)),
    row([rowName('Keep original payloads'), rawNote], raw),
    row([h('label', { cls: 'row-name', for: 'export-raw' }, 'Export with the original payloads'), rowSub('The next export also holds each delivery as it arrived.')], rawBox),
    row([rowName('Back up the database'), rowSub('A consistent copy of the database file.')], h('a', { cls: 'btn btn-small', href: '/api/backup', download: 'hale.db' }, 'Download')),
  ];
}

// ------------------------------------------------------------------ server

export function serverSection() {
  const hl = state.health;
  if (!hl) return h('div', { cls: 'empty empty-small' }, 'The status of the server could not be loaded. Reload the page to try again.');
  const disk = hl.disk;
  const lines = [
    ['Version', hl.version],
    ['Disk', disk ? `${Math.round(disk.used * 100)}% full, ${bytes(disk.free_bytes)} free of ${bytes(disk.total_bytes)}` : 'unknown'],
    ['Database', hl.database ? `${bytes(hl.database.bytes)}, ${plural(hl.database.readings, 'reading')}` : 'unknown'],
    ['Running for', hl.uptime_seconds < 3600 ? `${Math.round(hl.uptime_seconds / 60)} min` : hl.uptime_seconds < 172800 ? `${Math.round(hl.uptime_seconds / 3600)} h` : `${Math.round(hl.uptime_seconds / 86400)} days`],
  ];
  // What needs attention is on Today, so it is not said again here.
  return h('dl', { cls: 'facts' }, lines.map(([k, v]) => [h('dt', {}, k), h('dd', {}, v)]));
}

// ------------------------------------------------------------------ people

// For the admin of a server with several people: who is here, inviting and removing.
// The server tells an admin how many people it has; that is how this part knows to show.
export function peopleSection() {
  if (!state.health?.server) return null;
  const failed = (err) => toast(err.message, { error: true });
  return lazy(
    async () => {
      const [{ users }, { invitations }] = await Promise.all([api('/api/admin/users'), api('/api/admin/invitations')]);
      return { users, invitations };
    },
    ({ users, invitations }, reload) => {
      const people = users.map((u) => {
        const remove = h('button', { cls: 'btn btn-small btn-quiet-danger', type: 'button', 'aria-label': `Remove ${u.name}` }, 'Remove');
        remove.addEventListener('click', async () => {
          if (!(await confirmAction({ title: `Remove ${u.name}?`, body: 'Their account and everything stored for them is deleted. This cannot be undone.', action: 'Remove', danger: true }))) return;
          busy(remove, async () => {
            await api('/api/admin/users', { method: 'DELETE', body: { id: u.id } });
            toast(`${u.name} was removed.`);
            reload();
          }).catch(failed);
        });
        // For a member who lost their key. The admin gets a code, never a key: the server
        // makes the new key and shows it to whoever redeems the code on the sign-in page.
        const newKey = h('button', { cls: 'btn btn-small', type: 'button', 'aria-label': `Reset code for ${u.name}` }, 'Reset code');
        newKey.addEventListener('click', async () => {
          if (!(await confirmAction({ title: `Make a reset code for ${u.name}?`, body: 'Nothing changes for them until the code is redeemed. Whoever redeems it gets their new key, and their old key and sign-ins stop working. Their data and connections stay as they are.', action: 'Make code' }))) return;
          busy(newKey, async () => {
            const made = await api('/api/admin/users/reset', { method: 'POST', body: { id: u.id } });
            openDialog(
              `Reset code for ${u.name}`,
              h('div', { cls: 'stack' },
                h('p', {}, `Give this code to ${u.name} and to nobody else. It works once, for 24 hours, and is shown only now.`),
                copyField('Reset code', made.code, { secret: true }),
                h('p', {}, `On the sign-in page they choose “No key?”, then “I lost my key”. You never see their new key.`),
                h('p', { cls: 'caption' }, `Whoever redeems the code gets the new key. If you redeemed it yourself, you would be signed in as ${u.name}. They would notice: their key stops working, and their page says from then on that the key was replaced, and when.`),
              ),
              { onClose: reload },
            );
          }).catch(failed);
        });
        const withdrawReset = h('button', { cls: 'btn btn-small', type: 'button', 'aria-label': `Withdraw the reset code for ${u.name}` }, 'Withdraw code');
        withdrawReset.addEventListener('click', () => busy(withdrawReset, async () => {
          await api('/api/admin/users/reset', { method: 'DELETE', body: { id: u.id } });
          toast('Reset code withdrawn');
          reload();
        }).catch(failed));
        const resetText = u.reset?.state === 'open' ? ' · reset code open' : u.reset?.state === 'used' ? ` · reset code used ${ago(u.reset.at)}` : '';
        return row(
          [
            // The first account is called Admin unless it was renamed: the role is not said twice.
            rowName(u.name, u.role === 'admin' && u.name.toLowerCase() !== 'admin' && h('span', { cls: 'badge' }, 'Admin')),
            // Where they asked to be reached: a link that opens a letter to them.
            u.email && h('div', { cls: 'row-sub' }, h('a', { cls: 'link', href: `mailto:${u.email}` }, u.email)),
            rowSub(`Joined ${dayText(new Date(u.created * 1000).toISOString().slice(0, 10))} · last delivery ${ago(u.last_delivery)} · ${bytes(u.bytes)}${resetText}`),
          ],
          (u.reset?.state === 'open' || u.role === 'member') && h('div', { cls: 'row-controls' }, u.reset?.state === 'open' && withdrawReset, u.role === 'member' && newKey, u.role === 'member' && remove),
        );
      });
      const open = invitations.filter((i) => !i.used && !i.expired).map((i) => {
        const withdraw = h('button', { cls: 'btn btn-small', type: 'button' }, 'Withdraw');
        withdraw.addEventListener('click', () => busy(withdraw, async () => {
          await api('/api/admin/invitations', { method: 'DELETE', body: { id: i.id } });
          toast('Invitation withdrawn');
          reload();
        }).catch(failed));
        const daysLeft = Math.max(1, Math.ceil((i.expires - Date.now() / 1000) / 86400));
        return row([rowName('Invitation, not used yet'), rowSub(`Made ${ago(i.created)} · works for ${plural(daysLeft, 'more day')}`)], withdraw);
      });
      const invite = h('button', { cls: 'btn', type: 'button', id: 'invite' }, 'Invite someone');
      invite.addEventListener('click', () => busy(invite, async () => {
        const made = await api('/api/admin/invitations', { method: 'POST', body: {} });
        openDialog(
          'Invitation',
          h('div', { cls: 'stack' },
            h('p', {}, 'For one person. It works once, for 7 days, and is shown only now.'),
            copyField('Code', made.code),
            copyField('Link', made.link),
          ),
          { onClose: reload },
        );
      }).catch(failed));
      // Every address at once, to paste into the To line of a letter to everyone.
      const addresses = users.map((u) => u.email).filter(Boolean);
      const copyAll = addresses.length > 0 && copyButton(addresses.join(', '), { label: addresses.length === 1 ? 'Copy the e-mail address' : `Copy ${addresses.length} e-mail addresses`, cls: 'btn' });
      if (copyAll) copyAll.id = 'copy-emails';
      return h('div', { cls: 'stack' }, h('ul', { cls: 'list' }, people, open), h('div', { cls: 'people-actions' }, invite, copyAll), h('p', { cls: 'caption' }, 'You see who is here and how to reach them, never their data.'));
    },
  );
}

// ------------------------------------------------------------------ Fitbit

// What stands in the way, in words for someone who is not technical. The server's own message is
// for whoever runs it: node hale providers shows it.
const FITBIT_SETUP = 'https://github.com/LaurensKersbergen/hale/blob/main/docs/fitbit.md';
const FITBIT_PROBLEMS = {
  reconnect: 'Google asks you to sign in again.',
  not_linked: 'Open the Google Health app on your phone, sign in with this Google account and follow the steps. After that, your data comes in by itself.',
  failed: 'The last update did not work completely. Olna tries again every hour.',
};

// The Fitbit row of Connections: whether it is connected, and the one thing to do next.
// Returns the row and a line under the list for what happens after the person goes to Google.
export function fitbitRow() {
  const note = h('p', { cls: 'caption conn-note', role: 'status', 'aria-live': 'polite' });
  const sub = h('span', { cls: 'row-sub' }, h('span', { cls: 'skeleton-text', role: 'status', 'aria-label': 'Loading' }));
  const end = h('span', { cls: 'row-end' });
  const li = h('li', { cls: 'row conn' }, h('span', { cls: 'row-icon' }, icon('pulse', 18)), h('div', { cls: 'row-main' }, rowName('Fitbit'), sub), end);

  const toGoogle = (button) =>
    busy(button, async () => {
      try {
        const res = await api('/api/providers/google-health/connect', { method: 'POST', body: {} });
        // A browser may block a window opened after a request, so the address is also shown as a link.
        const opened = window.open(res.url, '_blank', 'noopener');
        note.replaceChildren(opened ? 'Google opened in a new tab. Come back here when you are done. ' : '', h('a', { href: res.url, target: '_blank', rel: 'noopener' }, 'Open the Google sign-in'), h('span', {}, '.'));
      } catch (err) {
        // 400 and 503: whoever runs this server has not set up what connecting needs.
        if (![400, 503].includes(err.status)) note.textContent = 'That did not work. Try again in a few minutes.';
        else note.replaceChildren('Fitbit is not set up on this Olna yet. Ask the person who looks after it to do that first. ', h('a', { href: FITBIT_SETUP, target: '_blank', rel: 'noopener' }, 'How to set it up'));
      }
    });
  // Nobody is sent to Google before they have read what Hale will do there and pressed
  // Continue. The list follows the scopes in src/providers/google-health.js.
  const disclose = (button) => {
    let dialog = null;
    const goOn = h('button', { cls: 'btn btn-primary', type: 'button', id: 'fitbit-continue' }, 'Continue to Google');
    const cancel = h('button', { cls: 'btn', type: 'button' }, 'Cancel');
    goOn.addEventListener('click', () => {
      dialog.close();
      toGoogle(button);
    });
    cancel.addEventListener('click', () => dialog.close());
    dialog = openDialog('Before you go to Google', h('div', { cls: 'disclosure', id: 'fitbit-disclosure' },
      h('p', {}, 'Google will ask if Olna may see your Fitbit data. This is what Olna does with it.'),
      h('ul', { cls: 'plain' },
        h('li', {}, h('strong', {}, 'What Olna sees: '), 'your activity and fitness, your health measurements and your sleep. That is steps, heart rate, blood oxygen, weight, body fat, heart rate variability, active minutes, cardio fitness, resting heart rate, breathing rate, sleep and workouts. Olna also sees the email address of your Google account, to show which account is connected.'),
        h('li', {}, h('strong', {}, 'What Olna cannot do: '), 'change or delete anything at Google or Fitbit. Olna sends Google no health data.'),
        h('li', {}, h('strong', {}, 'Where it goes: '), 'to the computer this Olna runs on, kept apart from everyone else’s data. New data comes in every hour. Olna uses it for your daily briefing and keeps it in your history. Olna also keeps a copy of everything exactly as Google sent it, unless you turn off Keep original payloads under Settings. The access Google gives Olna is stored encrypted. The AI assistants you connect can see your data; other people who sign in here cannot.'),
        h('li', {}, h('strong', {}, 'How to stop: '), 'choose Disconnect under Connections. Olna asks Google to end the access and forgets the sign-in. You can also remove Olna in your Google account.'),
        h('li', {}, h('strong', {}, 'How to delete: '), 'data that is already in Olna stays until you remove it. Delete data under Sources removes what came from Fitbit. Delete all health data under Settings removes everything.'),
      ),
      h('p', { cls: 'caption' }, 'More in the ', h('a', { href: '/privacy', target: '_blank', rel: 'noopener' }, 'privacy statement'), '.'),
    ), { actions: [cancel, goOn] });
  };

  const connection = async () => (await api('/api/providers')).providers.find((p) => p.provider === 'google-health');

  const load = async () => {
    let c;
    try {
      c = await connection();
    } catch {
      sub.textContent = 'Olna could not check this. Try again in a few minutes.';
      return;
    }
    if (!c) {
      sub.textContent = 'Not connected';
      const connect = h('button', { cls: 'btn btn-small', type: 'button', 'aria-label': 'Connect Fitbit' }, 'Connect');
      connect.addEventListener('click', () => disclose(connect));
      end.replaceChildren(connect);
      return;
    }
    const needs = c.status === 'reconnect';
    // Just connected: the first update takes a while, and that is not a problem yet.
    const first = !c.last_synced && !c.problem && Date.now() / 1000 - c.connected < 2 * 86400;
    const state_ = needs ? ['is-bad', 'Sign in again'] : c.problem === 'not_linked' ? ['is-warn', 'Finish on your phone'] : c.quiet && !first ? ['is-warn', 'Quiet'] : ['is-ok', 'Connected'];
    const sofar = c.last_synced ? `updated ${ago(c.last_synced)}` : first ? 'your history is on its way' : 'no data yet';
    // Without an e-mail address the account is an id at Google, which says nothing to a person.
    const account = c.account?.includes('@') ? c.account : 'Google account';
    sub.replaceChildren(`${account} · ${sofar}`);
    const manage = h('button', { cls: 'btn btn-small', type: 'button', 'aria-label': 'Manage Fitbit' }, 'Manage');
    manage.addEventListener('click', () => {
      let dialog = null;
      const said = h('p', { cls: 'caption', role: 'status', 'aria-live': 'polite' });
      const updateNow = h('button', { cls: 'btn', type: 'button' }, 'Update now');
      updateNow.addEventListener('click', () => busy(updateNow, async () => {
        try {
          await api('/api/providers/google-health/sync', { method: 'POST', body: {} });
          said.textContent = 'Done. Your newest data is in.';
        } catch (err) {
          if (err.status === 409) said.textContent = 'Olna is already updating. Look again in a few minutes.';
          else said.textContent = FITBIT_PROBLEMS[(await connection().catch(() => null))?.problem] || 'The update did not work. Try again in a few minutes.';
        }
      }));
      const again = needs && h('button', { cls: 'btn btn-primary', type: 'button' }, 'Connect again');
      if (again) again.addEventListener('click', () => (dialog.close(), disclose(manage)));
      const leave = h('button', { cls: 'btn btn-quiet-danger', type: 'button' }, 'Disconnect');
      leave.addEventListener('click', async () => {
        if (!(await confirmAction({ title: 'Disconnect Fitbit?', body: 'No new data comes in from Fitbit, and Olna forgets the sign-in. Data that is already in Olna stays.', action: 'Disconnect', danger: true }))) return;
        busy(leave, async () => {
          try {
            await api('/api/providers/google-health', { method: 'DELETE' });
            toast('Fitbit disconnected');
            dialog.close();
          } catch {
            said.textContent = 'That did not work. Try again in a few minutes.';
          }
        });
      });
      dialog = openDialog('Fitbit', h('div', { cls: 'stack' },
        h('dl', { cls: 'facts' },
          h('dt', {}, 'Account'), h('dd', {}, account),
          h('dt', {}, 'Status'), h('dd', {}, badge(...state_)),
          h('dt', {}, 'Your data'), h('dd', {}, sofar.replace(/^./, (l) => l.toUpperCase())),
        ),
        c.problem && h('p', { cls: 'hint' }, FITBIT_PROBLEMS[c.problem]),
        said,
      ), { actions: [leave, !needs && updateNow, again].filter(Boolean), onClose: () => refresh(true) });
    });
    end.replaceChildren(badge(...state_), manage);
  };
  load();
  return { row: li, note };
}
