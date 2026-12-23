import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../src/db.js';
import { dedupedSum, summarizeNight } from '../src/aggregate.js';
import { ingest, IngestError, normalize, parseNumber } from '../src/ingest.js';
import { parseDate, localDay } from '../src/time.js';
import { sleepStage, SLEEP_STAGE } from '../src/metrics.js';
import { metricsTable, series, tableToCsv, workouts } from '../src/query.js';
import { buildBriefing, setTargets } from '../src/briefing.js';
import { demoPayload } from '../scripts/demo.js';

test('parseDate reads ISO 8601 and the Apple export format with their offset', () => {
  const iso = parseDate('2026-11-27T07:12:33+01:00');
  const apple = parseDate('2026-11-27 07:12:33 +0100');
  assert.deepEqual(iso, apple);
  assert.equal(iso.tz, 60);
  assert.equal(iso.t, Date.parse('2026-11-27T06:12:33Z') / 1000);
  assert.equal(parseDate('2026-11-27T06:12:33Z').t, iso.t);
  assert.equal(parseDate('2026-07-01T23:30:00-07:00').tz, -420);
  assert.equal(parseDate('morgen'), null);
  assert.equal(parseDate('2026-11-27T07:12:33', 60).t, iso.t);
});

test('the local day follows the offset of the sample, not the server clock', () => {
  const late = parseDate('2026-07-01T23:30:00-07:00');
  assert.equal(localDay(late.t, late.tz), '2026-07-01');
  const early = parseDate('2026-11-27T00:10:00+01:00');
  assert.equal(localDay(early.t, early.tz), '2026-11-27');
});

test('parseNumber copes with the number formats Shortcuts produces', () => {
  assert.equal(parseNumber('72'), 72);
  assert.equal(parseNumber('72,5'), 72.5);
  assert.equal(parseNumber('72.5 bpm'), 72.5);
  assert.equal(parseNumber('1.234', true), 1234);
  assert.equal(parseNumber('1,234', true), 1234);
  assert.equal(parseNumber('45.123'), 45.123);
  assert.equal(parseNumber('1.234,5'), 1234.5);
  assert.equal(parseNumber('12 345', true), 12345);
  assert.ok(Number.isNaN(parseNumber('n/a')));
});

test('sleep stages are recognised in HealthKit, English and Dutch wording', () => {
  assert.equal(sleepStage('HKCategoryValueSleepAnalysisAsleepDeep'), SLEEP_STAGE.deep);
  assert.equal(sleepStage('HKCategoryValueSleepAnalysisAsleepUnspecified'), SLEEP_STAGE.asleep);
  assert.equal(sleepStage('HKCategoryValueSleepAnalysisInBed'), SLEEP_STAGE.inbed);
  assert.equal(sleepStage('Core'), SLEEP_STAGE.core);
  assert.equal(sleepStage('REM'), SLEEP_STAGE.rem);
  assert.equal(sleepStage('Wakker'), SLEEP_STAGE.awake);
  assert.equal(sleepStage('Kern'), SLEEP_STAGE.core);
  assert.equal(sleepStage('something else'), null);
});

test('overlapping iPhone and Watch samples are not counted twice', () => {
  const watch = { start: 0, end: 600, value: 600, prio: 1 };
  const phone = { start: 0, end: 600, value: 500, prio: 0 };
  assert.equal(dedupedSum([watch, phone]), 600);
  // The phone keeps counting where the watch has no data.
  const phoneLater = { start: 600, end: 1200, value: 300, prio: 0 };
  assert.equal(dedupedSum([watch, phone, phoneLater]), 900);
  // Partial overlap: only the uncovered half of the phone sample counts.
  const half = { start: 300, end: 900, value: 600, prio: 0 };
  assert.equal(Math.round(dedupedSum([watch, half])), 900);
  // Without source information the higher rate wins.
  assert.equal(dedupedSum([{ start: 0, end: 600, value: 600 }, { start: 0, end: 600, value: 500 }]), 600);
});

test('a night adds up the time asleep without counting overlap twice, with onset and wake of the main block', () => {
  const at = (s) => parseDate(s).t;
  const seg = (a, b, value) => ({ start: at(a), end: at(b), tz: 60, value });
  const night = summarizeNight('2026-11-27', [
    seg('2026-11-26T23:00:00+01:00', '2026-11-27T01:00:00+01:00', SLEEP_STAGE.core),
    seg('2026-11-27T01:00:00+01:00', '2026-11-27T02:00:00+01:00', SLEEP_STAGE.deep),
    seg('2026-11-27T02:00:00+01:00', '2026-11-27T02:10:00+01:00', SLEEP_STAGE.awake),
    seg('2026-11-27T02:10:00+01:00', '2026-11-27T06:30:00+01:00', SLEEP_STAGE.rem),
    // Overlapping records of the same night must not add time.
    seg('2026-11-26T23:00:00+01:00', '2026-11-27T06:30:00+01:00', SLEEP_STAGE.inbed),
    seg('2026-11-26T23:30:00+01:00', '2026-11-27T02:00:00+01:00', SLEEP_STAGE.asleep),
    // An afternoon nap counts towards the total but not towards bedtime.
    seg('2026-11-27T14:00:00+01:00', '2026-11-27T14:30:00+01:00', SLEEP_STAGE.core),
  ]);
  assert.equal(night.sleep_min, 7 * 60 + 20 + 30);
  assert.equal(night.sleep_deep_min, 60);
  assert.equal(night.sleep_rem_min, 260);
  assert.equal(night.sleep_core_min, 120 + 30);
  assert.equal(night.sleep_awake_min, 10);
  assert.equal(night.sleep_onset, -60);
  assert.equal(night.sleep_wake, 390);
});

test('two trackers that record the same night do not add up: one source is used per night', () => {
  const night = (samples) => {
    const db = openDb(':memory:');
    ingest(db, { samples: samples.map(([source, start, end, value]) => ({ metric: 'sleep', source, value, start: `2026-11-${start}:00+01:00`, end: `2026-11-${end}:00+01:00` })) }, { now: Date.parse('2026-11-27T11:00:00Z') / 1000 });
    return Object.fromEntries(db.all("SELECT metric, value FROM daily WHERE day = '2026-11-27'").map((r) => [r.metric, r.value]));
  };
  const watch = [
    ['Sam’s Apple Watch', '26T23:30', '27T01:00', 'Core'],
    ['Sam’s Apple Watch', '27T01:00', '27T02:00', 'Deep'],
    ['Sam’s Apple Watch', '27T02:00', '27T02:20', 'Awake'],
    ['Sam’s Apple Watch', '27T02:20', '27T05:00', 'Core'],
    ['Sam’s Apple Watch', '27T05:00', '27T06:30', 'REM'],
  ];
  const ring = [
    ['Ring', '26T23:00', '27T06:50', 'In bed'],
    ['Ring', '26T23:10', '27T00:30', 'Core'],
    ['Ring', '27T00:30', '27T01:40', 'Deep'],
    ['Ring', '27T01:40', '27T04:30', 'Core'],
    ['Ring', '27T04:30', '27T04:45', 'Awake'],
    ['Ring', '27T04:45', '27T06:45', 'REM'],
  ];
  const phone = [['Sam’s iPhone', '26T23:00', '27T07:00', 'In bed']];
  const watchOnly = { sleep_min: 400, sleep_night_min: 400, sleep_deep_min: 60, sleep_rem_min: 90, sleep_core_min: 250, sleep_awake_min: 20, sleep_onset: -30, sleep_wake: 390 };
  const ringOnly = { sleep_min: 440, sleep_night_min: 440, sleep_deep_min: 70, sleep_rem_min: 120, sleep_core_min: 250, sleep_awake_min: 15, sleep_onset: -50, sleep_wake: 405 };

  assert.deepEqual(night(watch), watchOnly);
  assert.deepEqual(night(ring), ringOnly);
  // The Watch is preferred, whatever the order the samples arrive in.
  assert.deepEqual(night([...watch, ...ring, ...phone]), watchOnly);
  assert.deepEqual(night([...phone, ...ring, ...watch]), watchOnly);
  // Without a Watch, a source that reports stages wins over one block of unspecified sleep.
  const block = [['Sleep app', '26T22:30', '27T07:00', 'Asleep']];
  assert.deepEqual(night([...block, ...ring]), ringOnly);
  // Between two alike sources, the one that recorded more sleep.
  const shortRing = ring.slice(0, 3).map(([, ...rest]) => ['Other ring', ...rest]);
  assert.deepEqual(night([...shortRing, ...ring]), ringOnly);
  // A phone that only knows the time in bed is still the estimate when nothing else recorded the night.
  assert.equal(night(phone).sleep_min, 480);
});

test('the Shortcut payload is stored, aggregated per local day and safe to resend', () => {
  const db = openDb(':memory:');
  const body = {
    steps: '1.200\n800\n750',
    steps_start: '2026-11-26T08:00:00+01:00\n2026-11-26T08:00:00+01:00\n2026-11-27T09:00:00+01:00',
    steps_end: '2026-11-26T08:10:00+01:00\n2026-11-26T08:10:00+01:00\n2026-11-27T09:10:00+01:00',
    steps_source: 'Apple Watch van L\niPhone van L\nApple Watch van L',
    resting_hr: '52\n54',
    resting_hr_start: '2026-11-26T09:00:00+01:00\n2026-11-27T09:00:00+01:00',
    weight: '176,4',
    weight_start: '2026-11-27T07:00:00+01:00',
    weight_unit: 'lb',
    body_fat: '0,18',
    body_fat_start: '2026-11-27T07:00:00+01:00',
    sleep: 'Kern\nDiep\nREM',
    sleep_start: '2026-11-26T23:30:00+01:00\n2026-11-27T01:00:00+01:00\n2026-11-27T02:00:00+01:00',
    sleep_end: '2026-11-27T01:00:00+01:00\n2026-11-27T02:00:00+01:00\n2026-11-27T06:45:00+01:00',
    vo2max: '',
  };
  const first = ingest(db, body);
  assert.equal(first.ok, true);
  assert.deepEqual(first.received, { steps: 3, resting_hr: 2, weight: 1, body_fat: 1, sleep: 3 });
  ingest(db, body);

  const value = (metric, day) => series(db, metric, day, day)[0]?.value;
  assert.equal(value('steps', '2026-11-26'), 1200);
  assert.equal(value('steps', '2026-11-27'), 750);
  assert.equal(value('resting_hr', '2026-11-27'), 54);
  assert.equal(Number(value('weight', '2026-11-27').toFixed(1)), 80.0);
  assert.equal(value('body_fat', '2026-11-27'), 18);
  assert.equal(value('sleep_min', '2026-11-27'), 435);
  assert.equal(value('sleep_min', '2026-11-26'), undefined);
  assert.equal(db.get('SELECT COUNT(*) AS n FROM samples').n, 10);

  const csv = tableToCsv(metricsTable(db, { metrics: ['steps', 'sleep_min', 'sleep_onset'], days: 2, end: '2026-11-27' }));
  assert.equal(csv, 'day,steps,sleep_min,sleep_onset\n2026-11-26,1200,,\n2026-11-27,750,435,23:30');
});

test('bad Shortcut payloads are rejected with an explanation', () => {
  assert.throws(() => normalize({ steps: '1\n2', steps_start: '2026-11-26T08:00:00+01:00' }), /2 values but 1 start dates/);
  assert.throws(() => normalize({ hrv: '55', hrv_start: 'vanochtend' }), /Use ISO 8601/);
  assert.throws(() => normalize({ sleep: 'Core', sleep_start: '2026-11-26T23:00:00+01:00' }), IngestError);
  assert.throws(() => normalize([]), IngestError);
  const odd = normalize({ sleep: 'Mystery', sleep_start: '2026-11-26T23:00:00+01:00', sleep_end: '2026-11-27T06:00:00+01:00' });
  assert.equal(odd.samples.length, 0);
  assert.match(odd.warnings[0], /unrecognised stage/);
  const future = normalize({ samples: [{ metric: 'steps', start: '2099-01-01T00:00:00Z', value: 5 }, { metric: 'HKQuantityTypeIdentifierHeartRate', start: '2026-01-01T00:00:00Z', value: 5 }] });
  // A date in the future is dropped; a kind of reading outside the pillars is kept for the archive.
  assert.deepEqual(future.samples.map((x) => x.metric), ['heart_rate']);
  assert.equal(normalize({ samples: [{ metric: 'Not A Metric!', start: '2026-01-01T00:00:00Z', value: 5 }] }).samples.length, 0);
});

test('a workout automation can log a strength session without dates', () => {
  const db = openDb(':memory:');
  const now = Date.parse('2026-11-27T18:00:00Z') / 1000;
  db.setSetting('last_tz', 60);
  ingest(db, { workout: 'Traditionele krachttraining' }, { now });
  ingest(db, { workout: { type: 'Running', minutes: 30 } }, { now });
  const rows = db.all('SELECT day, type, strength, minutes FROM workouts ORDER BY strength');
  assert.deepEqual(rows.map((r) => [r.day, r.strength, r.minutes]), [['2026-11-27', 0, 30], ['2026-11-27', 1, 0]]);
});

test('the briefing judges each pillar against the targets and picks the focus', () => {
  const db = openDb(':memory:');
  const now = Date.parse('2026-11-27T11:00:00Z');
  ingest(db, demoPayload({ now }), { now: now / 1000 });
  const b = buildBriefing(db, { now: now / 1000 });

  assert.equal(b.date, '2026-11-27');
  assert.equal(b.weekday, 'Fri');
  assert.equal(b.stale, false);
  const status = Object.fromEntries(b.pillars.map((p) => [p.id, p.status]));
  assert.deepEqual(Object.keys(status), ['sleep', 'cardio', 'strength', 'recovery']);
  // The demo data has a short, irregular last week with one strength day and a dip in HRV.
  assert.equal(status.sleep, 'attention');
  assert.equal(status.strength, 'attention');
  // Cardio is one pillar with three measures; it is as far behind as the one that lags most,
  // and that one, not a measure that is fine, supplies the advice.
  const cardio = b.pillars.find((p) => p.id === 'cardio');
  assert.deepEqual(cardio.parts, { aerobic: 'on_track', steps: 'attention', fitness: 'on_track', load: 'no_data' });
  assert.equal(status.cardio, 'attention');
  assert.match(cardio.action, /^Cardio: [\d,]+ steps to go today .*7-day average is [\d,]+ of 8,000\.$/);
  assert.match(cardio.summary, /^\d+ exercise minutes in the last 7 days \(target 150 in 7 days\); 7-day average [\d,]+ steps a day \(target 8,000\), today so far [\d,]+; VO₂ max [\d.]+ ml\/kg\/min on 2026-\d\d-\d\d \(30-day average \+[\d.]+% vs two to five months ago\)$/);
  assert.doesNotMatch(b.text, /weight|body fat/i);
  assert.equal(status.recovery, 'attention');
  assert.ok(b.focus.length >= 1 && b.focus.length <= 2);
  assert.match(b.pillars[3].action, /^Recovery: last night's HRV was \d\d ms, below your usual \d\d–\d\d[.;].* Train as planned/);
  assert.match(b.focus[0], /^Sleep: 7-day average is \dh\d\d of 7h\. /);
  assert.match(b.text, /FOCUS TODAY\n1\. /);
  assert.match(b.text, /\[ATTENTION\] Strength: 1 strength day in the last 7 days/);

  const strength = b.pillars.find((p) => p.id === 'strength');
  assert.equal(strength.facts.days_since_last, 3);

  setTargets(db, { strength_days_week: 1, sleep_hours: 6 });
  const relaxed = buildBriefing(db, { now: now / 1000 });
  assert.equal(relaxed.pillars.find((p) => p.id === 'strength').status, 'on_track');
  assert.equal(relaxed.pillars.find((p) => p.id === 'sleep').facts.avg_7d_min, b.pillars[0].facts.avg_7d_min);
  assert.throws(() => setTargets(db, { steps: 5 }), RangeError);
});

test('days the phone has not reported on are not read as days without sleep, steps or training', () => {
  const db = openDb(':memory:');
  const synced = Date.parse('2026-11-27T07:30:00+01:00');
  ingest(db, demoPayload({ now: synced }), { now: synced / 1000 });
  const fresh = buildBriefing(db, { now: synced / 1000 });
  const status = (b) => Object.fromEntries(b.pillars.map((p) => [p.id, p.status]));
  assert.equal(fresh.as_of, '2026-11-27');
  assert.doesNotMatch(fresh.text, /WARNING|Note:/);

  // Four days without a sync: the pillars still describe Friday, and the only advice is to sync.
  const later = buildBriefing(db, { now: synced / 1000 + 4 * 86400 });
  assert.equal(later.date, '2026-12-01');
  assert.equal(later.as_of, '2026-11-27');
  assert.equal(later.stale, true);
  assert.equal(later.stopped, true);
  assert.ok(later.pillars.every((p) => p.action == null));
  assert.deepEqual(status(later), status(fresh));
  assert.equal(later.focus.length, 1);
  assert.match(later.focus[0], /No data since Fri 2026-11-27\. Open the Olna app on the iPhone to sync/);
  assert.match(later.text, /^Longevity briefing for Tue 2026-12-01 \(last sync 4 days ago\)\nWARNING: no data since Fri 2026-11-27\. The numbers below describe that day, not today\./);
  assert.doesNotMatch(later.text, /last night|today so far|this week|to go/);
  assert.match(later.text, /Sleep: night of 2026-11-27 /);
  assert.match(later.text, /exercise minutes in the 7 days up to 2026-11-27 /);
  assert.match(later.text, /strength day in the 7 days up to 2026-11-27 .*last session on record 7 days ago/);

  // The same evening, hours after the morning sync: the numbers are kept, with the time they stop.
  const evening = buildBriefing(db, { now: synced / 1000 + 14 * 3600 });
  assert.equal(evening.stale, false);
  assert.deepEqual(evening.focus, fresh.focus);
  assert.match(evening.text, /\(last sync 14h ago\)\nNote: today's numbers stop at 07:30, the newest measurement received\.\n/);
  // The next morning before the phone has synced.
  const morning = buildBriefing(db, { now: synced / 1000 + 23 * 3600 });
  assert.equal(morning.as_of, '2026-11-27');
  assert.equal(morning.stopped, false);
  assert.match(morning.text, /Note: nothing from today has been received yet; the numbers stop on Fri at 07:30\.\n/);
  // Friday, of which only the early morning is known, does not pull the step average down.
  assert.deepEqual(status(morning), status(fresh));
  assert.equal(morning.pillars[1].facts.steps_avg_7d, fresh.pillars[1].facts.steps_avg_7d);
  assert.equal(morning.pillars[1].facts.steps_today, null);
  assert.equal(morning.focus.length, 2);
  assert.match(morning.pillars[2].action, /^Strength: plan 1 strength session\. 1 of 2 strength days in the 7 days up to 2026-11-27; the last one was 4 days ago\.$/);
  // Looking back at an earlier day is not affected by how long ago the phone synced.
  const past = buildBriefing(db, { date: '2026-11-20', now: synced / 1000 + 4 * 86400 });
  assert.equal(past.as_of, '2026-11-20');
  assert.doesNotMatch(past.text, /Note:|no data since/);
});

test('importing an older export does not make the days since look like days without activity', () => {
  const db = openDb(':memory:');
  const exported = Date.parse('2026-11-22T20:00:00+01:00');
  const now = Date.parse('2026-11-27T07:30:00+01:00') / 1000;
  ingest(db, demoPayload({ now: exported }), { now });
  const b = buildBriefing(db, { now });
  assert.equal(b.hours_since_sync, 0);
  assert.equal(b.as_of, '2026-11-22');
  assert.equal(b.stopped, true);
  assert.match(b.text, /^Longevity briefing for Fri 2026-11-27 \(last sync less than an hour ago\)\nWARNING: no data since Sun 2026-11-22\./);
  assert.ok(b.pillars.find((p) => p.id === 'cardio').facts.exercise_min_7d > 100);

  // The phone then syncs from another time zone; importing the old export again changes nothing.
  ingest(db, { steps: '300', steps_start: '2026-11-27T06:00:00+00:00', steps_end: '2026-11-27T06:10:00+00:00' }, { now });
  const after = buildBriefing(db, { now });
  assert.equal(after.as_of, '2026-11-27');
  assert.equal(after.stopped, false);
  assert.equal(after.data_until, '2026-11-27T06:10:00.000Z');
  ingest(db, demoPayload({ now: exported }), { now });
  assert.equal(db.getSetting('last_tz'), 0);
  assert.equal(buildBriefing(db, { now }).data_until, after.data_until);
});

test('an empty database yields a briefing that asks for a sync', () => {
  const db = openDb(':memory:');
  const b = buildBriefing(db, { now: Date.parse('2026-11-27T11:00:00Z') / 1000 });
  assert.ok(b.pillars.every((p) => p.status === 'no_data'));
  assert.equal(b.stale, true);
  assert.match(b.text, /never synced/);
  assert.match(b.focus[0], /Open the Olna app on the iPhone to sync/);
  assert.match(b.text, /Ask the user to open the Olna app/);
  assert.doesNotMatch(b.text, /automation|Shortcut/i);
});

test('steps recorded only today are reported without a 7-day verdict', () => {
  const db = openDb(':memory:');
  const now = Date.parse('2026-11-27T11:00:00Z') / 1000;
  ingest(db, { steps: '1500', steps_start: '2026-11-27T08:00:00+01:00', steps_end: '2026-11-27T08:20:00+01:00' }, { now });
  const cardio = buildBriefing(db, { now }).pillars.find((p) => p.id === 'cardio');
  assert.equal(cardio.status, 'info');
  assert.deepEqual(cardio.parts, { aerobic: 'no_data', steps: 'info', fitness: 'no_data', load: 'no_data' });
  assert.equal(cardio.facts.steps_to_go_today, 6500);
});

test('dates the phone formatted for people are still understood, with a warning', () => {
  const want = Date.parse('2026-11-27T07:05:00Z') / 1000;
  for (const text of [
    '27 nov 2026 om 08:05',
    '27 november 2026 08:05',
    'Nov 27, 2026 at 8:05 AM',
    '27 Nov 2026 at 08:05',
    '27-11-2026 08:05',
    '27/11/2026, 08:05',
    '11/27/2026, 8:05 AM',
    '27.11.2026, 08:05',
    '2026/11/27 08:05',
  ]) {
    const d = parseDate(text, 60);
    assert.ok(d, text);
    assert.equal(d.t, want, text);
    assert.equal(d.loose, true);
  }
  assert.equal(parseDate('27 mrt 2026 om 20:15', 60).t, Date.parse('2026-03-27T19:15:00Z') / 1000);
  assert.equal(parseDate('Mar 3, 2026 at 12:30 AM', 0).t, Date.parse('2026-03-03T00:30:00Z') / 1000);
  assert.equal(parseDate('32 foo 2026', 0), null);

  const db = openDb(':memory:');
  db.setSetting('last_tz', 60);
  const now = Date.parse('2026-11-27T11:00:00Z') / 1000;
  const out = ingest(db, { resting_hr: '52', resting_hr_start: '27 nov 2026 om 00:30' }, { now });
  assert.match(out.warnings[0], /resting_hr: dates are not ISO 8601/);
  assert.equal(series(db, 'resting_hr', '2026-11-27', '2026-11-27')[0].value, 52);
});

test('the iPhone app payload: hourly totals from Apple Health, numeric sleep stages, workouts', () => {
  const db = openDb(':memory:');
  const now = Date.parse('2026-11-27T12:00:00Z') / 1000;
  // Raw samples from an earlier export.zip import overlap the hours the app sends later.
  ingest(db, {
    samples: [
      { metric: 'steps', start: '2026-11-27T08:10:00+01:00', end: '2026-11-27T08:20:00+01:00', value: 900, source: 'Apple Watch' },
      { metric: 'steps', start: '2026-11-27T08:12:00+01:00', end: '2026-11-27T08:25:00+01:00', value: 700, source: 'iPhone' },
    ],
  }, { now });
  const result = ingest(db, {
    samples: [
      { metric: 'steps', start: '2026-11-27T08:00:00+01:00', end: '2026-11-27T09:00:00+01:00', value: 1240, unit: 'count', source: 'Apple Health' },
      { metric: 'steps', start: '2026-11-27T09:00:00+01:00', end: '2026-11-27T10:00:00+01:00', value: 310, unit: 'count', source: 'Apple Health' },
      { metric: 'exercise_min', start: '2026-11-27T08:00:00+01:00', end: '2026-11-27T09:00:00+01:00', value: 22, unit: 'min', source: 'Apple Health' },
      { metric: 'body_fat', start: '2026-11-27T07:00:00+01:00', end: '2026-11-27T07:00:00+01:00', value: 17.5, unit: '%', source: 'Withings' },
      { metric: 'vo2max', start: '2026-11-26T18:00:00+01:00', end: '2026-11-26T18:00:00+01:00', value: 46.2, unit: 'ml/kg/min', source: 'Laurens’s Apple Watch' },
      { metric: 'sleep', start: '2026-11-26T23:10:00+01:00', end: '2026-11-27T01:10:00+01:00', value: 3, source: 'Laurens’s Apple Watch' },
      { metric: 'sleep', start: '2026-11-27T01:10:00+01:00', end: '2026-11-27T02:10:00+01:00', value: 4, source: 'Laurens’s Apple Watch' },
      { metric: 'sleep', start: '2026-11-27T02:10:00+01:00', end: '2026-11-27T02:20:00+01:00', value: 2, source: 'Laurens’s Apple Watch' },
      { metric: 'sleep', start: '2026-11-27T02:20:00+01:00', end: '2026-11-27T06:40:00+01:00', value: 5, source: 'Laurens’s Apple Watch' },
    ],
    workouts: [{ type: 'TraditionalStrengthTraining', start: '2026-11-26T17:00:00+01:00', end: '2026-11-26T17:45:00+01:00', minutes: 45, source: 'Laurens’s Apple Watch' }],
  }, { now });
  assert.deepEqual(result.warnings, []);

  const day = (metric) => series(db, metric, '2026-11-27', '2026-11-27')[0]?.value;
  // The merged hourly total replaces the overlapping raw samples instead of adding to them.
  assert.equal(day('steps'), 1550);
  assert.equal(day('exercise_min'), 22);
  assert.equal(day('body_fat'), 17.5);
  assert.equal(day('sleep_min'), 440);
  assert.equal(day('sleep_deep_min'), 60);
  assert.equal(day('sleep_rem_min'), 260);
  assert.deepEqual(db.all('SELECT type, strength, minutes FROM workouts').map((w) => ({ ...w })), [{ type: 'Traditional Strength Training', strength: 1, minutes: 45 }]);

  // The current hour is sent again with a higher total on the next sync: it replaces, never adds.
  ingest(db, { samples: [{ metric: 'steps', start: '2026-11-27T09:00:00+01:00', end: '2026-11-27T10:00:00+01:00', value: 480, unit: 'count', source: 'Apple Health' }] }, { now });
  assert.equal(day('steps'), 1720);
});

test('an hour that is sent again from another time zone moves to its new day without leaving a copy behind', () => {
  const db = openDb(':memory:');
  const now = Date.parse('2026-11-28T12:00:00Z') / 1000;
  const total = (day) => series(db, 'steps', day, day)[0]?.value ?? 0;
  // 23:00-24:00 in Amsterdam on the 27th ...
  ingest(db, { samples: [{ metric: 'steps', start: '2026-11-27T23:00:00+01:00', end: '2026-11-28T00:00:00+01:00', value: 400, source: 'Apple Health' }] }, { now });
  assert.equal(total('2026-11-27'), 400);
  // ... is 07:00-08:00 on the 28th once the phone is in Tokyo and syncs the same hour again.
  ingest(db, { samples: [{ metric: 'steps', start: '2026-11-28T07:00:00+09:00', end: '2026-11-28T08:00:00+09:00', value: 400, source: 'Apple Health' }] }, { now });
  assert.equal(total('2026-11-28'), 400);
  assert.equal(total('2026-11-27'), 0);
});

test('a session that two apps both saved is listed once', () => {
  const db = openDb(':memory:');
  const now = Date.parse('2026-11-27T20:00:00Z') / 1000;
  const at = (time) => `2026-11-27T${time}+01:00`;
  ingest(db, {
    workouts: [
      { type: 'Running', start: at('07:00:05'), end: at('07:45:10'), source: 'Connect' },
      { type: 'Running', start: at('07:00:00'), end: at('07:44:00'), source: 'Strava' },
      // Back to back with the run, but a session of its own.
      { type: 'Yoga', start: at('07:46:00'), end: at('08:01:00'), source: 'Connect' },
      // One app calls it strength training, the other does not know what it was.
      { type: 'Other', start: at('18:00:00'), end: at('18:50:00'), source: 'Strava' },
      { type: 'TraditionalStrengthTraining', start: at('18:02:00'), end: at('18:48:00'), source: 'Connect' },
    ],
  }, { now });
  assert.deepEqual(workouts(db, '2026-11-27', '2026-11-27'), [
    { day: '2026-11-27', start_time: '07:00', type: 'Running', strength: false, minutes: 45 },
    { day: '2026-11-27', start_time: '07:46', type: 'Yoga', strength: false, minutes: 15 },
    { day: '2026-11-27', start_time: '18:02', type: 'Traditional Strength Training', strength: true, minutes: 46 },
  ]);
});

test('a send with more items than a function call takes arguments is stored, with its window', () => {
  const db = openDb(':memory:');
  const t0 = Date.parse('2026-01-01T00:00:00Z');
  const samples = Array.from({ length: 150_000 }, (_, i) => ({ metric: 'heart_rate', start: new Date(t0 + i * 60_000).toISOString(), value: 70 }));
  const out = ingest(db, { samples }, { provider: 'apple_health', now: Date.now() / 1000 });
  assert.equal(out.received.heart_rate, 150_000);
  const run = db.get('SELECT window_start, window_end FROM sync_runs ORDER BY started DESC LIMIT 1');
  assert.equal(run.window_start, t0 / 1000);
  assert.equal(run.window_end, t0 / 1000 + 149_999 * 60);
});
