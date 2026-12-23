// Commands of this part of Hale for "node hale <command>".
// h: { api, download, fail, table, num, plural, ago, size, stamp, asJson, flags, rest, base }
//   api(path, { method, body }) calls the server as the owner and returns the parsed JSON.
// Return the lines for the usage text and the commands by name.
//
// Here: the profile. What the person writes about themselves for every agent they connect,
// and the birth year or maximum heart rate the heart rate zones are counted from.
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const NUMBERS = ['birth_year', 'max_hr', 'exercise_minutes_from'];

// The notes in the file the editor opens: what the profile is for, and under each heading
// what goes there. Only these exact notes are left out when the file is read back, so a
// comment the person writes themselves is kept as part of their text.
function notesOf(p) {
  const n = (x) => x.toLocaleString('en-US');
  const head = [
    '<!-- Your health profile. Every agent you connect to Olna reads it, so leave out anything',
    '     you do not want an assistant to see. Write under the headings and keep them as they',
    `     are. An empty section is removed. At most ${n(p.limits.section)} characters a section, ${n(p.limits.total)} in all.`,
    '     Notes like this one are left out. -->',
  ].join('\n');
  return { head, hints: Object.fromEntries(Object.entries(p.sections).map(([key, s]) => [key, `<!-- ${s.hint} -->`])) };
}
const NOT_SAVED = /^<!-- Not saved: [^\n]*-->\n*/;

// The file the editor opens: one heading per section, each with its note.
function editFile(p, problem = null) {
  const { head, hints } = notesOf(p);
  const parts = Object.entries(p.sections).map(([key, s]) => [`# ${s.title}`, hints[key], '', ...(s.text ? [s.text, ''] : [])].join('\n'));
  return `${problem ? `<!-- Not saved: ${problem} -->\n\n` : ''}${head}\n\n${parts.join('\n')}`;
}

// The text under each heading of the file, by section. A heading that names no section is
// part of the text; only the first heading of each section starts it.
function readEditFile(text, p) {
  const { head, hints } = notesOf(p);
  let body = text.replace(/\r\n?/g, '\n').replace(NOT_SAVED, '');
  for (const note of [head, ...Object.values(hints)]) body = body.split(note).join('');
  const keyOf = new Map(Object.entries(p.sections).flatMap(([key, s]) => [[s.title.toLowerCase(), key], [key, key]]));
  const lines = Object.fromEntries(Object.keys(p.sections).map((key) => [key, []]));
  const above = [];
  let current = null;
  for (const line of body.split('\n')) {
    const key = keyOf.get(/^#\s+(.+?)\s*$/.exec(line)?.[1].toLowerCase());
    if (key && current !== key && lines[key].length === 0) {
      current = key;
      continue;
    }
    (current ? lines[current] : above).push(line);
  }
  if (above.join('').trim()) throw new Error('there is text above the first heading. Put it under one of the headings.');
  return Object.fromEntries(Object.entries(lines).map(([key, l]) => [key, l.join('\n').trim()]));
}

// What the server would refuse, said before anything is sent, so the editor can open again.
function tooLong(texts, p) {
  for (const [key, text] of Object.entries(texts)) {
    if (text.length > p.limits.section) return `${p.sections[key].title} is ${text.length.toLocaleString('en-US')} characters long; a section holds at most ${p.limits.section.toLocaleString('en-US')}.`;
  }
  const total = Object.values(texts).reduce((n, t) => n + t.length, 0);
  return total > p.limits.total ? `the profile is ${total.toLocaleString('en-US')} characters long; all sections together hold at most ${p.limits.total.toLocaleString('en-US')}.` : null;
}

// Opens the person's editor on a file and waits for it, the way git does: EDITOR may hold
// arguments ("code --wait"), so it goes through the shell, with the file as its own argument.
function runEditor(file) {
  const editor = process.env.VISUAL || process.env.EDITOR || (process.platform === 'win32' ? 'notepad' : 'vi');
  const ran = process.platform === 'win32' ? spawnSync(`${editor} "${file}"`, { shell: true, stdio: 'inherit' }) : spawnSync('/bin/sh', ['-c', `${editor} "$1"`, 'editor', file], { stdio: 'inherit' });
  return { editor, ok: !ran.error && ran.status === 0 };
}

export default function commands(h) {
  const day = (epoch) => new Date(epoch * 1000).toISOString().slice(0, 10);

  function show(p) {
    const written = Object.values(p.sections).filter((s) => s.text);
    if (written.length === 0) console.log('No health profile yet. Write one with: node hale profile edit');
    for (const s of written) console.log(`${s.title}\n${s.text.replace(/^/gm, '  ')}\n`);
    if (written.length) console.log(`Last changed ${day(p.updated)}. Every agent you connect reads this, with your targets and the numbers below.`);
    console.log(`\n${h.table([
      ['birth_year', p.birth_year ?? 'not set'],
      ['max_hr', p.max_hr ?? (p.max_hr_used ? `not set; ${p.max_hr_used} from your age` : 'not set')],
      ['exercise_minutes_from', p.exercise_minutes_from],
    ].map(([k, v]) => [k, String(v)]))}`);
    if (p.recounting) console.log('\nActive minutes are being counted again in the background: node hale health shows when it is done.');
    if (!p.max_hr_used) console.log('\nWithout a birth year or a maximum heart rate, active minutes cannot be counted from heart rate.');
  }
  const answer = (p) => (h.asJson ? console.log(JSON.stringify(p)) : show(p));

  // The profile in the person's editor, saved when the editor closes. What the server would
  // refuse opens the editor again, on what they wrote, with the reason on top.
  async function edit() {
    const p = await h.api('/api/profile');
    const dir = mkdtempSync(join(tmpdir(), 'olna-profile-'));
    const file = join(dir, 'profile.md');
    // The file holds health data: it goes when the command ends, however it ends. A signal
    // that arrives while the editor is open is handled once the editor has closed.
    process.on('exit', () => rmSync(dir, { recursive: true, force: true }));
    for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, () => process.exit(130));
    writeFileSync(file, editFile(p), { mode: 0o600 });
    let last = null;
    for (;;) {
      const { editor, ok } = runEditor(file);
      if (!ok) h.fail(`The editor (${editor}) did not finish. Nothing was changed. Set EDITOR to the editor you use.`);
      const text = readFileSync(file, 'utf8');
      let problem = null;
      let texts = null;
      try {
        texts = readEditFile(text, p);
        problem = tooLong(texts, p);
      } catch (err) {
        problem = err.message;
      }
      if (!problem) {
        const changed = Object.fromEntries(Object.entries(texts).filter(([key, t]) => t !== p.sections[key].text));
        if (Object.keys(changed).length === 0) return h.asJson ? console.log(JSON.stringify(p)) : console.log('Nothing changed.');
        const saved = await h.api('/api/profile', { method: 'PUT', body: { sections: changed } });
        if (!h.asJson) console.log('Saved.\n');
        return answer(saved);
      }
      // The same file twice in a row: the person closed the editor without fixing it.
      if (text === last) h.fail(`Not saved: ${problem}`);
      // The editor opens again on what the person wrote, with the reason on top. Text that
      // could not be read into sections is given back exactly as it was.
      last = texts
        ? editFile({ ...p, sections: Object.fromEntries(Object.entries(p.sections).map(([key, s]) => [key, { ...s, text: texts[key] }])) }, problem)
        : `<!-- Not saved: ${problem} -->\n\n${text.replace(NOT_SAVED, '')}`;
      writeFileSync(file, last, { mode: 0o600 });
    }
  }

  // One section from the command line, or from stdin with "-".
  async function set() {
    const [, section, ...words] = h.rest;
    if (!section || words.length === 0) h.fail('Usage: node hale profile set <section> <text|->\nThe sections are about, goals, health, preferences and other. - reads the text from stdin; "" removes the section.');
    const text = words.length === 1 && words[0] === '-' ? readFileSync(0, 'utf8') : words.join(' ');
    const p = await h.api('/api/profile', { method: 'PUT', body: { sections: { [section]: text } } });
    if (h.asJson) return console.log(JSON.stringify(p));
    const s = p.sections[section];
    console.log(s.text ? `Saved ${s.title}.\n\n${s.text}` : `Removed ${s.title}.`);
  }

  return {
    usage: `  profile                     show your profile: what you wrote for your agents, and the
                              numbers the heart rate zones are counted with
  profile edit                write the profile every agent reads, in your editor ($EDITOR):
                              who you are, goals, conditions and medication, how you want advice
  profile set <section> <text|->
                              replace one section (about, goals, health, preferences, other);
                              - reads it from stdin, "" removes it
  profile [name=value ...]    set birth_year, max_hr and exercise_minutes_from (auto,
                              heart_rate or device): what active minutes are counted with`,
    commands: {
      async profile() {
        if (h.rest[0] === 'edit') return edit();
        if (h.rest[0] === 'set') return set();
        const changes = {};
        for (const pair of h.rest) {
          const [name, value] = pair.split('=');
          if (!NUMBERS.includes(name) || value === undefined) h.fail('Write a setting as name=value. The names are: birth_year, max_hr, exercise_minutes_from. An empty value clears it.\nFor the text your agents read: node hale profile edit, or node hale profile set <section> <text>.');
          changes[name] = name === 'exercise_minutes_from' ? value : value === '' ? null : Number(value);
        }
        answer(await h.api('/api/profile', h.rest.length ? { method: 'PUT', body: changes } : {}));
      },
    },
  };
}
