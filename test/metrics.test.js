import test from 'node:test';
import assert from 'node:assert/strict';
import { demoPayload } from '../scripts/demo.js';
import { DAY, rolling } from '../public/trend.js';
import { goalOf, hm, hoursText, leadOf, metric, metricInText, metricName, num, pillarLead, withUnit, writerFor } from '../public/metrics.js';
import { buildBriefing } from '../src/briefing.js';
import { openDb } from '../src/db.js';
import { ingest } from '../src/ingest.js';
import { callTool } from '../src/mcp.js';
import { metricTypes, readings } from '../src/read.js';
import { KNOWN_TYPES } from '../src/registry.js';

const demo = () => {
  const db = openDb(':memory:');
  // The afternoon, so that today has some steps and is not over.
  const now = Date.now();
  ingest(db, demoPayload({ now }), { now: now / 1000 });
  return db;
};

test('every kind of reading has a name of its own, a unit people write, and one precision', () => {
  const names = new Set();
  for (const t of KNOWN_TYPES) {
    const m = metric(t.code, t);
    assert.ok(Number.isInteger(m.digits), `${t.code} has no fixed number of decimals`);
    assert.doesNotMatch(m.unit, /count|degC|kg\/m2|index|stage/, t.code);
    assert.doesNotMatch(m.name, /_|\bmin\b|\bhr\b|dietary/i, t.code);
    names.add(m.name);
  }
  assert.equal(names.size, KNOWN_TYPES.length, 'two kinds share a name');
  assert.equal(metricName('some_new_kind'), 'Some new kind');
  assert.deepEqual(['hrv', 'vo2max', 'resting_hr', 'bmi', 'uv_exposure'].map(metricInText), ['HRV', 'VO₂ max', 'resting heart rate', 'BMI', 'UV index']);
});

test('a value is written the same way whatever its size', () => {
  const weight = writerFor(metric('weight', { agg: 'last' }));
  assert.deepEqual([78, 78.25, 9.96].map(weight), ['78.0', '78.3', '10.0']);
  assert.deepEqual([57, 57.4, 9.6].map(writerFor(metric('hrv'))), ['57', '57', '10']);
  assert.deepEqual([0.24, -0.24, 0.01, -0.01].map(writerFor(metric('skin_temperature_delta'))), ['+0.2', '−0.2', '0.0', '0.0']);
  // A kind nobody listed: its largest value decides for all of them.
  assert.deepEqual([0.04, 0.5].map(writerFor(metric('crp', { unit: 'mg/L' }), [0.04, 0.5])), ['0.04', '0.50']);
  assert.equal(writerFor(metric('hrv'))(null), '–');
  assert.deepEqual([withUnit('97', '%'), withUnit('58', 'ms'), withUnit('22.1', '')], ['97%', '58 ms', '22.1']);
  assert.deepEqual([7, 7.5].map(hoursText), ['7h', '7h30']);
});

test('the number that stands for a kind: an average, a total, or the latest value', () => {
  const end = Date.parse('2026-12-10');
  const days = (values) => values.map((v, i) => ({ t: end - (values.length - 1 - i) * DAY, v }));
  const lead = (code, agg, values) => leadOf(metric(code, { agg }), days(values), end);
  assert.deepEqual(lead('hrv', 'avg', [90, 1, 2, 3, 4, 5, 6, 7]), { v: 4, period: 'average_7d' });
  // Today is not over, so what adds up is averaged over the seven days before it.
  assert.deepEqual(lead('active_energy', 'sum', [9, 1, 1, 1, 1, 1, 1, 1, 0.1]), { v: 1, period: 'average_7d' });
  assert.deepEqual(lead('distance_cycling', 'sum', [99, null, 10, null, null, null, null, 5]), { v: 15, period: 'total_7d' });
  assert.deepEqual(lead('weight', 'last', [70, 71, null]), { v: 71, period: 'latest', t: end - DAY });
  assert.deepEqual(lead('running_power', 'avg', [200, null, null, null, null, null, null, null]), { v: 200, period: 'latest', t: end - 7 * DAY });
  assert.equal(lead('hrv', 'avg', [null]), null);
});

test('an agent, the API and the page give the same number for a kind, with what it covers', () => {
  const db = demo();
  const briefing = buildBriefing(db);
  const types = metricTypes(db);
  const said = Object.fromEntries(types.map((t) => [t.code, t.headline.text]));
  const facts = Object.assign({}, ...briefing.pillars.map((p) => p.facts));
  assert.equal(said.sleep, `${hm(facts.last_night_min)} last night (target 7h, 7-day average ${hm(facts.avg_7d_min)})`);
  assert.equal(said.steps, `${num(facts.steps_avg_7d)} steps a day (7-day average, without today, target 8,000)`);
  assert.equal(said.exercise_min, `${num(facts.exercise_min_7d)} min (total of the last 7 days, target 150 in 7 days)`);
  const usual = (name, unit) => `${{ normal: '', below: 'below ', above: 'above ' }[facts[`${name}_vs_usual`]]}usual ${facts[`${name}_usual_low${unit}`]}–${facts[`${name}_usual_high${unit}`]}`;
  assert.equal(said.hrv, `${facts.hrv_last_night_ms} ms last night (${usual('hrv', '_ms')})`);
  assert.equal(said.resting_hr, `${facts.resting_hr_last_night} bpm last night (${usual('resting_hr', '')})`);
  assert.match(said.weight, /^\d+\.\d kg \(latest, (today|2\d{3}-\d\d-\d\d)\)$/);

  // The words of the briefing carry the same numbers, each with its period.
  for (const words of [`7-day average ${hm(facts.avg_7d_min)}`, `7-day average ${num(facts.steps_avg_7d)} steps a day`, `${facts.exercise_min_7d} exercise minutes in the last 7 days`, `last night ${hm(facts.last_night_min)}`, `HRV last night ${facts.hrv_last_night_ms} ms`, `resting heart rate last night ${facts.resting_hr_last_night} bpm`]) {
    assert.ok(briefing.text.includes(words), `${words}\n${briefing.text}`);
  }
  // So do the list of kinds and the foot of a table that reaches today, whatever its bucket.
  const list = callTool(db, 'list_metrics');
  for (const args of [{}, { metrics: ['hrv', 'steps', 'exercise_min', 'weight'], bucket: 'week', days: 30 }, { metrics: ['hrv', 'steps', 'exercise_min', 'weight'], bucket: 'day', days: 3 }]) {
    const table = callTool(db, 'get_metrics', args);
    for (const code of ['hrv', 'steps', 'exercise_min', 'weight']) {
      assert.ok(table.includes(`${metricName(code)} ${said[code]}`), `${code}: ${table.slice(-700)}`);
      assert.ok(list.includes(said[code]), code);
    }
  }
  assert.ok(callTool(db, 'get_sleep').includes(`Sleep ${said.sleep}`));
  assert.doesNotMatch(callTool(db, 'get_metrics', { end: '2026-01-31' }), /Headline/);
  // And the page, which takes the pillars from the briefing.
  for (const t of types) {
    const lead = pillarLead(t.code, briefing);
    if (lead) assert.deepEqual([t.headline.value, t.headline.period], [lead.v, lead.period], t.code);
  }
});

test('what is left to do is counted over the same days as what was done', () => {
  const briefing = buildBriefing(demo());
  const targets = briefing.targets;
  for (const [id, done, goal] of [['strength', (f) => f.last_7d_days, targets.strength_days_week], ['cardio', (f) => f.exercise_min_7d, goalOf('exercise_min', targets).v]]) {
    const p = briefing.pillars.find((x) => x.id === id);
    const left = /(\d+) (?:exercise minutes to go|strength sessions?)/.exec(p.action || '');
    if (left) assert.equal(Number(left[1]), goal - done(p.facts), p.action);
    assert.doesNotMatch(p.action || '', /this week|week ends/);
  }
});

test('the same day has the same number in every answer, also with a source named', () => {
  const db = openDb(':memory:');
  const at = (h) => `2026-12-04T${h}:00:00+00:00`;
  ingest(db, { samples: [57.26, 58.31].map((value, i) => ({ metric: 'hrv', start: at(10 + i), end: at(10 + i), value, source: 'Watch' })) }, { now: Date.parse(at(12)) / 1000 });
  const value = (args) => Object.values(readings(db, { metrics: ['hrv'], from: '2026-12-04', to: '2026-12-04', ...args }).rows[0])[1];
  for (const args of [{}, { bucket: 'week' }, { bucket: 'month' }, { source: 'all' }]) assert.equal(value(args), 58, JSON.stringify(args));
});

test('the line in a tile ends on the number beside it', () => {
  const points = [1, 2, 3, 4, 5, 6, 7, 8].map((v, i) => ({ t: i * DAY, v }));
  assert.equal(rolling(points).at(-1).v, 5);
  assert.equal(rolling(points, { total: true }).at(-1).v, 35);
  assert.deepEqual(rolling(points.slice(0, 1), { total: true, end: 9 * DAY }), [{ t: 6 * DAY, v: 1 }], 'a week without training has no point');
});
