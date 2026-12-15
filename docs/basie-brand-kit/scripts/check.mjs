#!/usr/bin/env node
// Checks the kit. Exit code 0 when everything holds, 1 when anything fails.
//
//   node scripts/check.mjs
//
// It checks that:
//   1. every JSON file is valid, and every token has a value, a type, a description and a status
//   2. colours are consistent (hex and components agree; colours made of others match their recipe)
//   3. contrast, worked out again from the token values, is high enough: text 4.5:1, icons and lines 3:1
//   4. every file named in AGENTS.md, brand.json and index.html exists; PNG files have the right size
//   5. generated files, decisions and all three readings of the sample agree
//   6. the lens, cutouts, lettering, films and stills share a single identity
//   7. the proposal for the product uses exactly the product's variable names
//   8. pages and stylesheets keep the rules: no hex colour, no inline style, nothing from another server
//   9. AGENTS.md names every class of examples/basie.css and every variable of tokens/tokens.css,
//      and the guide and examples pass scripts/check-page.mjs
//  10. rendered assets and the design archive still match their source values and files
// Plain Node 22 or newer, no dependencies.
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { isDeepStrictEqual as equal } from 'node:util';
import { compare } from '../examples/review.mjs';
import {
  ROOT, read, readJson, loadTokens, over, rgbToHex, hexToRgb, pairRatio, lensDistance, decodePng, gradientAt, esc,
  samplePath, contrast, floor2, fingerprints, exportPaths,
} from './lib.mjs';

let failed = 0;
const ok = (msg) => console.log(`  ok    ${msg}`);
const fail = (msg) => { failed++; console.log(`  FAIL  ${msg}`); };
const section = (title) => console.log(`\n${title}`);
const test = (condition, good, bad) => (condition ? ok(good) : fail(bad ?? good));
const has = (rel) => existsSync(join(ROOT, rel));
const dOf = (rel) => (has(rel) ? read(rel).match(/<path d="([^"]+)"/)?.[1] : null);

/* 1. JSON and tokens */
section('1. JSON and tokens');
const json = {};
for (const rel of ['tokens/tokens.json', 'src/brand.source.json', 'src/wordmark.json', 'src/credit.json', 'src/symbols.json', 'brand.json',
  'examples/record.json', 'src/artwork.json', 'src/exports.json', 'src/bundle.json']) {
  try { json[rel] = readJson(rel); ok(`${rel} is valid JSON`); } catch (e) { fail(`${rel}: ${e.message}`); }
}
if (!json['tokens/tokens.json'] || !json['src/brand.source.json']) { console.log('\nStopped: a source file cannot be read.'); process.exit(1); }

const T = loadTokens(json['tokens/tokens.json']);
const src = json['src/brand.source.json'];
const brand = json['brand.json'];
const TYPES = ['color', 'dimension', 'duration', 'fontFamily', 'fontWeight', 'typography', 'gradient'];
const paths = T.all();
let tokenProblems = 0;
for (const p of paths) {
  const problems = [];
  let value;
  try { value = T.value(p); } catch (e) { problems.push(e.message); }
  if (!TYPES.includes(T.type(p))) problems.push(`type "${T.type(p)}" is missing or unknown`);
  if (!T.node(p).$description) problems.push('no $description');
  if (!['settled', 'provisional'].includes(T.status(p))) problems.push('no status (settled or provisional) on the token or its group');
  if (T.type(p) === 'duration' && (value?.unit !== 'ms' || !Number.isFinite(value.value) || value.value <= 0)) problems.push('motion times must be positive milliseconds');
  if (value && T.type(p) === 'color') {
    const c = value.components;
    if (value.colorSpace !== 'srgb' || !Array.isArray(c) || c.length !== 3 || c.some((n) => typeof n !== 'number' || n < 0 || n > 1)) problems.push('a colour needs colorSpace "srgb" and three components from 0 to 1');
    else if (!/^#[0-9A-F]{6}$/.test(value.hex ?? '')) problems.push('a colour needs "hex" as #RRGGBB in capitals');
    else if (rgbToHex(c.map((n) => n * 255)) !== value.hex) problems.push(`hex ${value.hex} and components (${rgbToHex(c.map((n) => n * 255))}) disagree`);
    if (value.alpha !== undefined && !(value.alpha >= 0 && value.alpha <= 1)) problems.push('alpha must be from 0 to 1');
  }
  for (const m of problems) { tokenProblems++; fail(`${p}: ${m}`); }
}
if (!tokenProblems) ok(`${paths.length} tokens: each has a value, a type, a description and a status`);

const faces = Object.keys(T.raw.face).filter((k) => !k.startsWith('$'));
const inUse = T.ref(T.raw.headline?.$extends ?? '')?.replace(/^face\./, '');
test(faces.includes(inUse), `the headline typeface is switched in one place: headline.$extends = {face.${inUse}}`, `headline.$extends must be one of ${faces.map((f) => `{face.${f}}`).join(', ')}`);

/* 2. Colours made of other colours */
section('2. Colours made of other colours');
for (const p of paths.filter((x) => T.type(x) === 'color')) {
  const x = T.ext(p);
  if (x.derived) {
    const made = rgbToHex(over(hexToRgb(T.value(x.derived.color).hex), x.derived.alpha, hexToRgb(T.value(x.derived.over).hex)));
    test(made === T.value(p).hex, `${p} ${T.value(p).hex} = ${x.derived.color} at ${x.derived.alpha * 100}% over ${x.derived.over}`, `${p} is ${T.value(p).hex}, but ${x.derived.color} at ${x.derived.alpha * 100}% over ${x.derived.over} is ${made}`);
  }
  if (x.from) test(T.value(x.from).hex === T.value(p).hex, `${p} is ${x.from} at ${Math.round(T.value(p).alpha * 100)}%`, `${p}: hex differs from ${x.from}`);
}

/* 3. Contrast */
section(`3. Contrast (text ${src.contrast.textMinimum}:1, icons and lines ${src.contrast.graphicMinimum}:1)`);
src.contrast.pairs.forEach((pair, i) => {
  let r;
  try { r = pairRatio(T, pair.fg, pair.bg); } catch (e) { fail(`${pair.use}: ${e.message}`); return; }
  const minimum = pair.kind === 'text' ? src.contrast.textMinimum : pair.kind === 'graphic' ? src.contrast.graphicMinimum : null;
  const label = `${r.ratio.toFixed(2)}:1  ${pair.use}`;
  if (minimum === null) console.log(`  info  ${label} (not for text)`);
  else test(r.ratio >= minimum, `${label} (needs ${minimum}:1)`, `${label} is under ${minimum}:1`);
  const recorded = brand?.contrast?.pairs?.[i]?.ratio;
  if (brand && recorded !== r.ratio) fail(`brand.json records ${recorded} for "${pair.use}", the tokens give ${r.ratio}`);
});
// Every text role must be covered on both backgrounds, in both modes.
for (const mode of ['light', 'dark']) for (const fg of ['text', 'text-muted', 'accent-text']) for (const bg of ['bg', 'surface']) {
  const covered = src.contrast.pairs.some((p) => p.kind === 'text' && p.fg === `role.${mode}.${fg}` && p.bg === `role.${mode}.${bg}`);
  if (!covered) fail(`no contrast pair for role.${mode}.${fg} on role.${mode}.${bg}`);
}
for (const mode of ['light', 'dark']) {
  const rgb = (path) => hexToRgb(T.value(path).hex);
  const track = T.value(`role.${mode}.track`);
  const painted = over(hexToRgb(track.hex), track.alpha, rgb(`role.${mode}.surface`)).map(Math.round);
  const r = floor2(contrast(rgb(`role.${mode}.accent-text`), painted));
  test(r >= src.contrast.graphicMinimum, `${mode} progress on its actual track: ${r}:1`);
}
if (brand) {
  const g = brand.appIcon.lensGradient;
  const line = hexToRgb(T.value('color.ink').hex);
  let minimum = Infinity;
  for (let i = 0; i <= 1000; i++) {
    const t = i / 1000;
    const x = Math.sin(g.angleDeg * Math.PI / 180) < 0 ? 1 - t : t;
    const y = Math.cos(g.angleDeg * Math.PI / 180) > 0 ? 1 - t : t;
    minimum = Math.min(minimum, contrast(line, gradientAt(g.stops, g.angleDeg, x, y)));
  }
  test(minimum >= src.contrast.graphicMinimum, `ink trace on the shared lens: ${floor2(minimum)}:1 minimum over 1,001 gradient samples`);
}

/* 4. Files */
section('4. Files');
const missing = new Set();
for (const f of brand?.files ?? []) if (!has(f.path)) missing.add(`${f.path} (listed in brand.json)`);

const agents = has('AGENTS.md') ? read('AGENTS.md') : '';
if (!agents) fail('AGENTS.md is missing');
const KIT_DIRS = ['tokens/', 'assets/', 'fonts/', 'examples/', 'scripts/', 'src/', 'reference/', 'downloads/'];
const named = new Set();
for (const [, p] of agents.matchAll(/`([^`\s]+)`/g)) {
  const isKitPath = KIT_DIRS.some((d) => p.startsWith(d)) || /^[\w.-]+\.(md|json|html|css)$/.test(p);
  if (isKitPath) named.add(p);
}
for (const p of named) {
  if (p.includes('*')) {
    const dir = p.slice(0, p.lastIndexOf('/') + 1), pattern = new RegExp('^' + p.slice(dir.length).replace(/\./g, '\\.').replace(/\*/g, '.*') + '$');
    if (!has(dir) || !readdirSync(join(ROOT, dir)).some((f) => pattern.test(f))) missing.add(`${p} (named in AGENTS.md)`);
  } else if (!has(p)) missing.add(`${p} (named in AGENTS.md)`);
}
const pages = (brand?.files ?? []).filter((f) => f.kind === 'generated' && f.path.endsWith('.html')).map((f) => f.path);
const revision = `v=${encodeURIComponent(src.kit.version)}`;
const outdated = [];
for (const page of pages) {
  if (!has(page)) { missing.add(page); continue; }
  const dir = page.includes('/') ? page.slice(0, page.lastIndexOf('/') + 1) : '';
  const source = read(page);
  if (!/<link rel="icon" href="(?:\.\.\/)?assets\/favicon\.svg\?/.test(source)) fail(`${page} needs a local Basie favicon`);
  const ids = [...source.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]);
  if (new Set(ids).size !== ids.length) fail(`duplicate ids in ${page}`);
  for (const [, id] of source.matchAll(/href="#([^"]+)"/g)) if (!ids.includes(id)) missing.add(`${page}#${id}`);
  for (const [, names] of source.matchAll(/(?:data-copy-from|aria-controls|aria-describedby|aria-labelledby)="([^"]+)"/g)) {
    for (const id of names.split(/\s+/)) if (!ids.includes(id)) missing.add(`${page}#${id}`);
  }
  for (const [, url] of source.matchAll(/(?:href|src|poster|data-dawn|data-night)="([^"#]+)(?:#[^"]*)?"/g)) {
    if (/^[a-z]+:/i.test(url)) continue;
    const [path, query] = url.split('?');
    if (query !== revision) outdated.push(`${page}: ${url}`);
    const rel = join(dir, path);
    if (!has(rel)) missing.add(`${rel} (linked from ${page})`);
  }
}
for (const rel of ['tokens/fonts.css', 'guide.css', 'examples/cover.css']) for (const [, url] of (has(rel) ? read(rel) : '').matchAll(/url\("([^"]+)"\)/g)) {
  if (!has(join(dirname(rel), url.split('?')[0]))) missing.add(`${url} (loaded by ${rel})`);
}
test(!outdated.length, 'guide and example resources use this release’s cache key', `Unversioned or stale links: ${outdated.join(', ')}`);
if (missing.size) for (const m of missing) fail(`missing: ${m}`);
else ok(`all files are there: ${brand?.files?.length ?? 0} listed in brand.json, ${named.size} named in AGENTS.md, and every link in ${pages.join(', ')}`);

const tileCentres = new Map();
for (const { path: rel, width: size, height, transparent } of brand?.exportsPng ?? []) {
  if (!has(rel)) continue;
  let png;
  try { png = decodePng(readFileSync(join(ROOT, rel))); } catch (e) { fail(`${rel}: ${e.message}`); continue; }
  test(png.width === size && png.height === height && png.channels === (transparent ? 4 : 3),
    `${rel}: ${size} × ${height}, ${transparent ? 'RGBA' : 'RGB'}`, `${rel} is ${png.width} by ${png.height} with ${png.channels} channels; run node scripts/render-png.mjs`);
  if (transparent) {
    let clipped = false, painted = 0;
    for (let y = 0; y < height; y++) for (let x = 0; x < size; x++) {
      const alpha = png.pixels[(y * size + x) * 4 + 3];
      if (alpha && (!x || !y || x === size - 1 || y === height - 1)) clipped = true;
      if (alpha === 255) painted++;
    }
    test(!clipped && painted > size * height * 0.04, `${rel}: opaque drawing on clear, unclipped edges`);
    if (rel.startsWith('assets/mark-')) {
      test(png.at(size / 2, height / 2)[3] === 0, `${rel}: the opening is transparent, not painted`);
    }
    continue;
  }
  if (!rel.startsWith('assets/app-icon-')) continue;
  // The whole icon must be in the picture: its edges must show the gradient where the tokens put it.
  const night = rel.includes('-night-');
  const g = night ? brand.appIcon.nightGradient : brand.appIcon.gradient;
  // Sample the centre, crest, trough and both caps in lens coordinates.
  const radius = size * brand.mark.outerRadius * brand.appIcon.markScale / brand.mark.grid;
  const at = v => Math.floor(size / 2 + v * radius);
  const ink = hexToRgb(T.value('color.ink').hex);
  const points = [[0, 0], [-.147, -.189], [.147, .189], [-.45, 0], [.45, 0]];
  test(points.every(([x, y]) => equal(png.at(at(x), at(y)), ink)), `${rel}: ink follows the centre of the trace`);
  const rows = [];
  for (let y = at(-.3); y <= at(.3); y++) {
    rows.push(png.pixels.subarray((y * size + at(-.56)) * 3, (y * size + at(.56)) * 3));
  }
  const centre = Buffer.concat(rows);
  if (tileCentres.has(size)) {
    test(centre.equals(tileCentres.get(size)), `Dawn and Night: pixel-identical trace at ${size}px`);
  } else tileCentres.set(size, centre);
  const off = [[0.5, 0.02], [0.03, 0.5], [0.97, 0.5], [0.5, 0.98], [0.04, 0.04], [0.96, 0.96]].filter(([x, y]) => {
    const want = gradientAt(g.stops, g.angleDeg, x, y), got = png.at(Math.round(x * (size - 1)), Math.round(y * (size - 1)));
    return want.some((c, k) => Math.abs(c - got[k]) > 6);
  });
  test(!off.length, `${rel} shows the whole icon: the gradient is where the tokens put it`, `${rel} does not show the gradient of the tokens at ${off.map((p) => p.join(',')).join(' ')}; run node scripts/render-png.mjs`);
}

/* 5. Nothing out of date, one wording */
section('5. Generated files and wording');
const run = spawnSync(process.execPath, [join(ROOT, 'scripts/build.mjs'), '--check'], { encoding: 'utf8' });
test(run.status === 0, 'every generated file matches its sources', `out of date, run node scripts/build.mjs:\n${(run.stdout + run.stderr).trim().split('\n').map((l) => '        ' + l).join('\n')}`);
if (brand) {
  const index = has('index.html') ? read('index.html') : '';
  let drift = 0;
  for (const d of brand.decisions) {
    const inAgents = agents.includes(d.value.replace(/\|/g, '\\|')), inIndex = index.includes(esc(d.value));
    if (!inAgents || !inIndex) { drift++; fail(`the wording of "${d.label}" is not the same in ${[!inAgents && 'AGENTS.md', !inIndex && 'index.html'].filter(Boolean).join(' and ')}`); }
  }
  const tokenStatus = brand.colours.every((c) => c.status === T.status(`color.${c.name}`));
  if (!tokenStatus) { drift++; fail('a colour status in brand.json differs from tokens.json'); }
  if (!drift) ok(`${brand.decisions.length} decisions: the same words and status in brand.json, AGENTS.md and index.html`);
  test(agents.includes(brand.name.writing) && brand.name.status === brand.decisions.find((d) => d.id === 'name')?.status &&
    !/always lowercase|in lowercase even|working name/i.test(agents), 'the brief uses the chosen spelling and status');
}

if (brand && json[src.demo.source]) {
  const { nights } = json[src.demo.source];
  const expected = { last: 372, average: 408, recorded: 5, missing: 2, difference: -36, unit: 'minutes' };
  test(equal(compare(nights), expected) && equal(brand.demo.result, expected),
    'the standalone script and brand.json reproduce the vision’s sleep comparison');
  const amended = minutes => nights.map((night, i) => i === 0 ? { ...night, asleepMinutes: minutes } : night);
  const empty = nights.map(() => ({ asleepMinutes: null }));
  test(compare(empty).average === null && compare(empty).difference === null &&
    compare([...nights.slice(0, 7), empty[7]]).difference === null && compare(amended(0)).recorded === 5 &&
    compare(amended(401)).average === 409 && nights[0].asleepMinutes === 396,
  'the example distinguishes gaps from zero, withholds an unknown difference and reflects a corrected night');

  const coverage = '5 of 7 nights recorded · 2 missing';
  const excerpt = `<pre class="basie-excerpt">Last night: 6h12\nPrevious week: 6h48 on average\n${coverage}</pre>`;
  const { greeting, partner } = src.voice;
  const textAt = file => has(file) ? read(file) : '';
  const index = textAt('index.html');
  test(agents.includes(src.positioning.source) && [src.positioning.today, src.positioning.direction].every(s =>
    agents.includes(s) && index.includes(esc(s))), 'the guide and brief distinguish the current product from the vision');
  for (const file of ['index.html', 'examples/card.html']) {
    const text = textAt(file);
    test(['6h12', '6h48', '36 min less', coverage].every(s => text.includes(s)), `${file}: correct comparison and coverage`);
  }
  for (const { id, example } of src.positioning.audiences) {
    const text = textAt(example);
    test(index.includes(`href="${example}?${revision}"`) && text.includes(excerpt),
      `${example}: reachable from the guide and shows the same record`);
    if (id !== 'builders') {
      test(text.includes(esc(partner.scope)) && text.includes(esc(partner.revoke)), `${example}: actual read scope and limits of revocation`);
    }
    if (id === 'people') {
      test(text.includes(esc(greeting)) && text.includes(esc(src.demo.comparison)), 'personal example explains the comparison');
    } else if (id === 'builders') {
      test((text.match(/<progress /g) ?? []).length === 6 && (text.match(/>Missing</g) ?? []).length === 2 &&
        ['Watch A', 'Watch B', '2040 ÷ 5 = 408', '372 − 408 = -36', 'record.json', 'review.mjs'].every(s => text.includes(s)),
      'the chart preserves the change of watch, leaves two gaps and gives the arithmetic and source files');
    } else if (id === 'teams') {
      test([partner.label, partner.permission, ...Object.values(partner.proposal)].every(s => text.includes(esc(s))) &&
        !/<(?:video|form|button)\b|assets\/throughline/.test(text),
      'the team example names the recipient, purpose, limits and concept status without live controls or glass');
    }
  }
}

/* 6. The mark */
section('6. The mark');
const d = dOf('assets/mark-ink.svg');
if (!brand || !d) fail('the mark needs both brand.json and assets/mark-ink.svg');
else {
  const m = brand.mark;
  const lens = samplePath(m.lens);
  const err = Math.max(...lens.map(p => Math.abs(lensDistance(src.mark, p))));
  test(err < 0.02 && lens.every(pt => pt.every(x => x > 0 && x < m.grid)),
    `unclipped lens within ${err.toFixed(5)} grid units of the glass formula`);
  const regular = ['mark-master', 'mark-ink', 'mark-milk', 'mark-white', 'mark-current', 'lockup-ink', 'lockup-milk', 'lockup-current'];
  const compact = ['mark-compact-ink', 'mark-compact-current', 'mark-compact-milk'];
  for (const [name, cut, files] of [['regular', m, regular], ['compact', m.compact, compact]]) {
    const inset = Math.min(...samplePath(cut.trace).map(p => -lensDistance(src.mark, p)));
    test(inset > 0 && cut.lens === m.lens && cut.path === m.lens + cut.trace &&
      files.every(n => dOf(`assets/${n}.svg`) === cut.path && read(`assets/${n}.svg`).includes('fill-rule="evenodd"')),
    `${name}: transparent opening stays inside the shared silhouette by at least ${floor2(inset)} units`);
  }
  const tiles = ['app-icon', 'app-icon-night', 'app-icon-square', 'app-icon-night-square'];
  const shapes = tiles.map((name) => {
    const svg = read(`assets/${name}.svg`);
    return svg.match(/<g transform="translate[^]*<\/g>/)?.[0];
  });
  const scale = src.appIcon.markScale;
  const offset = +(m.grid * (1 - scale) / 2).toFixed(2);
  test(new Set(shapes).size === 1 && [m.lens, m.trace, `translate(${offset} ${offset}) scale(${scale})`].every(s => shapes[0]?.includes(s)),
    'Dawn and Night previews and exports share the exact lens, trace, scale and position');
  const favicon = read('assets/favicon.svg');
  test([m.lens, m.compact.trace].every(path => favicon.includes(`d="${path}"`)), 'the favicon uses the compact opening');
  const width = 2 * Math.abs(m.compact.halfTrace[0][1]) * m.outerRadius * m.compact.minSizePx / m.grid;
  test(width >= 1 && width * src.favicon.markScale >= 1, `smallest mark: ${width.toFixed(2)}px line, favicon: ${(width * src.favicon.markScale).toFixed(2)}px`);
  const word = json['src/wordmark.json'];
  const letters = Object.values(word?.letters ?? {});
  test(letters.length === src.name.value.length && ['ink', 'milk', 'current'].every((n) =>
    ['wordmark', 'lockup', 'powered-by-basie'].every((asset) => {
      const file = `assets/${asset}-${n}.svg`;
      const svg = has(file) ? read(file) : '';
      return letters.every((path) => svg.includes(path)) && svg.includes(`d="${word.dot.path}" transform="${word.dot.place}"`) &&
        (asset === 'wordmark' || svg.includes(d)) && (asset !== 'powered-by-basie' || svg.includes(json['src/credit.json']?.path));
    })), 'wordmarks, lockups and credits share the original outlines, dot placement and lens');
  const { artwork, character } = brand;
  test(artwork.name === character.name && character.durationMs === T.value(src.artwork.duration).value &&
    character.states.map(s => s.id).join() === 'watch,phone,app,record' &&
    character.states.every(({ atMs, files }, i, all) => atMs > (all[i - 1]?.atMs ?? 0) && atMs < character.durationMs &&
      has(files.dawn) && has(files.night)), 'Throughline has four ordered stops in both themes, within the film duration');
  for (const file of ['index.html', 'examples/headline.html']) {
    const text = read(file);
    test(/<video muted playsinline preload="none" aria-hidden="true" hidden>/.test(text) &&
      !/<video[^>]*\b(?:autoplay|loop|src)\b/.test(text) && text.includes(esc(character.alt)) &&
      [artwork.dawn, artwork.night].every(({ poster, film }) => text.includes(poster) && text.includes(film)),
    `${file}: static by default, descriptive text, playback by request and both local films`);
  }
  test(Object.keys(brand.symbols.paths).every(key => has(`assets/pillar-${key}.svg`)), 'one vector for each labelled symbol');
  const svgs = readdirSync(join(ROOT, 'assets')).filter((f) => f.endsWith('.svg'));
  const bad = svgs.filter((f) => { const s = read(`assets/${f}`); return !/viewBox="/.test(s) || /style=|<style|<script|href=/.test(s); });
  test(!bad.length, `${svgs.length} SVG files: each has a viewBox, and no styles, scripts or links`, `not clean: ${bad.join(', ')}`);
}

/* 7. The proposal for the product */
section('7. The proposal for the product (tokens/brand.css)');
if (has('tokens/brand.css')) {
  const got = [...read('tokens/brand.css').matchAll(/^\s*(--[\w-]+):/gm)].map((m) => m[1]);
  const want = src.product.brandVariables.map((v) => v.variable);
  test(JSON.stringify(got) === JSON.stringify(want), `its ${want.length} variables are exactly those of the product's public/brand.css`, `variables differ. Has: ${got.join(', ')}. The product has: ${want.join(', ')}`);
} else fail('tokens/brand.css is missing');

/* 8. Rules the pages and stylesheets keep */
section('8. Rules in pages and stylesheets');
const HEX = /#[0-9a-fA-F]{3,8}\b/;
for (const rel of ['guide.css', 'examples/basie.css', 'examples/cover.css', 'src/index.template.html', ...pages.filter((p) => p !== 'index.html')]) {
  if (!has(rel)) { fail(`${rel} is missing`); continue; }
  const text = read(rel).replace(/href="#[\w-]*"/g, '').replace(/url\(#[\w-]+\)/g, '');
  const line = text.split('\n').findIndex((l) => HEX.test(l));
  test(line < 0, `${rel}: no hex colour`, `${rel}: a hex colour on line ${line + 1}; use a token`);
}
for (const rel of pages) {
  if (!has(rel)) continue;
  const text = read(rel);
  test(!/\sstyle="/.test(text) && !/<style/.test(text), `${rel}: no inline style`, `${rel}: has an inline style`);
  test(!/(?:src|href)="(?:https?:)?\/\//.test(text) && !/@import/.test(text), `${rel}: nothing loaded from another server`, `${rel}: loads something from another server`);
}
for (const rel of ['guide.css', 'examples/basie.css', 'examples/cover.css']) {
  if (!has(rel)) continue;
  const families = faces.map((f) => T.value(`face.${f}.family`)[0]);
  const found = families.filter((f) => read(rel).replace(/\/\*[\s\S]*?\*\//g, '').includes(f));
  test(!found.length, `${rel}: the headline typeface is not named, only var(--basie-font-headline)`, `${rel}: names ${found.join(', ')}; use var(--basie-font-headline)`);
}

/* 9. AGENTS.md is complete */
section('9. AGENTS.md names every class and variable');
if (has('examples/basie.css') && agents) {
  const css = read('examples/basie.css').replace(/\/\*[\s\S]*?\*\//g, '');
  const inCss = [...new Set([...css.matchAll(/\.(basie-[\w-]+)/g)].map((m) => m[1]))];
  const listed = (brand?.classes ?? []).map((c) => c.name);
  const notListed = inCss.filter((c) => !listed.includes(c)), notInCss = listed.filter((c) => !inCss.includes(c));
  const notInAgents = inCss.filter((c) => !agents.includes('`' + c + '`'));
  test(!notListed.length && !notInCss.length && !notInAgents.length, `all ${inCss.length} classes of examples/basie.css are listed in AGENTS.md and brand.json`,
    `classes: ${[notListed.length && 'not in the list of scripts/build.mjs: ' + notListed.join(', '), notInCss.length && 'listed but not in basie.css: ' + notInCss.join(', '), notInAgents.length && 'not in AGENTS.md: ' + notInAgents.join(', ')].filter(Boolean).join('; ')}`);
  const modifiers = [...new Set([...css.matchAll(/\.basie-[\w-]+\.(is-[\w-]+)/g)].map((m) => m[1]))].filter((c) => !agents.includes(c));
  test(!modifiers.length, 'every modifier class of examples/basie.css is named in AGENTS.md', `not in AGENTS.md: ${modifiers.join(', ')}`);
}
if (has('tokens/tokens.css') && agents) {
  const vars = [...new Set([...read('tokens/tokens.css').matchAll(/^\s*(--basie-[\w-]+):/gm)].map((m) => m[1]))];
  // A row of the type table names a class, which stands for its size, tracking and leading variables.
  const viaClass = /^--basie-(display|heading|title|body|small|label)-(size|tracking|leading|weight)$/;
  const unnamed = vars.filter((v) => !agents.includes(v) && !viaClass.test(v));
  test(!unnamed.length, `all ${vars.length} variables of tokens/tokens.css are named in AGENTS.md, or stand behind a class it names`, `not in AGENTS.md: ${unnamed.join(', ')}`);
}
{
  const page = spawnSync(process.execPath, [join(ROOT, 'scripts/check-page.mjs'), join(ROOT, 'index.html'), join(ROOT, 'examples'), join(ROOT, 'guide.css')], { encoding: 'utf8' });
  test(page.status === 0, 'the full guide and examples pass scripts/check-page.mjs', `scripts/check-page.mjs fails on the kit's own pages:\n${(page.stdout + page.stderr).trim().split('\n').filter((l) => /FAIL/.test(l)).map((l) => '        ' + l.trim()).join('\n')}`);
}

section('10. Render receipts and distribution');
function verifyReceipt(name, command, inputs) {
  const hashes = json[`src/${name}.json`]?.sha256;
  if (!hashes) return fail(`Missing ${name} receipt. Run ${command}`);
  const paths = Object.keys(hashes);
  const uncovered = inputs.filter((path) => !paths.includes(path));
  const stale = paths.filter((path) => !has(path) || fingerprints([path])[path] !== hashes[path]);
  test(!uncovered.length && !stale.length, `${name}: ${paths.length} source and export hashes match`,
    `${name}: ${[...uncovered, ...stale].join(', ')} changed. Run ${command}`);
}
if (brand) {
  const a = brand.artwork;
  const art = json['src/artwork.json'];
  const { lobe, notch, halfTrace } = src.mark;
  const stills = Object.fromEntries(src.character.states.map(({ id, atMs }) => [id, atMs]));
  const colours = Object.fromEntries(a.pigments.map(n => [n, T.value(`color.${n}`).hex]));
  test(equal(art?.shape, { lobe, notch, halfTrace }) && art.durationMs === a.durationMs && art.fps === a.fps &&
    equal(art.stills, stills) && equal(art.colours, colours),
    'the films and stills use the regular lens, trace, pigments and timing', 'Art inputs changed. Run python3 scripts/render-throughline.py');
  const files = brand.files.map(f => f.path);
  verifyReceipt('artwork', 'python3 scripts/render-throughline.py', ['scripts/render-throughline.py', 'scripts/throughline.cpp',
    'assets/wordmark-ink.png', 'assets/wordmark-milk.png', ...files.filter(p => p.startsWith('assets/throughline'))]);
  verifyReceipt('exports', 'node scripts/render-png.mjs', exportPaths(brand));
  verifyReceipt('bundle', 'python3 scripts/package.py --assets', ['downloads/basie-assets.zip', 'scripts/package.py', 'src/brand.source.json',
    'tokens/tokens.json', 'tokens/fonts.css', 'tokens/tokens.css',
    ...files.filter(p => /^(assets|fonts)\//.test(p) && p !== brand.mark.master.file)]);
}
test(has('CLAUDE.md') && read('CLAUDE.md').includes('@AGENTS.md'), 'Claude and Codex start from the same brief');

console.log(failed ? `\n${failed} check${failed === 1 ? '' : 's'} failed.` : '\nAll checks passed.');
process.exit(failed ? 1 : 0);
