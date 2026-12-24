// The complete set of things this server cares about. Everything else in
// Apple Health is deliberately ignored.
//
// kind: sum  -> additive over the day, de-duplicated across overlapping sources
//       avg  -> mean of the day's readings
//       last -> most recent reading of the day
export const METRICS = {
  steps: { kind: 'sum', hk: 'HKQuantityTypeIdentifierStepCount', unit: 'count', integer: true, decimals: 0 },
  exercise_min: { kind: 'sum', hk: 'HKQuantityTypeIdentifierAppleExerciseTime', unit: 'min', integer: true, decimals: 0 },
  resting_hr: { kind: 'avg', hk: 'HKQuantityTypeIdentifierRestingHeartRate', unit: 'bpm', decimals: 0 },
  hrv: { kind: 'avg', hk: 'HKQuantityTypeIdentifierHeartRateVariabilitySDNN', unit: 'ms', decimals: 0 },
  // HRV measured as RMSSD. A different number from SDNN, kept as its own metric with its own baseline.
  hrv_rmssd: { kind: 'avg', hk: 'HKQuantityTypeIdentifierHeartRateVariabilityRMSSD', unit: 'ms', decimals: 0 },
  vo2max: { kind: 'last', hk: 'HKQuantityTypeIdentifierVO2Max', unit: 'ml/kg/min', decimals: 1 },
  weight: { kind: 'last', hk: 'HKQuantityTypeIdentifierBodyMass', unit: 'kg', decimals: 1 },
  body_fat: { kind: 'last', hk: 'HKQuantityTypeIdentifierBodyFatPercentage', unit: '%', decimals: 1 },
  waist: { kind: 'last', hk: 'HKQuantityTypeIdentifierWaistCircumference', unit: 'cm', decimals: 1 },
  sleep: { kind: 'sleep', hk: 'HKCategoryTypeIdentifierSleepAnalysis' },
};

// Per-day values derived from sleep samples. onset/wake are minutes relative
// to local midnight of the wake-up day (onset is negative before midnight).
export const SLEEP_DAILY = ['sleep_min', 'sleep_deep_min', 'sleep_rem_min', 'sleep_awake_min', 'sleep_onset', 'sleep_wake'];

// Kinds that say most when they are measured asleep, and the readings their night value comes
// from. Resting heart rate is the average heart rate during sleep, on every device alike.
export const NIGHT_VALUES = {
  resting_hr: 'heart_rate',
  hrv: 'hrv',
  hrv_rmssd: 'hrv_rmssd',
  respiratory_rate: 'respiratory_rate',
  spo2: 'spo2',
  wrist_temperature: 'wrist_temperature',
};

// Per-day values derived from heart rate (see intensity.js).
export const INTENSITY_DAILY = ['intensity_min', 'intensity_vigorous_min'];

// Kinds that are worked out from the heart rate of a whole day and are never received (load.js).
export const LOAD_TYPES = [
  { code: 'strain', unit: '%', agg: 'avg', category: 'activity' },
  { code: 'cardio_load', unit: 'points', agg: 'sum', category: 'activity' },
];

export const DAILY_METRICS = [
  ...Object.keys(METRICS).filter((m) => METRICS[m].kind !== 'sleep'),
  ...SLEEP_DAILY,
  ...INTENSITY_DAILY,
];

export const HK_TO_METRIC = Object.fromEntries(Object.entries(METRICS).map(([k, v]) => [v.hk, k]));

export const SLEEP_STAGE = { inbed: 0, asleep: 1, awake: 2, core: 3, deep: 4, rem: 5 };

// Accepts HealthKit identifiers, English Shortcuts labels and Dutch labels.
export function sleepStage(raw) {
  if (typeof raw === 'number' && raw >= 0 && raw <= 5) return raw;
  const s = String(raw).toLowerCase().replace(/hkcategoryvaluesleepanalysis/, '');
  if (/^[0-5]$/.test(s.trim())) return Number(s);
  if (/deep|diep/.test(s)) return SLEEP_STAGE.deep;
  if (/rem/.test(s)) return SLEEP_STAGE.rem;
  if (/core|kern/.test(s)) return SLEEP_STAGE.core;
  if (/awake|wakker/.test(s)) return SLEEP_STAGE.awake;
  if (/in ?bed/.test(s)) return SLEEP_STAGE.inbed;
  if (/asleep|slaap|sleep|unspecified/.test(s)) return SLEEP_STAGE.asleep;
  return null;
}

export function isStrength(type) {
  return /strength|kracht|core ?training|weight ?(lift|train)|gewicht/i.test(type);
}

export function normalizeWorkoutType(raw) {
  return String(raw)
    .replace(/^HKWorkoutActivityType/, '')
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .trim()
    .slice(0, 60);
}

// Converts a reading to the canonical unit of its metric.
export function toCanonical(metric, value, unit) {
  const u = (unit || '').toLowerCase();
  if (metric === 'weight') {
    if (u === 'lb' || u === 'lbs') return value * 0.45359237;
    if (u === 'st') return value * 6.35029318;
    if (u === 'g') return value / 1000;
  }
  if (metric === 'waist') {
    if (u === 'in') return value * 2.54;
    if (u === 'm') return value * 100;
    if (u === 'mm') return value / 10;
  }
  if (metric === 'body_fat' && value <= 1) return value * 100;
  if (metric === 'exercise_min') {
    if (u === 's' || u === 'sec') return value / 60;
    if (u === 'hr' || u === 'h') return value * 60;
  }
  return value;
}
