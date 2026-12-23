// What an assistant gets when it calls a tool: the period it asked for or an error, never a
// confident answer to another question, in a size that fits in a conversation.
import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../src/db.js';
import { ingest } from '../src/ingest.js';
import { handleMcp, TOOLS } from '../src/mcp.js';
import { readings } from '../src/read.js';
import { addDays, localDay } from '../src/time.js';

const NOW = Math.floor(Date.now() / 1000);
const TODAY = localDay(NOW, 0);
const day = (n) => addDays(TODAY, -n);
const at = (n, time) => `${day(n)}T${time}:00+00:00`;
const send = (db, body, provider) => ingest(db, body, { now: NOW, provider });

const call = (db, name, args) => handleMcp(db, { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }).result;
const ok = (db, name, args) => {
  const r = call(db, name, args);
  assert.equal(r.isError, false, r.content[0].text);
  return r.content[0].text;
};
const refused = (db, name, args, message) => {
  const r = call(db, name, args);
  assert.equal(r.isError, true, `${name} ${JSON.stringify(args)} answered: ${r.content[0].text.slice(0, 200)}`);
  assert.match(r.content[0].text, message);
};

// A year with a workout, a meal, steps and a night on every tenth day.
function year() {
  const db = openDb(':memory:');
  const samples = [], workouts = [], events = [];
  for (let n = 0; n < 365; n += 10) {
    samples.push({ metric: 'steps', start: at(n, '00:10'), end: at(n, '00:20'), value: 1000 + n, source: 'Watch' });
    samples.push({ metric: 'sleep', start: at(n + 1, '22:00'), end: at(n, '00:01'), value: 'deep', source: 'Watch' });
    workouts.push({ type: 'Running', start: at(n, '00:00'), end: at(n, '00:01'), id: `w${n}` });
    events.push({ category: 'meal', type: 'food', start: at(n, '00:00'), id: `m${n}`, details: { n } });
  }
  send(db, { samples, workouts, events }, 'phone');
  return db;
}
const days = (text) => [...new Set(text.match(/^\d{4}-\d\d-\d\d(?=,)/gm) || [])];

test('every tool with a period reads the period that was asked for, under each of its names', () => {
  const db = year();
  for (const [name, more] of [['get_workouts', {}], ['get_workouts', { details: true }], ['get_events', {}], ['get_sleep', {}], ['get_metrics', { metrics: ['steps'] }], ['get_metrics', { metrics: ['steps'], source: 'all' }]]) {
    for (const period of [{ from: day(205), to: day(195) }, { from: day(205), end: day(195) }, { to: day(195), days: 11 }, { end: day(195), days: '11' }, { from: day(205), to: day(195), days: null }]) {
      assert.deepEqual(days(ok(db, name, { ...more, ...period })), [day(200)], `${name} ${JSON.stringify({ ...more, ...period })}`);
    }
  }
  assert.match(ok(db, 'get_workouts', { summary: true, from: day(205), to: day(195) }), /\nRunning,no,1,/);
  for (const tool of TOOLS.filter((t) => t.inputSchema.properties.days)) {
    assert.deepEqual(['days', 'from', 'to', 'end'].filter((k) => !tool.inputSchema.properties[k]), [], tool.name);
  }
});

test('an argument a tool does not know or cannot read is refused, and the answer says what it takes', () => {
  const db = year();
  refused(db, 'get_workouts', { start_date: day(9) }, /^get_workouts has no argument "start_date"\. It takes: days, from, to, end, details, summary\.$/);
  refused(db, 'list_metrics', { category: 'heart' }, /It takes no arguments/);
  refused(db, 'get_metrics', { constructor: 1 }, /has no argument "constructor"/);
  for (const bad of ['last week', 0, -3, 1.5, 5000, true]) refused(db, 'get_metrics', { days: bad }, /^days must be a whole number from 1 to 1100\. For a longer or an exact period use from and to/);
  refused(db, 'get_sleep', { from: day(9), days: 3 }, /from and days both say where the period starts/);
  refused(db, 'get_sleep', { end: day(9), to: day(3) }, /both name the last day/);
  refused(db, 'get_sleep', { from: day(-3) }, /^from must not be after to: /);
  refused(db, 'get_workouts', { details: 'yes' }, /details must be true or false/);
  refused(db, 'get_metrics', { metrics: { a: 1 } }, /metrics must be a list of metric codes/);
  refused(db, 'get_metrics', { bucket: 'year' }, /bucket must be one of raw, /);
  refused(db, 'get_sleep', [7], /arguments must be an object/);
  refused(db, 'get_longevity_briefing', { date: 5 }, /date must be text/);
  refused(db, 'get_longevity_briefing', { date: 'today' }, /must be a date as YYYY-MM-DD/);
  refused(db, 'get_longevity_briefing', { date: day(-2) }, /has not happened yet: today is /);
  refused(db, 'get_metrics', { metrics: ['Steps'] }, /Unknown metric "Steps"\. Did you mean steps\?/);

  // What is clear is taken for what it is.
  assert.match(ok(db, 'get_workouts', { details: 'true' }), /^date,start,type,minutes,strength,source/);
  assert.match(ok(db, 'get_metrics', { metrics: 'steps,sleep_min' }), /\nday,steps,sleep_min\n/);
  assert.match(ok(db, 'get_metrics', { metrics: ['steps'], days: 30, group: 'month' }), /per-day averages by month/, 'group still works, though it is no longer listed');
  assert.equal(TOOLS.find((t) => t.name === 'get_metrics').inputSchema.properties.group, undefined);
  assert.match(ok(db, 'get_longevity_briefing', undefined), /^Longevity briefing/);
});

test('an answer says its units, what a week or month holds, and which stage of sleep it is', () => {
  const db = year();
  assert.match(ok(db, 'get_metrics', {}), /^\S+ to \S+\. Units: steps in count, exercise_min in min, .*sleep_onset in HH:MM.*intensity_min in min/);
  assert.match(ok(db, 'get_metrics', { metrics: ['steps', 'sleep_min'], bucket: 'month', days: 90 }), /Each month is the total of steps; the average of sleep_min\. The first and last month count only the days inside the range\n/);
  assert.match(ok(db, 'get_metrics', { metrics: ['sleep'], bucket: 'raw' }), /sleep is the stage that starts at that time.*\ntime,sleep\n.* 22:00:00,deep/);
  // An app that reads the numbers over REST keeps getting numbers.
  assert.equal(readings(db, { metrics: ['sleep'], bucket: 'raw' }).rows[0].sleep, 4);
});

test('an answer without data says whether there is any at another time', () => {
  const db = year();
  send(db, { samples: [{ metric: 'heart_rate', start: at(300, '08:00'), value: 60 }] }, 'phone');
  assert.equal(ok(db, 'get_metrics', { metrics: ['heart_rate'], days: 7 }), `No data between ${day(6)} and ${TODAY}. Nothing in this range for heart_rate (has data from ${day(300)} to ${day(300)}).`);
  assert.match(ok(db, 'get_metrics', { metrics: ['steps', 'hrv_rmssd', 'heart_rate'], days: 7 }), new RegExp(`\\nNothing in this range for hrv_rmssd \\(never received\\), heart_rate \\(has data from ${day(300)} to ${day(300)}\\)\\.$`));
  assert.match(ok(db, 'get_sleep', { from: day(8), to: day(2) }), new RegExp(`^No sleep between .*\\. The newest night is ${TODAY}\\.$`));
  assert.match(ok(db, 'get_metrics', { from: day(8), to: day(2) }), new RegExp(`The newest day with data is ${TODAY}`));
});

test('a long answer fits in a conversation, and following what it says gives every row once or more', () => {
  const db = openDb(':memory:');
  const samples = [], workouts = [];
  for (let n = 1; n <= 1000; n++) {
    for (const [metric, value] of [['steps', 12345], ['resting_hr', 55], ['hrv', 61], ['weight', 78.4], ['body_fat', 17.6], ['exercise_min', 31], ['vo2max', 46.2]]) samples.push({ metric, start: at(n, '08:00'), end: at(n, '09:00'), value, source: 'Watch' });
    samples.push({ metric: 'sleep', start: at(n, '00:10'), end: at(n, '07:10'), value: 'core', source: 'Watch' });
    for (const h of ['10', '15']) workouts.push({ type: 'Traditional Strength Training', start: at(n, `${h}:00`), end: at(n, `${h}:45`), id: `w${n}-${h}` });
  }
  send(db, { samples, workouts }, 'phone');
  const every = Array.from({ length: 1000 }, (_, i) => day(1000 - i));

  // Tables of numbers go forward from the first row.
  for (const more of [{}, { source: 'phone', metrics: ['resting_hr', 'hrv', 'weight', 'body_fat', 'vo2max', 'steps', 'exercise_min'] }]) {
    const seen = new Set();
    let from = day(1000), rounds = 0;
    for (;;) {
      const text = ok(db, 'get_metrics', { ...more, from, to: TODAY });
      assert.ok(text.length <= 50_000, `${text.length}`);
      days(text).forEach((d) => seen.add(d));
      const next = /To go on, ask again with from (\S+) and to/.exec(text)?.[1];
      if (!next) break;
      assert.ok(next > from && ++rounds < 20, next);
      from = next;
    }
    assert.deepEqual([...seen].sort(), every);
    if (!more.source) assert.ok(rounds > 0, 'the table of everything does not fit in one answer');
  }
  // Lists go back from the newest.
  const seen = new Set();
  let to = TODAY, rounds = 0;
  for (;;) {
    const text = ok(db, 'get_workouts', { from: day(1000), to });
    assert.ok(text.length <= 50_000, `${text.length}`);
    days(text).forEach((d) => seen.add(d));
    const next = /To see the earlier ones, ask again with to (\S+)\.$/.exec(text)?.[1];
    if (!next) break;
    assert.ok(++rounds < 20);
    to = next;
  }
  assert.ok(rounds > 0);
  assert.deepEqual([...seen].sort(), every);
  assert.ok(ok(db, 'get_sleep', { days: 1100 }).length <= 50_000);
});

test('one event with very large details still fits, and shows as much as there is room for', () => {
  const db = openDb(':memory:');
  send(db, { events: [{ category: 'meal', type: 'dinner', start: at(1, '18:00'), id: 'big', details: { note: 'x'.repeat(200_000) } }] }, 'phone');
  const text = ok(db, 'get_events', {});
  assert.ok(text.length > 20_000 && text.length < 50_000, `${text.length}`);
  assert.match(text, /\.\.\.\[cut: 200011 bytes in full\]"\nDetails that end in \[cut\]/);
});

test('the day, week and month values the database adds up are the ones the readings give', () => {
  const db = openDb(':memory:');
  const kinds = { heart_rate: 'avg', dietary_water: 'sum', height: 'last', uv_exposure: 'max' };
  const sent = [];
  let seed = 7;
  const rand = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  for (const [provider, type] of [['garmin', 'watch'], ['fitbit', 'band']]) {
    const samples = [];
    for (const metric of Object.keys(kinds)) {
      // The watch is away on some days, so the best source changes from day to day.
      for (let n = 1; n <= 70; n++) for (let k = 0; k < 4; k++) if (provider === 'fitbit' || n % 3) samples.push({ metric, start: at(n, `${10 + k * 2}:${10 + Math.floor(rand() * 40)}`), value: Math.round(rand() * 1000) / 10, source: provider, device: { type } });
    }
    send(db, { samples }, provider);
    sent.push(...samples.map((s) => ({ ...s, provider, day: s.start.slice(0, 10) })));
  }
  const add = { avg: (v) => v.reduce((a, b) => a + b, 0) / v.length, sum: (v) => v.reduce((a, b) => a + b, 0), last: (v) => v.at(-1), max: (v) => Math.max(...v) };
  const watchDays = new Set(sent.filter((s) => s.provider === 'garmin').map((s) => s.day));
  for (const [metric, agg] of Object.entries(kinds)) {
    for (const [bucket, key] of [['day', (d) => d], ['month', (d) => d.slice(0, 7)]]) {
      for (const source of ['best', 'fitbit']) {
        const want = {};
        for (const s of sent.filter((x) => x.metric === metric && x.provider === (source === 'fitbit' || !watchDays.has(x.day) ? 'fitbit' : 'garmin')).sort((a, b) => a.start.localeCompare(b.start))) (want[key(s.day)] ??= []).push(s.value);
        const got = readings(db, { metrics: [metric], bucket, source, days: 80 }).rows;
        assert.equal(got.length, Object.keys(want).length);
        for (const r of got) assert.ok(Math.abs(r[metric] - add[agg](want[r[bucket]])) < 0.006, `${metric} ${bucket} ${source} ${r[bucket]}: ${r[metric]}`);
      }
    }
  }
});
