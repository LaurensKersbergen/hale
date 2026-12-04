import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { qrMatrix, qrPath } from '../public/qr.js';

const LINK = 'hale://pair?s=https%3A%2F%2Fhale.tail1a2b3.ts.net&c=ABCD2345';
const FINDER = ['1111111', '1000001', '1011101', '1011101', '1011101', '1000001', '1111111'];
const rows = (m) => m.map((r) => r.map((d) => (d ? 1 : 0)).join(''));

// BCH(15,5) with generator 0x537 and the mask 0x5412 from the QR specification.
function formatWord(data) {
  let rem = data << 10;
  for (let i = 14; i >= 10; i--) if ((rem >> i) & 1) rem ^= 0x537 << (i - 10);
  return ((data << 10) | rem) ^ 0x5412;
}

test('symbol size follows the amount of data and has the three finder patterns', () => {
  for (const [length, size] of [[1, 21], [17, 21], [18, 25], [78, 33], [79, 37], [134, 41]]) {
    const m = qrMatrix('x'.repeat(length));
    assert.equal(m.length, size, `${length} bytes`);
    const r = rows(m);
    for (const [y0, x0] of [[0, 0], [0, size - 7], [size - 7, 0]]) {
      for (let y = 0; y < 7; y++) assert.equal(r[y0 + y].slice(x0, x0 + 7), FINDER[y]);
    }
    // Timing patterns alternate between the finders.
    for (let i = 8; i < size - 8; i++) {
      assert.equal(m[6][i], i % 2 === 0);
      assert.equal(m[i][6], i % 2 === 0);
    }
  }
});

test('both copies of the format information are a valid level-L code word', () => {
  const m = qrMatrix(LINK);
  const n = m.length;
  const bit = (x, y) => (m[y][x] ? 1 : 0);
  // Bit 14 first, as laid out around the top-left finder and split over the other two.
  const first = [[8, 0], [8, 1], [8, 2], [8, 3], [8, 4], [8, 5], [8, 7], [8, 8], [7, 8], [5, 8], [4, 8], [3, 8], [2, 8], [1, 8], [0, 8]];
  const second = [[n - 1, 8], [n - 2, 8], [n - 3, 8], [n - 4, 8], [n - 5, 8], [n - 6, 8], [n - 7, 8], [n - 8, 8], [8, n - 7], [8, n - 6], [8, n - 5], [8, n - 4], [8, n - 3], [8, n - 2], [8, n - 1]];
  const read = (cells) => cells.reduce((word, [x, y], i) => word | (bit(x, y) << i), 0);
  const valid = Array.from({ length: 8 }, (_, mask) => formatWord((0b01 << 3) | mask));
  assert.ok(valid.includes(read(first)), 'copy next to the top-left finder');
  assert.equal(read(second), read(first));
});

test('a pairing link encodes to the symbol that an independent decoder read back', () => {
  // This exact matrix was decoded back to this text by a separately written decoder (own Galois
  // field tables, own module map). The hash pins that verified output so a regression cannot go
  // unnoticed. The text is a link from before the project was called Hale; it stays as it was read.
  const verified = 'vitals://pair?s=https%3A%2F%2Fvitals.tail1a2b3.ts.net&c=ABCD2345';
  const digest = createHash('sha256').update(rows(qrMatrix(verified)).join('\n')).digest('hex');
  assert.equal(digest, '4ba202352a2e3635d75d375b4f6522ecd089b2b9c04f3975fffc05b3691f7098');
});

test('text that does not fit returns null instead of a broken symbol', () => {
  assert.equal(qrMatrix('x'.repeat(135)), null);
  assert.equal(qrMatrix('é'.repeat(68)), null);
  assert.ok(qrMatrix('é'.repeat(67)));
});

test('the SVG path draws every dark module once, inside a quiet zone', () => {
  const m = qrMatrix(LINK);
  const { d, size } = qrPath(m);
  assert.equal(size, m.length + 8);
  const cells = [...d.matchAll(/M(\d+) (\d+)h1v1h-1z/g)].map(([, x, y]) => [Number(x), Number(y)]);
  assert.equal(cells.length, m.flat().filter(Boolean).length);
  for (const [x, y] of cells) assert.equal(m[y - 4][x - 4], true);
});
