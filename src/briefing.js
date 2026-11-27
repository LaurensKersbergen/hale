import { requestedDay, series, today as todayOf } from './query.js';
import { addDays, dayDiff, hhmm, hm, localDay, weekdayIndex, weekdayName } from './time.js';

// Defaults follow the consensus guidelines listed in the README.
export const DEFAULT_TARGETS = {
  sleep_hours: 7,
  steps: 8000,
  aerobic_min_week: 150,
  strength_days_week: 2,
};

export const TARGET_LIMITS = {
  sleep_hours: [5, 10],
  steps: [1000, 40000],
  aerobic_min_week: [30, 1500],
  strength_days_week: [1, 7],
};

export function getTargets(db) {
  return { ...DEFAULT_TARGETS, ...db.getSetting('targets', {}) };
}

export function setTargets(db, input) {
  const next = getTargets(db);
  for (const [key, [min, max]] of Object.entries(TARGET_LIMITS)) {
    if (input?.[key] == null) continue;
    const n = Number(input[key]);
    if (!Number.isFinite(n) || n < min || n > max) throw new RangeError(`${key} must be between ${min} and ${max}`);
    next[key] = n;
  }
  db.setSetting('targets', next);
  return next;
}

const mean = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);
const sd = (xs) => {
  const m = mean(xs);
  return Math.sqrt(mean(xs.map((x) => (x - m) ** 2)));
};
const round = (x, d = 0) => (x == null ? null : Number(x.toFixed(d)));
const signed = (x, d = 0) => `${x >= 0 ? '+' : ''}${x.toFixed(d)}`;
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

const SEVERITY = { off_track: 0, attention: 1, on_track: 2, info: 3, no_data: 4 };
const FOCUS_ORDER = ['sleep', 'strength', 'aerobic', 'steps', 'fitness', 'recovery'];
const LABEL = { on_track: 'OK', attention: 'ATTENTION', off_track: 'OFF TRACK', info: 'INFO', no_data: 'NO DATA' };

export function buildBriefing(db, { date, now = Date.now() / 1000 } = {}) {
  const asked = requestedDay(db, date, 'date', now);
  const lastSync = db.getSetting('last_sync', null);
  const hoursSinceSync = lastSync == null ? null : round((now - lastSync) / 3600, 1);
  // How far the data reaches: the newest measurement received. Usually the moment of the last
  // sync, but days earlier after importing an older export.
  const until = lastSync == null ? null : Math.min(db.getSetting('data_until', lastSync), now);
  const stale = until == null || now - until > 36 * 3600;
  const tz = db.getSetting('last_tz', 0);
  const syncDay = until == null ? null : localDay(until, tz);
  // Nothing is known about the days after that, so averages and 7-day totals end on the last
  // day with data. Reading the silence as days without sleep, steps or training would turn a
  // missed sync into wrong advice.
  const day = syncDay != null && syncDay < asked ? syncDay : asked;
  const behind = day !== asked;
  // After a day and a half of silence there is nothing left to steer on but the sync itself.
  const stopped = behind && stale;
  const last7 = behind ? `the 7 days up to ${day}` : 'the last 7 days';
  const targets = getTargets(db);
  const vals = (metric, fromOffset, toOffset = 0, base = day) => series(db, metric, addDays(base, fromOffset), addDays(base, toOffset));
  const nums = (metric, fromOffset, toOffset = 0, base = day) => vals(metric, fromOffset, toOffset, base).map((r) => r.value);
  // The week that is running now, whatever day the numbers stop.
  const daysLeft = 7 - weekdayIndex(asked);
  const monday = -weekdayIndex(asked);

  const pillars = [sleep(), steps(), aerobic(), strength(), fitness(), recovery(), body()];
  if (stopped) for (const p of pillars) p.action = null;

  const open = pillars
    .filter((p) => p.action && (p.status === 'off_track' || p.status === 'attention'))
    .sort((a, b) => SEVERITY[a.status] - SEVERITY[b.status] || FOCUS_ORDER.indexOf(a.id) - FOCUS_ORDER.indexOf(b.id));
  const rec = pillars.find((p) => p.id === 'recovery');
  // When the body signals poor recovery, pushing training volume is the wrong advice.
  const focusPillars = rec.status === 'off_track' ? open.filter((p) => p.id === 'recovery' || p.id === 'sleep') : open;
  const focus = stopped
    ? [`No data since ${weekdayName(day)} ${day}. Open the Vitals app on the iPhone to sync; until then there is nothing to steer on today.`]
    : focusPillars.slice(0, 2).map((p) => p.action);
  if (focus.length === 0) {
    focus.push(
      pillars.some((p) => p.status === 'on_track')
        ? 'All tracked pillars are on track. Keep the routine; no change needed today.'
        : 'Not enough data yet to steer on. Open the Vitals app on the iPhone to sync.',
    );
  }

  // Between syncs the numbers for today are a snapshot; say when it was taken.
  let note = null;
  if (!stopped && until != null && now - until >= 3 * 3600 && asked === todayOf(db, now)) {
    const at = hhmm((until + tz * 60) / 60);
    note =
      syncDay === asked
        ? `today's numbers stop at ${at}, the newest measurement received.`
        : `nothing from today has been received yet; the numbers stop on ${weekdayName(syncDay)} at ${at}.`;
  }

  const briefing = {
    date: asked,
    weekday: weekdayName(asked),
    as_of: day,
    stopped,
    note,
    last_sync: lastSync == null ? null : new Date(lastSync * 1000).toISOString(),
    hours_since_sync: hoursSinceSync,
    data_until: until == null ? null : new Date(until * 1000).toISOString(),
    stale,
    targets,
    focus,
    pillars,
  };
  briefing.text = renderText(briefing);
  return briefing;

  function sleep() {
    const p = { id: 'sleep', name: 'Sleep' };
    const nights = vals('sleep_min', -6);
    if (nights.length === 0) return { ...p, status: 'no_data', summary: 'No sleep data in the last 7 nights.' };
    const avg = mean(nights.map((n) => n.value));
    const last = nights[nights.length - 1];
    const lastDeep = vals('sleep_deep_min', -6).find((r) => r.day === last.day)?.value;
    const lastRem = vals('sleep_rem_min', -6).find((r) => r.day === last.day)?.value;
    const onsets = nums('sleep_onset', -6);
    const wakes = nums('sleep_wake', -6);
    const spread = onsets.length >= 4 ? sd(onsets) : null;
    const goal = targets.sleep_hours * 60;

    let status = avg >= goal ? 'on_track' : avg < goal - 60 ? 'off_track' : 'attention';
    const irregular = spread != null && spread > 60;
    if (status === 'on_track' && irregular) status = 'attention';

    let action = null;
    if (avg < goal && wakes.length) {
      action = `Sleep: 7-night average is ${hm(avg)} against a ${targets.sleep_hours}h target. Lights out by ${hhmm(mean(wakes) - goal - 15)} tonight to get ${targets.sleep_hours}h before your usual ${hhmm(mean(wakes))} wake-up.`;
    } else if (irregular) {
      action = `Sleep: duration is fine but bedtime varies by ±${Math.round(spread)} min. Go to bed within 30 min of ${hhmm(mean(onsets))} tonight.`;
    }

    const stages = lastDeep != null && lastRem != null && lastDeep + lastRem > 0 ? ` (deep ${hm(lastDeep)}, REM ${hm(lastRem)})` : '';
    const lastLabel = last.day === day && !behind ? 'last night' : `night of ${last.day}`;
    return {
      ...p,
      status,
      summary:
        `${lastLabel} ${hm(last.value)}${stages}; 7-night average ${hm(avg)} over ${plural(nights.length, 'night')} (target ≥${targets.sleep_hours}h)` +
        (spread != null ? `; bedtime around ${hhmm(mean(onsets))} ±${Math.round(spread)} min` : ''),
      facts: {
        last_night_min: round(last.value),
        last_night_date: last.day,
        avg_7d_min: round(avg),
        nights_with_data: nights.length,
        bedtime_avg: onsets.length ? hhmm(mean(onsets)) : null,
        wake_avg: wakes.length ? hhmm(mean(wakes)) : null,
        bedtime_sd_min: round(spread),
      },
      action,
    };
  }

  function steps() {
    const p = { id: 'steps', name: 'Daily movement' };
    const week = nums('steps', -7, -1);
    // The last day the phone reported on is only part of a day.
    const todaySteps = behind ? null : (nums('steps', 0)[0] ?? null);
    if (week.length === 0 && todaySteps == null) return { ...p, status: 'no_data', summary: 'No step data for the last 7 days.' };
    if (week.length === 0) {
      return { ...p, status: 'info', summary: `today so far ${Math.round(todaySteps)} steps (target ${targets.steps}); the 7-day average starts after one full day`, facts: { avg_7d: null, today: round(todaySteps), to_go_today: Math.max(0, Math.round(targets.steps - todaySteps)) }, action: null };
    }
    const avg = mean(week);
    const status = avg >= targets.steps ? 'on_track' : avg >= targets.steps * 0.75 ? 'attention' : 'off_track';
    const togo = todaySteps == null ? null : Math.max(0, Math.round(targets.steps - todaySteps));
    return {
      ...p,
      status,
      summary: `7-day average ${Math.round(avg)} steps/day (target ${targets.steps})` + (todaySteps != null ? `; today so far ${Math.round(todaySteps)}` : ''),
      facts: { avg_7d: round(avg), today: round(todaySteps), to_go_today: togo },
      action:
        togo > 0
          ? `Movement: ${togo} steps to go today (about ${Math.ceil(togo / 100)} min of walking); 7-day average is ${Math.round(avg)}/${targets.steps}.`
          : null,
    };
  }

  function aerobic() {
    const p = { id: 'aerobic', name: 'Aerobic exercise' };
    if (nums('exercise_min', -29).length === 0) return { ...p, status: 'no_data', summary: 'No exercise minutes in the last 30 days.' };
    const goal = targets.aerobic_min_week;
    const rolling = nums('exercise_min', -6).reduce((a, b) => a + b, 0);
    const wtd = nums('exercise_min', monday, 0, asked).reduce((a, b) => a + b, 0);
    const status = rolling >= goal ? 'on_track' : rolling >= goal * 0.6 ? 'attention' : 'off_track';
    const remaining = Math.max(0, Math.round(goal - wtd));
    return {
      ...p,
      status,
      summary: `${Math.round(rolling)} exercise min in ${last7} (target ${goal}/week)` + (stopped ? '' : `; this week so far ${Math.round(wtd)} min`),
      facts: { last_7d_min: round(rolling), week_to_date_min: round(wtd), remaining_this_week_min: remaining, days_left_in_week: daysLeft },
      action:
        remaining > 0
          ? `Aerobic: ${remaining} exercise min to go this week (${plural(daysLeft, 'day')} left incl. today, about ${Math.ceil(remaining / daysLeft)} min/day).`
          : null,
    };
  }

  function strength() {
    const p = { id: 'strength', name: 'Strength training' };
    if (!db.get('SELECT 1 AS x FROM workouts LIMIT 1')) {
      return { ...p, status: 'no_data', summary: 'No workouts received yet. They arrive with the next sync from the iPhone app.' };
    }
    const goal = targets.strength_days_week;
    const strengthDays = (from, to, base = day) =>
      db.all('SELECT DISTINCT day FROM workouts WHERE strength = 1 AND day >= ? AND day <= ? ORDER BY day', addDays(base, from), addDays(base, to)).map((r) => r.day);
    const rolling = strengthDays(-6, 0).length;
    const wtd = strengthDays(monday, 0, asked).length;
    const lastDay = db.get('SELECT MAX(day) AS day FROM workouts WHERE strength = 1 AND day <= ?', asked)?.day ?? null;
    const since = lastDay ? dayDiff(asked, lastDay) : null;
    const status = rolling >= goal ? 'on_track' : rolling >= 1 && rolling >= goal - 1 ? 'attention' : 'off_track';
    const remaining = Math.max(0, goal - wtd);
    return {
      ...p,
      status,
      summary:
        `${plural(rolling, 'strength day')} in ${last7} (target ${goal}/week)` +
        (since == null ? '; no strength session on record' : since === 0 ? '; trained today' : `; last session ${stopped ? 'on record ' : ''}${plural(since, 'day')} ago`),
      facts: { last_7d_days: rolling, week_to_date_days: wtd, days_since_last: since, remaining_this_week: remaining },
      action:
        remaining > 0
          ? `Strength: plan ${plural(remaining, 'strength session')} before the week ends (${plural(daysLeft, 'day')} left incl. today)` +
            (since != null && since > 0 ? `; last one was ${plural(since, 'day')} ago.` : '.')
          : null,
    };
  }

  function fitness() {
    const p = { id: 'fitness', name: 'Cardiorespiratory fitness' };
    const recent = vals('vo2max', -179);
    if (recent.length === 0) return { ...p, status: 'no_data', summary: 'No VO2max estimate in the last 180 days.' };
    const latest = recent[recent.length - 1];
    const now30 = mean(nums('vo2max', -29));
    const before = mean(nums('vo2max', -149, -60));
    if (now30 == null || before == null) {
      return { ...p, status: 'info', summary: `VO2max ${latest.value.toFixed(1)} ml/kg/min (${latest.day}); not enough history for a trend yet`, facts: { vo2max: round(latest.value, 1), measured: latest.day } };
    }
    const pct = ((now30 - before) / before) * 100;
    const status = pct >= -3 ? 'on_track' : pct >= -7 ? 'attention' : 'off_track';
    return {
      ...p,
      status,
      summary: `VO2max ${latest.value.toFixed(1)} ml/kg/min; 30-day average ${now30.toFixed(1)} vs ${before.toFixed(1)} two to five months ago (${signed(pct, 1)}%)`,
      facts: { vo2max: round(latest.value, 1), measured: latest.day, avg_30d: round(now30, 1), avg_2_to_5_months_ago: round(before, 1), change_pct: round(pct, 1) },
      action:
        status === 'on_track'
          ? null
          : `Fitness: VO2max is down ${Math.abs(pct).toFixed(1)}% versus two to five months ago. Protect one hard interval session and two easy aerobic sessions each week.`,
    };
  }

  function recovery() {
    const p = { id: 'recovery', name: 'Recovery' };
    const hrv = mean(nums('hrv', -6));
    const rhr = mean(nums('resting_hr', -6));
    if (hrv == null && rhr == null) return { ...p, status: 'no_data', summary: 'No HRV or resting heart rate in the last 7 days.' };
    const hrvBaseVals = nums('hrv', -66, -7);
    const rhrBaseVals = nums('resting_hr', -66, -7);
    const hrvBase = hrvBaseVals.length >= 14 ? mean(hrvBaseVals) : null;
    const rhrBase = rhrBaseVals.length >= 14 ? mean(rhrBaseVals) : null;
    const hrvPct = hrv != null && hrvBase ? ((hrv - hrvBase) / hrvBase) * 100 : null;
    const rhrDelta = rhr != null && rhrBase ? rhr - rhrBase : null;

    const parts = [];
    if (hrv != null) parts.push(`HRV 7-day average ${Math.round(hrv)} ms` + (hrvPct != null ? ` (${signed(hrvPct)}% vs 60-day baseline ${Math.round(hrvBase)})` : ''));
    if (rhr != null) parts.push(`resting HR ${Math.round(rhr)} bpm` + (rhrDelta != null ? ` (${signed(rhrDelta)} vs baseline ${Math.round(rhrBase)})` : ''));

    let status = 'info';
    if (hrvPct != null || rhrDelta != null) {
      const off = (hrvPct != null && hrvPct <= -20) || (rhrDelta != null && rhrDelta >= 6);
      const warn = (hrvPct != null && hrvPct <= -10) || (rhrDelta != null && rhrDelta >= 3);
      status = off ? 'off_track' : warn ? 'attention' : 'on_track';
    } else parts.push('baseline needs 14+ days of history');

    return {
      ...p,
      status,
      summary: parts.join('; '),
      facts: { hrv_7d_ms: round(hrv), hrv_baseline_ms: round(hrvBase), hrv_change_pct: round(hrvPct), resting_hr_7d: round(rhr), resting_hr_baseline: round(rhrBase), resting_hr_delta: round(rhrDelta, 1) },
      action:
        status === 'off_track'
          ? 'Recovery: HRV and/or resting heart rate are well off your baseline. Keep today easy (walking, mobility) and prioritise sleep tonight.'
          : status === 'attention'
            ? 'Recovery: slightly below your baseline. Train as planned but skip extra intensity today.'
            : null,
    };
  }

  function body() {
    const p = { id: 'body', name: 'Body composition' };
    const weights = vals('weight', -89);
    const fat = vals('body_fat', -89).pop();
    const waist = vals('waist', -179).pop();
    if (weights.length === 0 && !fat && !waist) return { ...p, status: 'no_data', summary: 'No weight, body fat or waist measurement in the last 90 days.' };
    const parts = [];
    const facts = {};
    if (weights.length) {
      const week = nums('weight', -6);
      const current = week.length ? mean(week) : weights[weights.length - 1].value;
      const prior = mean(nums('weight', -34, -22));
      facts.weight_kg = round(current, 1);
      facts.weight_change_4w_kg = prior == null ? null : round(current - prior, 1);
      parts.push(`weight ${current.toFixed(1)} kg` + (prior == null ? '' : ` (${signed(current - prior, 1)} kg vs about 4 weeks ago)`));
    }
    if (fat) {
      facts.body_fat_pct = round(fat.value, 1);
      parts.push(`body fat ${fat.value.toFixed(1)}% (${fat.day})`);
    }
    if (waist) {
      facts.waist_cm = round(waist.value, 1);
      parts.push(`waist ${waist.value.toFixed(1)} cm (${waist.day})`);
    }
    return { ...p, status: 'info', summary: parts.join('; '), facts, action: null };
  }
}

function renderText(b) {
  const hours = b.hours_since_sync;
  const sync =
    b.last_sync == null
      ? 'never synced'
      : `last sync ${hours < 1 ? 'less than an hour' : hours < 48 ? `${Math.round(hours)}h` : `${Math.round(hours / 24)} days`} ago`;
  const out = [`Longevity briefing for ${b.weekday} ${b.date} (${sync})`];
  if (b.last_sync == null) out.push('WARNING: no data yet. Ask the user to open the Vitals app on their iPhone to sync.');
  else if (b.stopped) {
    out.push(`WARNING: no data since ${weekdayName(b.as_of)} ${b.as_of}. The numbers below describe that day, not today. Ask the user to open the Vitals app on their iPhone to sync.`);
  } else if (b.note) out.push(`Note: ${b.note}`);
  out.push('', 'FOCUS TODAY');
  b.focus.forEach((f, i) => out.push(`${i + 1}. ${f}`));
  out.push('', 'PILLARS');
  for (const p of b.pillars) out.push(`[${LABEL[p.status]}] ${p.name}: ${p.summary}`);
  return out.join('\n');
}
