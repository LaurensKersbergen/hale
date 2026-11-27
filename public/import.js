// Reads an Apple Health export (export.zip, or the export.xml inside it)
// entirely on this device and keeps only the handful of record types the
// server uses. Runs in the browser and, for tests, in Node.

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

// Streams through the XML and calls back with the records that matter.
// The export has millions of rows; only the tag attributes are inspected.
export async function parseExport(stream, { onSample, onWorkout, onProgress } = {}) {
  const reader = stream.getReader();
  const tagRe = /<(Record|Workout) ([^>]*)>/g;
  let buffer = '';
  let chars = 0;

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
      if (m[1] === 'Record') {
        const type = /^type="([^"]+)"/.exec(m[2])?.[1] ?? /\stype="([^"]+)"/.exec(m[2])?.[1];
        if (!WANTED_TYPES.has(type)) continue;
        const a = attributes(m[2]);
        const source = unescapeXml(a.sourceName || '');
        onSample?.({
          metric: type,
          start: a.startDate,
          end: a.endDate,
          value: a.value,
          unit: a.unit,
          // Keep the device hint so Watch data wins over iPhone data when both exist.
          source: /watch/i.test(source) || !/Watch/.test(a.device || '') ? source : `${source} (Watch)`,
        });
      } else {
        const a = attributes(m[2]);
        if (!a.workoutActivityType || !a.startDate) continue;
        const minutes = Number(a.duration) * (a.durationUnit === 's' ? 1 / 60 : a.durationUnit === 'hr' ? 60 : 1);
        onWorkout?.({
          type: a.workoutActivityType,
          start: a.startDate,
          end: a.endDate,
          minutes: Number.isFinite(minutes) ? minutes : undefined,
          source: unescapeXml(a.sourceName || ''),
        });
      }
    }
    await onProgress?.(chars);
    if (done) break;
  }
}

// Parses a file and delivers the result in batches small enough to upload.
export async function importFile(file, { upload, onProgress, batchSize = 5000 } = {}) {
  const { stream, size } = await openExport(file);
  const totals = { samples: 0, workouts: 0 };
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
      .catch((err) => (failure = failure || err))
      .finally(() => waiting--);
  };

  await parseExport(stream, {
    onSample(sample) {
      batch.samples.push(sample);
      totals.samples++;
      if (batch.samples.length >= batchSize) queue();
    },
    onWorkout(workout) {
      batch.workouts.push(workout);
      totals.workouts++;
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
