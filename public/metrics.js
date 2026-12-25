// How every kind of reading is told: its name, its unit, how precisely it is written, and which
// number stands for it. The server reads this file as well, so an agent, another app and the page
// all say the same about the same thing. Nothing here touches the page or the database.
import { DAY, mean } from './trend.js';

export const num = (n, digits = 0) => (Number(Number(n).toFixed(digits)) + 0).toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits });
export const hm = (min) => `${Math.floor(Math.round(min) / 60)}h${String(Math.round(min) % 60).padStart(2, '0')}`;
// A target in hours: "7h", "7h30".
export const hoursText = (hours) => hm(hours * 60).replace(/h00$/, 'h');

// code: [name, unit, decimals, more]. The unit is the one on the screen; the server keeps its own.
//   scale   from the server's unit to the one on the screen
//   exact   decimals in the server's unit, when that is another one
//   lead    which number stands for the kind, when it is not the one its sort has (see leadOf)
//   signed  a difference, written with its sign
//   trend   drawn as its seven-day average, with every reading as a dot: a day says little
const TOTAL = { lead: 'total' };
const TREND = { trend: true };
const KM = { scale: 1 / 1000, exact: 0 };
const KMH = { scale: 3.6, exact: 2 };
const METRICS = {
  sleep: ['Sleep', '', 0, { lead: 'average' }],
  sleep_min: ['Sleep', 'min', 0],
  sleep_night_min: ['Sleep in the night', 'min', 0],
  sleep_deep_min: ['Deep sleep', 'min', 0],
  sleep_rem_min: ['REM sleep', 'min', 0],
  sleep_core_min: ['Core sleep', 'min', 0],
  sleep_awake_min: ['Awake in the night', 'min', 0],
  sleep_nap_min: ['Naps', 'min', 0],
  sleep_onset: ['Fell asleep', '', 0],
  sleep_wake: ['Woke up', '', 0],
  intensity_min: ['Active minutes from heart rate', 'min', 0, TOTAL],
  intensity_vigorous_min: ['Vigorous minutes from heart rate', 'min', 0, TOTAL],
  strain: ['Strain', '%', 0, { adds: true, lead: 'latest' }],
  cardio_load: ['Cardio load', 'points', 0, { load: true }],
  steps: ['Steps', 'steps', 0],
  exercise_min: ['Exercise minutes', 'min', 0, TOTAL],
  resting_hr: ['Resting heart rate', 'bpm', 0],
  hrv: ['HRV', 'ms', 0],
  hrv_rmssd: ['HRV (RMSSD)', 'ms', 0],
  vo2max: ['VO₂ max', 'ml/kg/min', 1],
  weight: ['Weight', 'kg', 1, TREND],
  body_fat: ['Body fat', '%', 1, TREND],
  waist: ['Waist', 'cm', 1],

  heart_rate: ['Heart rate', 'bpm', 0],
  walking_hr: ['Walking heart rate', 'bpm', 0],
  hr_recovery_1min: ['Heart rate recovery', 'bpm', 0],
  blood_pressure_systolic: ['Blood pressure, systolic', 'mmHg', 0],
  blood_pressure_diastolic: ['Blood pressure, diastolic', 'mmHg', 0],

  spo2: ['Blood oxygen', '%', 1],
  respiratory_rate: ['Breathing rate', 'breaths/min', 1],
  blood_glucose: ['Blood glucose', 'mmol/L', 1],

  height: ['Height', 'cm', 1],
  bmi: ['BMI', '', 1],
  lean_mass: ['Lean mass', 'kg', 1, TREND],
  body_temperature: ['Body temperature', '°C', 1, { lead: 'latest' }],
  wrist_temperature: ['Wrist temperature', '°C', 1],
  skin_temperature_delta: ['Skin temperature change', '°C', 1, { signed: true }],

  active_energy: ['Active energy', 'kcal', 0],
  basal_energy: ['Resting energy', 'kcal', 0],
  stand_min: ['Stand minutes', 'min', 0],
  move_min: ['Move minutes', 'min', 0],
  active_zone_min: ['Active zone minutes', 'min', 0, TOTAL],
  flights: ['Floors climbed', 'floors', 0],
  distance_walk_run: ['Walking and running distance', 'km', 1, KM],
  distance_cycling: ['Cycling distance', 'km', 1, { ...KM, ...TOTAL }],
  distance_swimming: ['Swimming distance', 'm', 0, TOTAL],
  swim_strokes: ['Swimming strokes', 'strokes', 0, TOTAL],
  daylight_min: ['Time in daylight', 'min', 0],
  physical_effort: ['Physical effort', 'MET', 1],

  walking_speed: ['Walking speed', 'km/h', 1, KMH],
  walking_step_length: ['Step length', 'cm', 0],
  walking_asymmetry: ['Walking asymmetry', '%', 1],
  walking_double_support: ['Double support time', '%', 1],
  walking_steadiness: ['Walking steadiness', '%', 1],
  stair_ascent_speed: ['Stair speed, up', 'm/s', 2],
  stair_descent_speed: ['Stair speed, down', 'm/s', 2],
  six_minute_walk: ['Six-minute walk', 'm', 0],
  running_speed: ['Running speed', 'km/h', 1, KMH],
  running_power: ['Running power', 'W', 0],
  running_stride_length: ['Running stride length', 'm', 2],
  running_vertical_oscillation: ['Running vertical oscillation', 'cm', 1],
  running_ground_contact: ['Running ground contact time', 'ms', 0],

  cycling_power: ['Cycling power', 'W', 0],
  cycling_cadence: ['Cycling cadence', 'rpm', 0],
  cycling_speed: ['Cycling speed', 'km/h', 1, KMH],
  cycling_ftp: ['Cycling threshold power', 'W', 0],

  environmental_audio: ['Surrounding sound', 'dB', 0],
  headphone_audio: ['Headphone sound', 'dB', 0],
  uv_exposure: ['UV index', '', 0],

  mindful_min: ['Mindful minutes', 'min', 0, TOTAL],

  dietary_energy: ['Energy eaten', 'kcal', 0],
  dietary_protein: ['Protein', 'g', 0],
  dietary_carbs: ['Carbs', 'g', 0],
  dietary_fat: ['Fat', 'g', 0],
  dietary_fiber: ['Fiber', 'g', 0],
  dietary_sugar: ['Sugar', 'g', 0],
  dietary_sodium: ['Sodium', 'mg', 0],
  dietary_caffeine: ['Caffeine', 'mg', 0],
  dietary_water: ['Water', 'ml', 0],
  alcoholic_drinks: ['Alcoholic drinks', 'drinks', 1, TOTAL],
};

// A kind that is not listed gets its code with spaces and a capital.
export const metricName = (code) => METRICS[code]?.[0] || code.replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase());
// A name inside a sentence: "heart rate", but "HRV" and "VO₂ max" keep their capitals.
export const metricInText = (code) => (/^.[a-z]/.test(metricName(code)) ? metricName(code).replace(/^./, (c) => c.toLowerCase()) : metricName(code));

const OTHER_UNITS = { count: '', index: '', degC: '°C', 'kg/m2': '' };
const WHOLE = new Set(['count', 'bpm', 'ms', 'min', 'kcal', 'W', 'rpm', 'mmHg', 'dB']);

// One kind, ready to write values of. `agg` is how its readings add up to a day (sum, avg, last…).
export function metric(code, { unit = '', agg = 'avg' } = {}) {
  const [name, shown, digits, more = {}] = METRICS[code] || [metricName(code), OTHER_UNITS[unit] ?? unit, WHOLE.has(unit) ? 0 : null];
  return { code, name, unit: shown, digits, scale: 1, adds: agg === 'sum', lead: agg === 'sum' || agg === 'avg' ? 'average' : 'latest', exact: digits ?? 2, ...more };
}

// As many decimals for every value of a kind, so 57 is never 57.0 a day later. For a kind nobody
// listed the size of its values decides, once for all of them.
export function writerFor(m, values = []) {
  const top = Math.max(0, ...values.filter((v) => v != null).map(Math.abs));
  const digits = m.digits ?? (top < 1 ? 2 : 1);
  const write = (v) => {
    if (v == null) return '–';
    const text = num(v, digits);
    return m.signed && Number(v.toFixed(digits)) > 0 ? `+${text}` : text.replace('-', '−');
  };
  return Object.assign(write, { digits });
}
export const withUnit = (text, unit) => (!unit ? text : unit === '%' ? `${text}%` : `${text} ${unit}`);

// What is measured asleep is held against the nights before it: this many days back, and no verdict
// before there are this many nights.
export const NIGHTS = { span: 60, least: 14 };

// The kinds two devices measure differently enough that a new one is not held against the old
// one's numbers: after a switch of device (src/switches.js) what was usual starts again.
export const RESTARTS = ['resting_hr', 'hrv', 'hrv_rmssd', 'respiratory_rate', 'spo2', 'wrist_temperature', 'heart_rate', 'vo2max'];

// Strain is held against this many days before today, once there are enough of them; the target for
// today reaches this far to either side.
export const STRAIN = { span: 14, least: 7, reach: 10 };

// Cardio load: the days that are weighed, the days they are held against, how many of each it
// takes, and the share of the longer one that is usual. Below low the body gets less than it is used
// to, above high clearly more, at double twice as much. They are the limits training watches use for
// this ratio. What it says about injuries is disputed, so nothing here speaks of risk.
export const LOAD = { short: 7, long: 42, leastShort: 4, leastLong: 14, low: 0.8, high: 1.5, double: 2 };

// Both averages on a day, and the range around the longer one. points: { t, v } per day.
export function loadRange(points, t) {
  const upTo = (days) => points.filter((p) => p.v != null && p.t <= t && p.t > t - days * DAY).map((p) => p.v);
  const [week, weeks] = [upTo(LOAD.short), upTo(LOAD.long)];
  const usual = weeks.length >= LOAD.leastLong ? mean(weeks) : null;
  return { t, average: week.length >= LOAD.leastShort ? mean(week) : null, usual, lo: usual == null ? null : LOAD.low * usual, hi: usual == null ? null : LOAD.high * usual };
}

// ------------------------------------------- the number that stands for a kind

// What goes up and down, and what adds up every day, is told by its average over the last seven
// days; training and other things done now and then by their total in those days; what is measured
// now and then by the latest value. A day that is still going on does not count in an average of
// what adds up, so that average is of the seven days before it. The briefing counts the same way.
//   points  one value per day: { t, v }
//   end     the last day with data
// Gives { v, period: 'average_7d' | 'total_7d' | 'latest', t }, t the day of a latest value. What is
// measured asleep has the period 'night' instead (nightLead).
export function leadOf(m, points, end) {
  const known = points.filter((p) => p.v != null && p.t <= end);
  const between = (from, to) => known.filter((p) => p.t >= end + from * DAY && p.t <= end + to * DAY).map((p) => p.v);
  if (m.lead === 'total') {
    const week = between(-6, 0);
    if (week.length) return { v: week.reduce((sum, v) => sum + v, 0), period: 'total_7d' };
  }
  if (m.lead === 'average') {
    const week = m.adds ? between(-7, -1) : between(-6, 0);
    if (week.length) return { v: mean(week), period: 'average_7d' };
  }
  const last = known.at(-1);
  return last ? { v: last.v, period: 'latest', t: last.t } : null;
}

// The same number where the briefing has it: the pillars. A tile, the chart behind it and an agent
// all get this one, so they cannot disagree.
const average = (v) => (v == null ? null : { v, period: 'average_7d' });
// The newest night: its value, the day it ended on, and what was usual.
export const nightLead = (v, day, low, high) => (v == null ? null : { v, period: 'night', t: Date.parse(day), ...(low == null ? {} : { usual: { lo: low, hi: high } }) });
const hrvLead = (f) => nightLead(f.hrv_last_night_ms, f.hrv_last_night_date, f.hrv_usual_low_ms, f.hrv_usual_high_ms) || average(f.hrv_7d_ms);
const PILLAR_FACTS = {
  sleep: (f) => nightLead(f.last_night_min, f.last_night_date),
  exercise_min: (f) => (f.exercise_min_7d == null ? null : { v: f.exercise_min_7d, period: 'total_7d' }),
  steps: (f, today) => average(f.steps_avg_7d) || (f.steps_today == null ? null : { v: f.steps_today, period: 'latest', t: today }),
  vo2max: (f) => (f.vo2max == null ? null : { v: f.vo2max, period: 'latest', t: Date.parse(f.vo2max_measured) }),
  hrv: (f) => (f.hrv_kind === 'rmssd' ? null : hrvLead(f)),
  hrv_rmssd: (f) => (f.hrv_kind === 'rmssd' ? hrvLead(f) : null),
  // The target of a day is a range, and holds for that day only.
  strain: (f) => (f.strain_pct == null ? null : { v: f.strain_pct, period: 'latest', t: Date.parse(f.strain_day), ...(f.strain_target_low == null ? {} : { aim: { lo: f.strain_target_low, hi: f.strain_target_high } }) }),
  cardio_load: (f) => (f.cardio_load_7d == null ? null : { ...average(f.cardio_load_7d), ...(f.cardio_load_usual_low == null ? {} : { usual: { lo: f.cardio_load_usual_low, hi: f.cardio_load_usual_high } }) }),
  resting_hr: (f) => nightLead(f.resting_hr_last_night, f.resting_hr_last_night_date, f.resting_hr_usual_low, f.resting_hr_usual_high) || average(f.resting_hr_7d),
};
export const PILLAR_KINDS = Object.keys(PILLAR_FACTS);
export function pillarLead(code, briefing) {
  const facts = Object.assign({}, ...briefing.pillars.map((p) => (p.status === 'no_data' ? {} : p.facts)));
  return PILLAR_FACTS[code]?.(facts, Date.parse(briefing.date)) || null;
}
// Exercise minutes are counted from heart rate where no device gives them.
export const minutesFromHeart = (briefing) => briefing.pillars.some((p) => p.facts?.exercise_min_from === 'heart_rate');

// The targets that are about one kind of reading. `week` is a target for seven days, not for one.
export function goalOf(code, targets) {
  if (code === 'sleep') return { v: targets.sleep_hours * 60, text: hoursText(targets.sleep_hours) };
  if (code === 'steps') return { v: targets.steps, text: num(targets.steps) };
  if (code === 'exercise_min') return { v: targets.aerobic_min_week, text: num(targets.aerobic_min_week), week: true };
  return null;
}
