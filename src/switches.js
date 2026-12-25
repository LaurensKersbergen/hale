// Switching device: the day a person started to wear another watch, band or ring, or to stand
// on another scale. One action on the page does three things with it:
//   the new device counts first for everything it measures (priorities.js);
//   what was usual starts again from that day for the kinds two devices measure differently
//   (RESTARTS in public/metrics.js), so a new watch is not read as a change in the person;
//   the charts show the day.
// The switches are kept in the person's own settings, newest last, and are undone by putting
// the list and the priorities back as they were.
import { devicesOf } from '../public/devices.js';
import { RESTARTS } from '../public/metrics.js';
import { DEVICE_TYPES } from './registry.js';
import { listPriorities } from './priorities.js';
import { validDay } from './query.js';

const KEY = 'device_switches';
const MOST = 50;
// What measures the body now and then, and is not worn: another one of these changes no baseline.
const NOT_WORN = new Set(['scale', 'bp_monitor', 'glucose_meter', 'thermometer']);

const typeOf = (type) => (DEVICE_TYPES.includes(type) ? type : 'unknown');
const worn = (type) => !NOT_WORN.has(type);
const line = (text, most) => String(text ?? '').replace(/[\u0000-\u001f\u007f\u2028\u2029]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, most);

// The switches, oldest first: [{ day, provider, device_type, name, restarts }].
export function listSwitches(db) {
  try {
    const list = JSON.parse(db.getSetting(KEY, '[]'));
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}

// Checks a list from a caller and returns it as it is stored. Throws RangeError.
export function cleanSwitches(list, { today } = {}) {
  if (!Array.isArray(list)) throw new RangeError('switches must be a list of { day, provider, device_type, name }.');
  if (list.length > MOST) throw new RangeError(`At most ${MOST} switches.`);
  const byDay = new Map();
  for (const raw of list) {
    const day = String(raw?.day ?? '');
    if (!validDay(day)) throw new RangeError('The day of a switch is written as 2026-12-24.');
    if (today && day > today) throw new RangeError('The day of a switch cannot be in the future.');
    const provider = line(raw?.provider, 80);
    if (!provider) throw new RangeError('A switch names the source the device sends through.');
    const device_type = typeOf(raw?.device_type);
    // One switch a day: the last one named counts.
    byDay.set(day, { day, provider, device_type, name: line(raw?.name, 80) || provider, restarts: worn(device_type) });
  }
  return [...byDay.values()].sort((a, b) => (a.day < b.day ? -1 : 1));
}

export function setSwitches(db, list, options) {
  const clean = cleanSwitches(list, options);
  db.setSetting(KEY, JSON.stringify(clean));
  return clean;
}

// The switch that starts the usual range of this kind again, as it stands on `day`: the newest
// one up to that day, or null. A scale changes nothing here, and neither does a kind that every
// device counts the same way.
export function restartOf(db, metric, day) {
  if (!RESTARTS.includes(metric)) return null;
  return listSwitches(db).filter((s) => s.restarts && s.day <= day).at(-1) ?? null;
}

// The priorities after a switch: the new device first for everything it measures. Earlier
// choices for devices of the same sort go, also those for one kind of reading: they would
// keep the old device counting. Choices for the other sort (a scale next to a watch) stay.
//   device  the key of the one device meant, where its source sends from several of its type:
//           that one is first, and the others of its type come after it, before anything else
export function prioritiesAfter(before, { provider, device_type, device = null }) {
  const type = typeOf(device_type);
  const sameSort = (r) => (r.device_type === '*' ? worn(type) : worn(r.device_type) === worn(type));
  const kept = before.filter((r) => r.metric === '*' && !sameSort(r));
  const all = { metric: '*', provider, device_type: type === 'unknown' ? '*' : type };
  const first = device ? [{ ...all, device }, all] : [all];
  return [...first, ...kept.filter((r) => !(r.provider === all.provider && r.device_type === all.device_type))].map((r, i) => ({ ...r, rank: i + 1 }));
}

// What a switch to this device would be, checked: the device has to be one that sent data.
//   device  its key (public/devices.js); without it any device of this type from the provider
export function newSwitch(db, { provider, device_type, device, name, day }, { today }) {
  const known = devicesOf(db.all('SELECT provider, name, device_type, device_model, first_seen, last_seen FROM sources WHERE provider = ?', String(provider ?? '')));
  const alike = known.filter((d) => d.device_type === typeOf(device_type));
  if (!known.length || (device != null && !alike.some((d) => d.key === device))) throw new RangeError('Choose a device that has sent data to Olna.');
  const [made] = cleanSwitches([{ provider: known[0].provider, device_type, name, day }], { today });
  return { made, switches: cleanSwitches([...listSwitches(db), made], { today }), priorities: prioritiesAfter(listPriorities(db), { ...made, device: alike.length > 1 ? device : null }) };
}
