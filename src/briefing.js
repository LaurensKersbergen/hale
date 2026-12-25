import { LOAD, NIGHTS, hoursText, metric, metricInText, num, withUnit, writerFor } from '../public/metrics.js';
import { getProfile } from './intensity.js';
import { cardioLoad, loadDays, loadOfMinutes, sleepNeed, strainToday } from './load.js';
import { newestNight } from './nights.js';
import { restartOf } from './switches.js';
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
const FOCUS_ORDER = ['sleep', 'strength', 'cardio', 'recovery'];
export const LABEL = { on_track: 'OK', attention: 'ATTENTION', off_track: 'OFF TRACK', info: 'INFO', no_data: 'NO DATA' };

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
  const vals = (metric, fromOffset, toOffset = 0, base = day) => series(db, metric, addDays(base, fromOffset), addDays(base, toOffset), { fill: true });
  const nums = (metric, fromOffset, toOffset = 0, base = day) => vals(metric, fromOffset, toOffset, base).map((r) => r.value);
  // The week that is running now, whatever day the numbers stop.
  const daysLeft = 7 - weekdayIndex(asked);
  const monday = -weekdayIndex(asked);

  // What the days asked of the heart (load.js), and with last night what today can take.
  const loads = loadDays(db, addDays(day, -LOAD.long), day);
  const load = cardioLoad(loads, day, loadOfMinutes(targets.aerobic_min_week));
  const rested = recovery();
  const strain = strainToday(loads, day, { recovery: rested.night, level: load?.level });
  delete rested.night;

  const pillars = [sleep(), cardio(), strength(), rested];
  if (stopped) for (const p of pillars) p.action = null;

  const open = pillars
    .filter((p) => p.action && (p.status === 'off_track' || p.status === 'attention'))
    .sort((a, b) => SEVERITY[a.status] - SEVERITY[b.status] || FOCUS_ORDER.indexOf(a.id) - FOCUS_ORDER.indexOf(b.id));
  const rec = pillars.find((p) => p.id === 'recovery');
  // When the body signals poor recovery, pushing training volume is the wrong advice.
  const focusPillars = rec.status === 'off_track' ? open.filter((p) => p.id === 'recovery' || p.id === 'sleep') : open;
  const focus = stopped
    ? [`No data since ${weekdayName(day)} ${day}. Open the Olna app on the iPhone to sync; until then there is no advice for today.`]
    : focusPillars.slice(0, 2).map((p) => p.action);
  if (focus.length === 0) {
    focus.push(
      pillars.some((p) => p.status === 'on_track')
        ? 'All tracked pillars are on track. Keep the routine; no change needed today.'
        : 'Not enough data yet for advice. Open the Olna app on the iPhone to sync.',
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

  function nightLabel(night) {
    return night === day && !behind ? 'last night' : `night of ${night}`;
  }

  function sleep() {
    const p = { id: 'sleep', name: 'Sleep' };
    const nights = vals('sleep_min', -6);
    if (nights.length === 0) return { ...p, status: 'no_data', summary: 'No sleep data in the last 7 nights.' };
    const avg = mean(nights.map((n) => n.value));
    const last = nights[nights.length - 1];
    // Last night is the night. The average is all sleep of the week, the naps too.
    const lastNight = vals('sleep_night_min', -6).find((r) => r.day === last.day)?.value ?? last.value;
    const naps = nums('sleep_nap_min', -6).reduce((a, b) => a + b, 0);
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
    // Tonight asks for the target, for part of what was missed and for a heavy day. In bed it takes a
    // quarter of an hour to fall asleep, and the time awake this person has in a night.
    const tonight = sleepNeed(nights, day, goal, behind ? null : strain);
    const need = tonight?.need ?? goal;
    const awake = Math.min(60, mean(nums('sleep_awake_min', -6)) ?? 0);
    const lightsOut = wakes.length ? hhmm(Math.round((mean(wakes) - need - awake - 15) / 5) * 5) : null;
    const extra = tonight ? [tonight.debt > 0 && `${tonight.debt} min for missed sleep`, tonight.strain > 0 && `${tonight.strain} min for a heavy day`].filter(Boolean).join(', ') : '';
    if (avg < goal && wakes.length) {
      action = `Sleep: 7-day average is ${hm(avg)} of ${hoursText(targets.sleep_hours)}. Lights out by ${lightsOut} tonight to get ${hoursText(need / 60)}${extra ? `: your ${hoursText(targets.sleep_hours)}, ${extra}.` : ` before your usual ${hhmm(mean(wakes))} wake-up.`}`;
    } else if (irregular) {
      action = `Sleep: duration is fine but bedtime varies by ±${Math.round(spread)} min. Go to bed within 30 min of ${hhmm(mean(onsets))} tonight.`;
    }

    const stages = lastDeep != null && lastRem != null && lastDeep + lastRem > 0 ? ` (deep ${hm(lastDeep)}, REM ${hm(lastRem)})` : '';
    return {
      ...p,
      status,
      summary:
        `${nightLabel(last.day)} ${hm(lastNight)}${stages}; 7-day average ${hm(avg)} a night${naps ? ' with naps' : ''}${nights.length < 7 ? ` over ${plural(nights.length, 'night')}` : ''} (target ${hoursText(targets.sleep_hours)})` +
        (spread != null ? `; bedtime around ${hhmm(mean(onsets))} ±${Math.round(spread)} min` : '') +
        (tonight ? `; sleep needed tonight ${hoursText(need / 60)}` : ''),
      facts: {
        last_night_min: round(lastNight),
        last_night_date: last.day,
        avg_7d_min: round(avg),
        naps_7d_min: round(naps),
        nights_with_data: nights.length,
        bedtime_avg: onsets.length ? hhmm(mean(onsets)) : null,
        wake_avg: wakes.length ? hhmm(mean(wakes)) : null,
        bedtime_sd_min: round(spread),
        // What tonight asks for: the target, part of the sleep missed this week, and a heavy day.
        ...(tonight ? { need_tonight_min: need, need_from_debt_min: tonight.debt, need_from_strain_min: tonight.strain, lights_out: lightsOut } : {}),
      },
      action,
    };
  }

  // One pillar: the training itself, everyday movement, the fitness they add up to, and what all of
  // it asks of the heart.
  function cardio() {
    const parts = [aerobic(), steps(), fitness(), effort()];
    const known = parts.filter((x) => x.status !== 'no_data');
    // Heart rate that cannot be judged yet is worth a line: it is one setting away from counting.
    const hint = parts[0].hint ?? null;
    if (known.length === 0) return { id: 'cardio', name: 'Cardio', status: 'no_data', summary: hint ?? 'No exercise minutes, steps or VO₂ max received yet.', ...(parts[3].facts.strain_needs ? { facts: parts[3].facts } : {}) };
    const bySeverity = [...known].sort((a, b) => SEVERITY[a.status] - SEVERITY[b.status]);
    return {
      id: 'cardio',
      name: 'Cardio',
      status: bySeverity[0].status,
      summary: [...known.map((x) => x.summary), ...(hint ? [hint] : [])].join('; '),
      parts: Object.fromEntries(parts.map((x) => [x.id, x.status])),
      facts: Object.assign({}, ...known.map((x) => x.facts), parts[3].facts),
      // The advice comes from the measure that is behind, not from one that is fine. With a load well
      // above what someone is used to, more minutes are the wrong advice.
      action: parts[3].action ?? bySeverity.find((x) => x.action && (x.status === 'off_track' || x.status === 'attention'))?.action ?? null,
    };
  }

  // Strain is today, cardio load is seven days against six weeks. Neither is a target to reach: only a
  // load well above the usual one asks for something.
  function effort() {
    const p = { id: 'load' };
    if (!loads.length) {
      // Heart rate arrives but there is no maximum to hold it against.
      const profile = getProfile(db);
      const waiting = !profile.max_hr && !profile.birth_year && db.get('SELECT 1 AS x FROM heart_minutes WHERE day >= ? LIMIT 1', addDays(day, -6));
      return { ...p, status: 'no_data', facts: waiting ? { strain_needs: 'birth_year' } : {} };
    }
    const said = [];
    if (strain.value != null) said.push(`strain ${behind ? `on ${day}` : 'today so far'} ${strain.value}%${strain.lo == null ? '' : ` (target ${strain.lo}–${strain.hi}%)`}`);
    if (load) {
      const place = load.lo == null ? `no usual range yet (${LOAD.leastLong} days of heart rate needed)` : `${load.average < load.lo ? 'below' : load.average > load.hi ? 'above' : 'within'} your usual ${num(load.lo)}–${num(load.hi)}`;
      said.push(`cardio load ${num(load.average)} points a day over 7 days, ${place}`);
    }
    if (!said.length) return { ...p, status: 'no_data', facts: {} };
    const times = load?.ratio == null ? null : load.ratio.toFixed(1);
    return {
      ...p,
      status: load?.level ? ['attention', 'off_track'][load.level - 1] : 'info',
      summary: said.join('; '),
      facts: {
        ...(strain.value == null ? {} : { strain_pct: strain.value, strain_day: day, strain_usual_pct: round(strain.usual), strain_target_low: strain.lo, strain_target_high: strain.hi }),
        ...(load ? { cardio_load_7d: load.average, cardio_load_6w: round(load.usual), cardio_load_ratio: round(load.ratio, 2), cardio_load_usual_low: load.lo, cardio_load_usual_high: load.hi } : {}),
      },
      action: load?.level ? `Cardio: your load of the last 7 days is ${times} times what you are used to. ${load.level === 2 ? 'Rest or walk today, and build up more slowly.' : 'Keep the next days easy.'}` : null,
    };
  }

  function steps() {
    const p = { id: 'steps' };
    const week = nums('steps', -7, -1);
    // The last day the phone reported on is only part of a day.
    const todaySteps = behind ? null : (nums('steps', 0)[0] ?? null);
    if (week.length === 0 && todaySteps == null) return { ...p, status: 'no_data', summary: 'No step data for the last 7 days.' };
    if (week.length === 0) {
      return { ...p, status: 'info', summary: `today so far ${num(todaySteps)} steps (target ${num(targets.steps)} a day), the 7-day average starts after one full day`, facts: { steps_avg_7d: null, steps_today: round(todaySteps), steps_to_go_today: Math.max(0, Math.round(targets.steps - todaySteps)) }, action: null };
    }
    const avg = mean(week);
    const status = avg >= targets.steps ? 'on_track' : avg >= targets.steps * 0.75 ? 'attention' : 'off_track';
    const togo = todaySteps == null ? null : Math.max(0, Math.round(targets.steps - todaySteps));
    return {
      ...p,
      status,
      summary: `7-day average ${num(avg)} steps a day (target ${num(targets.steps)})` + (todaySteps != null ? `, today so far ${num(todaySteps)}` : ''),
      facts: { steps_avg_7d: round(avg), steps_today: round(todaySteps), steps_to_go_today: togo },
      action:
        togo > 0
          ? `Cardio: ${num(togo)} steps to go today (about ${Math.ceil(togo / 100)} min of walking). 7-day average is ${num(avg)} of ${num(targets.steps)}.`
          : null,
    };
  }

  function aerobic() {
    const p = { id: 'aerobic' };
    // Two ways to count the same thing: the device's own exercise minutes, or minutes Hale
    // counts from heart rate, which mean the same on every device. Heart rate is used when
    // the user asked for it, or when no device minutes arrived this week: a wearable without
    // them, or the week after changing to one. Looking back further would keep counting on a
    // device that is in a drawer.
    const wanted = getProfile(db).exercise_minutes_from;
    const hasDevice = nums('exercise_min', -29).length > 0;
    const hasHeart = nums('intensity_min', -29).length > 0;
    const fromHeart = hasHeart && (wanted === 'heart_rate' || (wanted === 'auto' && nums('exercise_min', -6).length === 0));
    if (!fromHeart && !hasDevice) {
      // Heart rate arrives but cannot be judged without a maximum to compare it with.
      const waiting = !hasHeart && wanted !== 'device' && db.get("SELECT 1 AS x FROM samples WHERE metric = 'heart_rate' AND day >= ? LIMIT 1", addDays(day, -29));
      return {
        ...p,
        status: 'no_data',
        summary: 'No exercise minutes in the last 30 days.',
        ...(waiting ? { hint: 'no exercise minutes yet: heart rate arrives, and with a birth year or a maximum heart rate (node hale profile) active minutes are counted from it' } : {}),
      };
    }
    const minutes = fromHeart ? 'intensity_min' : 'exercise_min';
    const what = fromHeart ? 'exercise minutes (counted from heart rate)' : 'exercise minutes';
    const goal = targets.aerobic_min_week;
    const rolling = nums(minutes, -6).reduce((a, b) => a + b, 0);
    const wtd = nums(minutes, monday, 0, asked).reduce((a, b) => a + b, 0);
    const status = rolling >= goal ? 'on_track' : rolling >= goal * 0.6 ? 'attention' : 'off_track';
    const remaining = Math.max(0, Math.round(goal - wtd));
    // One count everywhere: the target is held against the last seven days, so what is left is too.
    // The calendar week stays in the facts, for whoever asks about it.
    const short = goal - Math.round(rolling);
    return {
      ...p,
      status,
      summary: `${num(rolling)} ${what} in ${last7} (target ${num(goal)} in 7 days)`,
      facts: {
        exercise_min_7d: round(rolling),
        exercise_min_this_week: round(wtd),
        exercise_min_to_go_this_week: remaining,
        days_left_in_week: daysLeft,
        ...(fromHeart ? { exercise_min_from: 'heart_rate' } : {}),
      },
      action:
        short > 0
          ? `Cardio: ${num(short)} exercise minutes to go. ${num(rolling)} of ${num(goal)} in ${last7}.`
          : null,
    };
  }

  function strength() {
    const p = { id: 'strength', name: 'Strength' };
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
        `${plural(rolling, 'strength day')} in ${last7} (target ${goal} in 7 days)` +
        (since == null ? '; no strength session on record' : since === 0 ? '; trained today' : `; last session ${stopped ? 'on record ' : ''}${plural(since, 'day')} ago`),
      facts: { last_7d_days: rolling, week_to_date_days: wtd, days_since_last: since, remaining_this_week: remaining },
      action:
        rolling < goal
          ? `Strength: plan ${plural(goal - rolling, 'strength session')}. ${rolling} of ${plural(goal, 'strength day')} in ${last7}` +
            (since != null && since > 0 ? `; the last one was ${plural(since, 'day')} ago.` : '.')
          : null,
    };
  }

  function fitness() {
    const p = { id: 'fitness' };
    const recent = vals('vo2max', -179);
    if (recent.length === 0) return { ...p, status: 'no_data', summary: 'No VO₂ max estimate in the last 180 days.' };
    const latest = recent[recent.length - 1];
    const measured = latest.day === day ? '' : ` on ${latest.day}`;
    const now30 = mean(nums('vo2max', -29));
    const before = mean(nums('vo2max', -149, -60));
    if (now30 == null || before == null) {
      return { ...p, status: 'info', summary: `VO₂ max ${latest.value.toFixed(1)} ml/kg/min${measured}, no trend yet`, facts: { vo2max: round(latest.value, 1), vo2max_measured: latest.day, vo2max_change_pct: null } };
    }
    const pct = ((now30 - before) / before) * 100;
    const status = pct >= -3 ? 'on_track' : pct >= -7 ? 'attention' : 'off_track';
    return {
      ...p,
      status,
      summary: `VO₂ max ${latest.value.toFixed(1)} ml/kg/min${measured} (30-day average ${signed(pct, 1)}% vs two to five months ago)`,
      facts: { vo2max: round(latest.value, 1), vo2max_measured: latest.day, vo2max_avg_30d: round(now30, 1), vo2max_avg_2_to_5_months_ago: round(before, 1), vo2max_change_pct: round(pct, 1) },
      action:
        status === 'on_track'
          ? null
          : `Cardio: VO₂ max is down ${Math.abs(pct).toFixed(1)}% versus two to five months ago. Protect one hard interval session and two easy aerobic sessions each week.`,
    };
  }

  // The body in the morning: HRV and resting heart rate as measured during last night's sleep,
  // against the person's own last 60 days. Without a night to go by (a watch that is off at night)
  // the average of seven days is held against that baseline instead.
  function recovery() {
    const p = { id: 'recovery', name: 'Recovery' };
    // HRV comes in two kinds that cannot be compared, SDNN and RMSSD; which one a person has
    // depends on the device. The pillar follows the kind this week's readings are of, and
    // compares it with the baseline of that same kind only.
    const rmssd = nums('hrv_rmssd', -6).length > nums('hrv', -6).length;
    const kind = rmssd ? 'hrv_rmssd' : 'hrv';
    const other = rmssd ? 'hrv' : 'hrv_rmssd';
    const hrv = measure(kind);
    const rhr = measure('resting_hr');
    if (!hrv && !rhr) return { ...p, status: 'no_data', summary: 'No HRV or resting heart rate in the last 7 days.' };

    const parts = [];
    if (hrv) parts.push(hrv.text((v, base) => `${signed(((v - base) / base) * 100)}%`));
    // The baseline of the other kind says nothing about these numbers.
    const restarted = hrv && hrv.base == null && !hrv.night?.restart && nums(other, -66, -7).length >= NIGHTS.least;
    if (restarted) parts.push(`HRV now arrives as ${rmssd ? 'RMSSD' : 'SDNN'}, which cannot be compared with the earlier ${rmssd ? 'SDNN' : 'RMSSD'}, so its baseline starts again (${hrv.days} of ${NIGHTS.least} days)`);
    if (rhr) parts.push(rhr.text((v, base) => signed(v - base)));

    // The rest of what a night shows is worth a word only when it is far from usual: often the
    // first sign of being ill.
    const signs = ['respiratory_rate', 'wrist_temperature', 'spo2'].map((code) => [code, newestNight(db, code, day)]).filter(([, n]) => n?.level === 2 && n.day === day);
    const rangeText = (code, n) => `${writerFor(metric(code))(n.lo)}–${writerFor(metric(code))(n.hi)}`;
    const valueText = (code, v) => withUnit(writerFor(metric(code))(v), metric(code).unit);
    for (const [code, n] of signs) parts.push(`${metricInText(code)} ${nightLabel(n.day)} ${valueText(code, n.v)}, ${n.place} your usual ${rangeText(code, n)}`);

    // Only a night that is over last night says something about today.
    const judged = [hrv, rhr].filter((m) => m && m.base != null && (!m.night || m.night.day === day));
    const levels = [...judged.map((m) => m.level), ...signs.map(() => 1)];
    const top = Math.max(0, ...levels);
    const status = levels.length ? ['on_track', 'attention', 'off_track'][top] : 'info';
    if (!levels.length && !judged.length) {
      // Another device since: said once, so nobody takes the missing verdict for missing data.
      const switched = [hrv, rhr].map((m) => m?.night?.restart ?? m?.restart).find(Boolean);
      if (switched) parts.push(`the usual ranges start again from the switch to ${switched.name} on ${switched.day}, because two devices measure these differently`);
      else if ([hrv, rhr].every((m) => !m || m.base == null)) parts.push(`baseline needs ${NIGHTS.least}+ ${[hrv, rhr].some((m) => m?.night) ? 'nights' : 'days'} of history`);
      else parts.push('last night was not measured, so there is no verdict for today');
    }

    const off = [
      ...judged.filter((m) => m.night && m.level > 0).map((m) => `${metricInText(m.code)} was ${valueText(m.code, m.night.v)}, ${m.night.place} your usual ${rangeText(m.code, m.night)}`),
      ...signs.map(([code, n]) => `${metricInText(code)} was ${valueText(code, n.v)}, ${n.place} your usual ${rangeText(code, n)}`),
    ];
    const why = off.length ? `last night's ${off.join('; ')}.` : top === 2 ? 'HRV or resting heart rate is far from your baseline.' : 'slightly below your baseline.';
    // Better than usual: one of the two is on the good side of its range, and nothing on the other.
    const better = (hrv?.night?.day === day && hrv.night.place === 'above') || (rhr?.night?.day === day && rhr.night.place === 'below');
    return {
      ...p,
      night: { info: null, off_track: 'poor', attention: 'low', on_track: better ? 'good' : 'usual' }[status],
      status,
      summary: parts.join('; '),
      facts: {
        ...nightFacts('hrv', '_ms', hrv),
        hrv_7d_ms: round(hrv?.average),
        hrv_baseline_ms: round(hrv?.base),
        hrv_change_pct: hrv?.base ? round(((hrv.v - hrv.base) / hrv.base) * 100) : null,
        ...nightFacts('resting_hr', '', rhr),
        resting_hr_7d: round(rhr?.average),
        resting_hr_baseline: round(rhr?.base),
        resting_hr_delta: rhr?.base ? round(rhr.v - rhr.base, 1) : null,
        ...(rmssd ? { hrv_kind: 'rmssd' } : {}),
        // The one of the two that says most today: HRV, unless resting heart rate is further off.
        led_by: !hrv || (rhr && rhr.level > hrv.level) ? 'resting_hr' : kind,
      },
      action:
        status === 'off_track'
          ? `Recovery: ${why} Keep today easy (walking, mobility) and prioritize sleep tonight.`
          : status === 'attention'
            ? `Recovery: ${why} Train as planned but skip extra intensity today.`
            : null,
    };

    // One of the two measures: the value that is judged, its average, its baseline, how far off it
    // is (level 0 to 2), and the words for it.
    function measure(code) {
      const average = mean(nums(code, -6));
      if (average == null) return null;
      const name = metricInText(code);
      const night = newestNight(db, code, day);
      if (night) {
        const range = night.lo == null ? `, no usual range yet (${night.nights} of ${NIGHTS.least} nights)` : `, ${night.place === 'in' ? 'within' : night.place} your usual ${writerFor(metric(code))(night.lo)}–${writerFor(metric(code))(night.hi)}`;
        return {
          code, night, average: night.average, v: night.v, base: night.middle, days: night.nights, level: night.day === day ? night.level : 0,
          text: () => `${name} ${nightLabel(night.day)} ${withUnit(writerFor(metric(code))(night.v), metric(code).unit)}${range} (7-day average ${writerFor(metric(code))(night.average)})`,
        };
      }
      const restart = restartOf(db, code, day);
      const before = vals(code, -66, -7).filter((r) => !restart || r.day >= restart.day).map((r) => r.value);
      const base = before.length >= NIGHTS.least ? mean(before) : null;
      const level = base == null ? 0 : code === 'resting_hr' ? step(average - base, 3, 6) : step(((base - average) / base) * 100, 10, 20);
      return {
        code, night: null, average, v: average, base, days: before.length, level, restart: base == null ? restart : null,
        text: (change) => `${name} 7-day average ${withUnit(writerFor(metric(code))(average), metric(code).unit)}${base == null ? '' : ` (${change(average, base)} vs 60-day baseline ${Math.round(base)})`}`,
      };
    }
  }
}

const step = (moved, some, much) => (moved >= much ? 2 : moved >= some ? 1 : 0);

// A night in the facts: its value, the day it ended on, the usual range and where it is in that.
function nightFacts(name, unit, m) {
  if (!m?.night) return {};
  const { v, day, lo, hi, place } = m.night;
  return {
    [`${name}_last_night${unit}`]: v,
    [`${name}_last_night_date`]: day,
    [`${name}_usual_low${unit}`]: lo,
    [`${name}_usual_high${unit}`]: hi,
    [`${name}_vs_usual`]: place === 'in' ? 'normal' : place,
  };
}

function renderText(b) {
  const hours = b.hours_since_sync;
  const sync =
    b.last_sync == null
      ? 'never synced'
      : `last sync ${hours < 1 ? 'less than an hour' : hours < 48 ? `${Math.round(hours)}h` : `${Math.round(hours / 24)} days`} ago`;
  const out = [`Longevity briefing for ${b.weekday} ${b.date} (${sync})`];
  if (b.last_sync == null) out.push('WARNING: no data yet. Ask the user to open the Olna app on their iPhone to sync.');
  else if (b.stopped) {
    out.push(`WARNING: no data since ${weekdayName(b.as_of)} ${b.as_of}. The numbers below describe that day, not today. Ask the user to open the Olna app on their iPhone to sync.`);
  } else if (b.note) out.push(`Note: ${b.note}`);
  out.push('', 'FOCUS TODAY');
  b.focus.forEach((f, i) => out.push(`${i + 1}. ${f}`));
  out.push('', 'PILLARS');
  for (const p of b.pillars) out.push(`[${LABEL[p.status]}] ${p.name}: ${p.summary}`);
  return out.join('\n');
}
