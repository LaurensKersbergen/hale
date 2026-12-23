import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer, request } from 'node:http';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { brotliDecompressSync, gunzipSync } from 'node:zlib';
import { createApp } from '../src/app.js';
import { accepts, createAssets } from '../src/assets.js';
import { createAuth } from '../src/auth.js';
import { openDb } from '../src/db.js';
import { ingest } from '../src/ingest.js';

const PUBLIC = new URL('../public/', import.meta.url);
const file = (name) => readFileSync(new URL(name, PUBLIC));
const KEY = 'assets-test-owner-key-0123456789';

async function boot(t) {
  const db = openDb(':memory:');
  const auth = createAuth(db, KEY);
  const server = createServer(createApp({ db, auth }));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  // Node's own request, because fetch asks for compression and unpacks it by itself.
  const get = (path, headers = {}) =>
    new Promise((resolve, reject) => {
      request({ host: '127.0.0.1', port: server.address().port, path, headers }, (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c)).on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
      }).on('error', reject).end();
    });
  return { db, auth, get };
}

test('the files of the page go over the line compressed, and only when they changed', async (t) => {
  const { get } = await boot(t);
  const css = file('style.css');

  const plain = await get('/style.css');
  assert.deepEqual([plain.status, plain.headers['content-encoding'], plain.headers.vary], [200, undefined, 'Accept-Encoding']);
  assert.ok(plain.body.equals(css));

  const br = await get('/style.css', { 'accept-encoding': 'gzip, deflate, br, zstd' });
  assert.equal(br.headers['content-encoding'], 'br');
  assert.ok(brotliDecompressSync(br.body).equals(css));
  assert.ok(br.body.length < css.length / 4);
  assert.equal(br.headers['content-type'], 'text/css; charset=utf-8');

  const gz = await get('/style.css', { 'accept-encoding': 'gzip, br;q=0' });
  assert.equal(gz.headers['content-encoding'], 'gzip');
  assert.ok(gunzipSync(gz.body).equals(css));
  assert.equal(new Set([plain, br, gz].map((r) => r.headers.etag)).size, 3, 'each encoding is a representation of its own');

  for (const tag of [br.headers.etag, `W/${br.headers.etag}`, `"other", ${gz.headers.etag}`]) {
    const same = await get('/style.css', { 'accept-encoding': 'br', 'if-none-match': tag });
    assert.deepEqual([same.status, same.body.length, same.headers['cache-control']], [304, 0, 'no-cache']);
    assert.match(same.headers['content-security-policy'], /default-src 'self'/);
  }
  assert.equal((await get('/style.css', { 'if-none-match': '"other"' })).status, 200);

  // The font is compressed already, and is kept for a week.
  const font = await get('/fonts/Geist-Variable.woff2', { 'accept-encoding': 'br, gzip' });
  assert.deepEqual([font.headers['content-encoding'], font.headers['cache-control']], [undefined, 'public, max-age=604800']);
  assert.ok(font.body.equals(file('fonts/Geist-Variable.woff2')));
});

test('a file that changes on disk is served as it is now', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'hale-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const asset = createAssets(`${dir}/`);
  const req = (headers) => ({ headers });
  writeFileSync(join(dir, 'a.js'), 'x'.repeat(2000));
  const first = await asset(req({ 'accept-encoding': 'br' }), 'a.js', 'text/javascript');
  writeFileSync(join(dir, 'a.js'), 'y'.repeat(2001));
  const second = await asset(req({ 'accept-encoding': 'br', 'if-none-match': first.headers.ETag }), 'a.js', 'text/javascript');
  assert.equal(second.status, 200);
  assert.equal(brotliDecompressSync(second.body).toString(), 'y'.repeat(2001));
});

test('answers with data are gzipped for who takes it, and small ones are left alone', async (t) => {
  const { db, auth, get } = await boot(t);
  const now = Math.floor(Date.now() / 1000);
  ingest(db, { samples: Array.from({ length: 200 }, (_, i) => ({ metric: 'steps', start: now - (i + 1) * 3600, end: now - i * 3600, value: 100 + i, source: 'Watch' })) });
  const authorization = `Bearer ${auth.createToken('App', 'read').token}`;
  const path = '/api/readings?metric=steps&days=9&bucket=hour';
  const plain = await get(path, { authorization });
  const small = await get(path, { authorization, 'accept-encoding': 'gzip, br' });
  assert.deepEqual([plain.status, plain.headers['content-encoding'], small.headers['content-encoding'], small.headers['cache-control']], [200, undefined, 'gzip', 'no-store']);
  assert.deepEqual(JSON.parse(gunzipSync(small.body)), JSON.parse(plain.body));
  assert.ok(small.body.length < plain.body.length / 3);
  assert.equal((await get('/healthz', { 'accept-encoding': 'gzip' })).headers['content-encoding'], undefined);
});

test('what a caller says about compression is read as it is written', () => {
  const says = (value, encoding = 'gzip') => accepts({ headers: { 'accept-encoding': value } }, encoding);
  assert.deepEqual([says('gzip'), says('GZIP;q=0.5'), says('br, gzip;q=1.0')], [true, true, true]);
  assert.deepEqual([says(undefined), says(''), says('identity'), says('gzip;q=0'), says('gzip; q=0.0'), says('x-gzip')], [false, false, false, false, false, false]);
});

test('the page asks for all of its scripts at once, not one after the other', () => {
  const needed = new Set();
  const visit = (name) => {
    for (const [, next] of file(name).toString().matchAll(/^import .*? from '\.\/([\w-]+\.js)';$/gm)) {
      if (needed.has(next)) continue;
      needed.add(next);
      visit(next);
    }
  };
  visit('app.js');
  const preloaded = [...file('index.html').toString().matchAll(/rel="modulepreload" href="\/([\w-]+\.js)"/g)].map((m) => m[1]);
  assert.deepEqual(preloaded.sort(), [...needed].sort());
});
