#!/usr/bin/env node
// Builds the text files, swatch library and vectors of the kit from:
//   tokens/tokens.json        colours, type and shape (Design Tokens Format Module 2025.10)
//   src/brand.source.json     the name, the status of each decision, the mark's numbers, the voice
// plus the original letterforms, four symbols and templates in src/.
//
//   node scripts/build.mjs            write the files
//   node scripts/build.mjs --check    write nothing; exit 1 if a file on disk differs from what
//                                     would be written (used by scripts/check.mjs)
//
// Plain Node 22 or newer, no dependencies. The app icon PNGs are made by scripts/render-png.mjs.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { compare } from '../examples/review.mjs';
import {
  ROOT, read, readJson, loadTokens, colour, over, rgbToHex, pairRatio, oklch,
  markPaths, esc, fill, fillDeep,
} from './lib.mjs';

const checkOnly = process.argv.includes('--check');
const T = loadTokens();
const rawSrc = readJson('src/brand.source.json');
const W = readJson('src/wordmark.json');
const credit = readJson(rawSrc.attribution.source);
const symbols = readJson('src/symbols.json');

/* ---------- Values read from the tokens ---------- */

const colourNames = Object.keys(T.raw.color).filter((k) => !k.startsWith('$'));
const roleNames = Object.keys(T.raw.role.light).filter((k) => !k.startsWith('$'));
const hex = Object.fromEntries(colourNames.map((n) => [n, T.value(`color.${n}`).hex]));
const mainPaints = ['rose', 'straw', 'dusk', 'milk', 'ink'];
const supportingPaints = ['sun', 'coral', 'icon-mid', 'ember', 'apricot', 'card', 'night-card', 'night'];
const paintNames = { 'icon-mid': 'Orchid', 'night-card': 'Plum', card: 'Paper' };
const paintName = (n) => paintNames[n] || n[0].toUpperCase() + n.slice(1);
const faceKeys = Object.keys(T.raw.face).filter((k) => !k.startsWith('$'));
const inUse = T.ref(T.raw.headline.$extends)?.replace(/^face\./, '');
if (!faceKeys.includes(inUse)) throw new Error('tokens.json: headline.$extends must be one of ' + faceKeys.map((k) => `{face.${k}}`).join(', '));

const dim = (d) => `${d.value}${d.unit}`;
const GENERIC = new Set(['serif', 'sans-serif', 'monospace', 'system-ui', 'ui-sans-serif', 'ui-serif', 'ui-monospace', '-apple-system']);
const kitFamilies = new Set(['Geist', ...faceKeys.map((k) => T.value(`face.${k}.family`)[0])]);
const stack = (list) => list.map((f) => (!GENERIC.has(f) && (f.includes(' ') || kitFamilies.has(f)) ? `"${f}"` : f)).join(', ');
const variation = (v) => (v ? Object.entries(v).map(([k, n]) => `"${k}" ${n}`).join(', ') : 'normal');
// Letter spacing is stored in px for the given size (the token format has no em); CSS gets em so it scales.
const em = (style) => `${+(style.letterSpacing.value / (style.fontSize.value * 16)).toFixed(4)}em`;

function faceInfo(key) {
  const x = T.ext(`face.${key}`);
  const styles = Object.fromEntries(['display', 'heading', 'title'].map((s) => {
    const v = T.value(`face.${key}.${s}`);
    return [s, { size: dim(v.fontSize), sizePx: v.fontSize.value * 16, tracking: em(v), trackingPx: v.letterSpacing.value, leading: v.lineHeight }];
  }));
  return {
    key, name: T.value(`face.${key}.family`)[0], family: stack(T.value(`face.${key}.family`)),
    weight: T.value(`face.${key}.weight`), description: T.node(`face.${key}`).$description,
    variation: variation(x.variation), displayVariation: variation(x.displayVariation || x.variation),
    displayWordSpacing: `${x.displayWordSpacingEm ?? 0}em`,
    figures: x.figures, files: x.files, weightRange: x.weightRange, licence: x.licence, licenceFile: x.licenceFile,
    styles, inUse: key === inUse,
  };
}
const faces = faceKeys.map(faceInfo);
const headline = faces.find((f) => f.inUse);
const others = faces.filter((f) => !f.inUse);
const list = (items) => (items.length < 2 ? items.join('') : items.slice(0, -1).join(', ') + ' and ' + items.at(-1));

const textStyles = Object.fromEntries(['body', 'small', 'label'].map((s) => {
  const v = T.value(`text.${s}`);
  return [s, { size: dim(v.fontSize), sizePx: v.fontSize.value * 16, weight: v.fontWeight, leading: v.lineHeight }];
}));

const ratioOf = (fg, bg) => pairRatio(T, fg, bg).ratio.toFixed(2);
const ratio = {
  inkOnMilk: ratioOf('color.ink', 'color.milk'), inkOnStraw: ratioOf('color.ink', 'color.straw'),
  day: ratioOf('role.light.accent-text', 'role.light.bg'),
  night: ratioOf('role.dark.accent-text', 'role.dark.bg'),
  original: ratioOf('color.rose-text', 'color.milk'),
};

// The context that fills {{placeholders}} in the source and the templates.
const base = {
  ratio,
  kit: rawSrc.kit,
  hex,
  mark: rawSrc.mark,
  nameCheckDate: rawSrc.name.check.date,
  line: rawSrc.idea.line.text,
  radius: { card: dim(T.value('radius.card')) },
  headline: { name: headline.name, key: headline.key, weight: headline.weight, others: list(others.map((f) => f.name)) },
};
const S = fillDeep(rawSrc, base);
const M = S.mark;

// Keep the root URL and exported filenames stable, but give each release
// its own cache entries (also on a plain static server). Leave #ids alone.
const versioned = (path) => `${path}?v=${encodeURIComponent(S.kit.version)}`;
const page = (markup) => markup.replace(/\b(href|src|poster|data-dawn|data-night)="([^":?#]+)"/g,
  (_, attr, path) => `${attr}="${versioned(path)}"`);

/* ---------- Contrast ---------- */

const pairName = (path) => path.replace(/^color\./, '').replace(/^role\.(light|dark)\./, '');
const contrastRows = S.contrast.pairs.map((p) => {
  const r = pairRatio(T, p.fg, p.bg);
  const minimum = p.kind === 'text' ? S.contrast.textMinimum : p.kind === 'graphic' ? S.contrast.graphicMinimum : null;
  return {
    use: p.use, kind: p.kind, foreground: p.fg, background: p.bg, foregroundPainted: r.painted, backgroundPainted: r.bg,
    ratio: r.ratio, minimum, pass: minimum === null ? null : r.ratio >= minimum,
  };
});
const verdict = (row) => (row.pass === null ? 'Not for text' : row.pass ? 'Pass' : 'FAIL');

/* ---------- tokens/tokens.css and tokens/fonts.css ---------- */

const GEN = 'Generated by scripts/build.mjs. Do not edit: change the source and run the build.';
const tag = (path) => (T.status(path) === 'settled' ? 'settled' : 'PROVISIONAL');
// A role has a status in light and one in dark.
const roleStatus = (n) => {
  const l = T.status(`role.light.${n}`), d = T.status(`role.dark.${n}`);
  return { light: l, dark: d, words: l === d ? l : `${l} in light, ${d} in dark` };
};

function roleCss(mode, name) {
  const path = `role.${mode}.${name}`;
  const alias = T.aliasOf(path);
  if (alias) return `var(--basie-${alias.replace(/^color\./, '')})`;
  const v = T.value(path), from = T.ext(path).from;
  if (!from || v.hex !== T.value(from).hex) throw new Error(`${path}: a see-through role needs $extensions.basie.from naming the colour it is made of`);
  return `color-mix(in srgb, var(--basie-${from.replace(/^color\./, '')}) ${+(v.alpha * 100).toFixed(2)}%, transparent)`;
}

function headlineVars(f, ind) {
  const rows = [
    ['font-headline', f.family], ['headline-weight', f.weight],
    ['headline-variation', f.variation], ['display-variation', f.displayVariation],
    ['display-word-spacing', f.displayWordSpacing],
  ];
  for (const s of ['display', 'heading', 'title']) rows.push([`${s}-size`, f.styles[s].size], [`${s}-tracking`, f.styles[s].tracking], [`${s}-leading`, f.styles[s].leading]);
  return rows.map(([k, v]) => `${ind}--basie-${k}: ${v};`).join('\n');
}

function tokensCss() {
  const o = [];
  o.push(`/*
 * Basie brand tokens as CSS custom properties, light and dark.
 * ${GEN}
 * Source: tokens/tokens.json.
 *
 * Light and dark follow the system through light-dark(). To force one, put data-theme="light"
 * or data-theme="dark" on <html> or on any element; that element then paints its own background
 * and text colour. Night, like the new light accent, is PROVISIONAL.
 * PROVISIONAL marks a value the owner has not chosen. See AGENTS.md.
 * ${S.type.browsers}
 *
 * How these meet the product's public/brand.css (the proposal is in tokens/brand.css):
 *   --brand-accent        <- --basie-ember          --brand-sidebar   <- --basie-milk
 *   --brand-accent-dark   <- --basie-apricot        --brand-font      <- --basie-font-body
 *   --brand-on-accent     <- --basie-milk           --brand-font-mono <- --basie-font-mono
 *   --brand-neutral-hue   <- the hue of --basie-ink
 */
:root {
  color-scheme: light dark;

  /* The colours by name. Build with the roles below, not with these. */`);
  for (const n of colourNames) o.push(`  --basie-${n}: ${hex[n]}; /* ${tag(`color.${n}`)}. ${T.node(`color.${n}`).$description} */`);
  o.push('\n  /* Roles: what each colour does, in light and in dark. */');
  for (const n of roleNames) {
    const st = roleStatus(n).words.replace(/provisional/g, 'PROVISIONAL').replace(/^./, (c) => c.toUpperCase());
    const light = T.node(`role.light.${n}`).$description, dark = T.node(`role.dark.${n}`).$description;
    o.push(`  --basie-${n}: light-dark(${roleCss('light', n)}, ${roleCss('dark', n)}); /* ${st}. ${light}${dark !== light ? ` In dark: ${dark}` : ''} */`);
  }
  o.push(`
  /* Body text, interface and numbers: settled. */
  --basie-font-body: ${stack(T.value('font.body'))};
  --basie-font-mono: ${stack(T.value('font.mono'))};

  /* The headline typeface: PROVISIONAL (${headline.name}). Switch it in tokens/tokens.json ("headline"), not here. */
${headlineVars(headline, '  ')}

  /* Text in Geist: PROVISIONAL sizes. */`);
  for (const [k, v] of Object.entries(textStyles)) {
    o.push(`  --basie-${k}-size: ${v.size};`, `  --basie-${k}-leading: ${v.leading};`);
    if (v.weight !== 400) o.push(`  --basie-${k}-weight: ${v.weight};`);
  }
  o.push('\n  /* Shape, spacing and motion on brand pages: PROVISIONAL. */');
  for (const path of T.all().filter((p) => /^(radius|space|motion)\./.test(p))) {
    o.push(`  --basie-${path.replace('.', '-')}: ${dim(T.value(path))};`);
  }
  o.push(`}

/*
 * A forced theme. The element paints its own background and text colour: without that, text
 * inherits the colour of the theme around it and can end up dark on dark.
 */
[data-theme="light"] {
  color-scheme: light;
  background-color: var(--basie-bg);
  color: var(--basie-text);
}

[data-theme="dark"] {
  color-scheme: dark;
  background-color: var(--basie-bg);
  color: var(--basie-text);
}

/*
 * The three headline typefaces that were compared, for looking only: data-headline="..." on an
 * element shows its headlines in that face. The brand's face is the one set on :root above.
 */`);
  for (const f of faces) o.push(`[data-headline="${f.key}"] {\n${headlineVars(f, '  ')}\n}`);
  return o.join('\n') + '\n';
}

function fontsCss() {
  const rule = (family, file, range, style) => `@font-face {
  font-family: "${family}";
  src: url("../${versioned(file)}") format("woff2");
  font-weight: ${range};
  font-style: ${style};
  font-display: swap;
}`;
  const body = T.ext('font.body');
  const o = [`/*
 * The font files of the kit. ${GEN}
 * The paths are relative to this file. A browser fetches a file only when its family is used,
 * so the two headline faces that are not in use cost nothing.
 * All four families: SIL Open Font License 1.1 (fonts/licences/).
 */`, rule('Geist', body.files.normal, body.weightRange, 'normal')];
  for (const f of faces) {
    o.push(rule(f.name, f.files.normal, f.weightRange, 'normal'));
    if (f.files.italic) o.push(rule(f.name, f.files.italic, f.weightRange, 'italic'));
  }
  return o.join('\n\n') + '\n';
}

/* ---------- tokens/brand.css: the proposal for the product ---------- */

const P = S.product;
const inkLch = oklch(hex.ink);
const sidebarHover = rgbToHex(over(colour(T.value('color.ink')).rgb, P.neutral.sidebarHoverAlpha, colour(T.value('color.milk')).rgb));
const mapping = P.brandVariables.map((v) => {
  let proposal, from;
  if (v.proposal === 'hue') { proposal = String(Math.round(inkLch.h)); from = `the hue of ink ${hex.ink} in OKLCH`; }
  else if (v.proposal === 'chroma') { proposal = String(P.neutral.chroma); from = 'a choice of this kit'; }
  else if (v.proposal === 'sidebar-hover') { proposal = sidebarHover; from = `ink at ${P.neutral.sidebarHoverAlpha * 100}% over milk`; }
  else if (v.proposal === 'unchanged') { proposal = v.today; from = 'unchanged'; }
  else if (v.proposal.startsWith('color.')) { proposal = T.value(v.proposal).hex; from = `--basie-${v.proposal.slice(6)}`; }
  else if (v.proposal.startsWith('font.')) {
    proposal = stack(T.value(v.proposal)); from = `--basie-font-${v.proposal.slice(5)}`;
    if (proposal !== v.today) throw new Error(`${v.variable}: the kit's ${v.proposal} is no longer the product's font stack`);
  } else throw new Error(`Unknown proposal ${v.proposal}`);
  return { variable: v.variable, today: v.today, proposal, changed: proposal !== v.today, from, comment: v.comment };
});

function brandCss() {
  return `/*
 * PROPOSAL. Not applied, not reviewed by the owner, not measured on the product's pages.
 * A candidate for the product's public/brand.css (Hale, ${P.readAt}), from the Basie brand kit.
 * ${GEN}
 *
 * The variable names are exactly those of the product's file, and the @font-face block is the
 * product's own, unchanged. To apply: set these ten variables in public/brand.css and change nothing
 * else there. public/tokens.css derives every other colour from these values: never edit that file.
 * After applying, measure contrast on the rendered pages, as docs/design.md asks. See AGENTS.md.
 */
${P.fontFace}

:root {
${mapping.map((m) => `  /* ${m.comment}${m.changed ? ` Today: ${m.today}.` : ''} */\n  ${m.variable}: ${m.proposal};`).join('\n')}
}
`;
}

/* ---------- assets ---------- */

const regular = markPaths(M);
const small = markPaths({ ...M, ...M.compact });
const n2 = (v) => String(+v.toFixed(2));
const L = S.lockup;
if (W.text !== S.name.value || W.text !== Object.keys(W.letters).join('')) throw new Error('Check the wordmark lettering against the name');
if (`${credit.text} ${W.text}` !== S.voice.partner.label) throw new Error('Check the attribution outline against the partner label');
const textX = M.grid + L.gap;
const lockupW = textX + W.width;
const creditW = credit.lockupX + lockupW;
const wordTransform = `translate(${textX} ${L.top})`;
const letters = Object.values(W.letters).map((d) => `<path d="${d}"/>`).join('') +
  `<path d="${W.dot.path}" transform="${W.dot.place}"/>`;
const svg = (box, body, title = S.name.value) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${box}"><title>${esc(title)}</title>${body}</svg>\n`;
const outline = (color, cut = regular) => `<path d="${cut.path}" fill="${color}" fill-rule="evenodd"/>`;
const svgMark = (color, cut) => svg(`${M.grid} ${M.grid}`, outline(color, cut));
const svgWord = (color) => svg(`${W.width} ${W.height}`, `<g fill="${color}">${letters}</g>`);
const lockup = (color) => `${outline(color)}<g fill="${color}" transform="${wordTransform}">${letters}</g>`;
const svgLockup = (color) => svg(`${lockupW} ${M.grid}`, lockup(color));
const svgCredit = (color) => svg(`${creditW} ${M.grid}`,
  `<path d="${credit.path}" fill="${color}"/><g transform="translate(${credit.lockupX} 0)">${lockup(color)}</g>`, S.voice.partner.label);
const symbol = (key) => svg(`${symbols.grid} ${symbols.grid}`, `<path d="${symbols.paths[key]}" fill="none" stroke="currentColor" stroke-width="${symbols.stroke}" stroke-linecap="round" stroke-linejoin="round"/>`, key);

// A CSS angle (0 = up, clockwise) as the two ends of an SVG gradient on a square.
const gradient = (key) => ({
  angleDeg: T.ext(`gradient.${key}`).angleDeg,
  stops: T.value(`gradient.${key}`).map((s) => ({ hex: s.color.hex, position: s.position })),
});
function gradientDefs(key) {
  const paint = gradient(key);
  const angle = paint.angleDeg * Math.PI / 180;
  const dx = Math.sin(angle), dy = -Math.cos(angle), half = (Math.abs(dx) + Math.abs(dy)) / 2;
  const f = (v) => String(+v.toFixed(4));
  const stops = paint.stops.map((s) => `<stop offset="${s.position}" stop-color="${s.hex}"/>`).join('');
  return `<defs><linearGradient id="${key}" x1="${f(0.5 - dx * half)}" y1="${f(0.5 - dy * half)}" x2="${f(0.5 + dx * half)}" y2="${f(0.5 + dy * half)}">${stops}</linearGradient></defs>`;
}
// The field is the only difference between the two tiles. A softly
// feathered rim lives inside the silhouette; the central ink stays sharp.
function icon(round, key = 'icon') {
  const { markScale, cornerPct } = S.appIcon;
  const g = M.grid, off = n2(g * (1-markScale)/2);
  const rx = round ? ` rx="${n2(g*cornerPct/100)}"` : '';
  return svg(`${g} ${g}`, `${gradientDefs(key)}${gradientDefs('lens')}<defs>
<filter id="soft" x="-50%" width="200%" y="-50%" height="200%" color-interpolation-filters="sRGB"><feGaussianBlur stdDeviation="1.7"/></filter>
<clipPath id="edge"><path d="${regular.lens}"/></clipPath>
<linearGradient id="rim" x1="0" y1="0" x2="0.25" y2="1"><stop stop-color="${hex.white}"/><stop offset="0.56" stop-color="${hex.milk}"/><stop offset="1" stop-color="${hex['icon-mid']}"/></linearGradient>
</defs><rect width="${g}" height="${g}"${rx} fill="url(#${key})"/>
<g transform="translate(${off} ${off}) scale(${markScale})">
<path d="${regular.lens}" transform="translate(0 1)" fill="${hex.ink}" opacity=".28" filter="url(#soft)"/>
<path d="${regular.lens}" fill="url(#lens)" stroke="url(#rim)" stroke-width="1.5"/>
<g clip-path="url(#edge)"><path d="${regular.lens}" fill="none" stroke="${hex.white}" stroke-width="6.5" filter="url(#soft)"/></g>
<path d="${regular.lens}" fill="none" stroke="url(#rim)" stroke-width="1.05"/>
<path d="${regular.trace}" fill="${hex.ink}"/></g>`);
}

const assets = {
  'assets/mark-master.svg': svgMark(hex.ink),
  'assets/mark-white.svg': svgMark(hex.white),
  'assets/app-icon.svg': icon(true),
  'assets/app-icon-square.svg': icon(false),
  'assets/app-icon-night.svg': icon(true, 'night'),
  'assets/app-icon-night-square.svg': icon(false, 'night'),
  'assets/favicon.svg': svg(`${M.grid} ${M.grid}`, `<path d="${small.lens}" fill="${hex.sun}"/><path d="${small.trace}" fill="${hex.ink}"/>`),
};
// Adobe Swatch Exchange v1, one named process RGB block per visible swatch.
function swatchBook() {
  const blocks = [...mainPaints, ...supportingPaints].map((n) => {
    const name = Buffer.from(`${S.name.value} · ${paintName(n)}\0`, 'utf16le').swap16();
    const b = Buffer.alloc(26 + name.length);
    b.writeUInt16BE(1, 0);
    b.writeUInt32BE(b.length - 6, 2);
    b.writeUInt16BE(name.length / 2, 6);
    name.copy(b, 8);
    b.write('RGB ', 8 + name.length);
    for (let i = 0; i < 3; i++) b.writeFloatBE(parseInt(hex[n].slice(1 + i * 2, 3 + i * 2), 16) / 255, 12 + name.length + i * 4);
    b.writeUInt16BE(2, b.length - 2);
    return b;
  });
  const header = Buffer.alloc(12);
  header.write('ASEF');
  header.writeUInt16BE(1, 4);
  header.writeUInt32BE(blocks.length, 8);
  return Buffer.concat([header, ...blocks]);
}
for (const [name, c] of Object.entries({ ink: hex.ink, milk: hex.milk, current: 'currentColor' })) {
  assets[`assets/mark-${name}.svg`] = svgMark(c);
  assets[`assets/mark-compact-${name}.svg`] = svgMark(c, small);
  assets[`assets/wordmark-${name}.svg`] = svgWord(c);
  assets[`assets/lockup-${name}.svg`] = svgLockup(c);
  assets[`assets/powered-by-basie-${name}.svg`] = svgCredit(c);
}
for (const key of Object.keys(symbols.paths)) assets[`assets/pillar-${key}.svg`] = symbol(key);
const A = { ...S.artwork, durationMs: T.value(S.artwork.duration).value };
const states = S.character.states.map((state) => ({
  ...state, files: { dawn: `assets/throughline-${state.id}.webp`, night: `assets/throughline-${state.id}-night.webp` },
}));
const pngSizes = [1024, 512, 180];
const exportsPng = [
  ...['app-icon', 'app-icon-night'].flatMap((name) => pngSizes.map((s) => ({
    source: `assets/${name}-square.svg`, path: `assets/${name}-${s}.png`, width: s, height: s, transparent: false,
  }))),
  ...['ink', 'milk'].flatMap((name) => [
    { source: `assets/mark-${name}.svg`, path: `assets/mark-${name}.png`, width: 512, height: 512, transparent: true },
    { source: `assets/wordmark-${name}.svg`, path: `assets/wordmark-${name}.png`, width: W.width * 8, height: W.height * 8, transparent: true },
    { source: `assets/lockup-${name}.svg`, path: `assets/lockup-${name}.png`, width: lockupW * 6, height: M.grid * 6, transparent: true },
    { source: `assets/powered-by-basie-${name}.svg`, path: `assets/powered-by-basie-${name}.png`, width: creditW * 4, height: M.grid * 4, transparent: true },
  ]),
  { source: 'examples/cover.html', path: 'assets/share.png', width: 1200, height: 630, transparent: false },
  { source: 'examples/glass-cover.html', path: 'assets/share-glass.png', width: 1200, height: 630, transparent: false },
];

/* ---------- The portable file map ---------- */

const files = [
  ['AGENTS.md', 'Instructions for agents. The entry point.', 'generated'],
  ['CLAUDE.md', 'Points Claude to AGENTS.md.', 'written'],
  ['README.md', 'What this folder is, for people.', 'written'],
  ['index.html', 'The brand guide for people. Open it in a browser.', 'generated'],
  ['Open-Basie.command', 'Optional Mac launcher for the local guide at http://127.0.0.1:4489/. Requires Python 3.', 'written'],
  ['guide.css', 'Styles of the guide page only.', 'written'],
  ['guide.js', 'Local copy, theme, type and proof controls. No data collection.', 'written'],
  ['downloads/basie-assets.zip', 'Design exports, fonts with licences and web tokens. The full kit adds sources, instructions and tests.', 'archive'],
  ['brand.json', 'The whole brand in one machine-readable file.', 'generated'],
  ['tokens/tokens.json', 'SOURCE. Every colour, type and shape value, in the Design Tokens format, each with a status.', 'source'],
  ['tokens/tokens.css', 'The tokens as CSS custom properties (--basie-*), light and dark.', 'generated'],
  ['tokens/fonts.css', 'The @font-face rules for the files in fonts/.', 'generated'],
  ['tokens/brand.css', 'PROPOSAL for the product\'s public/brand.css. Not applied.', 'generated'],
  ['assets/basie.ase', 'Adobe Swatch Exchange. The guide’s named pigments, in order, in sRGB.', 'generated'],
  ...Object.keys(assets).map((path) => {
    const name = path.slice(7, -4).replaceAll('-', ' ').replace(/\bbasie\b/g, S.name.value);
    const use = path.endsWith('-current.svg') || path.includes('pillar-') ? 'Inline for currentColor.' :
      path.includes('powered-by-basie') ? `Partner attribution, minimum width ${S.attribution.minWidthPx}px. Use only for a real integration.` :
      path === 'assets/mark-master.svg' ? 'Throughline master with a transparent counter.' :
      path.includes('compact') ? 'Only for 16–23px.' :
      path.includes('app-icon') ? (path.includes('square') ? 'Export master.' : 'Rounded preview only.') : 'See usage in brand.json.';
    return [path, `${name}. ${use}`, 'generated'];
  }),
  ...exportsPng.map((p) => [p.path, `${p.width} × ${p.height} ${p.transparent ? 'transparent' : 'opaque'} PNG from ${p.source}.`, 'rendered']),
  [A.lens, 'Throughline lens, 1600px transparent PNG for artwork, not a UI icon.', 'rendered'],
  [A.animation, 'Throughline, one silent pass in a 960 × 540 animated WebP. For controlled playback only.', 'rendered'],
  ...['dawn', 'night'].flatMap(theme => [
    [A[theme].print, `Throughline · ${theme}. 2560 × 1440 PNG.`, 'rendered'],
    [A[theme].poster, `Throughline · ${theme}. Static 1600 × 900 WebP poster.`, 'rendered'],
    [A[theme].film, `Throughline · ${theme}. Silent 1080p H.264 at ${A.fps} fps.`, 'rendered'],
    ...states.map(s => [s.files[theme], `${s.title} · ${theme}. 1600 × 900 still at ${s.atMs} ms.`, 'rendered']),
  ]),
  ['fonts/Geist-Variable.woff2', 'Geist: body, interface, numbers.', 'copied'],
  ...faces.flatMap((f) => Object.entries(f.files).map(([style, file]) => [file, `${f.name}${style === 'italic' ? ' italic' : ''}: headlines${f.inUse ? ' (in use, provisional)' : ' (an alternative)'}.`, 'copied'])),
  ...['Geist', ...faces.map((f) => f.name.replace(/ /g, ''))].map((n) => [`fonts/licences/OFL-${n}.txt`, `The licence of ${n === 'InstrumentSerif' ? 'Instrument Serif' : n}: SIL Open Font License 1.1.`, 'copied']),
  ['examples/basie.css', 'The classes, built only on the tokens: page, column, headlines, text, card, bar, rows, mark, link. Copy it.', 'written'],
  ['examples/card.html', 'A sleep comparison in light and dark.', 'generated'],
  ['examples/morning.html', 'Personal example: check what counted and what was missing.', 'generated'],
  ['examples/builder.html', 'Developer example: reproduce the comparison across two watches.', 'generated'],
  [S.demo.source, 'SOURCE. Eight invented nights, including two gaps.', 'source'],
  [S.demo.calculation, 'Portable calculation. Run with Node 22+ and the sibling record.json.', 'written'],
  ['examples/integration.html', 'Team example: a proposed limited request and actual access today.', 'generated'],
  ['examples/headline.html', 'Responsive introduction and copyable film player.', 'generated'],
  ['examples/cover.html', 'Dawn social cover. Export at 1200 × 630.', 'generated'],
  ['examples/glass-cover.html', 'Night social cover. Export at 1200 × 630.', 'generated'],
  ['examples/cover.css', 'Social cover art direction, independent of product styles.', 'written'],
  ['examples/throughline.js', 'Local poster, stills and accessible film controls.', 'written'],
  ['examples/copy.md', 'Copy: right and wrong, side by side.', 'generated'],
  ['scripts/build.mjs', 'Builds every generated file from the sources.', 'written'],
  ['scripts/check.mjs', 'Checks the kit: valid JSON, contrast, files present, nothing out of date.', 'written'],
  ['scripts/check-page.mjs', 'Checks a page for token use, local dependencies, name casing and mark geometry.', 'written'],
  ['scripts/lib.mjs', 'Shared by the two scripts: tokens, colour maths, the formula of the mark.', 'written'],
  ['scripts/render-png.mjs', 'Renders all PNG exports in Chrome.', 'written'],
  ['scripts/render-throughline.py', 'Throughline masters, posters, static frames and films. Uses Pillow, C++17 and FFmpeg.', 'written'],
  ['scripts/throughline.cpp', 'SOURCE. The changing glass, its light and the fine thread.', 'source'],
  ['scripts/package.py', 'Builds and verifies the handoff and asset archives.', 'written'],
  ['src/artwork.json', 'Throughline render receipt: geometry, palette, keyframes and file hashes.', 'rendered'],
  ['src/exports.json', 'PNG sources and output fingerprints.', 'rendered'],
  ['src/bundle.json', 'Fingerprints for the design download and its inputs.', 'archive'],
  ['src/brand.source.json', 'SOURCE. The name, the status of each decision, the mark\'s numbers, the voice, the product notes.', 'source'],
  ['src/wordmark.json', 'SOURCE. Editable coordinates for the five letters and the dot.', 'source'],
  [S.attribution.source, 'SOURCE. The outlined attribution prefix in Geist.', 'source'],
  ['src/symbols.json', 'SOURCE. Four hand-drawn pillar symbols.', 'source'],
  ['src/AGENTS.template.md', 'The template of AGENTS.md.', 'source'],
  ['src/index.template.html', 'The template of index.html.', 'source'],
  ['src/spec.template.md', 'Full written reference template.', 'source'],
  ['src/note.template.html', 'The personal question, rationale and access limits.', 'source'],
  ['src/builder.template.html', 'The developer walkthrough and the data behind the comparison.', 'source'],
  ['src/integration.template.html', 'Partner-facing version of the same data.', 'source'],
  ['src/cover.template.html', 'Social artboard for both light and dark.', 'source'],
  ['reference/spec.md', 'Full token, contrast, class, asset and product reference.', 'generated'],
  [S.name.check.file, 'Preliminary name findings and open checks, not trademark clearance.', 'generated'],
  ['reports/How playful AI brands work.md', 'Creative references and the rationale for Throughline.', 'written'],
].map(([path, what, kind]) => ({ path, what, kind }));

// The deep reference groups fonts and sources.
const grouped = [
  ['fonts/', ['fonts/*.woff2', `Geist (body, interface, numbers) and the three headline faces: ${faces.map((f) => `${f.name}${f.inUse ? ' (in use, provisional)' : ''}`).join(', ')}. Each with its italic where there is one.`]],
  ['fonts/licences/', ['fonts/licences/*.txt', 'The licence of each family: SIL Open Font License 1.1.']],
  ['src/', ['src/', 'SOURCES: `src/brand.source.json`, letter and symbol outlines, templates and render receipts.']],
];
const agentFiles = [];
for (const f of files) {
  const group = grouped.find(([dir]) => f.path.startsWith(dir) && !(dir === 'fonts/' && f.path.startsWith('fonts/licences/')));
  if (!group) agentFiles.push([f.path, f.what + (f.kind === 'generated' ? ' _Generated._' : '')]);
  else if (!agentFiles.includes(group[1])) agentFiles.push(group[1]);
}

/* ---------- The classes of examples/basie.css ---------- */

// Every class of examples/basie.css. scripts/check.mjs fails if one is missing here or in AGENTS.md.
const classes = [
  ['basie-page', 'The page: background, text colour, Geist, body size. Put it on <body>.'],
  ['basie-column', 'A centred column, 26rem wide, with a gap between its children: for cards. With is-wide: 48rem, for a headline and its text.'],
  ['basie-display', 'The one large line. Scales down on small screens. Use em for one short phrase.'],
  ['basie-heading', 'A section heading. Shrinks on narrow screens: clamp(1.75rem, 6vw, heading size).'],
  ['basie-title', 'A card title.'],
  ['basie-small', 'A supporting line, in Geist.'],
  ['basie-label', 'The label above a title, in Geist 500, in the accent colour for text.'],
  ['basie-muted', 'Second-tier text colour. Add it to any text class.'],
  ['basie-num', 'Numbers that change or line up: Geist with tabular figures.'],
  ['basie-link', 'A link, in the accent colour for text.'],
  ['basie-button', 'Solid ink or milk action on a brand page, with a verb in its label.'],
  ['basie-card', 'A card: surface, hairline, corner, padding, and a small gap between its children.'],
  ['basie-briefing', 'A single comparison with a denominator and missing nights.'],
  ['basie-note', 'Personal question, answer and two disclosures.'],
  ['basie-excerpt', 'Plain-language summary shared by all three examples. Not a protocol schema.'],
  ['basie-integration', 'Builder and partner examples. Keep live capabilities separate from concepts.'],
  ['basie-pillar', 'A 1.125rem symbol beside its text label. Keep the intrinsic SVG size as a fallback.'],
  ['basie-film', 'Player with posters, explicit playback and stills. Use with examples/throughline.js.'],
  ['basie-bar', 'A proportional duration bar in the developer example. Print the value beside it. Never draw bars for missing readings.'],
  ['basie-rows', 'On a <ul>, usually with basie-card: rows with a name on the left and its number on the right.'],
  ['basie-mark', 'The mark inline in HTML, 2rem, in the text colour. Set width and height in your own CSS for another size.'],
].map(([name, what]) => ({ name, what }));

/* ---------- brand.json ---------- */

const statusOf = Object.fromEntries(S.decisions.map((d) => [d.id, d.status]));
const cssVar = (n) => `--basie-${n}`;
const roleSide = (mode, n) => {
  const path = `role.${mode}.${n}`, v = T.value(path), alias = T.aliasOf(path) || T.ext(path).from;
  return { colour: alias.replace(/^color\./, ''), hex: v.hex, ...(v.alpha != null ? { alpha: v.alpha } : {}) };
};
const roleWords = (side) => `${side.colour} ${side.hex}${side.alpha != null ? ` at ${Math.round(side.alpha * 100)}%` : ''}`;
const roles = roleNames.map((n) => ({
  name: n, cssVariable: cssVar(n),
  status: roleStatus(n).words, statusLight: roleStatus(n).light, statusDark: roleStatus(n).dark,
  light: roleSide('light', n), dark: roleSide('dark', n),
  useLight: T.node(`role.light.${n}`).$description, useDark: T.node(`role.dark.${n}`).$description,
}));

const record = readJson(S.demo.source);
const result = compare(record.nights);
const duration = minutes => `${Math.floor(minutes/60)}h${String(minutes % 60).padStart(2,'0')}`;
const D = {
  ...S.demo, result,
  last: duration(result.last), average: duration(result.average),
  difference: `${Math.abs(result.difference)} min ${result.difference < 0 ? 'less' : 'more'}`,
  coverage: `${result.recorded} of 7 nights recorded · ${result.missing} missing`,
};
const brandJson = {
  $comment: `${GEN} Sources: tokens/tokens.json and src/brand.source.json.`,
  kit: S.kit,
  entryPoint: 'AGENTS.md',
  name: S.name,
  idea: S.idea,
  positioning: S.positioning,
  statusLevels: S.statusLevels,
  decisions: S.decisions,
  waiting: S.waiting,
  open: S.open,
  notCovered: S.notCovered,
  classes,
  colours: colourNames.map((n) => ({ name: n, hex: hex[n], cssVariable: cssVar(n), status: T.status(`color.${n}`), role: T.node(`color.${n}`).$description })),
  roles,
  colourRules: S.colourRules,
  contrast: { textMinimum: S.contrast.textMinimum, graphicMinimum: S.contrast.graphicMinimum, method: S.contrast.method, pairs: contrastRows },
  type: {
    body: { status: T.status('font.body'), family: 'Geist', stack: stack(T.value('font.body')), cssVariable: '--basie-font-body', file: T.ext('font.body').files.normal, weights: [400, 500, 600], note: S.type.bodyNote, styles: textStyles },
    mono: { status: T.status('font.mono'), stack: stack(T.value('font.mono')), cssVariable: '--basie-font-mono' },
    headline: { ...headline, status: statusOf['headline-type'], inUse: headline.key, cssVariable: '--basie-font-headline', use: S.type.headlineUse, switch: S.type.switch },
    browsers: S.type.browsers,
    alternatives: others,
  },
  mark: {
    ...M, ...regular, fillRule: 'evenodd', master: { file: 'assets/mark-master.svg', path: regular.path },
    compact: { ...M.compact, ...small },
  },
  wordmark: { ...S.wordmark, viewBox: `0 0 ${W.width} ${W.height}`, letters: W.letters, dot: W.dot },
  lockup: { ...L, viewBox: `0 0 ${lockupW} ${M.grid}` },
  attribution: { ...S.attribution, text: S.voice.partner.label, viewBox: `0 0 ${creditW} ${M.grid}`, use: S.voice.partner.use },
  appIcon: { ...S.appIcon, gradient: gradient('icon'), nightGradient: gradient('night'), lensGradient: gradient('lens'), pngSizes },
  favicon: S.favicon,
  symbols,
  artwork: A,
  character: { ...S.character, states, durationMs: A.durationMs },
  exportsPng,
  dimensions: Object.fromEntries(T.all().filter((p) => /^(radius|space|motion)\./.test(p)).map((p) => [
    p, { cssVariable: cssVar(p.replace('.', '-')), value: dim(T.value(p)), use: T.node(p).$description, status: T.status(p) },
  ])),
  voice: S.voice,
  demo: D,
  product: { ...P, brandVariables: undefined, fontFace: undefined, mapping },
  files,
};

/* ---------- Pieces for AGENTS.md ---------- */

const levelLabel = Object.fromEntries(S.statusLevels.map((l) => [l.id, l.label]));
const mdCell = (s) => String(s).replace(/\|/g, '\\|');
const typeRows = [
  ['Display: the one large line', '.basie-display', '--basie-font-headline', headline.styles.display.size, headline.weight, headline.styles.display.tracking, headline.styles.display.leading],
  ['Heading: section headings', '.basie-heading', '--basie-font-headline', headline.styles.heading.size, headline.weight, headline.styles.heading.tracking, headline.styles.heading.leading],
  ['Title: card titles', '.basie-title', '--basie-font-headline', headline.styles.title.size, headline.weight, headline.styles.title.tracking, headline.styles.title.leading],
  ['Body', '.basie-page', '--basie-font-body', textStyles.body.size, textStyles.body.weight, '0', textStyles.body.leading],
  ['Small: supporting lines', '.basie-small', '--basie-font-body', textStyles.small.size, textStyles.small.weight, '0', textStyles.small.leading],
  ['Label: above a title', '.basie-label', '--basie-font-body', textStyles.label.size, textStyles.label.weight, '0', textStyles.label.leading],
];
const md = {
  statusTable: ['| Decision | Status | What holds |', '| --- | --- | --- |', ...S.decisions.map((d) => `| ${d.label} | ${levelLabel[d.status]} | ${mdCell(d.value)} |`)].join('\n'),
  classList: classes.map((c) => `\`${c.name}\``).join(', '),
  colourList: colourNames.map((n) => `\`${cssVar(n)}\``).join(', '),
  dimensionList: Object.values(brandJson.dimensions).map((t) => `\`${t.cssVariable}\` ${t.value}`).join(', '),
  colourTable: ['| Variable | Value | Status | Use |', '| --- | --- | --- | --- |', ...colourNames.map((n) => `| \`${cssVar(n)}\` | \`${hex[n]}\` | ${T.status(`color.${n}`)} | ${T.node(`color.${n}`).$description} |`)].join('\n'),
  roleTable: ['| Variable | Light | Dark | Status | Use |', '| --- | --- | --- | --- | --- |', ...roles.map((r) => `| \`${r.cssVariable}\` | ${roleWords(r.light)} | ${roleWords(r.dark)} | ${roleStatus(r.name).words} | ${r.useLight}${r.useDark !== r.useLight ? ` In dark: ${r.useDark}` : ''} |`)].join('\n'),
  contrastTable: ['| Pair | Ratio | Needs | Result |', '| --- | --- | --- | --- |', ...contrastRows.map((r) => `| ${r.use} (${pairName(r.foreground)} on ${pairName(r.background)}) | ${r.ratio.toFixed(2)}:1 | ${r.minimum ? `${r.minimum}:1` : 'not for text'} | ${verdict(r)} |`)].join('\n'),
  typeTable: ['| Style | Class | Family | Size | Weight | Letter spacing | Line height | Status |', '| --- | --- | --- | --- | --- | --- | --- | --- |', ...typeRows.map((r) => `| ${r[0]} | \`${r[1]}\` | \`var(${r[2]})\` | ${r[3]} | ${r[4]} | ${r[5]} | ${r[6]} | ${r[2] === '--basie-font-headline' ? 'provisional' : 'Geist settled, size provisional'} |`)].join('\n'),
  classTable: ['| Class | What it does |', '| --- | --- |', ...classes.map((c) => `| \`${c.name}\` | ${mdCell(c.what.replace(/<[^>]+>/g, (t) => `\`${t}\``))} |`)].join('\n'),
  notCovered: S.notCovered.map((n) => `- **${n.task}:** ${n.text}`).join('\n'),
  voiceRules: S.voice.rules.map((r, i) => `- **C${i + 1}** ${r.text} _(${r.source === 'product' ? 'product rule' : 'kit, provisional'})_`).join('\n'),
  copyTable: ['| Write | Not | Why |', '| --- | --- | --- |', ...S.voice.examples.map((e) => `| ${mdCell(e.good)} | ${mdCell(e.bad)} | ${mdCell(e.why)} |`)].join('\n'),
  fileTable: ['| File | What it is |', '| --- | --- |', ...agentFiles.map(([path, what]) => `| \`${path}\` | ${what} |`)].join('\n'),
  mappingTable: ['| Variable in `public/brand.css` | Today | Proposal | From |', '| --- | --- | --- | --- |', ...mapping.map((m) => `| \`${m.variable}\` | \`${m.today}\` | ${m.changed ? `\`${m.proposal}\`` : 'unchanged'} | ${m.from} |`)].join('\n'),
  productRules: P.rules.map((r) => `- "${r.quote}"`).join('\n'),
  productLimits: P.limits.map((l) => `- ${l}`).join('\n'),
  productSteps: P.steps.map((l, i) => `${i + 1}. ${l}`).join('\n'),
  donts: M.usage.donts.map((d) => d.short).join('; ').replace(/^./, (c) => c.toUpperCase()),
  audiences: S.positioning.audiences.map(a => `- **${a.label}:** ${a.body} See \`${a.example}\`.`).join('\n'),
  principles: S.positioning.principles.map(p => `- ${p}`).join('\n'),
};

const partner = S.voice.partner;
const proposal = partner.proposal;
const answer = `You slept ${D.last} last night, ${D.difference} than your ${D.average} average over the previous week.`;
const facts = `Last night: ${D.last}\nPrevious week: ${D.average} on average\n${D.coverage}`;
const copyMd = `# ${S.name.value} · Writing

${GEN.replace('change the source', 'change src/brand.source.json')}

**${S.idea.line.text}** ${S.idea.intro.join(' ')}

The [vision](${S.positioning.source}) is a direction, not a compatibility list. ${S.idea.lines[2]}

${md.audiences}

## One result, three readings

**Personal.** “${S.voice.greeting}” ${answer} ${D.coverage}.

**Developer.** ${D.comparison} Download [the fixture](record.json) and [the calculation](review.mjs) into one folder and run \`node review.mjs\`.

**Team · ${proposal.status}.** May ${proposal.recipient} read your comparison for 30 days? ${proposal.purpose} ${proposal.excluded}

${D.note} ${partner.revoke}

## A partner page today

- Credit: ${partner.label}
- Proposed connection label: ${partner.action}
- Permission: ${partner.permission}
- Access: ${partner.scope} ${partner.revoke}

${partner.use}

## The next question

“${D.runner}” ${D.rule}

## Editing examples

The rules are in AGENTS.md under "Copy". The middle column is wrong on purpose.

${md.copyTable}

${S.positioning.avoid}
`;

const nameMd = `# ${S.name.value} · Name notes

${GEN}

${S.name.check.date} · ${S.name.origin} Say **${S.name.say}**. ${S.name.writing}

${S.name.check.verdict}

${S.name.check.findings.map(({ topic, text }) => `- **${topic}.** ${text}`).join('\n')}

## Before launch

These were limited discovery checks. No professional trademark search was conducted. Have a specialist review similar spellings and pronunciations in the intended markets, especially Basis in health software and wearable devices. Recheck names and stores before making any commitments.

Recheck: [Apple’s Search API](https://itunes.apple.com/search?term=basie&entity=software&country=us), [Verisign RDAP](https://rdap.verisign.com/com/v1/domain/heybasie.com), [ICANN lookup](https://lookup.icann.org/en/lookup?name=basie.health), [adjacent spelling](https://heybasis.com/), [TypeScript project](https://github.com/molenzwiebel/Basie), [database library](https://github.com/ityonemo/Basie). Results change over time.
`;

/* ---------- Pieces for index.html ---------- */

const html = {};
const inline = (source, attrs) => source.trim().replace('<svg ', `<svg ${attrs} `).replace(/<title>.*?<\/title>/, '');
const ui = (id) => `<svg aria-hidden="true" class="ui"><use href="#${id}"/></svg>`;
html.homeMark = inline(svgMark('currentColor'), 'class="home-mark" aria-hidden="true"');
html.lockup = inline(svgLockup('currentColor'), `class="lockup" role="img" aria-label="${esc(S.name.value)}"`);
html.credit = inline(svgCredit('currentColor'), `class="credit" role="img" aria-label="${esc(partner.label)}"`);
html.mark = inline(svgMark('currentColor'), 'class="proof-mark" aria-hidden="true"');
html.grid = [-1, 1].flatMap(x => [-1, 1].map(y =>
  `<circle cx="${n2(M.grid/2+x*M.lobe*M.outerRadius)}" cy="${n2(M.grid/2+y*M.lobe*M.outerRadius)}" r="${n2((1-M.lobe)*M.outerRadius)}"/>`)).join('');
html.sizes = [16, 24, 32, 48, 64].map((s) => `<figure>${inline(svgMark('currentColor', s < M.usage.minSizePx ? small : regular), `aria-hidden="true" width="${s}" height="${s}"`)}<figcaption>${s}px</figcaption></figure>`).join('\n');
html.status = S.statusLevels.map((l) => `<section>
  <h3>${esc(l.label)}</h3><p>${esc(l.meaning)}</p><dl>
${S.decisions.filter((d) => d.status === l.id).map((d) => `    <div><dt>${esc(d.label)}</dt><dd>${esc(d.value)}</dd></div>`).join('\n')}
  </dl></section>`).join('\n');

function swatch(n) {
  const label = paintName(n);
  return `<button type="button" class="swatch" data-colour="${n}" data-copy-from="hex-${n}" aria-label="Copy ${label} hex value" aria-describedby="hex-${n}">
    <span class="paint" aria-hidden="true"></span><span>${label}</span><code id="hex-${n}">${hex[n]}</code>
    <span class="copy-icon" aria-hidden="true">${ui('copy')}${ui('check')}</span>
    <span class="tip" aria-hidden="true">Copy hex</span></button>`;
}
html.swatchesMain = mainPaints.map(swatch).join('\n');
html.swatchesMore = supportingPaints.map(swatch).join('\n');
html.faces = [headline, ...others].map((f) => `<option value="${f.key}" data-weight="${f.weight}">${esc(f.name)}</option>`).join('\n');
const themes = ({ dawn, night }) => `data-dawn="${dawn}" data-night="${night}"`;
html.frames = states.map(({ title, use, files }) => `<figure>
  <a download href="${files.dawn}" ${themes(files)} aria-label="Download ${title} still">
    <img loading="lazy" src="${files.dawn}" ${themes(files)} width="1600" height="900" alt="">
  </a>
  <figcaption><strong>${esc(title)}</strong> ${ui('down')}<span class="subtle">${esc(use)}</span></figcaption>
</figure>`).join('\n');
html.audiences = S.positioning.audiences.map(a => `<article>
  <h2>${esc(a.label)}</h2>
  <h3 class="basie-title">${esc(a.title)}</h3>
  <p>${esc(a.body)}</p>
  <a class="text-link" href="${a.example}">${esc(a.action)} ${ui('out')}</a>
</article>`).join('\n');
html.voice = S.voice.examples.slice(0, 4).map(({ good, why }) => {
  return `<div><dt>${esc(why)}</dt><dd>${esc(good)}</dd></div>`;
}).join('\n');

const pillar = (label) => `<span class="basie-pillar">${inline(symbol(label.toLowerCase()), 'width="18" height="18" aria-hidden="true"')}${esc(label)}</span>`;
const noteMark = inline(svgMark('currentColor'), 'class="basie-mark" width="26" height="26" aria-hidden="true"');
html.symbols = Object.keys(symbols.paths).map((key) => `<a download href="assets/pillar-${key}.svg">${pillar(paintName(key))}${ui('down')}</a>`).join('\n');
html.briefing = `<article class="basie-card basie-briefing" aria-label="Sample comparison">
  <header>${noteMark}<span>Sample record</span><span class="basie-label">${pillar('Sleep')}</span></header>
  <h2 class="basie-title">${D.difference} sleep</h2>
  <ul class="basie-rows">
    <li>Last night<span class="basie-num">${D.last}</span></li>
    <li>Previous week’s average<span class="basie-num">${D.average}</span></li>
  </ul>
  <p class="basie-small basie-muted">${D.coverage}</p>
</article>`;
html.excerpt = `<pre class="basie-excerpt">${esc(facts)}</pre>`;
const dateLabel = date => new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' }).format(new Date(date));
html.range = `${dateLabel(record.nights[0].date)} – ${dateLabel(record.nights.at(-1).date)} ${record.nights.at(-1).date.slice(0,4)}`;
html.nights = record.nights.map(({ date, source, asleepMinutes: minutes }) => {
  const value = minutes === null ? '<span>Missing</span>' :
    `<progress class="basie-bar" max="480" value="${minutes}" aria-label="${dateLabel(date)}: ${duration(minutes)}"></progress><span>${duration(minutes)}</span>`;
  return `<li><time datetime="${date}">${dateLabel(date)}</time><span>${esc(source ?? '—')}</span>${value}</li>`;
}).join('\n');
html.arithmetic = `${record.nights.slice(0,-1).filter(n => n.asleepMinutes !== null).map(n => n.asleepMinutes).join(' + ')} = ${result.average*result.recorded} min`;
html.mean = `${result.average*result.recorded} ÷ ${result.recorded} = ${result.average} min (${D.average})`;
html.delta = `${result.last} − ${result.average} = ${result.difference} min`;
const { text: line, emphasis } = S.idea.line;
if (!line.includes(emphasis)) throw new Error('The display emphasis must be a phrase in the line');
html.line = esc(line).replace(esc(emphasis), `<em>${esc(emphasis)}</em>`);
html.promise = html.line.replace('. ', '.<br> ');
html.intro = S.idea.intro.map(esc).join('<br> ');
html.seconds = A.durationMs / 1000;
function film(prefix) {
  const versions = key => themes({ dawn: prefix + A.dawn[key], night: prefix + A.night[key] });
  return `<figure class="basie-film" aria-label="Throughline">
  <img src="${prefix}${A.dawn.poster}" ${versions('poster')} width="1600" height="900" fetchpriority="high" alt="${esc(S.character.alt)}">
  <video muted playsinline preload="none" aria-hidden="true" hidden></video>
  <figcaption>
    <a class="film-link" href="${prefix}${A.dawn.film}" ${versions('film')}>Open film</a>
    <button type="button" class="play" hidden>
      <svg aria-hidden="true" viewBox="0 0 20 20"><path d="M5 4.3Q5 2.8 6.35 3.6L16.4 9.22Q17.8 10 16.4 10.78L6.35 16.4Q5 17.2 5 15.7Z"/><path d="M5 4H8V16H5Z M12 4H15V16H12Z"/></svg>
      <span>Play film</span><span class="remaining" aria-hidden="true">0:${String(html.seconds).padStart(2, '0')}</span>
    </button>
    <div class="switch" role="group" aria-label="Preview theme" hidden>
      <button type="button" data-scene="light" aria-pressed="true">Dawn</button>
      <button type="button" data-scene="dark" aria-pressed="false">Night</button>
    </div>
  </figcaption>
</figure>`;
}
html.film = film('');
html.preload = [T.ext('font.body').files.normal, headline.files.normal, headline.files.italic].map((f) => `<link rel="preload" href="${f}" as="font" type="font/woff2" crossorigin>`).join('\n');
const example = (title, content, script = '') => `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">
<title>${S.name.value} · ${title}</title>
<!-- ${GEN} -->
<link rel="icon" href="../assets/favicon.svg" type="image/svg+xml">
<link rel="stylesheet" href="../tokens/fonts.css">
<link rel="stylesheet" href="../tokens/tokens.css">
<link rel="stylesheet" href="basie.css">
${script ? `<script src="${script}" defer></script>\n` : ''}</head>
<body class="basie-page">
${content}
</body>
</html>
`;
const cardHtml = example('Sample comparison', `<main>
${['light', 'dark'].map((mode) => `  <section class="basie-column" data-theme="${mode}" aria-label="${mode} example">
  <p class="basie-label">Sample comparison · ${mode}</p>
${html.briefing}
  </section>`).join('\n')}
</main>`);
const headlineHtml = example('Introduction', `<main class="basie-column is-wide">
  ${film('../')}
  <h1 class="basie-display">${html.promise}</h1>
  <p>${html.intro}</p>
  <a class="basie-button" href="morning.html">Check a sample answer</a>
</main>`, 'throughline.js');

/* ---------- Write ---------- */

const ctx = {
  ...base, S, md, html, GEN,
  name: S.name, line: S.idea.line.text,
  headline: { ...base.headline, weight: headline.weight, variation: headline.variation, title: headline.styles.title.size },
  usage: { clearSpace: M.usage.clearSpace, minSizePx: M.usage.minSizePx },
  product: { name: P.name, readAt: P.readAt, repository: P.repository },
  demo: D, answer, proposal, art: A,
  text: { min: S.contrast.textMinimum, graphicMin: S.contrast.graphicMinimum },
};

const outputs = {
  'tokens/tokens.css': tokensCss(),
  'tokens/fonts.css': fontsCss(),
  'tokens/brand.css': brandCss(),
  ...assets,
  'assets/basie.ase': swatchBook(),
  'brand.json': JSON.stringify(brandJson, null, 2) + '\n',
  'examples/copy.md': copyMd,
  'examples/card.html': page(cardHtml),
  'examples/morning.html': page(example('Check the comparison', fill(read('src/note.template.html'), ctx))),
  'examples/builder.html': page(example('Reproduce the comparison', fill(read('src/builder.template.html'), ctx))),
  'examples/integration.html': page(example('Integration example', fill(read('src/integration.template.html'), ctx))),
  'examples/headline.html': page(headlineHtml),
  'examples/cover.html': page(fill(read('src/cover.template.html'), { ...ctx, cover: A.dawn, theme: 'light' })),
  'examples/glass-cover.html': page(fill(read('src/cover.template.html'), { ...ctx, cover: A.night, theme: 'dark' })),
  [S.name.check.file]: nameMd,
  'reference/spec.md': fill(read('src/spec.template.md'), ctx),
  'AGENTS.md': fill(read('src/AGENTS.template.md'), ctx),
  'index.html': page(fill(read('src/index.template.html'), ctx)),
};

let stale = 0;
for (const [rel, text] of Object.entries(outputs)) {
  const abs = join(ROOT, rel);
  if (checkOnly) {
    if (!existsSync(abs) || !readFileSync(abs).equals(Buffer.from(text))) { console.log(`out of date: ${rel}`); stale++; }
  } else {
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(abs, text);
  }
}
if (checkOnly) process.exit(stale ? 1 : 0);
console.log(`Built ${Object.keys(outputs).length} files. Headline typeface: ${headline.name} (provisional).`);
