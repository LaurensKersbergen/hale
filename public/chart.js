// A line chart drawn as SVG, with no library. It gets the same rows the table below it shows,
// so the picture and its text alternative can never disagree.

const SERIES_CLASSES = ['s0', 's1', 's2', 's3', 's4', 's5'];

// "2026-12-05 14:00" and "2026-12-05" are both read as UTC; only the spacing between points matters.
export const timeOf = (label) => Date.parse(String(label).replace(' ', 'T') + (String(label).length <= 10 ? 'T00:00:00Z' : ':00Z'));

// Round tick values: 1, 2, 5 times a power of ten, so the axis reads "60, 70, 80" and not "61.3, 68.9".
function niceTicks(min, max, count = 4) {
  if (min === max) {
    const pad = Math.abs(min) * 0.1 || 1;
    min -= pad;
    max += pad;
  }
  const raw = (max - min) / count;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 5, 10].map((m) => m * mag).find((s) => s >= raw);
  const first = Math.floor(min / step) * step;
  const ticks = [];
  for (let v = first; v <= max + step * 0.999; v += step) ticks.push(Number(v.toFixed(10)));
  return ticks.slice(0, 8);
}

const short = (n) => (Math.abs(n) >= 10000 ? `${Math.round(n / 1000)}k` : Number(n.toFixed(Math.abs(n) < 10 ? 1 : 0)).toLocaleString('en-US'));

let clips = 0;

// series: [{ name, points: [{ t, v }] }] with v null for a gap. Returns an <svg> element.
//   animate  the lines are drawn in from the left, once
//   onPoint  called with the index of the row under the pointer, or null when it leaves
export function lineChart(h, { series, width, height = 240, bucket, label, animate = false, onPoint }) {
  const pad = { l: 44, r: 12, t: 12, b: 26 };
  const all = series.flatMap((s) => s.points.filter((p) => p.v != null));
  const ts = all.map((p) => p.t);
  const vs = all.map((p) => p.v);
  const t0 = Math.min(...ts);
  const t1 = Math.max(...ts);
  const yt = niceTicks(Math.min(...vs), Math.max(...vs));
  const y0 = yt[0];
  const y1 = yt[yt.length - 1];
  const x = (t) => pad.l + (t1 === t0 ? (width - pad.l - pad.r) / 2 : ((t - t0) / (t1 - t0)) * (width - pad.l - pad.r));
  const y = (v) => pad.t + (1 - (v - y0) / (y1 - y0 || 1)) * (height - pad.t - pad.b);
  const f = (n) => n.toFixed(1);

  const grid = yt.map((v) => [
    h('line', { cls: 'grid', x1: pad.l, x2: width - pad.r, y1: f(y(v)), y2: f(y(v)) }),
    h('text', { x: pad.l - 6, y: f(y(v) + 4), 'text-anchor': 'end' }, short(v)),
  ]);

  // Labels below the line: the hour or the day, as often as fits.
  const fit = Math.max(2, Math.floor((width - pad.l - pad.r) / 84));
  const when = (t) => {
    const d = new Date(t);
    return bucket === 'hour'
      ? d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' })
      : d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', ...(bucket === 'week' ? { year: '2-digit' } : {}), timeZone: 'UTC' });
  };
  const labels = Array.from({ length: fit }, (_, i) => t0 + ((t1 - t0) * i) / (fit - 1 || 1));
  const axis = labels.map((t, i) => h('text', { x: f(x(t)), y: height - 6, 'text-anchor': i === 0 ? 'start' : i === labels.length - 1 ? 'end' : 'middle' }, when(t)));

  const lines = series.map((s, i) => {
    // A missing value ends the line instead of joining the points either side of it.
    let d = '';
    let pen = false;
    let drawn = 0;
    for (const p of s.points) {
      if (p.v == null) {
        pen = false;
        continue;
      }
      d += `${pen ? 'L' : 'M'}${f(x(p.t))} ${f(y(p.v))}`;
      pen = true;
      drawn++;
    }
    const cls = SERIES_CLASSES[i % SERIES_CLASSES.length];
    // Few points get dots, so a single reading or a sparse series is still visible.
    const dots = drawn <= 40 ? s.points.filter((p) => p.v != null).map((p) => h('circle', { cls: `dot ${cls}`, cx: f(x(p.t)), cy: f(y(p.v)), r: 2.5 })) : [];
    return [h('path', { cls: `line ${cls}`, d }), dots];
  });

  // The lines sit behind a window that opens from the left when the chart is first shown.
  const clip = `chart-clip-${++clips}`;
  const reveal = animate && h('defs', {}, h('clipPath', { id: clip }, h('rect', { cls: 'reveal', x: 0, y: 0, width, height })));
  const cursor = h('line', { cls: 'cursor', y1: pad.t, y2: height - pad.b, x1: 0, x2: 0, visibility: 'hidden' });
  const svg = h('svg', { cls: 'chart', viewBox: `0 0 ${width} ${height}`, width, height, role: 'img', 'aria-label': label }, reveal, grid, axis, cursor, h('g', animate ? { 'clip-path': `url(#${clip})` } : {}, lines));

  // The value under the pointer: the nearest row, marked with a line. The table has the same
  // values for anyone without a pointer.
  if (onPoint) {
    const times = (series[0]?.points || []).map((p) => p.t);
    let at = null;
    const move = (e) => {
      const box = svg.getBoundingClientRect();
      const px = ((e.clientX - box.left) / box.width) * width;
      let best = 0;
      for (let i = 1; i < times.length; i++) if (Math.abs(x(times[i]) - px) < Math.abs(x(times[best]) - px)) best = i;
      if (best === at) return;
      at = best;
      cursor.setAttribute('x1', f(x(times[best])));
      cursor.setAttribute('x2', f(x(times[best])));
      cursor.setAttribute('visibility', 'visible');
      onPoint(best);
    };
    const leave = () => {
      at = null;
      cursor.setAttribute('visibility', 'hidden');
      onPoint(null);
    };
    svg.addEventListener('pointermove', move);
    svg.addEventListener('pointerdown', move);
    svg.addEventListener('pointerleave', leave);
  }
  return svg;
}
