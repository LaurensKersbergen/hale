// Shared by build.mjs and check.mjs: reading tokens, colour maths and the geometry of the mark.
// Plain Node (22 or newer), no dependencies.
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { crc32, deflateSync, inflateSync } from 'node:zlib';

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
export const read = (rel) => readFileSync(join(ROOT, rel), 'utf8');
export const readJson = (rel) => JSON.parse(read(rel));
export const fingerprints = (paths) => Object.fromEntries(paths.map((p) => [
  p, createHash('sha256').update(readFileSync(join(ROOT, p))).digest('hex'),
]));
export const exportPaths = (brand) => [
  ...new Set(brand.exportsPng.flatMap((p) => [p.source, p.path])),
  'examples/cover.css', 'examples/basie.css', 'tokens/tokens.css', 'tokens/fonts.css',
  brand.type.body.file, ...Object.values(brand.type.headline.files), brand.artwork.dawn.print, brand.artwork.night.print,
];

/* ---------- Tokens (Design Tokens Format Module 2025.10) ---------- */

export function loadTokens(raw = readJson('tokens/tokens.json')) {
  const ref = (s) => (typeof s === 'string' && /^\{[^{}]+\}$/.test(s) ? s.slice(1, -1) : null);

  // Walks a dotted path. A group with $extends also offers the tokens of the group it extends.
  function find(path) {
    let node = raw;
    let type = raw.$type;
    for (const key of path.split('.')) {
      let hops = 0;
      while (node && !(key in node) && ref(node.$extends)) {
        if (++hops > 8) throw new Error(`$extends loop at ${path}`);
        const found = find(ref(node.$extends));
        node = found.node;
        type = found.type ?? type;
      }
      if (!node || typeof node !== 'object' || !(key in node)) throw new Error(`No token at ${path}`);
      node = node[key];
      if (node && node.$type) type = node.$type;
    }
    return { node, type };
  }

  // Follows aliases until a real value, also inside composite values.
  function deep(v, seen = []) {
    const r = ref(v);
    if (r) {
      if (seen.includes(r)) throw new Error(`Alias loop: ${[...seen, r].join(' > ')}`);
      const { node } = find(r);
      if (!node || !('$value' in node)) throw new Error(`Alias {${r}} does not point to a token`);
      return deep(node.$value, [...seen, r]);
    }
    if (Array.isArray(v)) return v.map((x) => deep(x, seen));
    if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, deep(x, seen)]));
    return v;
  }

  const node = (path) => find(path).node;
  const type = (path) => find(path).type;
  const value = (path) => {
    const n = node(path);
    if (!n || !('$value' in n)) throw new Error(`${path} is a group, not a token`);
    return deep(n.$value);
  };
  // The token an alias points to, one step (null when the token holds a real value).
  const aliasOf = (path) => ref(node(path).$value);
  // The status of a token: its own, else the nearest group's.
  const status = (path) => {
    const keys = path.split('.');
    for (let i = keys.length; i > 0; i--) {
      const s = find(keys.slice(0, i).join('.')).node?.$extensions?.basie?.status;
      if (s) return s;
    }
    return null;
  };
  const ext = (path) => node(path)?.$extensions?.basie ?? {};

  // Every token with its path, for checks.
  function all(n = raw, prefix = '', out = []) {
    for (const [k, v] of Object.entries(n)) {
      if (k.startsWith('$') || !v || typeof v !== 'object') continue;
      const p = prefix ? `${prefix}.${k}` : k;
      if ('$value' in v) out.push(p);
      else all(v, p, out);
    }
    return out;
  }

  return { raw, node, type, value, aliasOf, status, ext, all, ref };
}

/* ---------- Colour ---------- */

export const hexToRgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
export const rgbToHex = (rgb) => '#' + rgb.map((v) => Math.round(v).toString(16).padStart(2, '0')).join('').toUpperCase();

// A colour token value as { rgb: [0-255 x3], alpha }.
export const colour = (v) => ({ rgb: v.components.map((c) => c * 255), alpha: v.alpha ?? 1, hex: v.hex });

// One colour laid over another, in sRGB as browsers do.
export const over = (fg, alpha, bg) => fg.map((c, i) => c * alpha + bg[i] * (1 - alpha));

const channel = (c) => {
  const s = c / 255;
  return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
};
export const luminance = ([r, g, b]) => 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
export function contrast(a, b) {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}
// Cut to two decimals: a ratio is never rounded up.
export const floor2 = (n) => Math.floor(n * 100 + 1e-9) / 100;

// The contrast of two colour tokens. A see-through foreground is laid over the background first;
// what the browser paints is rounded to whole 8-bit steps, so the same is done here.
export function pairRatio(tokens, fgPath, bgPath) {
  const bg = colour(tokens.value(bgPath));
  if (bg.alpha !== 1) throw new Error(`${bgPath} is see-through and cannot be a background`);
  const fg = colour(tokens.value(fgPath));
  const bgRgb = bg.rgb.map(Math.round);
  const painted = over(fg.rgb.map(Math.round), fg.alpha, bgRgb).map(Math.round);
  return { ratio: floor2(contrast(painted, bgRgb)), painted: rgbToHex(painted), bg: rgbToHex(bgRgb) };
}

// sRGB to OKLCH (Björn Ottosson's matrices), for the product's oklch() neutral hue.
export function oklch(hex) {
  const lin = (v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
  const [r, g, b] = hexToRgb(hex).map((v) => lin(v / 255));
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  const L = 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s;
  const A = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s;
  const B = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s;
  return { l: L, c: Math.hypot(A, B), h: (Math.atan2(B, A) * 180 / Math.PI + 360) % 360 };
}

/* ---------- The mark ---------- */

// The lens and its counter are two closed paths. In print they form one
// even-odd silhouette. The app icon paints the same two paths separately.
export function markPaths(m) {
  const { lobe: a, notch: s, halfTrace: [start, ...half] } = m;
  const r = 1-a, b = a + Math.sqrt((r+s)**2 - a*a);
  const angle = Math.atan2(a, b-a);
  const coords = (values) => values.map((v) => +(m.grid/2 + v*m.outerRadius).toFixed(4)).join(' ');
  const path = (origin, curves) => `M${coords(origin)}${curves.map((c) => `C${coords(c)}`).join('')}Z`;
  const trace = path(start, [...half, ...half.map((curve) => curve.map((v) => -v))]);

  // Tangent circular arcs. Split each lobe into four small cubics so the
  // outline matches the distance field in throughline.cpp at poster size.
  const curves = [];
  function arc(x, y, radius, from, to, count = 1) {
    const step = (to-from)/count, k = 4/3*Math.tan(step/4);
    const point = (t, scale) => [
      x + radius*(Math.cos(t)-scale*Math.sin(t)),
      y + radius*(Math.sin(t)+scale*Math.cos(t)),
    ];
    for (let i = 0; i < count; i++) {
      const t = from+i*step;
      curves.push([...point(t,k), ...point(t+step,-k), ...point(t+step,0)]);
    }
  }
  arc(b, 0, s, Math.PI, Math.PI-angle);
  arc(a, a, r, -angle, Math.PI/2+angle, 4);
  arc(0, b, s, angle-Math.PI/2, -Math.PI/2);
  const quarter = curves.length;
  for (let i = 0; i < 3*quarter; i++) {
    const [x, y, u, v, p, q] = curves[i];
    curves.push([-y, x, -v, u, -q, p]);
  }
  const lens = path([b-s,0], curves);
  return { lens, trace, path: lens + trace };
}

// Reads a path made of M, C and Z back into points, to measure it against the formula.
export function samplePath(d, perSegment = 24) {
  const nums = d.replace(/Z/g, '').split(/[MC]/).filter(Boolean).map((s) => s.trim().split(/[\s,]+/).map(Number));
  let [x0, y0] = nums[0];
  const pts = [];
  for (const c of nums.slice(1)) {
    const [x1, y1, x2, y2, x3, y3] = c;
    for (let k = 0; k < perSegment; k++) {
      const u = k / perSegment, v = 1 - u;
      pts.push([
        v * v * v * x0 + 3 * v * v * u * x1 + 3 * v * u * u * x2 + u * u * u * x3,
        v * v * v * y0 + 3 * v * v * u * y1 + 3 * v * u * u * y2 + u * u * u * y3,
      ]);
    }
    [x0, y0] = [x3, y3];
  }
  return pts;
}

// Signed distance from a point to the exact glass silhouette, in grid units.
export function lensDistance(m, [x, y]) {
  const [u, v] = [x, y].map(n => Math.abs(n-m.grid/2)).sort((p, q) => q-p);
  const a = m.outerRadius*m.lobe, r = m.outerRadius-a, s = m.outerRadius*m.notch;
  const b = a + Math.sqrt((r+s)**2-a*a);
  return a*(u-b)+(b-a)*v > 0 ? Math.hypot(u-a,v-a)-r : s-Math.hypot(u-b,v);
}

/* ---------- Small helpers ---------- */

export const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

// Fills {{a.b.c}} from a context object. A missing key is an error, never an empty string.
export function fill(template, ctx) {
  return template.replace(/\{\{([\w.-]+)\}\}/g, (_, path) => {
    let v = ctx;
    for (const k of path.split('.')) v = v == null ? undefined : v[k];
    if (v === undefined || v === null || typeof v === 'object') throw new Error(`Template: nothing to fill {{${path}}} with`);
    return String(v);
  });
}
// The same, through every string of a JSON value.
export const fillDeep = (v, ctx) => (typeof v === 'string' ? fill(v, ctx)
  : Array.isArray(v) ? v.map((x) => fillDeep(x, ctx))
  : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, fillDeep(x, ctx)]))
  : v);

/* ---------- PNG, for the app icon files ---------- */

// Reads an 8-bit RGB or RGBA PNG without interlacing into rows of plain pixels.
export function decodePng(png) {
  if (png.readUInt32BE(0) !== 0x89504e47) throw new Error('Not a PNG file');
  const chunks = [];
  for (let at = 8; at < png.length;) {
    const length = png.readUInt32BE(at), type = png.toString('latin1', at + 4, at + 8);
    chunks.push({ type, data: png.subarray(at + 8, at + 8 + length) });
    at += 12 + length;
  }
  const head = chunks.find((c) => c.type === 'IHDR').data;
  const width = head.readUInt32BE(0), height = head.readUInt32BE(4), colourType = head[9];
  if (head[8] !== 8 || ![2, 6].includes(colourType) || head[12] !== 0) throw new Error('Only 8-bit RGB or RGBA PNG files without interlacing can be read');
  const channels = colourType === 6 ? 4 : 3, stride = width * channels;
  const raw = inflateSync(Buffer.concat(chunks.filter((c) => c.type === 'IDAT').map((c) => c.data)));
  const pixels = Buffer.alloc(height * stride);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)], from = y * (stride + 1) + 1, to = y * stride;
    for (let i = 0; i < stride; i++) {
      const a = i >= channels ? pixels[to + i - channels] : 0;
      const b = y ? pixels[to - stride + i] : 0;
      const c = y && i >= channels ? pixels[to - stride + i - channels] : 0;
      let add = 0;
      if (filter === 1) add = a;
      else if (filter === 2) add = b;
      else if (filter === 3) add = (a + b) >> 1;
      else if (filter === 4) { const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c); add = pa <= pb && pa <= pc ? a : pb <= pc ? b : c; }
      pixels[to + i] = (raw[from + i] + add) & 255;
    }
  }
  const at = (x, y) => [...pixels.subarray((y * width + x) * channels, (y * width + x) * channels + channels)];
  return { width, height, channels, pixels, at };
}

// Writes rows of RGB pixels as a PNG file without an alpha channel.
export function encodePngRgb(width, height, rgb) {
  const stride = width * 3, rows = Buffer.alloc(height * (stride + 1));
  for (let y = 0; y < height; y++) rgb.copy(rows, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
    const length = Buffer.alloc(4), sum = Buffer.alloc(4);
    length.writeUInt32BE(data.length);
    sum.writeUInt32BE(crc32(body));
    return Buffer.concat([length, body, sum]);
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(width, 0);
  head.writeUInt32BE(height, 4);
  head[8] = 8;
  head[9] = 2;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', head), chunk('sRGB', Buffer.from([0])), chunk('IDAT', deflateSync(rows, { level: 9 })), chunk('IEND', Buffer.alloc(0)),
  ]);
}

// The colour of the app icon's gradient at a point of the unit square (0,0 top left), as CSS draws it.
export function gradientAt(stops, angleDeg, x, y) {
  const angle = angleDeg * Math.PI / 180, dx = Math.sin(angle), dy = -Math.cos(angle);
  const length = Math.abs(dx) + Math.abs(dy);
  const p = Math.min(1, Math.max(0, ((x - 0.5) * dx + (y - 0.5) * dy) / length + 0.5));
  let i = stops.findIndex((s) => s.position >= p);
  if (i <= 0) i = 1;
  const a = stops[i - 1], b = stops[i], u = (p - a.position) / (b.position - a.position);
  return hexToRgb(a.hex).map((c, k) => c + (hexToRgb(b.hex)[k] - c) * u);
}
