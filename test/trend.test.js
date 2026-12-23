import test from 'node:test';
import assert from 'node:assert/strict';
import { DAY, byWeek, niceTicks, placeIn, strokes, usual } from '../public/trend.js';

// 2026-12-07 is a Monday.
const MONDAY = Date.parse('2026-12-07T00:00:00Z');
const days = (values, from = MONDAY) => values.map((v, i) => ({ t: from + i * DAY, v }));

test('axis values are round, cover the readings and never leave an empty step', () => {
  assert.deepEqual(niceTicks(54, 72), [50, 60, 70, 80]);
  assert.deepEqual(niceTicks(0, 13106), [0, 5000, 10000, 15000]);
  assert.deepEqual(niceTicks(0, 60), [0, 20, 40, 60]);
  for (const [lo, hi] of [[17.6, 17.9], [0.2, 0.31], [-3, 4], [5, 5], [0, 0], [99999, 100001]]) {
    const ticks = niceTicks(lo, hi);
    assert.ok(ticks[0] <= lo && ticks.at(-1) >= hi - 1e-9, `${lo}–${hi}: ${ticks}`);
    assert.ok(ticks.length >= 2 && ticks.length <= 9, `${lo}–${hi}: ${ticks}`);
  }
});

test('a week of something that adds up is its average day, so a new week does not look bad', () => {
  const weeks = byWeek(days([10, 10, 10, 10, 10, 10, 10, 10, 10]), 'sum');
  assert.deepEqual(weeks, [{ t: MONDAY, v: 10 }, { t: MONDAY + 7 * DAY, v: 10 }]);
  assert.equal(byWeek(days([1, 5, 3]), 'last')[0].v, 3);
  assert.equal(byWeek(days([1, 5, 3]), 'max')[0].v, 5);
  assert.equal(byWeek(days([null, null]), 'avg')[0].v, null, 'a week without readings has no value');
});

test('the usual range comes from the days before a day, not from the day itself', () => {
  const band = usual(days([10, 12, 10, 12, 10, 12, 10, 12, 90]));
  assert.equal(band[6].lo, null, 'six readings are too few to call anything usual');
  assert.deepEqual([band[8].lo, band[8].hi], [10, 12], 'the outlier does not widen the range it is held against');
  assert.equal(placeIn(90, band[8]), 'above');
  assert.equal(placeIn(9, band[8]), 'below');
  assert.equal(placeIn(12, band[8]), 'in');
  assert.equal(placeIn(12, band[6]), null);
  assert.equal(placeIn(null, band[8]), null);
});

test('a line stops at a hole, but not between readings that are days apart by nature', () => {
  assert.equal(strokes([0, 7, 14, 21].map((d) => ({ t: d * DAY, v: 1 }))).length, 1);
  assert.deepEqual(strokes([0, 1, 2, 3, 20, 21].map((d) => ({ t: d * DAY, v: 1 }))).map((run) => run.length), [4, 2]);
  assert.deepEqual(strokes([]), []);
});
