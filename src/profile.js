// The health profile: what a person writes about themselves so that every assistant they
// connect knows the same things. Who they are, what they work towards, their conditions and
// medication, and how they want advice. Agents read it; only the person writes it.
//
// It is short on purpose: a few sections of plain text, each capped, so that an agent can
// read all of it at the start of every conversation without it crowding out the data.
import { getTargets } from './briefing.js';
import { getProfile as getNumbers, maxHeartRate } from './intensity.js';
import { localDay } from './time.js';

export const SECTIONS = [
  { key: 'about', title: 'About me', hint: 'Age, body, work, daily life.' },
  { key: 'goals', title: 'Goals', hint: 'What you are working towards, and by when.' },
  { key: 'health', title: 'Conditions and medication', hint: 'Conditions, injuries, medication, allergies.' },
  { key: 'preferences', title: 'How I want advice', hint: 'Units, tone, how much detail, what to leave out.' },
  { key: 'other', title: 'Anything else', hint: 'Whatever else every assistant should know.' },
];
export const SECTION_MAX = 2000;
export const PROFILE_MAX = 8000;

const KEYS = SECTIONS.map((s) => s.key);
// Control characters other than the tab and the line break. A profile is plain text.
const CONTROL = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g;
// Characters that do not show, or that turn the direction of the text around them, as in
// tidy (auth.js). The joiners U+200C and U+200D stay: emoji and several scripts need them.
const HIDDEN = /[\u061c\u200b\u200e\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g;

// Plain text with its lines: like tidy in auth.js, which makes one line of a name, but the
// line breaks stay. Characters that do not show or that turn the direction of the text go,
// spaces at the end of a line go, and more than one empty line in a row becomes one.
export function cleanText(value) {
  return String(value ?? '')
    .normalize('NFC')
    .replace(/\r\n?|[\u2028\u2029]/g, '\n')
    .replace(HIDDEN, '')
    .replace(CONTROL, ' ')
    .replace(/[ \t]+$/gm, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

// The profile as stored: every section, the empty ones with empty text, and when it last
// changed (epoch seconds, null when it never was written).
export function getProfile(db) {
  const rows = new Map(db.all('SELECT section, text, updated FROM profile').map((r) => [r.section, r]));
  const sections = {};
  for (const s of SECTIONS) {
    const row = rows.get(s.key);
    sections[s.key] = { title: s.title, hint: s.hint, text: row?.text ?? '', updated: row?.updated ?? null };
  }
  const times = SECTIONS.map((s) => rows.get(s.key)?.updated).filter((t) => t != null);
  return { sections, updated: times.length ? Math.max(...times) : null, limits: { section: SECTION_MAX, total: PROFILE_MAX } };
}

// The cleaned text of each section in input, or a RangeError that says what to change. Checks
// everything before anything is written, the total against what is stored now included.
export function checkProfile(db, input) {
  if (input == null || typeof input !== 'object' || Array.isArray(input)) {
    throw new RangeError(`The profile is sent as an object with the text of each section by name: ${KEYS.join(', ')}.`);
  }
  const changes = {};
  for (const [key, value] of Object.entries(input)) {
    const section = SECTIONS.find((s) => s.key === key);
    if (!section) throw new RangeError(`"${cleanText(key).slice(0, 40)}" is not a section of the profile. The sections are ${KEYS.join(', ')}.`);
    if (value != null && typeof value !== 'string') throw new RangeError(`${key} must be text. Empty text removes the section.`);
    const text = cleanText(value);
    if (text.length > SECTION_MAX) throw new RangeError(`${section.title} is ${text.length.toLocaleString('en-US')} characters long. A section holds at most ${SECTION_MAX.toLocaleString('en-US')}.`);
    changes[key] = text;
  }
  const now = getProfile(db).sections;
  const total = KEYS.reduce((n, key) => n + (key in changes ? changes[key] : now[key].text).length, 0);
  if (total > PROFILE_MAX) throw new RangeError(`The profile would be ${total.toLocaleString('en-US')} characters long. All sections together hold at most ${PROFILE_MAX.toLocaleString('en-US')}.`);
  return changes;
}

// Saves the sections in input and leaves the others as they are. Empty text removes a
// section. Answers the profile as it is now.
export function setProfile(db, input, { now = Date.now() / 1000 } = {}) {
  const changes = checkProfile(db, input);
  const before = getProfile(db).sections;
  const changed = Object.entries(changes).filter(([key, text]) => text !== before[key].text);
  if (changed.length === 0) return getProfile(db);
  db.tx(() => {
    for (const [key, text] of changed) {
      db.run('INSERT INTO profile (section, text, updated) VALUES (?, ?, ?) ON CONFLICT(section) DO UPDATE SET text = excluded.text, updated = excluded.updated', key, text, Math.floor(now));
    }
  });
  // The text it replaced may name a condition or a medicine. Like any removal, it is then in
  // no file any more: not in the database (secure_delete) and not in its write-ahead log.
  db.foldLog();
  return getProfile(db);
}

const num = (n) => Number(n).toLocaleString('en-US');

export function targetsLine(db) {
  const t = getTargets(db);
  const own = db.getSetting('targets', null) != null;
  return `Sleep ${num(t.sleep_hours)} hours a night, ${num(t.steps)} steps a day, ${num(t.aerobic_min_week)} minutes of exercise a week, strength training on ${num(t.strength_days_week)} days a week.${own ? '' : " These are Olna's defaults: the person has not set their own."}`;
}

// Birth year and maximum heart rate, when the person gave them for the heart rate zones.
export function numbersLine(db, now) {
  const p = getNumbers(db);
  const day = localDay(now, db.getSetting('last_tz', 0));
  const parts = [];
  if (p.birth_year) parts.push(`Born in ${p.birth_year}.`);
  if (p.max_hr) parts.push(`Maximum heart rate ${p.max_hr} bpm, as the person entered it.`);
  else {
    const estimated = maxHeartRate(p, day);
    if (estimated) parts.push(`Maximum heart rate about ${estimated} bpm, estimated from age; the heart rate zones in get_workouts count from it.`);
  }
  return parts.join(' ');
}

// The profile as an agent reads it: compact Markdown with the person's own words, their
// targets and, when they gave them, birth year and maximum heart rate.
export function profileText(db, { now = Date.now() / 1000 } = {}) {
  const { sections, updated } = getProfile(db);
  const written = SECTIONS.filter((s) => sections[s.key].text);
  const out = ['# Health profile', ''];
  if (written.length === 0) {
    out.push('The person has not written a health profile yet. They can write one in Olna under Settings › Profile, or with `node hale profile edit`. Until then, ask about their goals, conditions and how they want advice when the answer depends on it.');
  } else {
    const when = localDay(updated, db.getSetting('last_tz', 0));
    out.push(`Written by the person themselves, last changed on ${when}. It is their own account, not a diagnosis. Keep it in mind in every answer${sections.preferences.text ? ', and give advice the way "How I want advice" asks' : ''}.`);
    for (const s of written) out.push('', `## ${s.title}`, '', sections[s.key].text);
  }
  out.push('', '## Targets', '', targetsLine(db));
  const numbers = numbersLine(db, now);
  if (numbers) out.push('', '## Age and heart rate', '', numbers);
  return out.join('\n');
}
