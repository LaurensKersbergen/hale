// Reads an Apple Health export (export.zip, or the export.xml inside it)
// entirely on this device. Every quantity reading, the sleep and mindful sessions and the
// workouts are kept, in the units the server stores them in. Runs in the browser and,
// for tests, in Node.

// The nine kinds the briefing is built on. They go to the server exactly as the export has
// them, so the day values stay what they were before everything else was imported too.
export const WANTED_TYPES = new Set([
  'HKQuantityTypeIdentifierStepCount',
  'HKQuantityTypeIdentifierAppleExerciseTime',
  'HKQuantityTypeIdentifierRestingHeartRate',
  'HKQuantityTypeIdentifierHeartRateVariabilitySDNN',
  'HKQuantityTypeIdentifierVO2Max',
  'HKQuantityTypeIdentifierBodyMass',
  'HKQuantityTypeIdentifierBodyFatPercentage',
  'HKQuantityTypeIdentifierWaistCircumference',
  'HKCategoryTypeIdentifierSleepAnalysis',
]);

const SIG_EOCD = 0x06054b50;
const SIG_EOCD64_LOCATOR = 0x07064b50;
const SIG_CENTRAL = 0x02014b50;
const SIG_LOCAL = 0x04034b50;

async function view(blob, start, end) {
  return new DataView(await blob.slice(start, end).arrayBuffer());
}

// Locates the health records file inside the zip via the central directory.
// Supports zip64, which Apple uses once export.xml passes 4 GB.
export async function findExportEntry(blob) {
  const tailStart = Math.max(0, blob.size - 66_000);
  const tail = await view(blob, tailStart, blob.size);
  let eocd = -1;
  for (let i = tail.byteLength - 22; i >= 0; i--) {
    if (tail.getUint32(i, true) === SIG_EOCD) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error('not-a-zip');

  let cdSize = tail.getUint32(eocd + 12, true);
  let cdOffset = tail.getUint32(eocd + 16, true);
  if (cdOffset === 0xffffffff || cdSize === 0xffffffff || tail.getUint16(eocd + 10, true) === 0xffff) {
    const loc = eocd - 20;
    if (loc < 0 || tail.getUint32(loc, true) !== SIG_EOCD64_LOCATOR) throw new Error('not-a-zip');
    const eocd64Offset = Number(tail.getBigUint64(loc + 8, true));
    const rec = await view(blob, eocd64Offset, eocd64Offset + 56);
    cdSize = Number(rec.getBigUint64(40, true));
    cdOffset = Number(rec.getBigUint64(48, true));
  }

  const cd = await view(blob, cdOffset, cdOffset + cdSize);
  const decoder = new TextDecoder();
  let best = null;
  for (let p = 0; p + 46 <= cd.byteLength && cd.getUint32(p, true) === SIG_CENTRAL; ) {
    const method = cd.getUint16(p + 10, true);
    let compressedSize = cd.getUint32(p + 20, true);
    let size = cd.getUint32(p + 24, true);
    const nameLen = cd.getUint16(p + 28, true);
    const extraLen = cd.getUint16(p + 30, true);
    const commentLen = cd.getUint16(p + 32, true);
    let headerOffset = cd.getUint32(p + 42, true);
    const name = decoder.decode(new Uint8Array(cd.buffer, cd.byteOffset + p + 46, nameLen));

    for (let e = p + 46 + nameLen; e + 4 <= p + 46 + nameLen + extraLen; ) {
      const id = cd.getUint16(e, true);
      const len = cd.getUint16(e + 2, true);
      if (id === 0x0001) {
        let q = e + 4;
        if (size === 0xffffffff) (size = Number(cd.getBigUint64(q, true))), (q += 8);
        if (compressedSize === 0xffffffff) (compressedSize = Number(cd.getBigUint64(q, true))), (q += 8);
        if (headerOffset === 0xffffffff) headerOffset = Number(cd.getBigUint64(q, true));
      }
      e += 4 + len;
    }

    // The file name is localised by iOS; the records file is the largest XML
    // that is not the clinical (CDA) document.
    const base = name.split('/').pop().toLowerCase();
    if (base.endsWith('.xml') && !base.includes('cda') && (!best || size > best.size)) {
      best = { name, method, compressedSize, size, headerOffset };
    }
    p += 46 + nameLen + extraLen + commentLen;
  }
  if (!best) throw new Error('no-export-xml');
  if (best.method !== 0 && best.method !== 8) throw new Error('unsupported-compression');

  const local = await view(blob, best.headerOffset, best.headerOffset + 30);
  if (local.getUint32(0, true) !== SIG_LOCAL) throw new Error('not-a-zip');
  best.dataOffset = best.headerOffset + 30 + local.getUint16(26, true) + local.getUint16(28, true);
  return best;
}

// Returns { stream, size }: a stream of XML text and its uncompressed size.
export async function openExport(file) {
  const head = new Uint8Array(await file.slice(0, 4).arrayBuffer());
  const isZip = head[0] === 0x50 && head[1] === 0x4b;
  if (!isZip) {
    return { stream: file.stream().pipeThrough(new TextDecoderStream()), size: file.size };
  }
  const entry = await findExportEntry(file);
  let bytes = file.slice(entry.dataOffset, entry.dataOffset + entry.compressedSize).stream();
  if (entry.method === 8) bytes = bytes.pipeThrough(new DecompressionStream('deflate-raw'));
  return { stream: bytes.pipeThrough(new TextDecoderStream()), size: entry.size };
}

const ENTITIES = { '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&apos;': "'" };
const unescapeXml = (s) => (s.includes('&') ? s.replace(/&(?:amp|lt|gt|quot|apos);/g, (m) => ENTITIES[m]) : s);

function attributes(text) {
  const out = {};
  for (const m of text.matchAll(/([A-Za-z]+)="([^"]*)"/g)) out[m[1]] = m[2];
  return out;
}

const QUANTITY = 'HKQuantityTypeIdentifier';
const MINDFUL = 'HKCategoryTypeIdentifierMindfulSession';

// "HKQuantityTypeIdentifierHeartRate" -> "HeartRate": the name the totals count by.
const shortName = (type) => type.replace(/^HK(?:Quantity|Category|Data)TypeIdentifier/, '');

// Units the server keeps its kinds in (src/registry.js), by the kinds whose unit is not the
// obvious one. This file also runs in the browser, so it cannot import the registry.
const IN_CM = new Set(['Height', 'WaistCircumference', 'WalkingStepLength', 'RunningVerticalOscillation'].map((n) => QUANTITY + n));
const IN_KG = new Set(['BodyMass', 'LeanBodyMass'].map((n) => QUANTITY + n));
const IN_MINUTES = new Set(['AppleExerciseTime', 'AppleStandTime', 'AppleMoveTime', 'TimeInDaylight'].map((n) => QUANTITY + n));
const BREATHS = QUANTITY + 'RespiratoryRate';
const CADENCE = QUANTITY + 'CyclingCadence';
const GLUCOSE = QUANTITY + 'BloodGlucose';

// unit in the export -> [factor, unit of the kind]. Anything not listed passes through.
const FACTORS = {
  km: [1000, 'm'], mi: [1609.344, 'm'], yd: [0.9144, 'm'], ft: [0.3048, 'm'], in: [2.54, 'cm'],
  kJ: [1 / 4.184, 'kcal'], Cal: [1, 'kcal'],
  mL: [1, 'ml'], L: [1000, 'ml'], fl_oz_us: [29.5735, 'ml'], fl_oz_imp: [28.4131, 'ml'],
  'km/hr': [1 / 3.6, 'm/s'], 'mi/hr': [0.44704, 'm/s'],
  dBASPL: [1, 'dB'], 'kcal/hr·kg': [1, 'kcal/hr/kg'],
};

// A reading in the unit of its kind. Returns { value, unit }; an unknown unit is passed through.
export function convertUnit(type, value, unit) {
  const same = { value, unit };
  if (unit === '%') return { value: value * 100, unit: '%' };
  if (unit === 'degF') return { value: ((value - 32) * 5) / 9, unit: 'degC' };
  if (unit === 'count/min') return { value, unit: type === BREATHS ? '/min' : type === CADENCE ? 'rpm' : 'bpm' };
  if (unit === 'mg/dL' && type === GLUCOSE) return { value: value / 18.0156, unit: 'mmol/L' };
  if (unit === 'lb') return IN_KG.has(type) ? { value: value * 0.45359237, unit: 'kg' } : same;
  if (unit === 'hr' || unit === 's') return IN_MINUTES.has(type) ? { value: unit === 'hr' ? value * 60 : value / 60, unit: 'min' } : same;
  // Lengths of a body are kept in cm, distances in m.
  if (IN_CM.has(type) && (unit === 'ft' || unit === 'm')) return { value: unit === 'ft' ? value * 30.48 : value * 100, unit: 'cm' };
  const f = FACTORS[unit];
  return f ? { value: value * f[0], unit: f[1] } : same;
}

// The export writes dates as "2026-11-20 08:00:00 +0100".
function epochMs(text) {
  const m = /^(\d{4}-\d\d-\d\d) (\d\d:\d\d:\d\d) ([+-])(\d\d)(\d\d)$/.exec(text || '');
  return m ? Date.parse(`${m[1]}T${m[2]}${m[3]}${m[4]}:${m[5]}`) : NaN;
}

// "<<HKDevice: 0x6000>, name:Apple Watch, manufacturer:Apple Inc., model:Watch, hardware:Watch7,5, software:10.1>"
// The hardware id holds a comma, so fields are cut at the next known "key:" and not at commas.
const DEVICE_KEY = '(?:name|manufacturer|model|hardware|software|localIdentifier|UDIDeviceIdentifier)';
const DEVICE_FIELD = new RegExp(`(name|manufacturer|model|hardware|software):(.*?)(?=, ${DEVICE_KEY}:|>$)`, 'g');
const deviceCache = new Map();

export function parseDevice(attribute) {
  if (!attribute) return undefined;
  if (deviceCache.has(attribute)) return deviceCache.get(attribute);
  const f = {};
  for (const m of unescapeXml(attribute).matchAll(DEVICE_FIELD)) f[m[1]] = m[2].trim();
  const label = `${f.name || ''} ${f.model || ''}`;
  const type = /watch/i.test(label) ? 'watch' : /iphone|ipad/i.test(label) ? 'phone' : /airpods|beats|headphone/i.test(label) ? 'headphones' : /scale/i.test(label) ? 'scale' : 'other';
  const device = { type, model: f.hardware || f.model || f.name || '', manufacturer: f.manufacturer || '', software: f.software || '' };
  // Few devices exist in an export; the cap only guards against a malformed file.
  if (deviceCache.size < 200) deviceCache.set(attribute, device);
  return device;
}

// A workout's energy and distance, from its attributes or from a <WorkoutStatistics> child.
function addTotal(workout, key, value, unit) {
  const n = Number(value);
  if (workout[key] != null || !Number.isFinite(n)) return;
  const { value: converted, unit: out } = convertUnit('', n, unit);
  // A unit that cannot be turned into kcal or m is not guessed at.
  if (out === (key === 'energy_kcal' ? 'kcal' : 'm')) workout[key] = converted;
}

function workoutFrom(a) {
  if (!a.workoutActivityType || !a.startDate) return null;
  const minutes = Number(a.duration) * (a.durationUnit === 's' ? 1 / 60 : a.durationUnit === 'hr' ? 60 : 1);
  const workout = {
    type: a.workoutActivityType,
    start: a.startDate,
    end: a.endDate,
    minutes: Number.isFinite(minutes) ? minutes : undefined,
    source: unescapeXml(a.sourceName || ''),
  };
  const device = parseDevice(a.device);
  if (device) workout.device = device;
  addTotal(workout, 'energy_kcal', a.totalEnergyBurned, a.totalEnergyBurnedUnit || 'kcal');
  addTotal(workout, 'distance_m', a.totalDistance, a.totalDistanceUnit || 'km');
  return workout;
}

// One <Record>: returns a sample, or null with the reason it is left out.
function recordFrom(type, a) {
  const source = unescapeXml(a.sourceName || '');
  const device = parseDevice(a.device);
  if (WANTED_TYPES.has(type)) {
    // The nine the briefing is built on go out untouched; the server converts them.
    return {
      metric: type,
      start: a.startDate,
      end: a.endDate,
      value: a.value,
      unit: a.unit,
      // Keep the device hint so Watch data wins over iPhone data when both exist.
      source: /watch/i.test(source) || !/Watch/.test(a.device || '') ? source : `${source} (Watch)`,
      ...(device ? { device } : {}),
    };
  }
  const sample = { type, start: a.startDate, end: a.endDate, source, ...(device ? { device } : {}) };
  if (type === MINDFUL) {
    const minutes = (epochMs(a.endDate) - epochMs(a.startDate)) / 60000;
    if (!(minutes > 0)) return null;
    return { ...sample, type: 'mindful_min', value: minutes, unit: 'min' };
  }
  if (!type.startsWith(QUANTITY)) return null;
  const n = Number(a.value);
  if (a.value === '' || a.value == null || !Number.isFinite(n) || !a.startDate) return null;
  const { value, unit } = convertUnit(type, n, a.unit);
  return { ...sample, value, ...(unit ? { unit } : {}) };
}

// Streams through the XML and calls back with what is in it: onSample for a reading,
// onWorkout for a session, onSkip(name) for a record that is left out. The export has
// millions of rows; only the tag attributes are inspected, and only one workout is held.
export async function parseExport(stream, { onSample, onWorkout, onSkip, onProgress } = {}) {
  const reader = stream.getReader();
  const tagRe = /<(\/?(?:Record|Workout|WorkoutStatistics))((?:\s[^>]*)?)>/g;
  let buffer = '';
  let chars = 0;
  let open = null; // the <Workout> whose children are being read

  const closeWorkout = () => {
    if (open) onWorkout?.(open);
    open = null;
  };

  for (;;) {
    const { value, done } = await reader.read();
    if (value) {
      buffer += value;
      chars += value.length;
    }
    // Hold back a trailing tag that is still incomplete.
    let usable = buffer.length;
    if (!done) {
      const lastOpen = buffer.lastIndexOf('<');
      if (lastOpen >= 0 && buffer.indexOf('>', lastOpen) < 0) usable = lastOpen;
    }
    const chunk = buffer.slice(0, usable);
    buffer = buffer.slice(usable);

    tagRe.lastIndex = 0;
    for (let m; (m = tagRe.exec(chunk)); ) {
      const tag = m[1];
      if (tag === 'Record') {
        const type = /^type="([^"]+)"/.exec(m[2].trimStart())?.[1] ?? /\stype="([^"]+)"/.exec(m[2])?.[1];
        if (!type) continue;
        const sample = recordFrom(type, attributes(m[2]));
        if (sample) onSample?.(sample);
        else onSkip?.(shortName(type));
      } else if (tag === 'Workout') {
        closeWorkout();
        const workout = workoutFrom(attributes(m[2]));
        if (!workout) continue;
        if (m[2].endsWith('/')) onWorkout?.(workout);
        else open = workout;
      } else if (tag === '/Workout') {
        closeWorkout();
      } else if (tag === 'WorkoutStatistics' && open) {
        const a = attributes(m[2]);
        if (a.type === QUANTITY + 'ActiveEnergyBurned') addTotal(open, 'energy_kcal', a.sum, a.unit);
        else if (a.type?.startsWith(QUANTITY + 'Distance')) addTotal(open, 'distance_m', a.sum, a.unit);
      }
    }
    await onProgress?.(chars);
    if (done) break;
  }
  closeWorkout();
}

const count = (map, key) => (map[key] = (map[key] || 0) + 1);

// Parses a file and delivers the result in batches small enough to upload (the server takes
// 200,000 items and 32 MB per request; 5,000 readings is about 2 MB).
export async function importFile(file, { upload, onProgress, batchSize = 5000 } = {}) {
  const { stream, size } = await openExport(file);
  // samples and workouts are what arrived; kinds counts samples by HealthKit type, and
  // skipped counts what was left out (record types Hale has no place for, unreadable values).
  // notStored counts what the server left out: readings for day values that retention has
  // frozen (the "skipped" in its reply), with the first and last day they were for.
  const totals = { samples: 0, workouts: 0, kinds: {}, skipped: 0, skippedKinds: {}, notStored: 0, notStoredFrom: null, notStoredTo: null };
  const note = (reply) => {
    const left = reply?.skipped;
    if (!left?.count) return;
    totals.notStored += left.count;
    if (totals.notStoredFrom == null || left.from < totals.notStoredFrom) totals.notStoredFrom = left.from;
    if (totals.notStoredTo == null || left.to > totals.notStoredTo) totals.notStoredTo = left.to;
  };
  let batch = { samples: [], workouts: [] };
  let pending = Promise.resolve();
  let waiting = 0;
  let failure = null;
  // Uploads run one at a time while parsing continues.
  const queue = () => {
    if (batch.samples.length === 0 && batch.workouts.length === 0) return;
    const sending = batch;
    batch = { samples: [], workouts: [] };
    waiting++;
    pending = pending
      .then(() => (failure ? null : upload(sending)))
      .then(note)
      .catch((err) => (failure = failure || err))
      .finally(() => waiting--);
  };

  await parseExport(stream, {
    onSample(sample) {
      batch.samples.push(sample);
      totals.samples++;
      count(totals.kinds, shortName(sample.type || sample.metric));
      if (batch.samples.length >= batchSize) queue();
    },
    onWorkout(workout) {
      batch.workouts.push(workout);
      totals.workouts++;
      if (batch.workouts.length >= batchSize) queue();
    },
    onSkip(name) {
      totals.skipped++;
      count(totals.skippedKinds, name);
    },
    async onProgress(chars) {
      // Let the uploads catch up so memory stays flat on a phone.
      if (waiting >= 2) await pending;
      if (failure) throw failure;
      onProgress?.({ ...totals, fraction: size ? Math.min(1, chars / size) : 0 });
    },
  });
  queue();
  await pending;
  if (failure) throw failure;
  return totals;
}

// What the page says when an import is done. What the server did not store is said, never
// hidden behind "Imported".
export function importSummary(totals) {
  const plural = (n, word) => `${Number(n).toLocaleString('en-US')} ${word}${n === 1 ? '' : 's'}`;
  if (totals.samples + totals.workouts === 0) return 'No relevant measurements found. Is this the export from the Health app?';
  const read = `${plural(totals.samples, 'measurement')} and ${plural(totals.workouts, 'workout')}`;
  if (!totals.notStored) return `Imported ${read}.`;
  return `Read ${read}. ${plural(totals.notStored, 'measurement')} between ${totals.notStoredFrom} and ${totals.notStoredTo} ${totals.notStored === 1 ? 'was' : 'were'} not stored: retention removed the detail of those days, and their day values stay as they are. The rest is imported.`;
}
