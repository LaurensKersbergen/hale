import test from 'node:test';
import assert from 'node:assert/strict';
import { napBackfillSteps } from '../src/aggregate.js';
import { buildBriefing } from '../src/briefing.js';
import { openDb } from '../src/db.js';
import { ingest } from '../src/ingest.js';
import { metricTypes, readings, sleepNights } from '../src/read.js';
import { applyRetention, setRetention } from '../src/retention.js';
import { replacePriorities } from '../src/priorities.js';

const NOW = Date.UTC(2026, 11, 20, 10) / 1000;
const TODAY = Date.UTC(2026, 11, 20) / 1000;
const DAY = 86400;
const iso = (t) => new Date(t * 1000).toISOString().slice(0, 19) + '+00:00';
const dayOf = (daysAgo) => new Date((TODAY - daysAgo * DAY) * 1000).toISOString().slice(0, 10);
// An hour of the day so many days ago; hours below zero are the evening before.
const at = (daysAgo, hour) => TODAY - daysAgo * DAY + hour * 3600;
const one = (metric, t, value, more = {}) => ({ metric, start: iso(t), end: iso(more.end ?? t), value, source: 'Watch', id: `${metric}-${more.source ?? ''}-${t}`, ...more, ...(more.end ? { end: iso(more.end) } : {}) });
const sleep = (d, from = -1, to = 6, stage = 'core') => one('sleep', at(d, from), stage, { end: at(d, to) });
const send = (db, samples, more = {}) => ingest(db, { samples, ...more }, { now: NOW, provider: 'iPhone' });
const value = (db, metric, d = 0) => db.get('SELECT value, night FROM daily WHERE metric = ? AND day = ?', metric, dayOf(d));
const recovery = (db, at = NOW) => buildBriefing(db, { now: at }).pillars.find((p) => p.id === 'recovery');
// Nights whose value goes 2 up and 2 down around the middle, the newest one as given.
const nights = (metric, middle, last, { count = 30, swing = 2, from = 0 } = {}) =>
  Array.from({ length: count }, (_, d) => d + from).map((d) => one(metric, at(d, 3), d === from && last != null ? last : middle + (d % 2 ? swing : -swing)));
const slept = (count = 30, from = 0) => Array.from({ length: count }, (_, d) => sleep(d + from));

test('HRV and resting heart rate are those of the sleep that ended that day', () => {
  const db = openDb(':memory:');
  send(db, [
    sleep(0, -1, 2), sleep(0, 2, 2.5, 'awake'), sleep(0, 2.5, 6),
    // Before midnight counts, awake in the night and during the day do not.
    one('hrv', at(0, -0.5), 60), one('hrv', at(0, 4), 70), one('hrv', at(0, 2.25), 20), one('hrv', at(0, 9), 25),
    ...[-0.5, 0, 1, 3, 4, 5].map((h) => one('heart_rate', at(0, h), 50 + h)),
    one('heart_rate', at(0, 2.25), 90), one('heart_rate', at(0, 9), 100),
    one('resting_hr', at(0, 9), 58),
  ]);
  assert.deepEqual({ ...value(db, 'hrv') }, { value: 65, night: 1 });
  assert.equal(value(db, 'resting_hr').value.toFixed(3), (50 + 12.5 / 6).toFixed(3));

  // Without sleep there is no night: the day has its readings again, and the device its own number.
  send(db, [], { deleted: [-1, 2, 2.5].map((h) => `sleep--${at(0, h)}`) });
  assert.deepEqual([value(db, 'hrv').value, value(db, 'hrv').night, value(db, 'hrv', 1).value], [(70 + 20 + 25) / 3, 0, 60]);
  assert.deepEqual({ ...value(db, 'resting_hr') }, { value: 58, night: 0 });
  // And when the sleep arrives last, it is a night again.
  send(db, [sleep(0, -1, 2), sleep(0, 2.5, 6)]);
  assert.equal(value(db, 'hrv').value, 65);
});

test('a nap is no night, a few heartbeats are no resting heart rate, and time in bed is no sleep', () => {
  const db = openDb(':memory:');
  send(db, [
    sleep(0, 7, 9), one('hrv', at(0, 8), 60),
    sleep(1), one('heart_rate', at(1, 5), 50),
    sleep(2, -1, 6, 'inbed'), one('hrv', at(2, 3), 61),
  ]);
  assert.equal(value(db, 'hrv').night, 0);
  assert.equal(value(db, 'resting_hr', 1), undefined);
  assert.equal(value(db, 'hrv', 2).night, 0);
});

test('a night comes from one device: the one with the most readings, or the one that was chosen', () => {
  const db = openDb(':memory:');
  const ring = [2, 3, 4, 5, 5.5].map((h) => one('heart_rate', at(0, h), 60, { source: 'Ring' }));
  send(db, [sleep(0), ...[0, 1, 2, 3, 4, 5].map((h) => one('heart_rate', at(0, h), 50))]);
  ingest(db, { samples: ring }, { now: NOW, provider: 'Oura' });
  assert.equal(value(db, 'resting_hr').value, 50);
  replacePriorities(db, [{ metric: 'heart_rate', provider: 'Oura', rank: 1 }]);
  ingest(db, { samples: ring }, { now: NOW, provider: 'Oura' });
  assert.equal(value(db, 'resting_hr').value, 60);
});

test('a day measured awake does not stand among nights once there are enough of them', () => {
  const db = openDb(':memory:');
  const days = (from = 120, to = 0) => readings(db, { metrics: ['hrv'], from: dayOf(from), to: dayOf(to) }).rows.map((r) => [r.day, r.hrv]);
  const awake = [0, 40, 100].map((d) => one('hrv', at(d, 9), 30));
  const nightsTo = (n) => Array.from({ length: n }, (_, i) => i + 1).flatMap((d) => [sleep(d), one('hrv', at(d, 3), 60)]);
  // The watch worn to bed a few times hides nothing.
  send(db, [...awake, ...nightsTo(13)]);
  assert.equal(days().length, 16);
  assert.deepEqual(days(0), [[dayOf(0), 30]]);
  assert.deepEqual(days(40, 40), [[dayOf(40), 30]]);
  // With fourteen nights only nights count, near them. The range that is asked for makes no difference.
  send(db, nightsTo(14));
  assert.deepEqual(days(), [[dayOf(100), 30], ...Array.from({ length: 14 }, (_, i) => [dayOf(14 - i), 60])]);
  assert.deepEqual(days(0), []);
  assert.deepEqual(days(40, 40), []);
  // The reading itself is still there for whoever asks for readings.
  assert.equal(readings(db, { metrics: ['hrv'], bucket: 'hour', from: dayOf(0), to: dayOf(0) }).rows.length, 1);
});

test('a few nights are not judged by days measured awake', () => {
  const db = openDb(':memory:');
  send(db, [...slept(3), ...nights('hrv', 60, 60, { count: 3, swing: 0 }), ...Array.from({ length: 40 }, (_, d) => one('hrv', at(d + 3, 12), 30))]);
  const p = recovery(db);
  assert.equal(p.status, 'info');
  assert.match(p.summary, /^HRV last night 60 ms, no usual range yet \(2 of 14 nights\) \(7-day average 60\)/);
});

test('recovery judges last night against the sixty days before it', () => {
  const judge = (hrv, rhr) => {
    const db = openDb(':memory:');
    const heart = Array.from({ length: 30 }, (_, d) => d).flatMap((d) => [1, 2, 3, 4, 5].map((h) => one('heart_rate', at(d, h), d === 0 ? rhr : 52 + (d % 2 ? 2 : -2))));
    send(db, [...slept(), ...nights('hrv', 60, hrv, { swing: 5 }), ...heart]);
    return recovery(db);
  };
  const fine = judge(62, 53);
  assert.equal(fine.status, 'on_track');
  assert.equal(fine.action, null);
  assert.match(fine.summary, /^HRV last night 62 ms, within your usual 55–65 \(7-day average \d\d\); resting heart rate last night 53 bpm, within your usual 50–54 \(7-day average \d\d\)$/);
  assert.deepEqual([fine.facts.hrv_last_night_date, fine.facts.hrv_vs_usual, fine.facts.led_by], [dayOf(0), 'normal', 'hrv']);

  const low = judge(52, 53);
  assert.equal(low.status, 'attention');
  assert.equal(low.action, 'Recovery: last night\'s HRV was 52 ms, below your usual 55–65. Train as planned but skip extra intensity today.');
  const high = judge(62, 60);
  assert.equal(high.status, 'off_track');
  assert.equal(high.facts.led_by, 'resting_hr');
  assert.match(high.action, /resting heart rate was 60 bpm, above your usual 50–54\. Keep today easy/);
  // The good side of the range asks for nothing.
  assert.equal(judge(80, 45).status, 'on_track');
  // On the edge as written is inside.
  assert.equal(judge(55, 54).status, 'on_track');
});

test('nights that are all alike do not turn a small step into an alarm', () => {
  const db = openDb(':memory:');
  send(db, [...slept(), ...nights('hrv', 60, 57, { swing: 0 })]);
  assert.equal(recovery(db).status, 'attention');
});

test('without last night there is no verdict, and with few nights no range', () => {
  const db = openDb(':memory:');
  send(db, [...slept(30, 1), ...nights('hrv', 60, 40, { from: 1 }), one('steps', at(0, 9), 100, { end: at(0, 9.5) })]);
  const missed = recovery(db);
  assert.equal(missed.status, 'info');
  assert.equal(missed.action, null);
  assert.match(missed.summary, new RegExp(`^HRV night of ${dayOf(1)} 40 ms, below your usual .*last night was not measured, so there is no verdict for today$`));

  const few = openDb(':memory:');
  send(few, [...slept(8), ...nights('hrv', 60, 40, { count: 8 })]);
  assert.equal(recovery(few).status, 'info');
  assert.match(recovery(few).summary, /^HRV last night 40 ms, no usual range yet \(7 of 14 nights\) .*baseline needs 14\+ nights of history$/);
});

test('breathing rate and wrist temperature are told as nights, and only mentioned when far off', () => {
  const db = openDb(':memory:');
  // Wrist temperature is one reading for the whole night: it begins the evening before.
  const wrist = Array.from({ length: 30 }, (_, d) => one('wrist_temperature', at(d, -1.5), 35 + (d % 2) / 10, { end: at(d, 6) }));
  send(db, [...slept(), ...nights('hrv', 60, 60), ...nights('respiratory_rate', 14, 17.5, { swing: 0.4 }), ...wrist]);
  const p = recovery(db);
  assert.equal(p.status, 'attention');
  assert.match(p.summary, /; breathing rate last night 17\.5 breaths\/min, above your usual 13\.6–14\.4$/);
  assert.doesNotMatch(p.summary, /temperature/);
  const headline = (code) => metricTypes(db).find((t) => t.code === code).headline;
  // The list of kinds is about now, so it is compared through the briefing's own clock elsewhere.
  if (dayOf(0) === new Date().toISOString().slice(0, 10)) assert.equal(headline('respiratory_rate').period, 'night');
  assert.deepEqual(readings(db, { metrics: ['wrist_temperature'], from: dayOf(1), to: dayOf(0) }).rows.map((r) => [r.day, r.wrist_temperature]), [[dayOf(1), 35.1], [dayOf(0), 35]]);
});

test('last night is the night: a nap is in the average of the week, not in the night', () => {
  const db = openDb(':memory:');
  send(db, [...slept(7), sleep(0, 9.1, 9.6)]);
  const p = buildBriefing(db, { now: NOW }).pillars[0];
  assert.deepEqual([p.facts.last_night_min, p.facts.naps_7d_min, p.facts.avg_7d_min], [420, 30, 424]);
  assert.match(p.summary, /^last night 7h00; 7-day average 7h04 a night with naps/);
  const [n] = sleepNights(db, { from: dayOf(0), to: dayOf(0) }).nights;
  assert.deepEqual([n.night_min, n.nap_min, n.sleep_min], [420, 30, 450]);
});

test('nights that were stored before this version are worked out once, frozen ones never', () => {
  const db = openDb(':memory:');
  send(db, [...slept(40), ...nights('hrv', 60, 60, { count: 40 }), ...Array.from({ length: 40 }, (_, d) => one('hrv', at(d, 15), 20))]);
  const all = () => db.all("SELECT day, value, night FROM daily WHERE metric = 'hrv' ORDER BY day").map((r) => ({ ...r }));
  const complete = all();
  const asBefore = () => {
    db.run("UPDATE daily SET night = 0, value = 40 WHERE metric = 'hrv'");
    db.setSetting('derived_naps', 3);
  };
  asBefore();
  for (const _ of napBackfillSteps(db)) void _;
  assert.deepEqual(all(), complete);
  asBefore();
  setRetention(db, 30, { confirm: true });
  applyRetention(db, { now: NOW });
  for (const _ of napBackfillSteps(db)) void _;
  assert.deepEqual(all().filter((r) => r.day < dayOf(30)).map((r) => [r.value, r.night]), Array(9).fill([40, 0]));
  assert.deepEqual(all().filter((r) => r.day > dayOf(30)), complete.filter((r) => r.day > dayOf(30)));
});
