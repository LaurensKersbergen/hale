// The files of the page, and how an answer is made smaller for the line.
//
// A browser asks for every file of the page at every visit (no-cache), so that a new version
// is there at once. With the ETag it hears "still the same" (304) instead of getting the file
// again, and what does go over the line is compressed.
import { createHash } from 'node:crypto';
import { readFileSync, statSync } from 'node:fs';
import { promisify } from 'node:util';
import { brotliCompress, constants, gzip, gzipSync } from 'node:zlib';

const COMPRESS = {
  br: (bytes) => promisify(brotliCompress)(bytes, { params: { [constants.BROTLI_PARAM_QUALITY]: constants.BROTLI_MAX_QUALITY, [constants.BROTLI_PARAM_SIZE_HINT]: bytes.length } }),
  gzip: (bytes) => promisify(gzip)(bytes, { level: 9 }),
};
// Smaller than this a compressed answer saves nothing: it fits in one packet either way.
const WORTH_IT = 1024;

// Whether the caller takes this encoding. "gzip;q=0" says it does not.
export function accepts(req, encoding) {
  for (const part of String(req?.headers['accept-encoding'] || '').toLowerCase().split(',')) {
    const [name, ...params] = part.split(';').map((s) => s.trim());
    if (name === encoding) return !params.some((p) => /^q=0(?:\.0*)?$/.test(p));
  }
  return false;
}

// The text of one answer as it goes over the line: { payload, headers }.
export function packed(req, text) {
  if (text.length < WORTH_IT) return { payload: text, headers: {} };
  const headers = { Vary: 'Accept-Encoding' };
  if (!accepts(req, 'gzip')) return { payload: text, headers };
  // Level 4: a year of steps in a fraction of a millisecond, and nearly as small as it gets.
  return { payload: gzipSync(text, { level: 4 }), headers: { ...headers, 'Content-Encoding': 'gzip' } };
}

// Reads the files as they are on disk, and again when one changes. Compressing well takes a
// while, so it is done once per change of a file, and not on the main thread.
export function createAssets(dir) {
  const files = new Map();
  function read(name) {
    const { mtimeMs, size } = statSync(dir + name);
    const stamp = `${mtimeMs}:${size}`;
    const known = files.get(name);
    if (known?.stamp === stamp) return known;
    const bytes = readFileSync(dir + name);
    const entry = { stamp, bytes, hash: createHash('sha256').update(bytes).digest('base64url').slice(0, 22), packed: {} };
    files.set(name, entry);
    return entry;
  }
  // The status, headers and bytes to answer this request for a file with. A font is
  // compressed already.
  return async function asset(req, name, type) {
    const file = read(name);
    const text = !type.startsWith('font/');
    const encoding = text && file.bytes.length >= WORTH_IT ? ['br', 'gzip'].find((e) => accepts(req, e)) : null;
    const headers = { 'Content-Type': type, ETag: `"${file.hash}${encoding ? `-${encoding}` : ''}"`, ...(text ? { Vary: 'Accept-Encoding' } : {}) };
    // The same content is the same content, however it was compressed. A proxy may have made
    // the tag a weak one (W/).
    const has = String(req.headers['if-none-match'] || '').split(',').some((tag) => new RegExp(`^\\s*(?:W/)?"${file.hash}(?:-br|-gzip)?"\\s*$`).test(tag));
    if (has) return { status: 304, headers, body: null };
    if (!encoding) return { status: 200, headers, body: file.bytes };
    const body = await (file.packed[encoding] ??= COMPRESS[encoding](file.bytes));
    return { status: 200, headers: { ...headers, 'Content-Encoding': encoding }, body };
  };
}
