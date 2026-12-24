import test from 'node:test';
import assert from 'node:assert/strict';
import { buildBriefing } from '../src/briefing.js';
import { openDb } from '../src/db.js';
import { ingest } from '../src/ingest.js';
import { backfillSteps, setProfile } from '../src/intensity.js';
import { cardioLoad, heartMinutes, loadDays, loadOf, loadOfMinutes, pointsOf, sleepNeed, strainOf, strainToday } from '../src/load.js';
import { callTool } from '../src/mcp.js';
import { metricsTable } from '../src/query.js';
import { metricTypes, readings } from '../src/read.js';
import { applyRetention, setRetention } from '../src/retention.js';
import { addDays } from '../src/time.js';
import { leadOf, loadRange, metric, pillarLead } from '../public/metrics.js';

const NOW = Date.UTC(2026, 11, 20, 20) / 1000;
const TODAY = '2026-12-20';
const DAY = 86400;
const iso = (t) => new Date(t * 1000).toISOString().slice(0, 19) + '+00:00';
const at = (daysAgo, hour) => Date.UTC(2026, 11, 20) / 1000 - daysAgo * DAY + hour * 3600;
const beat = (t, value) => ({ metric: 'heart_rate', start: iso(t), end: iso(t), value, source: 'Watch', id: `hr-${t}` });
// So many minutes at one heart rate, from noon on.
const effort = (daysAgo, bpm, minutes, hour = 12) => Array.from({ length: minutes }, (_, i) => beat(at(daysAgo, hour) + i * 60, bpm));
const send = (db, samples) => ingest(db, { samples }, { now: NOW, provider: 'iPhone' });
const withHeart = (samples, profile = { max_hr: 180 }) => {
  const db = openDb(':memory:');
  if (profile) setProfile(db, profile);
  send(db, samples);
  return db;
};
const span = (count, f, from = 0) => Array.from({ length: count }, (_, i) => f(i + from)).flat();
const days = (loads, end = TODAY) => loads.map((load, i) => ({ day: addDays(end, -i), load, strain: strainOf(load) }));
const pillar = (b, id) => b.pillars.find((p) => p.id === id);
const near = (a, b, by = 1) => assert.ok(Math.abs(a - b) <= by, `${a} is not ${b}`);

test('minutes between two readings count when they are close, and a gap does not', () => {
  const m = (min, value) => ({ start: min * 60, value });
  assert.deepEqual(heartMinutes([m(0, 100), m(0.5, 110), m(1, 120)]), { 105: 1, 120: 1 });
  assert.deepEqual(heartMinutes([m(10, 120), m(0, 100)]), Object.fromEntries(Array.from({ length: 11 }, (_, i) => [100 + 2 * i, 1])), 'ten minutes apart, in any order');
  assert.deepEqual(heartMinutes([m(0, 100), m(11, 120)]), { 100: 1, 120: 1 });
  assert.deepEqual(heartMinutes([]), {});
});

test('a minute counts from 30 percent of the reserve, and more the harder it is', () => {
  assert.equal(pointsOf(0.29), 0);
  near(pointsOf(0.5), 0.913, 0.001);
  assert.ok(pointsOf(0.8) > 2 * pointsOf(0.5));
  // Above the maximum someone gave is still their maximum.
  assert.equal(loadOf({ 200: 10 }, 60, 180), loadOf({ 180: 10 }, 60, 180));
  assert.equal(loadOf({ 70: 900 }, 60, 180), 0, 'a day of sitting');
});

test('strain gets harder to climb, is 100 for three hours at 80 percent, and has no top', () => {
  const hour = loadOf({ 156: 60 }, 60, 180);
  assert.equal(strainOf(0), 0);
  assert.equal(strainOf(3 * hour), 100);
  near(strainOf(hour), 70);
  assert.ok(strainOf(1.5 * hour) > 60);
  assert.ok(strainOf(6 * hour) > 115);
});

test('a new maximum or resting heart rate counts at once, for every day', () => {
  const db = withHeart(span(3, (d) => effort(d, 120, 30)));
  const load = () => loadDays(db, addDays(TODAY, -2), TODAY).map((r) => r.load);
  const first = load();
  assert.deepEqual(first, Array(3).fill(Math.round(30 * pointsOf(0.5))));
  setProfile(db, { max_hr: 200 });
  assert.ok(load().every((v) => v < first[0]));
  setProfile(db, { max_hr: 180 });
  send(db, [{ metric: 'resting_hr', start: iso(at(1, 8)), end: iso(at(1, 8)), value: 48, source: 'Watch', id: 'r' }]);
  assert.ok(load().every((v) => v > first[0]), 'also the day before the first resting heart rate');
  // A maximum that leaves no room above resting is a mistake, not a hard day.
  setProfile(db, { max_hr: 100 });
  send(db, [{ metric: 'resting_hr', start: iso(at(1, 8)), end: iso(at(1, 8)), value: 65, source: 'Watch', id: 'r' }]);
  assert.deepEqual(load(), []);
});

test('cardio load is seven days against six weeks, without today', () => {
  const even = days(Array(43).fill(100));
  assert.deepEqual(cardioLoad(even, TODAY), { average: 100, usual: 100, lo: 80, hi: 150, ratio: 1, level: 0 });
  assert.equal(cardioLoad([{ ...even[0], load: 5000 }, ...even.slice(1)], TODAY).average, 100);
  // 14 days make a range, 4 days in the last seven an average.
  assert.equal(cardioLoad(even.slice(0, 14), TODAY).lo, null);
  assert.equal(cardioLoad(even.slice(0, 15), TODAY).lo, 80);
  assert.equal(cardioLoad([...even.slice(1, 4), ...even.slice(8)], TODAY), null);
  assert.equal(cardioLoad([], TODAY), null);
});

test('a load is too much against what someone is used to, never for someone who starts to move', () => {
  const week = (load, before) => days([0, ...Array(7).fill(load), ...Array(35).fill(before)]);
  assert.equal(cardioLoad(week(180, 100), TODAY).level, 1);
  assert.equal(cardioLoad(week(300, 100), TODAY).level, 2);
  assert.equal(cardioLoad(week(18, 1), TODAY).level, 2);
  assert.equal(cardioLoad(week(18, 1), TODAY, loadOfMinutes(150)).level, 0);
  assert.equal(cardioLoad(week(0, 0), TODAY).level, 0);
});

test('the strain for today follows the last two weeks, the night and the load', () => {
  const list = days(Array(15).fill(loadOf({ 120: 45 }, 60, 180)));
  const usual = list[0].strain;
  const middle = (more) => ((s) => (s.lo + s.hi) / 2)(strainToday(list, TODAY, more));
  assert.equal(strainToday(list, TODAY).usual, usual);
  near(middle(), usual, 0.5);
  assert.ok(middle({ recovery: 'good' }) > middle({ recovery: 'usual' }));
  assert.ok(middle({ recovery: 'low' }) < middle());
  assert.ok(middle({ recovery: 'poor' }) < middle({ recovery: 'low' }));
  assert.equal(middle({ recovery: 'good', level: 1 }), middle({ recovery: 'low' }), 'a good night does not undo a high load');
  // Seven days are needed, and today is not one of them.
  assert.equal(strainToday(list.slice(0, 7), TODAY).lo, null);
  assert.equal(strainToday(list.slice(0, 8), TODAY).lo != null, true);
  assert.equal(strainToday(list.slice(1), TODAY).value, null);
});

test('sleep needed tonight: the target, part of what was missed, and a heavy day', () => {
  const nights = (...minutes) => minutes.map((value, i) => ({ day: addDays(TODAY, -i), value }));
  const every = (m) => nights(...Array(7).fill(m));
  assert.deepEqual(sleepNeed(every(420), TODAY, 420), { need: 420, debt: 0, strain: 0 });
  // The same bit too short every night asks for that bit.
  assert.deepEqual(sleepNeed(every(390), TODAY, 420), { need: 450, debt: 30, strain: 0 });
  // A long night pays back, and never leaves less than the target.
  assert.ok(sleepNeed(nights(500, 390, 390, 390, 390, 390, 390), TODAY, 420).debt < 15);
  assert.equal(sleepNeed(every(560), TODAY, 420).need, 420);
  // Last night weighs more than a night six days ago.
  assert.ok(sleepNeed(nights(300, 420, 420, 420, 420, 420, 420), TODAY, 420).debt > sleepNeed(nights(420, 420, 420, 420, 420, 420, 300), TODAY, 420).debt);
  assert.deepEqual(sleepNeed(every(100), TODAY, 420, { value: 300, usual: 40 }), { need: 540, debt: 90, strain: 30 });
  assert.equal(sleepNeed(every(420), TODAY, 420, { value: 60, usual: 40 }).strain, 20);
  assert.equal(sleepNeed(every(420), TODAY, 420, { value: 20, usual: 40 }).strain, 0);
  assert.equal(sleepNeed(nights(300, 300, 300), TODAY, 420), null);
});

test('without a birth year or a maximum there is no strain, and the answer says what it needs', () => {
  const db = withHeart(span(10, (d) => effort(d, 120, 30)), null);
  assert.equal(pillar(buildBriefing(db, { now: NOW }), 'cardio').facts.strain_needs, 'birth_year');
  assert.match(callTool(db, 'get_metrics', { metrics: ['strain'] }), /needs a birth year or a maximum heart rate/);
  assert.equal(metricTypes(db).some((t) => t.code === 'strain'), false);
  // The minutes were kept, so entering it is all it takes.
  setProfile(db, { birth_year: 1986 });
  const facts = pillar(buildBriefing(db, { now: NOW }), 'cardio').facts;
  assert.equal(facts.strain_needs, undefined);
  assert.ok(facts.strain_pct > 0);
  // And without any heart rate nobody is asked for one.
  assert.equal(pillar(buildBriefing(openDb(':memory:'), { now: NOW }), 'cardio').facts, undefined);
});

test('a load far above the usual one is the advice, also when exercise minutes are behind', () => {
  const steady = span(35, (d) => effort(d, 120, 40), 8);
  const calm = buildBriefing(withHeart([...steady, ...span(7, (d) => effort(d, 120, 40), 1)]), { now: NOW });
  assert.equal(pillar(calm, 'cardio').parts.load, 'info');
  assert.doesNotMatch(calm.text, /used to/);
  const high = buildBriefing(withHeart([...steady, ...span(7, (d) => effort(d, 150, 40), 1)]), { now: NOW });
  const p = pillar(high, 'cardio');
  assert.ok(['attention', 'off_track'].includes(p.parts.load));
  assert.match(p.action, /^Cardio: your load of the last 7 days is \d\.\d times what you are used to\./);
  assert.doesNotMatch(high.text, /injur/i);
  assert.ok(p.facts.cardio_load_7d > p.facts.cardio_load_usual_high);
});

test('the briefing, the list of kinds, a table and the page give one number for strain and load', () => {
  // A day that is over is named, never called today.
  const past = buildBriefing(withHeart(effort(0, 120, 40)), { now: NOW + DAY });
  assert.equal(pillar(past, 'cardio').facts.strain_day, TODAY);
  assert.ok(past.text.includes(`strain on ${TODAY} `), past.text);

  const fresh = openDb(':memory:');
  setProfile(fresh, { max_hr: 180 });
  const today = Math.floor(Date.now() / 1000 / DAY) * DAY;
  ingest(fresh, { samples: span(43, (d) => Array.from({ length: 40 }, (_, i) => beat(today - d * DAY + i * 60, 115 + (d % 5) * 5))) }, { now: today + DAY - 60, provider: 'iPhone' });
  const real = Date.now;
  Date.now = () => (today + DAY - 60) * 1000;
  try {
    const b = buildBriefing(fresh);
    const { facts } = pillar(b, 'cardio');
    const types = Object.fromEntries(metricTypes(fresh).map((t) => [t.code, t]));
    assert.equal(types.strain.headline.value, facts.strain_pct);
    assert.deepEqual(types.strain.headline.target_range, { low: facts.strain_target_low, high: facts.strain_target_high });
    assert.equal(types.cardio_load.headline.value, facts.cardio_load_7d);
    assert.deepEqual(types.cardio_load.headline.usual, { low: facts.cardio_load_usual_low, high: facts.cardio_load_usual_high });
    assert.match(types.strain.headline.text, /^\d+% \(today so far, target \d+–\d+%\)$/);
    assert.ok(b.text.includes(`strain today so far ${facts.strain_pct}% (target ${facts.strain_target_low}–${facts.strain_target_high}%)`), b.text);
    assert.ok(b.text.includes(`cardio load ${facts.cardio_load_7d} points a day over 7 days`));
    const rows = readings(fresh, { metrics: ['strain', 'cardio_load'], days: 50 }).rows;
    assert.equal(Object.values(rows.at(-1))[1], facts.strain_pct);
    // The plain table, the only one a key for a website reads, has them for whoever names them.
    assert.deepEqual(metricsTable(fresh, { metrics: ['strain', 'cardio_load'], days: 50 }).rows, rows.map((r) => ({ ...r })));
    assert.equal(metricsTable(fresh, { days: 3 }).columns.includes('strain'), false);
    const table = callTool(fresh, 'get_metrics', { metrics: ['strain', 'cardio_load'] });
    for (const code of ['strain', 'cardio_load']) assert.ok(table.includes(types[code].headline.text), table);
    // The chart works the same average and range out of the day values.
    const points = rows.map((r) => ({ t: Date.parse(Object.values(r)[0]), v: Object.values(r)[2] }));
    const range = loadRange(points, today * 1000 - DAY * 1000);
    assert.deepEqual([range.average, range.lo, range.hi].map(Math.round), [facts.cardio_load_7d, facts.cardio_load_usual_low, facts.cardio_load_usual_high]);
    assert.equal(pillarLead('strain', b).v, facts.strain_pct);
    assert.equal(Math.round(leadOf(metric('cardio_load', types.cardio_load), points, today * 1000).v), facts.cardio_load_7d);
    // They are made from more than one source, so there is no column per source.
    assert.throws(() => readings(fresh, { metrics: ['strain'], source: 'all' }), /day value Olna computes/);
  } finally {
    Date.now = real;
  }
});

test('removing old detail keeps the load of those days', () => {
  const db = withHeart(span(60, (d) => effort(d, 120, 30)));
  const before = loadDays(db, addDays(TODAY, -59), TODAY);
  setRetention(db, 30, { confirm: true });
  applyRetention(db, { now: NOW });
  assert.ok(db.get("SELECT COUNT(*) AS n FROM samples WHERE metric = 'heart_rate'").n < 60 * 30);
  assert.deepEqual(loadDays(db, addDays(TODAY, -59), TODAY), before);
  // A late reading for a day that is final changes nothing.
  send(db, effort(50, 170, 30, 15));
  assert.deepEqual(loadDays(db, addDays(TODAY, -59), TODAY), before);
});

test('days stored before this existed are worked out once, the newest first', () => {
  const db = withHeart(span(60, (d) => effort(d, 120, 10)));
  const before = loadDays(db, addDays(TODAY, -59), TODAY);
  db.run('DELETE FROM heart_minutes');
  db.setSetting('derived_days', 1);
  const steps = backfillSteps(db, 20);
  steps.next();
  assert.equal(db.get('SELECT MIN(day) AS day FROM heart_minutes').day, addDays(TODAY, -19));
  for (const _ of steps);
  assert.deepEqual(loadDays(db, addDays(TODAY, -59), TODAY), before);
  assert.deepEqual([...backfillSteps(db)], []);
});

test('a reading that is taken back takes its load along', () => {
  const db = withHeart(effort(0, 150, 30));
  assert.equal(loadDays(db, TODAY, TODAY).length, 1);
  ingest(db, { deleted: effort(0, 150, 30).map((s) => s.id) }, { now: NOW, provider: 'iPhone' });
  assert.deepEqual(loadDays(db, TODAY, TODAY), []);
});
