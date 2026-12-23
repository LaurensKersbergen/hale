// Fills the database with realistic sample data so the dashboard and the agent
// tools can be tried before an iPhone is connected.
//   npm run demo            -> writes into ./data (or DATA_DIR)
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { dbFile, openDb } from '../src/db.js';
import { ingest } from '../src/ingest.js';
import { getProfile, setProfile } from '../src/intensity.js';

function rng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function demoPayload({ days = 120, now = Date.now(), tz = 60 } = {}) {
  const rand = rng(42);
  const between = (a, b) => a + rand() * (b - a);
  // A chance of its own, so the rest of the example stays as it was.
  const beat = rng(7);
  const around = (a, b) => a + beat() * (b - a);
  const pulse = rng(11);
  const bpm = (a, b) => Math.round(a + pulse() * (b - a));
  const samples = [];
  const workouts = [];
  const WATCH = 'Apple Watch';
  const PHONE = 'iPhone';
  const nowSec = Math.floor(now / 1000);
  const todayMidnight = Math.floor((nowSec + tz * 60) / 86400) * 86400 - tz * 60;
  const add = (metric, start, end, value, source = WATCH) => {
    if (start <= nowSec) samples.push({ metric, start, end: Math.min(end, nowSec), value, source });
  };

  for (let d = days - 1; d >= 0; d--) {
    const midnight = todayMidnight - d * 86400;
    const weekday = (new Date((midnight + tz * 60) * 1000).getUTCDay() + 6) % 7;
    const age = days - d;
    const recentDip = d < 6;

    // Sleep that ended this morning: slightly short and irregular in the last week.
    const bedtime = midnight - 3600 * (recentDip ? between(-0.4, 1.4) : between(0.5, 1.3));
    const total = 3600 * (recentDip ? between(5.8, 6.8) : between(6.9, 8.1));
    let t = bedtime;
    const end = bedtime + total + 1500;
    add('sleep', bedtime - 600, end, 'inbed', PHONE);
    while (t < bedtime + total) {
      for (const [stage, mins] of [['core', between(25, 45)], ['deep', between(10, 25)], ['core', between(15, 30)], ['rem', between(12, 28)]]) {
        const stop = Math.min(t + mins * 60, bedtime + total);
        if (stop > t) add('sleep', Math.round(t), Math.round(stop), stage);
        t = stop;
      }
      if (rand() < 0.35 && t < bedtime + total) {
        add('sleep', Math.round(t), Math.round(t + 240), 'awake');
        t += 240;
      }
    }

    // Steps: the Watch records all day, the iPhone double-counts part of it.
    const target = (weekday >= 5 ? between(6000, 13000) : between(5500, 10500)) * (recentDip ? 0.8 : 1);
    let made = 0;
    for (let h = 7; h < 22 && made < target; h++) {
      for (let q = 0; q < 4 && made < target; q++) {
        if (rand() < 0.45) continue;
        const start = midnight + h * 3600 + q * 900;
        const n = Math.round(between(60, 700));
        add('steps', start, start + 600, n);
        if (rand() < 0.5) add('steps', start + 30, start + 570, Math.round(n * between(0.7, 0.95)), PHONE);
        made += n;
      }
    }

    const strengthDay = weekday === 1 || (weekday === 4 && !recentDip);
    const runDay = weekday === 2 || weekday === 5;
    let exercise = Math.round(between(4, 16));
    if (strengthDay) {
      const start = midnight + 18 * 3600;
      const minutes = Math.round(between(40, 60));
      if (start + minutes * 60 <= nowSec) workouts.push({ type: 'HKWorkoutActivityTypeTraditionalStrengthTraining', start, end: start + minutes * 60, minutes, source: WATCH });
      exercise += Math.round(minutes * 0.5);
    }
    if (runDay) {
      const start = midnight + 7.5 * 3600;
      const minutes = Math.round(between(30, 50));
      if (start + minutes * 60 <= nowSec) workouts.push({ type: 'HKWorkoutActivityTypeRunning', start, end: start + minutes * 60, minutes, source: WATCH });
      exercise += minutes;
    }
    add('exercise_min', midnight + 12 * 3600, midnight + 12 * 3600 + exercise * 60, exercise);

    // The watch measures the heart rate every ten minutes of the night: high at first, lowest near waking.
    const asleep = around(49, 54) + (recentDip ? 2.5 : 0);
    for (let at = bedtime + 300; at < bedtime + total; at += 600) add('heart_rate', Math.round(at), Math.round(at), Math.round(asleep + 4 - (8 * (at - bedtime)) / total + around(-2, 2)));
    // By day every ten minutes, a little up now and then, and every minute of a workout.
    const sessions = workouts.filter((w) => w.start >= midnight);
    for (let at = bedtime + total + 900; at < midnight + 22.5 * 3600; at += 600) {
      if (sessions.some((w) => at >= w.start && at <= w.end)) continue;
      add('heart_rate', Math.round(at), Math.round(at), pulse() < 0.12 ? bpm(92, 116) : bpm(62, 84));
    }
    for (const w of sessions) {
      const run = w.type.endsWith('Running');
      for (let at = w.start; at < w.end; at += 60) add('heart_rate', Math.round(at), Math.round(at), Math.min(run ? 168 : 128, bpm(run ? 142 : 96, run ? 160 : 124) + Math.round((at - w.start) / 240)));
    }
    add('resting_hr', midnight + 9 * 3600, midnight + 9 * 3600, Math.round(between(51, 55) + (recentDip ? 3 : 0)));
    add('hrv', midnight + 4 * 3600, midnight + 4 * 3600, between(58, 72) * (recentDip ? 0.86 : 1));
    for (const hour of [2, 3, 5]) add('hrv', midnight + hour * 3600, midnight + hour * 3600, around(58, 72) * (recentDip ? 0.86 : 1));
    if (runDay) add('vo2max', midnight + 8.5 * 3600, midnight + 8.5 * 3600, 44.5 + age * 0.012 + between(-0.4, 0.4));
    add('weight', midnight + 7 * 3600, midnight + 7 * 3600, 79.5 - age * 0.012 + between(-0.4, 0.4), 'Scale');
    if (weekday === 0) add('body_fat', midnight + 7 * 3600, midnight + 7 * 3600, 0.185 - age * 0.00008 + between(-0.003, 0.003), 'Scale');
  }

  const iso = (t) => new Date((t + tz * 60) * 1000).toISOString().slice(0, 19) + `${tz < 0 ? '-' : '+'}${String(Math.floor(Math.abs(tz) / 60)).padStart(2, '0')}:${String(Math.abs(tz) % 60).padStart(2, '0')}`;
  return {
    samples: samples.map((s) => ({ ...s, start: iso(s.start), end: iso(s.end) })),
    workouts: workouts.map((w) => ({ ...w, start: iso(w.start), end: iso(w.end) })),
  };
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const dataDir = resolve(process.env.DATA_DIR || './data');
  const db = openDb(dbFile(dataDir));
  // Strain and cardio load need a maximum heart rate to go by; a birth year gives one.
  const known = getProfile(db);
  if (!known.birth_year && !known.max_hr) setProfile(db, { birth_year: 1986 });
  const result = ingest(db, demoPayload());
  db.close();
  console.log(`Demo data written to ${dataDir}: ${result.message}`);
}
