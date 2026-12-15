// Run `node review.mjs` next to record.json. No Basie account, server or packages.
// The fixture has one entry per wake date and one measurement method.
import { pathToFileURL } from 'node:url';
import record from './record.json' with { type: 'json' };

export function compare(nights) {
  if (nights.length !== 8) throw new Error('Expected seven nights followed by last night.');
  const week = nights.slice(0, 7).map(night => night.asleepMinutes);
  const readings = week.filter(minutes => minutes !== null);
  const last = nights[7].asleepMinutes;
  const average = readings.length
    ? Math.round(readings.reduce((sum, minutes) => sum + minutes, 0) / readings.length)
    : null;
  return {
    last, average, recorded: readings.length, missing: week.length - readings.length,
    difference: last === null || average === null ? null : last - average,
    unit: 'minutes',
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  console.log(JSON.stringify(compare(record.nights), null, 2));
}
