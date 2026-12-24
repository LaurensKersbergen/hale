import { api, state, refresh, num, plural, dateText, hasData, page, pageHead, row, rowName, rowSub, savedMark, flash, more, END_AGENTS_WHY, endedText } from './core.js';
import { h, icon, busy, copyField, textField, openDialog, confirmAction, toast } from './ui.js';
import { importFile, importSummary } from './import.js';
import { profileSection, keepingRows, serverSection, peopleSection } from './views.js';
import { profilePart } from './profile.js';

// Settings is a short list of parts, each with a few rows. What a good default covers sits
// behind "Advanced"; what removes things sits at the end.

const TARGETS = [
  ['sleep_hours', 'Sleep', 'hours a night', { step: 0.25, min: 5, max: 10 }],
  ['aerobic_min_week', 'Exercise minutes', 'every 7 days', { step: 10, min: 30, max: 1500 }],
  ['steps', 'Steps', 'a day', { step: 500, min: 1000, max: 40000 }],
  ['strength_days_week', 'Strength', 'days in every 7', { step: 1, min: 1, max: 7 }],
];

// The parts, in the order of the list. People is there for the admin of a server with several.
export const settingsPages = () => [
  { id: 'general', label: 'General', icon: 'target', words: 'targets heart rate birth year' },
  { id: 'profile', label: 'Profile', icon: 'pulse', words: 'profile about me goals conditions injuries medication allergies advice preferences agents' },
  { id: 'data', label: 'Data', icon: 'database', words: 'import export delete keep retention backup payloads' },
  { id: 'account', label: 'Account', icon: 'person', words: 'key sign out consent remove' },
  state.health?.server && { id: 'people', label: 'People', icon: 'people', words: 'invite members reset code' },
  { id: 'server', label: 'Server', icon: 'server', words: 'version disk database' },
].filter(Boolean);

const group = (title, ...body) => h('section', {}, h('h3', { cls: 'eyebrow' }, title), ...body);

// ----------------------------------------------------------------- general

function generalPart() {
  const rows = TARGETS.map(([key, name, unit, limits]) => {
    const saved = savedMark();
    const input = h('input', { type: 'number', inputmode: 'decimal', name: key, value: state.status.targets[key], 'aria-label': `${name}, ${unit}`, ...limits });
    input.addEventListener('change', async () => {
      const before = state.status.targets[key];
      try {
        state.status.targets = await api('/api/targets', { method: 'PUT', body: { [key]: Number(input.value) } });
        flash(saved, 'Saved');
      } catch (err) {
        flash(saved, err.status === 400 ? `Enter a number from ${num(limits.min)} to ${num(limits.max)}` : err.message, true);
        input.value = before;
      }
    });
    return row([rowName(name), rowSub(unit)], saved, input);
  });
  return [group('Targets', h('ul', { cls: 'list' }, rows)), profileSection()];
}

// -------------------------------------------------------------------- data

// An import can take minutes and the page redraws itself in the meantime, so its progress and
// result live here and not in the page.
const importing = { busy: false, text: null };
function showImport(text, isBusy) {
  Object.assign(importing, { text, busy: isBusy });
  const line = document.getElementById('import-state');
  if (line) line.textContent = text;
  const input = document.getElementById('export-file');
  if (input) input.disabled = isBusy;
  document.getElementById('export-pick')?.toggleAttribute('aria-busy', isBusy);
}

function dataPart() {
  const cov = state.status.coverage;
  const first = [...cov.map((c) => c.first), state.status.workouts.first].filter(Boolean).sort()[0];
  const days = cov.reduce((n, c) => Math.max(n, c.days), 0);
  const summary = hasData()
    ? `${plural(days, 'day')} of history since ${new Date(first + 'T12:00:00').toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric' })}, ${plural(state.status.workouts.n, 'workout')}.`
    : 'Nothing is stored yet.';

  const importState = h('div', { cls: 'row-sub', id: 'import-state', 'aria-live': 'polite' }, importing.text ?? 'In the Health app, tap your profile picture › Export All Health Data, then choose the export.zip here. It is unpacked on this device.');
  const file = h('input', { type: 'file', accept: '.zip,.xml,application/zip,text/xml', cls: 'visually-hidden', id: 'export-file' });
  file.disabled = importing.busy;
  file.addEventListener('change', async () => {
    const f = file.files[0];
    if (!f || importing.busy) return;
    showImport('Reading…', true);
    try {
      const totals = await importFile(f, {
        upload: (batch) => api('/ingest', { method: 'POST', body: batch }),
        onProgress: ({ samples, fraction }) => showImport(`Reading… ${Math.round(fraction * 100)}% · ${num(samples)} measurements`, true),
      });
      showImport(importSummary(totals), false);
      toast('Import finished');
    } catch (err) {
      const known = {
        'not-a-zip': 'That is not a Health export. Choose export.zip from the Health app.',
        'no-export-xml': 'This zip has no export.xml inside. Choose export.zip from the Health app.',
        'unsupported-compression': 'This zip uses unsupported compression. Unpack it and choose export.xml.',
      };
      showImport(known[err.message] || `Import failed: ${err.message}`, false);
    }
    refresh(true).catch(() => {});
  });

  const wipe = h('button', { cls: 'btn btn-small btn-quiet-danger', type: 'button', id: 'wipe' }, 'Delete');
  wipe.addEventListener('click', async () => {
    if (!(await confirmAction({ title: 'Delete all health data?', body: 'Every stored measurement and your written profile are removed from this server. Your account, your keys, your connections, your targets and the record of your consent stay.', action: 'Delete all', danger: true }))) return;
    busy(wipe, async () => {
      try {
        await api('/api/data', { method: 'DELETE' });
        toast('All health data deleted');
        await refresh(true);
      } catch (err) {
        toast(err.message, { error: true });
      }
    });
  });
  const exportLink = h('a', { cls: 'btn btn-small', href: '/api/export', download: 'hale-export.ndjson.gz' }, 'Download');
  return [
    h('p', { cls: 'caption' }, summary),
    h('ul', { cls: 'list' },
      row([rowName('Import from Apple Health'), importState], h('span', { cls: 'file-pick' }, file, h('label', { cls: 'btn btn-small', for: 'export-file', id: 'export-pick' }, 'Choose file'))),
      row([rowName('Export everything'), rowSub('One file of JSON lines, gzipped')], exportLink),
    ),
    more('Advanced', h('ul', { cls: 'list' }, keepingRows(exportLink))),
    h('ul', { cls: 'list list-end' }, row([rowName('Delete all health data')], wipe)),
  ];
}

// ----------------------------------------------------------------- account

async function signOut() {
  await api('/api/logout', { method: 'POST', body: {} });
  history.replaceState(null, '', location.pathname);
  location.reload();
}

// Only a member can remove their own account; it asks for their key once more.
function openRemoveAccount() {
  const key = h('input', { id: 'remove-key', name: 'key', type: 'password', autocomplete: 'current-password', required: true });
  const error = h('p', { cls: 'error', role: 'alert' });
  const submit = h('button', { cls: 'btn btn-danger', type: 'submit' }, 'Remove my account and data');
  let dialog = null;
  const form = h('form', { cls: 'stack' },
    h('p', {}, 'This deletes your account and everything stored for you on this server: readings, keys and connections. It cannot be undone. Take an export first if you want to keep your data.'),
    textField('Your key', key, error),
    h('div', { cls: 'dialog-actions' }, h('button', { cls: 'btn', type: 'button', onclick: () => dialog.close() }, 'Cancel'), submit),
  );
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    busy(submit, async () => {
      try {
        await api('/api/account', { method: 'DELETE', body: { key: key.value.trim() } });
        history.replaceState(null, '', location.pathname);
        location.reload();
      } catch (err) {
        error.textContent = err.status === 401 ? 'That is not your key. Nothing was removed.' : err.message;
      }
    });
  });
  dialog = openDialog('Remove your account', form, { focus: key });
}

// A member replaces their own key; it asks for the one they have. The new key is shown once.
function openChangeKey() {
  const key = h('input', { id: 'current-key', name: 'key', type: 'password', autocomplete: 'current-password', required: true });
  const error = h('p', { cls: 'error', role: 'alert' });
  const endAgents = h('input', { type: 'checkbox', id: 'key-end-agents' });
  const submit = h('button', { cls: 'btn btn-primary', type: 'submit' }, 'Make a new key');
  let dialog = null;
  const form = h('form', { cls: 'stack' },
    h('p', {}, 'Your current key stops working and you are signed out on your other devices. Your data stays.'),
    textField('Your current key', key, error),
    h('div', { cls: 'field' },
      h('label', { cls: 'check', for: 'key-end-agents' }, endAgents, h('span', {}, 'Also end every agent key, send key and connected agent')),
      h('p', { cls: 'hint' }, END_AGENTS_WHY),
    ),
    h('div', { cls: 'dialog-actions' }, h('button', { cls: 'btn', type: 'button', onclick: () => dialog.close() }, 'Cancel'), submit),
  );
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    busy(submit, async () => {
      try {
        const made = await api('/api/account/key', { method: 'POST', body: { key: key.value.trim(), end_agents: endAgents.checked } });
        form.replaceChildren(
          h('p', { cls: 'notice is-warn', role: 'status' }, h('strong', {}, 'Save this key now.'), ` It is how you sign in from now on, and it is shown this one time.${endedText(made.ended)}`),
          copyField('Your new key', made.key, { secret: true }),
        );
        state.me = await api('/api/me').catch(() => state.me);
      } catch (err) {
        error.textContent = err.status === 401 ? 'That is not your key. Nothing was changed.' : err.message;
      }
    });
  });
  dialog = openDialog('Change your key', form, { focus: key, onClose: () => refresh(true).catch(() => {}) });
}

function accountPart() {
  const isMember = state.me?.role === 'member';
  // The record of consent, for whoever gave it: when, and for which version of the statement.
  const given = state.me?.consent;
  const agreed = given?.given_at ? `You agreed to the storing of your health data on ${dateText(given.given_at)}, with version ${given.version} of the privacy statement.` : null;
  // Every time the key was replaced is shown, so a replacement the member did not make
  // themselves does not go unseen.
  const when = (at) => new Date(at * 1000).toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' });
  const changes = state.me?.key_changes || [];
  const how = (c) => `${when(c.at)} (${c.how === 'self' ? 'by you, while signed in' : 'with a reset code from the admin'})`;
  const replaced = changes.length > 0 && `Your key was replaced on ${how(changes[0])}.${changes.length > 1 ? ` Before that on ${changes.slice(1).map(how).join(', ')}.` : ''} If that was not you, someone else has signed in as you. Change your key now and tick "Also end every agent key, send key and connected agent": a key or an agent they added keeps working otherwise. Then look at the keys and connected agents under Connections, and at your data, for anything you do not know.`;
  const out = h('button', { cls: 'btn btn-small', type: 'button', id: 'sign-out' }, 'Sign out');
  out.addEventListener('click', () => busy(out, signOut));
  return [
    // A replaced key is said where it cannot be missed: it may not have been the member.
    isMember && replaced && h('p', { cls: 'notice is-warn', id: 'key-replaced' }, replaced),
    h('ul', { cls: 'list' },
      row([rowName(isMember ? `Signed in as ${state.me.name}` : 'Signed in as owner'), agreed && h('div', { cls: 'row-sub', id: 'consent-record' }, agreed)], out),
      isMember && row([rowName('Key'), rowSub('Replace the key you sign in with.')], h('button', { cls: 'btn btn-small', type: 'button', id: 'change-key', onclick: openChangeKey }, 'Change')),
    ),
    isMember && h('ul', { cls: 'list list-end' }, row([rowName('Remove my account'), rowSub('Deletes everything stored for you on this server. This is also how you take back your consent.')], h('button', { cls: 'btn btn-small btn-quiet-danger', type: 'button', id: 'remove-account', onclick: openRemoveAccount }, 'Remove'))),
  ];
}

// ------------------------------------------------------------------- shell

const PARTS = { general: generalPart, profile: profilePart, data: dataPart, account: accountPart, people: () => [peopleSection()], server: () => [serverSection()] };

// On a wide screen the list of parts stays beside the part that is open. On a phone the list
// is its own screen and a part opens from it.
export function renderSettings(part) {
  const pages = settingsPages();
  const open = pages.find((p) => p.id === part);
  const shown = open || pages[0];
  const nav = h('nav', { cls: 'subnav', 'aria-label': 'Settings' }, pages.map((p) =>
    h('a', { href: `#/settings/${p.id}`, 'aria-current': shown.id === p.id ? 'page' : null }, h('span', { cls: 'nav-icon' }, icon(p.icon, 18)), h('span', { cls: 'nav-label' }, p.label), h('span', { cls: 'row-chevron' }, icon('chevron'))),
  ));
  const head = open
    ? pageHead(h('h1', {}, h('a', { cls: 'crumb', href: '#/settings' }, icon('back'), 'Settings'), h('span', { cls: 'crumb-sep', 'aria-hidden': 'true' }, '/'), h('span', {}, open.label)))
    : pageHead('Settings');
  const el = page(`settings${open ? '' : ' is-index'}`, head,
    h('div', { cls: 'settings' }, nav, h('div', { cls: 'settings-part' }, h('h2', { cls: 'part-title' }, shown.label), ...PARTS[shown.id]().filter(Boolean))),
  );
  return el;
}
