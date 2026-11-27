const DATE_RE = /^(\d{4})-(\d\d)-(\d\d)[T ](\d\d):(\d\d)(?::(\d\d)(?:[.,]\d+)?)?\s*(Z|[+-]\d\d(?::?\d\d)?)?$/i;

const MONTHS = { jan: 1, feb: 2, mrt: 3, mar: 3, maa: 3, apr: 4, mei: 5, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, okt: 10, oct: 10, nov: 11, dec: 12 };

// Fallback for dates the phone formatted for people instead of machines, such
// as "27 nov 2026 om 08:05", "Nov 27, 2026 at 8:05 AM" or "27-11-2026 08:05".
function parseLooseDate(text) {
  let rest = text.toLowerCase();
  let y, mo, d;
  const take = (re) => {
    const m = re.exec(rest);
    if (m) rest = rest.slice(0, m.index) + ' ' + rest.slice(m.index + m[0].length);
    return m;
  };
  let m;
  if ((m = take(/(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/))) [y, mo, d] = [+m[1], +m[2], +m[3]];
  else if ((m = take(/(\d{1,2})\.?\s+([a-z]{3})[a-z]*\.?,?\s+(\d{4})/))) [d, mo, y] = [+m[1], MONTHS[m[2]], +m[3]];
  else if ((m = take(/([a-z]{3})[a-z]*\.?\s+(\d{1,2}),?\s+(\d{4})/))) [mo, d, y] = [MONTHS[m[1]], +m[2], +m[3]];
  else if ((m = take(/(\d{1,2})([-/.])(\d{1,2})\2(\d{4}|\d{2})/))) {
    // Slashes with AM/PM are the US order; everything else is day first.
    const us = m[2] === '/' && /\d\s*[ap]\.?m/.test(rest);
    [d, mo] = us ? [+m[3], +m[1]] : [+m[1], +m[3]];
    y = +m[4] < 100 ? 2000 + +m[4] : +m[4];
  } else return null;

  const time = /(\d{1,2})[:.](\d{2})(?:[:.](\d{2}))?\s*(a\.?m|p\.?m)?/.exec(rest);
  let h = time ? +time[1] : 0;
  if (time?.[4]) h = (h % 12) + (time[4][0] === 'p' ? 12 : 0);
  if (!mo || mo > 12 || d < 1 || d > 31 || h > 23) return null;
  return Date.UTC(y, mo - 1, d, h, time ? +time[2] : 0, +(time?.[3] || 0)) / 1000;
}

// Parses ISO 8601 ("2026-11-27T07:12:33+01:00") and the Apple Health export
// format ("2026-11-27 07:12:33 +0100"). Returns epoch seconds plus the UTC
// offset in minutes, so the local calendar day survives travel and DST.
// A timestamp without an offset is local wall-clock time in the last known
// offset; `loose` marks dates that were not machine-formatted.
export function parseDate(input, fallbackTz = 0) {
  if (typeof input === 'number' && Number.isFinite(input)) {
    return { t: Math.round(input > 1e11 ? input / 1000 : input), tz: fallbackTz };
  }
  const text = String(input).trim();
  const m = DATE_RE.exec(text);
  if (!m) {
    const wall = parseLooseDate(text);
    return wall == null ? null : { t: wall - fallbackTz * 60, tz: fallbackTz, loose: true };
  }
  const wall = Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +(m[6] || 0)) / 1000;
  const off = m[7];
  if (!off) return { t: wall - fallbackTz * 60, tz: fallbackTz };
  let tz = 0;
  if (off.toUpperCase() !== 'Z') {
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
