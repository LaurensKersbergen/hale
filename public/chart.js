// The charts, drawn as SVG with no library. They get the same values the words and the table
// beside them show, so a picture and its text can never disagree. The sums are in trend.js.
import { h } from './ui.js';
import { DAY, niceTicks, strokes } from './trend.js';

const SERIES_CLASSES = ['s0', 's1', 's2', 's3', 's4', 's5'];
const f = (n) => n.toFixed(1);
let ids = 0;

// "2026-12-05 14:00" and "2026-12-05" are both read as UTC; only the spacing between points matters.
export const timeOf = (label) => Date.parse(String(label).replace(' ', 'T') + (String(label).length <= 10 ? 'T00:00:00Z' : ':00Z'));

const dateLabel = (t, options) => new Date(t).toLocaleDateString('en-US', { timeZone: 'UTC', ...options });

// Dates under a chart, as often as they fit and always under a day that is there: weekdays for a
// week, months for a year, days for what is between.
function dates(t0, t1, room, x) {
  const span = t1 - t0;
  if (span > 200 * DAY) {
    const starts = [];
    const d = new Date(t0);
    for (let m = Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1); m <= t1; m = Date.UTC(new Date(m).getUTCFullYear(), new Date(m).getUTCMonth() + 1, 1)) starts.push(m);
    const every = Math.ceil(starts.length / Math.max(2, Math.floor(room / 48)));
    return starts.filter((_, i) => i % every === 0).map((t) => ({ x: x(t), text: dateLabel(t, { month: 'short' }) }));
  }
  const days = Math.round(span / DAY);
  const week = days <= 7;
  const every = Math.max(1, Math.ceil((days + 1) / Math.max(2, week ? Math.floor(room / 40) : Math.min(5, Math.floor(room / 88)))));
  const last = Math.floor(t1 / DAY) * DAY;
  const out = [];
  for (let t = last; t >= t0 - 1; t -= every * DAY) out.unshift({ x: x(t), text: dateLabel(t, week ? { weekday: 'short' } : { month: 'short', day: 'numeric' }) });
  return out;
}

// Light behind a colour: from the pale end of its hue at the bottom to the full one at the top.
const fade = (id, extra = {}) =>
  h('linearGradient', { id, x1: 0, y1: 1, x2: 0, y2: 0, ...extra }, h('stop', { offset: 0, cls: 'hue-pale' }), h('stop', { offset: 1, cls: 'hue-full' }));

// What every chart has: quiet lines across, their values at the right where the newest reading
// is, dates below, at most one dotted line to hold them against, and a way to go through
// the values with a pointer, a finger or the arrow keys.
//   at          the x of every value, in order
//   say(i)      the words for value i, for a screen reader
//   onPoint(i)  value i is chosen, or null when nothing is
//   onNewest    the number shown at rest is the newest value, not that of a week
//   events      days something changed that the values do not show, such as another device:
//               [{ x, text }], each a dashed line from top to bottom with a word at its head
function frame({ width, height, pad, y, ticks, tickText, dateMarks, level, label, at, say, onPoint, marks, defs, animate, line = true, onNewest = false, events = [] }) {
  const right = width - pad.r;
  const grid = ticks.map((v) => [
    h('line', { cls: 'grid', x1: 0, x2: right, y1: f(y(v)), y2: f(y(v)) }),
    h('text', { x: width, y: f(y(v) + 4), 'text-anchor': 'end' }, tickText(v)),
  ]);
  const axis = dateMarks.map((d) => {
    const half = d.text.length * 3.2;
    const anchor = d.x - half < 0 ? 'start' : d.x + half > width ? 'end' : 'middle';
    return h('text', { x: f(anchor === 'start' ? 0 : anchor === 'end' ? width : d.x), y: height - 5, 'text-anchor': anchor }, d.text);
  });
  const middle = level != null && h('line', { cls: 'average', x1: 1, x2: right, y1: f(y(level)), y2: f(y(level)) });
  const cursor = line && h('line', { cls: 'cursor', y1: pad.t - 6, y2: height - pad.b, visibility: 'hidden' });
  // The word stands beside its line, on the side where there is room for it.
  const flags = events.map((e) => {
    const left = e.x + e.text.length * 6 + 8 > right;
    return h('g', { cls: 'event' }, h('line', { x1: f(e.x), x2: f(e.x), y1: pad.t + 2, y2: height - pad.b }), h('text', { x: f(e.x + (left ? -5 : 5)), y: pad.t + 10, 'text-anchor': left ? 'end' : 'start' }, e.text));
  });
  const svg = h('svg', { cls: `chart ${animate ? 'is-first' : ''}`, viewBox: `0 0 ${width} ${height}`, width, height, role: 'img', 'aria-label': label },
    h('defs', {}, defs), grid, axis, marks.under, flags, cursor, middle, marks.over);

  let chosen = null;
  const host = h('div', { cls: 'chart-scrub', role: 'slider', tabindex: 0, 'aria-label': label, 'aria-orientation': 'horizontal', 'aria-valuemin': 0, 'aria-valuemax': at.length - 1 }, svg);
  const tell = (i) => {
    host.setAttribute('aria-valuenow', i);
    host.setAttribute('aria-valuetext', say(i));
  };
  const choose = (i) => {
    if (i === chosen) return;
    chosen = i;
    svg.classList.toggle('is-chosen', i != null);
    if (cursor) {
      cursor.setAttribute('visibility', i == null ? 'hidden' : 'visible');
      if (i != null) for (const end of ['x1', 'x2']) cursor.setAttribute(end, f(at[i]));
    }
    marks.choose(i);
    tell(i ?? at.length - 1);
    onPoint(i);
  };
  tell(at.length - 1);
  const move = (e) => {
    const box = svg.getBoundingClientRect();
    const px = ((e.clientX - box.left) / box.width) * width;
    let best = 0;
    for (let i = 1; i < at.length; i++) if (Math.abs(at[i] - px) < Math.abs(at[best] - px)) best = i;
    choose(best);
  };
  host.addEventListener('pointermove', move);
  host.addEventListener('pointerdown', move);
  for (const end of ['pointerleave', 'pointercancel', 'blur']) host.addEventListener(end, () => choose(null));
  host.addEventListener('keydown', (e) => {
    // Unless the newest value is what is shown at rest, the first arrow goes to that one.
    const from = chosen ?? at.length - 1;
    const one = chosen == null && !onNewest ? 0 : 1;
    const to = { ArrowLeft: from - one, ArrowDown: from - one, ArrowRight: from + one, ArrowUp: from + one, PageDown: from - 7, PageUp: from + 7, Home: 0, End: at.length - 1 }[e.key];
    if (e.key === 'Escape' && chosen != null) {
      e.stopPropagation();
      return choose(null);
    }
    if (to == null || e.metaKey || e.ctrlKey || e.altKey) return;
    e.preventDefault();
    e.stopPropagation();
    choose(Math.max(0, Math.min(at.length - 1, to)));
  });
  return host;
}

const padFor = (texts) => ({ l: 7, r: Math.max(...texts.map((t) => t.length)) * 6.4 + 22, t: 14, b: 26 });

// The area between two edges, wherever both are known.
function bandPath(band, x, y) {
  const parts = [];
  let open = false;
  for (const b of band) {
    if (b.lo == null) open = false;
    else {
      if (!open) parts.push([]);
      open = true;
      parts.at(-1).push(b);
    }
  }
  return parts.filter((p) => p.length > 1).map((p) => `M${p.map((b) => `${f(x(b.t))} ${f(y(b.hi))}`).join('L')}L${[...p].reverse().map((b) => `${f(x(b.t))} ${f(y(b.lo))}`).join('L')}Z`).join('');
}

// A bar with a round top that stands flat on its line.
const barPath = (x, w, top, bottom) => {
  const r = Math.min(w / 2, 5, Math.max(0, bottom - top));
  return `M${f(x)} ${f(bottom)}V${f(top + r)}Q${f(x)} ${f(top)} ${f(x + r)} ${f(top)}H${f(x + w - r)}Q${f(x + w)} ${f(top)} ${f(x + w)} ${f(top + r)}V${f(bottom)}Z`;
};

// One kind of reading over time.
//   series       [{ points: [{ t, v }], trend }], every series with a point for the same moments; with
//                a trend the line follows that and the points are dots around it
//   form         'line' for what goes up and down, 'bars' for what adds up over a day
//   from, to     the first and last moment of the range, also when nothing was measured then
//   step         the time one value stands for
//   band         what was usual at each moment: [{ t, lo, hi }]
//   level        one value to hold them against, a target or an average, as a dotted line
//   events       [{ t, text }]: days to mark, such as the day of another device
export function trendChart({ series, form, from, to, step, band = [], level, width, height = 232, label, say, animate, onPoint, onNewest, events = [] }) {
  const times = series[0].points.map((p) => p.t);
  const values = series.flatMap((s) => [...s.points, ...(s.trend || [])].map((p) => p.v)).filter((v) => v != null);
  const edges = [...band.flatMap((b) => (b.lo == null ? [] : [b.lo, b.hi])), ...(level == null ? [] : [level])];
  const bars = form === 'bars';
  const low = Math.min(...values, ...edges);
  // Bars stand on zero. A line does not have to, but what cannot be negative is not drawn below it.
  let ticks = niceTicks(bars ? 0 : low, Math.max(...values, ...edges, bars ? 1 : -Infinity));
  if (Math.min(...values) >= 0) ticks = ticks.filter((v) => v >= 0);
  // One way of writing for the whole axis: all in thousands or none, and as many decimals each.
  const thousands = ticks.at(-1) >= 10000;
  const decimals = Math.max(...ticks.map((v) => (String(thousands ? v / 1000 : v).split('.')[1] || '').length));
  const text = (v) => (v === 0 ? '0' : `${(thousands ? v / 1000 : v).toLocaleString('en-US', { minimumFractionDigits: decimals, maximumFractionDigits: decimals })}${thousands ? 'k' : ''}`);
  const pad = padFor(ticks.map(text));
  const right = width - pad.r;
  const y = (v) => pad.t + (1 - (v - ticks[0]) / (ticks.at(-1) - ticks[0] || 1)) * (height - pad.t - pad.b);
  const slots = Math.round((to - from) / step) + 1;
  const slot = (right - (bars ? 0 : pad.l)) / (bars ? slots : 1);
  const x = bars ? (t) => ((t - from) / step + 0.5) * slot : (t) => (to === from ? right - 8 : pad.l + ((t - from) / (to - from)) * (right - 8 - pad.l));
  if (bars) pad.l = 0;
  const at = times.map(x);
  const id = `chart-${++ids}`;
  const over = [];
  const choosers = [];

  if (bars) {
    const w = Math.min(36, Math.max(2, slot - Math.max(2, slot * 0.34)));
    const drawn = series[0].points.map((p) => p.v != null && h('path', { cls: 'bar', d: barPath(x(p.t) - w / 2, w, Math.min(y(p.v), y(0) - (p.v > 0 ? 1.5 : 0)), y(0)), fill: `url(#${id})` }));
    over.push(h('g', { cls: 'bars s0' }, drawn));
    choosers.push((i) => drawn.forEach((bar, n) => bar && bar.classList.toggle('is-chosen', n === i)));
  } else {
    series.forEach((s, n) => {
      const cls = SERIES_CLASSES[n % SERIES_CLASSES.length];
      const runs = strokes(s.points);
      const roomy = (right - pad.l) / Math.max(1, (to - from) / step) >= 8;
      const dots = runs.flatMap((run) => (roomy || s.trend || run.length === 1 ? run : [])).map((p) => h('circle', { cls: `dot ${cls}`, cx: f(x(p.t)), cy: f(y(p.v)), r: s.trend && !roomy ? 1.5 : 2.5 }));
      // The newest value glows. Under the pointer the same dot goes to the value there.
      const newest = s.points.findLastIndex((p) => p.v != null);
      const now = h('g', { cls: `now ${cls}` }, h('circle', { cls: 'halo', r: 10 }), h('circle', { cls: 'dot-ring', r: 5.5 }));
      const put = (i) => {
        const p = s.points[i];
        now.setAttribute('visibility', p?.v == null ? 'hidden' : 'visible');
        if (p?.v != null) now.setAttribute('transform', `translate(${f(x(p.t))} ${f(y(p.v))})`);
      };
      put(newest);
      choosers.push((i) => put(i ?? newest));
      const d = (s.trend ? strokes(s.trend) : runs).filter((run) => run.length > 1).map((run) => `M${run.map((p) => `${f(x(p.t))} ${f(y(p.v))}`).join('L')}`).join('');
      over.push(h('path', { cls: `line ${cls}`, d: d || 'M0 0' }), dots, now);
    });
  }
  return frame({
    width, height, pad, y, ticks, tickText: text, level, label, at, say, onPoint, onNewest, animate, line: !bars,
    events: events.filter((e) => e.t >= from && e.t <= to).map((e) => ({ x: x(e.t), text: e.text })),
    dateMarks: dates(from, to, right, x),
    defs: [
      bars && fade(id, { gradientUnits: 'userSpaceOnUse', y1: f(y(0)), y2: f(pad.t) }),
      animate && !bars && h('clipPath', { id: `${id}-open` }, h('rect', { cls: 'reveal', x: -12, y: -12, width: width + 24, height: height + 24 })),
    ],
    marks: {
      under: band.length > 0 && h('path', { cls: 'band s0', d: bandPath(band, x, y) || 'M0 0' }),
      over: h('g', animate && !bars ? { 'clip-path': `url(#${id}-open)` } : {}, over),
      choose: (i) => choosers.forEach((choose) => choose(i)),
    },
  });
}

const clock = (min) => `${String(Math.floor((((min % 1440) + 1440) % 1440) / 60)).padStart(2, '0')}:${String(((min % 60) + 60) % 60).padStart(2, '0')}`;

// Every night as a bar from falling asleep, at the top, to waking up, on a clock that runs down.
//   nights  [{ t, onset, wake }] in minutes from midnight of the day of waking
export function nightsChart({ nights, from, to, step, width, height = 252, label, say, animate, onPoint, onNewest, events = [] }) {
  const first = Math.min(...nights.map((n) => n.onset));
  const last = Math.max(...nights.map((n) => n.wake));
  const every = last - first > 900 ? 240 : 120;
  const top = Math.floor((first - 10) / every) * every;
  const bottom = Math.ceil((last + 10) / every) * every;
  // Four hours apart is enough to read a night by.
  const ticks = [];
  for (let m = Math.ceil(top / 240) * 240; m <= bottom; m += 240) ticks.push(m);
  const pad = { ...padFor(['00:00']), l: 0 };
  const y = (m) => pad.t + ((m - top) / (bottom - top)) * (height - pad.t - pad.b);
  const slots = Math.round((to - from) / step) + 1;
  const slot = (width - pad.r) / slots;
  const x = (t) => ((t - from) / step + 0.5) * slot;
  const w = Math.min(28, Math.max(2, slot - Math.max(2, slot * 0.34)));
  const id = `chart-${++ids}`;
  const bars = nights.map((n) => h('rect', { cls: 'bar', x: f(x(n.t) - w / 2), y: f(y(n.onset)), width: f(w), height: f(Math.max(2, y(n.wake) - y(n.onset))), rx: f(Math.min(w / 2, 7)), fill: `url(#${id})` }));
  return frame({
    width, height, pad, y, ticks, tickText: clock, label, at: nights.map((n) => x(n.t)), say, onPoint, onNewest, animate, line: false,
    events: events.filter((e) => e.t >= from && e.t <= to).map((e) => ({ x: x(e.t), text: e.text })),
    dateMarks: dates(from, to, width - pad.r, x),
    // Pale as the night begins, deepening towards waking.
    defs: fade(id, { y1: 0, y2: 1 }),
    marks: { over: h('g', { cls: 'bars is-nights s0' }, bars), choose: (i) => bars.forEach((bar, n) => bar.classList.toggle('is-chosen', n === i)) },
  });
}

// ------------------------------------------------------------- the small one, for Today

// The last month of one kind in a tile: its line, and the newest value aglow. It stretches with
// the tile, so the strokes keep their width and a dot is a line of no length with a round end.
export function spark(points) {
  if (points.length < 2) return h('span', { cls: 'spark' });
  const [w, ht] = [120, 40];
  const all = points.map((p) => p.v);
  const min = Math.min(...all);
  const size = Math.max(...all) - min || 1;
  const [t0, t1] = [points[0].t, points.at(-1).t];
  const x = (t) => ((t - t0) / (t1 - t0 || 1)) * w;
  const y = (v) => ht - 4 - ((v - min) / size) * (ht - 8);
  const newest = `M${f(x(t1))} ${f(y(points.at(-1).v))}h0`;
  return h('svg', { cls: 'spark', viewBox: `0 0 ${w} ${ht}`, preserveAspectRatio: 'none', 'aria-hidden': 'true' },
    h('polyline', { points: points.map((p) => `${f(x(p.t))},${f(y(p.v))}`).join(' ') }),
    ['halo', 'ring', 'dot'].map((cls) => h('path', { cls, d: newest })),
  );
}
