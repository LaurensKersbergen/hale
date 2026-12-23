// Every kind of reading Hale knows by name. The list is open: a reading of a kind that is not
// here is stored as well, and its kind is added to metric_types the first time it arrives.
//
// One code has one meaning and one unit, whatever device measured it. That is why SDNN and
// RMSSD are two kinds of HRV here and not one: the numbers cannot be compared.
//
// agg says how the readings of a day become one day value:
//   sum -> additive (steps, energy); avg -> mean; max / min; last -> most recent reading.
// Percentages are always on a 0-100 scale.

const T = (code, unit, agg, category, hk) => ({ code, unit, agg, category, hk });
const Q = 'HKQuantityTypeIdentifier';
const C = 'HKCategoryTypeIdentifier';

export const KNOWN_TYPES = [
  // The nine the briefing is built on (see metrics.js for how they are aggregated).
  T('steps', 'count', 'sum', 'activity', `${Q}StepCount`),
  T('exercise_min', 'min', 'sum', 'activity', `${Q}AppleExerciseTime`),
  T('resting_hr', 'bpm', 'avg', 'heart', `${Q}RestingHeartRate`),
  T('hrv', 'ms', 'avg', 'heart', `${Q}HeartRateVariabilitySDNN`),
  T('vo2max', 'ml/kg/min', 'last', 'fitness', `${Q}VO2Max`),
  T('weight', 'kg', 'last', 'body', `${Q}BodyMass`),
  T('body_fat', '%', 'last', 'body', `${Q}BodyFatPercentage`),
  T('waist', 'cm', 'last', 'body', `${Q}WaistCircumference`),
  T('sleep', 'stage', 'last', 'sleep', `${C}SleepAnalysis`),

  // Heart
  T('heart_rate', 'bpm', 'avg', 'heart', `${Q}HeartRate`),
  T('walking_hr', 'bpm', 'avg', 'heart', `${Q}WalkingHeartRateAverage`),
  T('hrv_rmssd', 'ms', 'avg', 'heart', `${Q}HeartRateVariabilityRMSSD`),
  T('hr_recovery_1min', 'bpm', 'last', 'heart', `${Q}HeartRateRecoveryOneMinute`),
  T('blood_pressure_systolic', 'mmHg', 'avg', 'heart', `${Q}BloodPressureSystolic`),
  T('blood_pressure_diastolic', 'mmHg', 'avg', 'heart', `${Q}BloodPressureDiastolic`),

  // Blood and breathing
  T('spo2', '%', 'avg', 'respiratory', `${Q}OxygenSaturation`),
  T('respiratory_rate', '/min', 'avg', 'respiratory', `${Q}RespiratoryRate`),
  T('blood_glucose', 'mmol/L', 'avg', 'blood', `${Q}BloodGlucose`),

  // Body
  T('height', 'cm', 'last', 'body', `${Q}Height`),
  T('bmi', 'kg/m2', 'last', 'body', `${Q}BodyMassIndex`),
  T('lean_mass', 'kg', 'last', 'body', `${Q}LeanBodyMass`),
  T('body_temperature', 'degC', 'avg', 'body', `${Q}BodyTemperature`),
  T('wrist_temperature', 'degC', 'avg', 'body', `${Q}AppleSleepingWristTemperature`),
  T('skin_temperature_delta', 'degC', 'avg', 'body', null),

  // Activity
  T('active_energy', 'kcal', 'sum', 'activity', `${Q}ActiveEnergyBurned`),
  T('basal_energy', 'kcal', 'sum', 'activity', `${Q}BasalEnergyBurned`),
  T('stand_min', 'min', 'sum', 'activity', `${Q}AppleStandTime`),
  T('move_min', 'min', 'sum', 'activity', `${Q}AppleMoveTime`),
  T('active_zone_min', 'min', 'sum', 'activity', null),
  T('flights', 'count', 'sum', 'activity', `${Q}FlightsClimbed`),
  T('distance_walk_run', 'm', 'sum', 'activity', `${Q}DistanceWalkingRunning`),
  T('distance_cycling', 'm', 'sum', 'activity', `${Q}DistanceCycling`),
  T('distance_swimming', 'm', 'sum', 'activity', `${Q}DistanceSwimming`),
  T('swim_strokes', 'count', 'sum', 'activity', `${Q}SwimmingStrokeCount`),
  T('daylight_min', 'min', 'sum', 'activity', `${Q}TimeInDaylight`),
  T('physical_effort', 'kcal/hr/kg', 'avg', 'activity', `${Q}PhysicalEffort`),

  // Walking and running
  T('walking_speed', 'm/s', 'avg', 'mobility', `${Q}WalkingSpeed`),
  T('walking_step_length', 'cm', 'avg', 'mobility', `${Q}WalkingStepLength`),
  T('walking_asymmetry', '%', 'avg', 'mobility', `${Q}WalkingAsymmetryPercentage`),
  T('walking_double_support', '%', 'avg', 'mobility', `${Q}WalkingDoubleSupportPercentage`),
  T('walking_steadiness', '%', 'avg', 'mobility', `${Q}AppleWalkingSteadiness`),
  T('stair_ascent_speed', 'm/s', 'avg', 'mobility', `${Q}StairAscentSpeed`),
  T('stair_descent_speed', 'm/s', 'avg', 'mobility', `${Q}StairDescentSpeed`),
  T('six_minute_walk', 'm', 'last', 'mobility', `${Q}SixMinuteWalkTestDistance`),
  T('running_speed', 'm/s', 'avg', 'running', `${Q}RunningSpeed`),
  T('running_power', 'W', 'avg', 'running', `${Q}RunningPower`),
  T('running_stride_length', 'm', 'avg', 'running', `${Q}RunningStrideLength`),
  T('running_vertical_oscillation', 'cm', 'avg', 'running', `${Q}RunningVerticalOscillation`),
  T('running_ground_contact', 'ms', 'avg', 'running', `${Q}RunningGroundContactTime`),

  // Cycling
  T('cycling_power', 'W', 'avg', 'cycling', `${Q}CyclingPower`),
  T('cycling_cadence', 'rpm', 'avg', 'cycling', `${Q}CyclingCadence`),
  T('cycling_speed', 'm/s', 'avg', 'cycling', `${Q}CyclingSpeed`),
  T('cycling_ftp', 'W', 'last', 'cycling', `${Q}CyclingFunctionalThresholdPower`),

  // Surroundings
  T('environmental_audio', 'dB', 'avg', 'environment', `${Q}EnvironmentalAudioExposure`),
  T('headphone_audio', 'dB', 'avg', 'environment', `${Q}HeadphoneAudioExposure`),
  T('uv_exposure', 'index', 'max', 'environment', `${Q}UVExposure`),

  // Mind
  T('mindful_min', 'min', 'sum', 'mind', `${C}MindfulSession`),

  // Food and drink
  T('dietary_energy', 'kcal', 'sum', 'nutrition', `${Q}DietaryEnergyConsumed`),
  T('dietary_protein', 'g', 'sum', 'nutrition', `${Q}DietaryProtein`),
  T('dietary_carbs', 'g', 'sum', 'nutrition', `${Q}DietaryCarbohydrates`),
  T('dietary_fat', 'g', 'sum', 'nutrition', `${Q}DietaryFatTotal`),
  T('dietary_fiber', 'g', 'sum', 'nutrition', `${Q}DietaryFiber`),
  T('dietary_sugar', 'g', 'sum', 'nutrition', `${Q}DietarySugar`),
  T('dietary_sodium', 'mg', 'sum', 'nutrition', `${Q}DietarySodium`),
  T('dietary_caffeine', 'mg', 'sum', 'nutrition', `${Q}DietaryCaffeine`),
  T('dietary_water', 'ml', 'sum', 'nutrition', `${Q}DietaryWater`),
  T('alcoholic_drinks', 'count', 'sum', 'nutrition', `${Q}NumberOfAlcoholicBeverages`),
];

export const DEVICE_TYPES = ['watch', 'band', 'ring', 'phone', 'scale', 'chest_strap', 'bike_computer', 'bp_monitor', 'glucose_meter', 'thermometer', 'sleep_monitor', 'headphones', 'other', 'unknown'];

// The built-in order when several sources measured the same thing: the device worn on the
// body first. The priorities table overrides it.
export const DEVICE_RANK = { watch: 1, band: 2, ring: 3, chest_strap: 4, sleep_monitor: 5, scale: 6, bike_computer: 7, bp_monitor: 8, glucose_meter: 8, thermometer: 8, headphones: 9, phone: 10, other: 50, unknown: 99 };

const BY_CODE = new Map(KNOWN_TYPES.map((t) => [t.code, t]));
const BY_HK = new Map(KNOWN_TYPES.filter((t) => t.hk).map((t) => [t.hk, t]));

const CODE_RE = /^[a-z][a-z0-9_]{1,62}$/;
const HK_RE = /^HK(?:Quantity|Category|Data)TypeIdentifier([A-Za-z0-9]{2,60})$/;
const UNITS_THAT_ADD_UP = new Set(['count', 'kcal', 'kj', 'm', 'km', 'min', 's', 'ml', 'l', 'g', 'mg', 'mcg']);

const snake = (s) => s.replace(/([a-z0-9])([A-Z])/g, '$1_$2').replace(/([A-Z]+)([A-Z][a-z])/g, '$1_$2').toLowerCase();

// The type a name in a payload refers to, or null when the name cannot be a metric code.
// Accepts a code ("heart_rate"), a HealthKit identifier, or any new snake_case code. A kind
// that is not in the built-in list is returned with known: false and a guessed aggregation,
// which the sender can set with "agg".
export function resolveType(name, { unit = '', agg } = {}) {
  if (typeof name !== 'string') return null;
  const known = BY_CODE.get(name) || BY_HK.get(name);
  if (known) return { ...known, known: true };
  const hk = HK_RE.exec(name);
  const code = hk ? snake(hk[1]) : name;
  if (!CODE_RE.test(code)) return null;
  if (BY_CODE.has(code)) return { ...BY_CODE.get(code), known: true };
  const u = String(unit || '').trim().slice(0, 16);
  const guessed = ['sum', 'avg', 'max', 'min', 'last'].includes(agg) ? agg : UNITS_THAT_ADD_UP.has(u.toLowerCase()) ? 'sum' : 'avg';
  return { code, unit: u, agg: guessed, category: 'other', hk: hk ? name : null, known: false };
}


export function registerType(db, type, now) {
  db.run('INSERT INTO metric_types (code, unit, agg, category, known, first_seen) VALUES (?, ?, ?, ?, 0, ?) ON CONFLICT(code) DO NOTHING', type.code, type.unit, type.agg, type.category, Math.round(now));
}

export function listTypes(db) {
  return db.all(
    // The first and last day are each one step into the index; the numbers are kept (counts.js).
    `SELECT t.code, t.unit, t.agg, t.category, t.known, c.n AS readings,
            (SELECT MIN(day) FROM samples INDEXED BY samples_day WHERE metric = t.code) AS first,
            (SELECT MAX(day) FROM samples INDEXED BY samples_day WHERE metric = t.code) AS last
     FROM metric_types t JOIN (SELECT metric, SUM(n) AS n FROM reading_counts GROUP BY metric) c ON c.metric = t.code
     ORDER BY t.category, t.code`,
  );
}
