// Which of the sources that sent data are one device, and what to call it. The page lists the
// devices to switch to with this, and the server counts the chosen one first with it
// (src/priorities.js), so both mean the same one. Text only: no page, no network.
//
// Apple Health names a source the way the person named the watch, and a new watch often gets the
// name of the old one. The model then tells them apart ("Watch7,5"). One device can also be
// several sources: the same name again with a new app id, or without its model.

// Apple Watch models by what they are sold as: [name, series number, first, last].
const WATCHES = [
  ['Series 3', 3, 1, 4], ['Series 4', 4, 1, 4], ['Series 5', 5, 1, 4], ['SE', 5, 9, 12],
  ['Series 6', 6, 1, 4], ['Series 7', 6, 6, 9], ['SE 2', 6, 10, 13], ['Series 8', 6, 14, 17], ['Ultra', 6, 18, 18],
  ['Series 9', 7, 1, 4], ['Ultra 2', 7, 5, 5], ['Series 10', 7, 8, 11], ['Ultra 3', 7, 12, 12], ['SE 3', 7, 13, 16], ['Series 11', 7, 17, 20],
];

// "Apple Watch Ultra 2" for "Watch7,5"; a model that is not known here stays as it was sent.
export function modelName(model) {
  const [, major, minor] = /^Watch(\d+),(\d+)$/.exec(model) ?? [];
  const known = major && WATCHES.find(([, m, first, last]) => m === Number(major) && Number(minor) >= first && Number(minor) <= last);
  return known ? `Apple Watch ${known[0]}` : model;
}

const both = (name, model) => [name, model].filter(Boolean).join(' · ');

// True when a source is the device a key names: the name alone, or the name with the model.
export const isDevice = (key, { name = '', device_model: model = '' }) => key === (name || model) || key === both(name, model);

// The devices behind a list of sources: [{ provider, device_type, key, label, first_seen, last_seen }].
//   key    names the device for the server: its name, with the model where two share that name
//   label  what a person calls it: its name, or what the model is sold as where two share it
export function devicesOf(sources) {
  const named = new Map();
  for (const s of sources) {
    const id = [s.provider, s.device_type, s.name || s.device_model].join('\u0000');
    if (!named.has(id)) named.set(id, []);
    named.get(id).push(s);
  }
  const device = (own, key, label) => ({
    provider: own[0].provider,
    device_type: own[0].device_type,
    key,
    label,
    first_seen: Math.min(...own.map((s) => s.first_seen)),
    last_seen: Math.max(...own.map((s) => s.last_seen)),
  });
  return [...named.values()].flatMap((own) => {
    const all = [...new Set(own.map((s) => s.device_model).filter(Boolean))];
    // "Watch" next to "Watch7,5" is the same thing said less exactly, not a second device.
    const models = all.filter((m) => /\d/.test(m) || !all.some((other) => other !== m && other.startsWith(m)));
    const name = own[0].name || own[0].device_model;
    if (models.length < 2) return [device(own, name, name || 'Unnamed')];
    const sold = models.map(modelName);
    return models.map((m, i) => device(own.filter((s) => s.device_model === m), both(own[0].name, m), sold.indexOf(sold[i]) === sold.lastIndexOf(sold[i]) ? sold[i] : `${sold[i]} (${m})`));
  });
}
