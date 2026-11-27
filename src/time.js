const DATE_RE = /^(\d{4})-(\d\d)-(\d\d)[T ](\d\d):(\d\d)(?::(\d\d)(?:[.,]\d+)?)?\s*(Z|[+-]\d\d(?::?\d\d)?)?$/i;

// Parses ISO 8601 ("2026-11-27T07:12:33+01:00") and the Apple Health export
// format ("2026-11-27 07:12:33 +0100"). Returns epoch seconds plus the UTC
// offset in minutes, so the local calendar day survives travel and DST.
// A timestamp without an offset is taken as local wall-clock time.
export function parseDate(input, fallbackTz = 0) {
  if (typeof input === 'number' && Number.isFinite(input)) {
    return { t: Math.round(input > 1e11 ? input / 1000 : input), tz: fallbackTz };
  }
  const m = DATE_RE.exec(String(input).trim());
  if (!m) return null;
  const wall = Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +(m[6] || 0)) / 1000;
  let tz = 0;
  const off = m[7];
  if (off && off.toUpperCase() !== 'Z') {
    const digits = off.slice(1).replace(':', '');
    tz = (off[0] === '-' ? -1 : 1) * (+digits.slice(0, 2) * 60 + +(digits.slice(2, 4) || 0));
  }
  return { t: wall - tz * 60, tz };
}

// Local calendar day of an instant, optionally shifted (sleep uses +6h so an
// evening bedtime counts towards the night of the following morning).
export function localDay(t, tz, shiftSeconds = 0) {
  return new Date((t + tz * 60 + shiftSeconds) * 1000).toISOString().slice(0, 10);
}

export function addDays(day, n) {
  const d = new Date(day + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

export function dayDiff(a, b) {
  return Math.round((Date.parse(a + 'T00:00:00Z') - Date.parse(b + 'T00:00:00Z')) / 86400000);
}

// 0 = Monday ... 6 = Sunday
export function weekdayIndex(day) {
  return (new Date(day + 'T00:00:00Z').getUTCDay() + 6) % 7;
}

export function weekdayName(day) {
  return ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'][weekdayIndex(day)];
}

// Seconds since epoch of local midnight expressed on the "local as UTC" axis.
export function dayStartLocal(day) {
  return Date.parse(day + 'T00:00:00Z') / 1000;
}

export function hhmm(minutesFromMidnight) {
  const m = ((Math.round(minutesFromMidnight) % 1440) + 1440) % 1440;
  return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
}

export function hm(minutes) {
  const m = Math.round(minutes);
  return `${Math.floor(m / 60)}h${String(m % 60).padStart(2, '0')}`;
}
