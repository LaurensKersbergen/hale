import { api, state, hooks, refresh, num, hm, listText, plural, shiftDay, ago, problemText, hasData, paper, legalLinks, pageHead, page, END_AGENTS_WHY, endedText } from './core.js';
import { h, icon, kbd, MOD, busy, toast, copyButton, slideMarks, textField, openDialog, openCommandMenu, installShortcuts, singleKeysOn, setSingleKeys } from './ui.js';
import { linkLine, pairPanel, connectFlow, renderConnections, openPair, openConnectAgent, areaChoices } from './connect.js';
import { spark } from './chart.js';
import { DAY, rolling } from './trend.js';
import { goalOf, metric, metricInText, minutesFromHeart, pillarLead, writerFor } from './metrics.js';
import { renderData, renderSources, openSwitchDevice } from './views.js';
import { renderSettings, settingsPages } from './settings.js';
import { createPasskey, deviceWay, passkeyProblem, passkeysHere, passkeyUsedHere, rememberPasskey, signInWithPasskey, signinInfo } from './passkey.js';

// ------------------------------------------------------------------ state

const root = document.getElementById('root');
// True while the screen that asks for consent is up: nothing draws over it.
let askingConsent = false;
let cleanup = null;
// Things a page starts (timers, observers) and must stop when it is drawn again.
const cleanups = [];
let lastSnapshot = '';
// What the server said the last time everything was loaded because something had changed, and
// when everything was last loaded.
let lastRevision = null;
let loadedAt = 0;
// Today moves into place once, the first time it is shown.
let todaySeen = false;

hooks.addCleanup = (fn) => cleanups.push(fn);

async function load() {
  const [status, briefing, series, workouts, health, me, theirs] = await Promise.all([
    api('/api/status'),
    api('/api/briefing'),
    api('/api/readings?days=90&bucket=day&metrics=sleep_min,sleep_night_min,steps,exercise_min,vo2max,hrv,hrv_rmssd,resting_hr,intensity_min,strain'),
    api('/api/workouts?days=7'),
    // The page works without it, so a failing health check must not lock anyone out.
    api('/api/health').catch(() => null),
    api('/api/me').catch(() => null),
    // Days only the provider has a value for: the briefing counts them, so the lines do too.
    api('/api/readings?days=90&bucket=day&metrics=resting_hr,hrv_rmssd&computed_by=provider').catch(() => null),
  ]);
  const days = new Map(series.rows.map((r) => [r.day, r]));
  for (const { day, ...own } of theirs?.rows || []) {
    const row = days.get(day) || { day };
    for (const [code, value] of Object.entries(own)) row[code] ??= value;
    days.set(day, row);
  }
  series.rows = [...days.values()].sort((a, b) => (a.day < b.day ? -1 : 1));
  loadedAt = Date.now();
  Object.assign(state, { status, briefing, health, me, series: series.rows, strengthDays: new Set(workouts.workouts.filter((w) => w.strength).map((w) => w.day)) });
  // Uptime and memory change all the time, so only what a person would act on is compared.
  return JSON.stringify([status, briefing.pillars, briefing.focus, briefing.stale, health?.problems, health?.providers]);
}

const PAGES = ['data', 'sources', 'connections', 'settings'];
const PAGE_TITLES = { today: 'Today', data: 'Data', sources: 'Sources', connections: 'Connections', settings: 'Settings' };
// "#/settings/data" is the page "settings" and its part "data".
function route() {
  const [page, part] = location.hash.slice(2).split('/');
  return PAGES.includes(page) ? { page, part: part || null } : { page: 'today', part: null };
}
const go = (hash) => (location.hash === hash ? render(true) : (location.hash = hash));
// A page opened with a key or from the command menu is there at once: nothing moves into place.
let still = false;
const goStill = (hash) => {
  still = true;
  go(hash);
};

// ------------------------------------------------- the papers, and consent

const CONSENT_MISSING = 'Olna stores health data only with your consent. Tick the box to agree.';

// What a person is told before they agree, and the box they tick. Never ticked for them.
//   admin  the person runs this server, so there is no account of theirs to remove
function consentBlock(id, { admin = false } = {}) {
  const box = h('input', { type: 'checkbox', id });
  const el = h('div', { cls: 'consent-data' },
    h('p', {}, h('strong', {}, 'What Olna stores for you on this server')),
    h('ul', { cls: 'plain consent-facts' },
      h('li', {}, 'The health data your sources send: from the iPhone app every kind you allow in Apple Health, with sleep and workouts, and what you connect or upload yourself. When you allow them, that includes kinds that say a lot about a person, such as the cycle log, pregnancy, blood glucose and blood pressure.'),
      h('li', {}, 'With each reading: the time, the unit and the device or app that measured it. A device name can hold a first name.'),
      h('li', {}, 'Day values Olna works out from it, a log of deliveries, and your settings.'),
      h('li', {}, 'Your name, when you agreed here and to which version of the privacy statement. Keys are kept as hashes.'),
    ),
    h('p', {}, 'It is kept in a database file of your own until you remove it. The agents you connect can read it; nobody else who signs in here can.'),
    h('p', {}, admin
      ? 'You can take your consent back at any time. Taking it back means removing the account, and yours is the server itself: stop the server and delete its data folder. Deleting all health data under Settings removes the data, and keeps the record that you agreed.'
      : 'You can take your consent back at any time by removing your account under Settings. That deletes everything stored for you.'),
    h('p', {}, 'The details are in the ', paper('/privacy', 'privacy statement'), ' and the ', paper('/terms', 'terms'), '.'),
    h('label', { cls: 'check consent-check', for: id }, box, h('span', {}, 'I agree that Olna stores and processes my health data on this server, as the privacy statement describes.')),
  );
  return { el, box };
}

// ------------------------------------------------------------------ flows

// Signing in, joining, a lost key, consent and approving an agent are flows: one step per
// screen, in a narrow column in the middle, with the one button that moves on.
//   step, of   where this screen is in its flow, when it has more than one step
//   wide       room for text that has to be read (consent, a key)
// top stands in for the mark: the mark, linked to what is being connected.
function flowScreen({ title, step, of, wide = false, cls = '', top }, ...body) {
  const progress = of > 1 && h('p', { cls: 'steps-at' }, h('span', { cls: 'progress', 'aria-hidden': 'true' }, Array.from({ length: of }, (_, i) => h('span', { cls: i + 1 === step ? 'is-active' : i + 1 < step ? 'is-done' : '' }))), h('span', { cls: 'visually-hidden' }, `Step ${step} of ${of}`));
  return h('main', { cls: `flow${wide ? ' flow-wide' : ''} ${cls}` }, h('div', { cls: 'flow-top' }, top || h('img', { cls: 'flow-mark', src: '/icon.svg', alt: '', width: 40, height: 40 }), progress), h('h1', {}, title), ...body);
}
const flow = (options, ...body) => root.replaceChildren(flowScreen(options, ...body));

// One field with the arrow that sends it, for a step that asks one thing. Its name is the
// placeholder; a screen reader gets it as the label.
function arrowField(input, label, action) {
  input.placeholder = label;
  input.setAttribute('aria-label', label);
  const go = h('button', { cls: 'btn btn-primary arrow-go', type: 'submit', 'aria-label': action }, icon('arrow', 20));
  return { el: h('div', { cls: 'arrow-field' }, input, go), go };
}

// The button that moves on wakes up when the step is complete. A password manager can fill
// a field without telling the page, so the field is looked at again every moment.
function gate(button, ...inputs) {
  const filled = (el) => (el.type === 'checkbox' ? el.checked : el.value.trim() !== '' || el.matches(':autofill'));
  const sync = () => (button.disabled = !inputs.every(filled));
  for (const el of inputs) for (const ev of ['input', 'change']) el.addEventListener(ev, sync);
  const timer = setInterval(() => (button.isConnected ? sync() : clearInterval(timer)), 300);
  sync();
}

const tooMany = 'Too many attempts. Try again in 15 minutes.';

// One field and the arrow that sends it. Everything for someone without a key is behind "No key?".
function renderLogin(message) {
  const input = h('input', { id: 'owner-key', name: 'key', type: 'password', autocomplete: 'current-password', required: true, 'aria-describedby': 'owner-key-error' });
  const error = h('p', { cls: 'error', role: 'alert', id: 'owner-key-error' }, message || '');
  const { el: field, go: submit } = arrowField(input, 'Your key', 'Sign in');
  const help = h('button', { cls: 'link', type: 'button', id: 'show-help' }, 'No key?');
  help.addEventListener('click', openNoKey);
  const form = h('form', { cls: 'flow-form arrow-form' }, field, h('div', { cls: 'arrow-under' }, error, help));
  const clear = () => {
    error.textContent = '';
    input.removeAttribute('aria-invalid');
  };
  input.addEventListener('input', clear);
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    clear();
    busy(submit, async () => {
      try {
        await api('/api/login', { method: 'POST', body: { key: input.value.trim() } });
        await start();
      } catch (err) {
        error.textContent = err.status === 401 ? 'That key is not right. Check that you copied all of it.' : err.status === 429 ? tooMany : err.message;
        if (err.status === 401) input.setAttribute('aria-invalid', 'true');
        input.focus();
        input.select();
      }
    });
  });
  gate(submit, input);

  // A browser that made or used a passkey opens with that and nothing else: one button. The
  // key is one press away. Any other browser opens with the key, as before, and where the
  // server knows passkeys a quiet line offers that way too. Nothing on the page moves.
  const withPasskey = async (button, problem) => {
    clear();
    problem.textContent = '';
    await busy(button, async () => {
      try {
        await signInWithPasskey();
        await start();
      } catch (err) {
        problem.textContent = passkeyProblem(err);
      }
    });
  };
  const notice = consentQuery != null && h('p', { cls: 'notice', role: 'status' }, 'An app wants to connect to your data. Sign in first; you decide on the next screen.');
  if (passkeyUsedHere() && !message) {
    const problem = h('p', { cls: 'error', role: 'alert' });
    const go = h('button', { cls: 'btn btn-primary btn-block', type: 'button', id: 'passkey-signin' }, 'Sign in with a passkey');
    const other = h('button', { cls: 'btn btn-quiet btn-block', type: 'button', id: 'use-key' }, 'Use a key instead');
    const way = h('div', { cls: 'stack flow-stack passkey-way' }, go, problem, other);
    go.addEventListener('click', () => withPasskey(go, problem));
    other.addEventListener('click', () => {
      form.classList.add('is-arriving');
      way.replaceWith(form);
      input.focus();
    });
    flow({ title: 'Sign in to Olna' }, notice, way, legalLinks());
    // The passkeys of this server may be gone since: then the hint goes, and the key comes back.
    signinInfo().then((info) => {
      if (info.passkeys) return;
      rememberPasskey(false);
      if (way.isConnected) way.replaceWith(form);
    });
    return;
  }
  flow({ title: 'Sign in to Olna' }, notice, form, legalLinks());
  input.focus();
  if (passkeysHere()) {
    signinInfo().then((info) => {
      if (!info.passkeys || !form.isConnected) return;
      const go = h('button', { cls: 'link', type: 'button', id: 'passkey-signin' }, 'Sign in with a passkey');
      go.addEventListener('click', () => withPasskey(go, error));
      // On the line under the field, across from "No key?". What goes wrong gets a line of its own.
      help.before(go);
      help.parentNode.classList.add('has-two');
    });
  }
}

function openNoKey() {
  // The next screen is drawn under the sheet at once, and gets the focus when the sheet is gone.
  const to = (render) => () => {
    render();
    dialog.close();
  };
  const press = (id, name, mark, render) => h('li', { cls: 'row-link' }, h('button', { cls: 'row-press', type: 'button', id, onclick: to(render) }, h('span', { cls: 'row-icon' }, icon(mark)), h('span', { cls: 'row-main' }, h('span', { cls: 'row-name' }, name)), h('span', { cls: 'row-chevron' }, icon('chevron'))));
  const join = press('show-join', 'I have a code', 'person', () => renderJoin(''));
  const dialog = openDialog('No key?', h('ul', { cls: 'list' },
    join,
    press('show-reset', 'I lost my key', 'key', renderReset),
    h('li', { cls: 'row' }, h('span', { cls: 'row-icon' }, icon('server')), h('div', { cls: 'row-main' }, h('div', { cls: 'row-name' }, 'I run this server'), h('div', { cls: 'row-sub' }, 'Your key is in ', h('code', {}, 'data/owner-key'), ' on the server, or in OWNER_KEY if you set it.'))),
  ), { focus: join.firstChild, onClose: () => root.querySelector('.flow input')?.focus() });
}

// ------------------------------------------------------------- a lost key

// A member who lost their key asks the admin for a reset code and trades it here for a new
// key. The server makes the key and shows it once, on the next screen.
function renderReset() {
  const codeInput = h('input', { id: 'reset-code', name: 'code', type: 'text', autocomplete: 'off', autocapitalize: 'characters', spellcheck: 'false', required: true });
  const error = h('p', { cls: 'error', role: 'alert' });
  // On unless the member turns it off: a key someone else made while they had the account
  // would otherwise keep reading after the reset.
  const endAgents = h('input', { type: 'checkbox', id: 'reset-end-agents', checked: true });
  const submit = h('button', { cls: 'btn btn-primary btn-block', type: 'submit' }, 'Get a new key');
  const form = h('form', { cls: 'flow-form' },
    textField('Reset code', codeInput, error),
    h('div', { cls: 'field' },
      h('label', { cls: 'check', for: 'reset-end-agents' }, endAgents, h('span', {}, 'Also end every agent key, send key and connected agent')),
      h('p', { cls: 'hint' }, END_AGENTS_WHY),
    ),
    submit,
  );
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    error.textContent = '';
    busy(submit, async () => {
      try {
        const made = await api('/api/reset', { method: 'POST', body: { code: codeInput.value.trim(), end_agents: endAgents.checked } });
        renderNewKey({ ...made, title: `A new key for ${made.name}`, note: endedText(made.ended), step: 2, of: 2 });
      } catch (err) {
        error.textContent = err.status === 401 ? 'That code is not right, was used already or has expired. Ask for a new one.' : err.status === 429 ? 'Too many attempts. Try again later.' : err.message;
      }
    });
  });
  gate(submit, codeInput);
  const back = h('button', { cls: 'link', type: 'button' }, 'Sign in with a key');
  back.addEventListener('click', () => renderLogin(''));
  flow({ title: 'I lost my key', step: 1, of: 2 },
    h('p', { cls: 'flow-lead' }, 'Ask whoever runs this server for a reset code. Your data stays.'),
    form,
    h('p', { cls: 'flow-links' }, back),
  );
  codeInput.focus();
}

// ------------------------------------------------------------------- join

// Someone who was given an invitation code makes their account here, in three steps: who
// they are, what they agree to, and the key they get. The server answers with the key once,
// so the page does not move on until they say they saved it.
function renderJoin(code, { name = '', email = '', message = '', needEmail = false } = {}) {
  const codeInput = h('input', { id: 'join-code', name: 'code', type: 'text', autocomplete: 'off', autocapitalize: 'characters', spellcheck: 'false', required: true, value: code || null });
  const nameInput = h('input', { id: 'join-name', name: 'name', type: 'text', autocomplete: 'name', required: true, maxlength: 40, value: name || null });
  // Where whoever runs this server can reach the person about their account. A service for
  // other people asks everyone; on a server of one's own it can stay empty.
  const emailInput = h('input', { id: 'join-email', name: 'email', type: 'email', autocomplete: 'email', inputmode: 'email', spellcheck: 'false', maxlength: 254, required: needEmail, value: email || null, 'aria-describedby': 'join-email-why' });
  const error = h('p', { cls: 'error', role: 'alert' }, message);
  // An invitation link brings the code, so it is not asked again. A code that did not work
  // is shown again, to be corrected.
  const known = code && !/code/i.test(message);
  const next = h('button', { cls: 'btn btn-primary btn-block', type: 'submit' }, 'Continue');
  const emailError = h('p', { cls: 'error', role: 'alert' });
  const emailField = textField(needEmail ? 'E-mail' : 'E-mail (optional)', emailInput, emailError);
  emailField.append(h('p', { cls: 'hint', id: 'join-email-why' }, 'Only to reach you about your account.'));
  emailInput.setAttribute('aria-describedby', 'join-email-why join-email-error');
  emailInput.addEventListener('input', () => {
    emailError.textContent = '';
    emailInput.removeAttribute('aria-invalid');
  });
  const form = known
    ? h('form', { cls: 'flow-form' }, h('div', { hidden: true }, codeInput), textField('Your name', nameInput, error), emailField, next)
    : h('form', { cls: 'flow-form' }, textField('Invitation code', codeInput, error), textField('Your name', nameInput), emailField, next);
  // The page says what is wrong in its own words, where it is wrong, before the next step.
  form.noValidate = true;
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const address = emailInput.value.trim();
    if (address && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(address)) {
      emailError.textContent = 'That is not an e-mail address yet. It looks like name@example.com.';
      emailInput.setAttribute('aria-invalid', 'true');
      emailInput.focus();
      return;
    }
    renderJoinConsent({ code: codeInput.value.trim(), name: nameInput.value.trim(), email: address, needEmail });
  });
  gate(next, ...[codeInput, nameInput, needEmail && emailInput].filter(Boolean));
  const back = h('button', { cls: 'link', type: 'button' }, 'Sign in with a key');
  back.addEventListener('click', () => renderLogin(''));
  flow({ title: 'Join Olna', step: 1, of: 3 }, form, h('p', { cls: 'flow-links' }, back), legalLinks());
  (known ? nameInput : codeInput).focus();
  // What the server asks is known a moment later, the first time: the field then says so.
  if (!needEmail) {
    signinInfo().then((info) => {
      if (info.email !== 'required' || !form.isConnected) return;
      renderJoin(codeInput.value.trim(), { name: nameInput.value.trim(), email: emailInput.value.trim(), message, needEmail: true });
    });
  }
}

function renderJoinConsent({ code, name, email = '', needEmail = false }) {
  const error = h('p', { cls: 'error', role: 'alert' });
  const consent = consentBlock('join-consent');
  const submit = h('button', { cls: 'btn btn-primary', type: 'submit' }, 'Join');
  const back = h('button', { cls: 'btn', type: 'button' }, 'Back');
  back.addEventListener('click', () => renderJoin(code, { name, email, needEmail }));
  const form = h('form', { cls: 'flow-form' }, consent.el, error, h('div', { cls: 'flow-actions' }, back, submit));
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    error.textContent = '';
    // The server refuses a join without it as well.
    if (!consent.box.checked) return void (error.textContent = CONSENT_MISSING);
    busy(submit, async () => {
      try {
        const joined = await api('/api/join', { method: 'POST', body: { code, name, consent: true, ...(email ? { email } : {}) } });
        renderWelcome({ ...joined, step: 3, of: 3 });
      } catch (err) {
        // A code that does not work is fixed one step back, where the code is. So is an
        // e-mail address that is missing or is not one.
        if (err.status === 401) return renderJoin(code, { name, email, needEmail, message: 'That code is not right, was used already or has expired. Ask for a new one.' });
        if (err.status === 400 && /e-mail/i.test(err.message)) return renderJoin(code, { name, email, needEmail: true, message: 'Give an e-mail address, like name@example.com.' });
        error.textContent = err.status === 429 ? 'Too many attempts. Try again later.' : err.status === 404 ? 'This server does not take new people. Ask whoever runs it.' : err.message;
      }
    });
  });
  flow({ title: 'Your health data on this server', step: 2, of: 3, wide: true },
    h('p', { cls: 'flow-lead' }, 'You get a place of your own on this server. Nobody else who signs in here can read your data, not even the person who invited you. Whoever runs the server itself could still read its disk.'),
    form,
    legalLinks(),
  );
  root.querySelector('h1').setAttribute('tabindex', '-1');
  root.querySelector('h1').focus();
}

// Someone who was on this server before consent was asked sees this once, after signing in.
function renderDataConsent() {
  askingConsent = true;
  const admin = state.me?.role === 'admin';
  const consent = consentBlock('data-consent', { admin });
  const error = h('p', { cls: 'error', role: 'alert' });
  const submit = h('button', { cls: 'btn btn-primary', type: 'submit', id: 'consent-continue' }, 'Continue');
  const out = h('button', { cls: 'btn', type: 'button' }, 'Sign out');
  const form = h('form', { cls: 'flow-form' }, consent.el, error, h('div', { cls: 'flow-actions' }, out, submit));
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    error.textContent = '';
    if (!consent.box.checked) return void (error.textContent = CONSENT_MISSING);
    busy(submit, async () => {
      try {
        const done = await api('/api/consent', { method: 'POST', body: { consent: true } });
        state.me = { ...state.me, consent: done.consent };
        askingConsent = false;
        // Only now does the server show anything: the page is loaded from the start, and an
        // agent that was waiting to be approved gets its screen next.
        await start();
      } catch (err) {
        error.textContent = err.message;
      }
    });
  });
  out.addEventListener('click', async () => {
    await api('/api/logout', { method: 'POST', body: {} });
    askingConsent = false;
    renderLogin('');
  });
  flow({ title: 'Your health data on this server', wide: true },
    h('p', { cls: 'flow-lead' }, admin ? 'You are no longer the only one on this server, or it is run as a service. Olna asks everyone, once, to agree to the storing of their health data. That includes you.' : 'Olna now asks everyone, once, to agree to the storing of their health data. Nobody else who signs in here can read yours. Whoever runs the server itself could still read its disk.'),
    form,
    legalLinks(),
  );
}

// Joined. Where the device can keep a passkey, that is how they sign in from now on: nothing
// to save, nothing to lose in a drawer. The key is the other way, one press away.
async function renderWelcome({ name, key, step, of }) {
  const withKey = () => renderNewKey({ name, key, step, of });
  if (!passkeysHere()) return withKey();
  // Making a passkey takes a session, so the key the server just made signs in here once.
  try {
    await api('/api/login', { method: 'POST', body: { key } });
  } catch {
    return withKey();
  }
  const error = h('p', { cls: 'error', role: 'alert' });
  const make = h('button', { cls: 'btn btn-primary btn-block', type: 'button', id: 'passkey-create' }, 'Create a passkey');
  const other = h('button', { cls: 'btn btn-quiet btn-block', type: 'button', id: 'passkey-skip' }, 'Use a key instead');
  other.addEventListener('click', withKey);
  make.addEventListener('click', async () => {
    error.textContent = '';
    const made = await busy(make, async () => {
      try {
        await createPasskey();
        return true;
      } catch (err) {
        error.textContent = passkeyProblem(err, 'Or use a key instead.');
        return false;
      }
    });
    if (!made) return;
    // A moment to see that it worked, before the page moves on.
    other.hidden = true;
    make.classList.add('is-done');
    make.setAttribute('aria-disabled', 'true');
    make.replaceChildren(icon('check', 18), 'Passkey saved');
    await new Promise((r) => setTimeout(r, 700));
    await start();
  });
  flow({ title: `Welcome, ${name}`, step, of },
    h('p', { cls: 'flow-lead' }, 'A passkey lets you sign in with ', h('strong', {}, deviceWay()), '. No password to remember, nothing to save.'),
    h('div', { cls: 'stack flow-stack passkey-way' }, make, error, other),
  );
  make.focus();
}

// The key, shown this one time. The way on opens when the person says it is saved.
function renderNewKey({ name, key, title = `Welcome, ${name}`, note = '', step, of }) {
  const saved = h('input', { type: 'checkbox', id: 'key-saved' });
  const next = h('button', { cls: 'btn btn-primary btn-block', type: 'button', id: 'key-continue', disabled: true }, 'Continue');
  const error = h('p', { cls: 'error', role: 'alert' });
  gate(next, saved);
  next.addEventListener('click', () =>
    busy(next, async () => {
      try {
        await api('/api/login', { method: 'POST', body: { key } });
        await start();
      } catch (err) {
        error.textContent = err.status === 429 ? tooMany : err.message;
      }
    }));
  flow({ title, step, of, wide: true, cls: 'flow-key' },
    h('p', { cls: 'notice is-warn', role: 'status' }, h('strong', {}, 'Save this key now.'), ' Nobody can show it to you again.', note),
    h('div', { cls: 'key-card', role: 'group', 'aria-label': 'Your key' },
      h('div', { cls: 'field-box' }, h('code', { tabindex: '0' }, key), copyButton(key)),
    ),
    h('label', { cls: 'check', for: 'key-saved' }, saved, h('span', {}, 'I saved it')),
    error,
    next,
  );
  root.querySelector('.copy').focus();
}

// ----------------------------------------------------------------- consent

// An agent that signs in through OAuth sends the browser to /oauth/authorize. The request
// it made is in the address; it is read once, before anything changes the address bar.
const consentQuery = location.pathname === '/oauth/authorize' ? location.search : null;

// Shows who is asking and what they get, and waits for the person to approve or refuse.
// Everything the app says about itself is put on the page as text.
async function renderConsent() {
  let info;
  try {
    info = await api('/api/oauth/consent', { method: 'POST', body: { query: consentQuery } });
  } catch (err) {
    if (err.status === 401) return renderLogin('');
    return flow({ title: 'This request cannot be handled', wide: true }, h('p', { cls: 'error', role: 'alert' }, err.message), h('p', { cls: 'hint' }, 'Nothing was connected. Start again from the app.'));
  }
  // The request itself is wrong: the app is told, as OAuth asks.
  if (info.redirect) return location.assign(info.redirect);

  const error = h('p', { cls: 'error', role: 'alert' });
  const approve = h('button', { cls: 'btn btn-primary', type: 'button', id: 'consent-approve' }, 'Approve');
  // One box per area. Meals, the cycle and pregnancy come unticked: the person ticks them.
  const choices = areaChoices(info.areas || [], { id: 'consent-area', onChange: (list) => (error.textContent = list.length ? '' : 'Tick at least one, or refuse.') });
  const refuse = h('button', { cls: 'btn', type: 'button', id: 'consent-refuse' }, 'Refuse');
  const decide = (yes) =>
    busy(yes ? approve : refuse, async () => {
      approve.disabled = refuse.disabled = true;
      error.textContent = '';
      try {
        const { redirect } = await api('/api/oauth/decision', { method: 'POST', body: { query: consentQuery, ticket: info.ticket, approve: yes, ...(yes ? { areas: choices.value() } : {}) } });
        // The line is drawn and the tick lands, and then the browser goes back to the app.
        if (yes) {
          top.replaceWith(linkLine(info.client.name, 'is-ok'));
          if (!matchMedia('(prefers-reduced-motion: reduce)').matches) await new Promise((r) => setTimeout(r, 600));
        }
        location.assign(redirect);
        // The buttons stay as they are until the browser has left.
        await new Promise((r) => setTimeout(r, 4000));
      } catch (err) {
        error.textContent = err.message;
      }
      approve.disabled = refuse.disabled = false;
    });
  approve.addEventListener('click', () => decide(true));
  refuse.addEventListener('click', () => decide(false));
  const other = h('button', { cls: 'link', type: 'button' }, info.person ? 'Not you?' : 'Sign in as someone else');
  other.addEventListener('click', async () => {
    await api('/api/logout', { method: 'POST', body: {} });
    renderLogin('');
  });
  const top = linkLine(info.client.name, info.existing ? '' : 'is-todo');
  const client = h('span', { id: 'consent-client' }, info.client.name);
  const host = h('code', { id: 'consent-host' }, info.redirect_host);
  const end = [error, h('div', { cls: 'flow-actions' }, refuse, approve), h('p', { cls: 'caption consent-who' }, info.person && `Signed in as ${info.person}. `, other), legalLinks()];
  // An agent that is connected already and asks for more (a step-up): only what is new.
  if (info.existing) {
    return flow({ title: 'Allow more?', wide: true, cls: 'consent', top },
      h('p', { cls: 'flow-lead' }, client, ' is already connected and asks for more access.'),
      choices.el,
      h('p', { cls: 'hint', id: 'consent-existing' }, 'It may already ', mayAlready(info.existing), '. That stays as it is.'),
      h('p', { cls: 'notice is-warn' }, 'Approve only if you just asked for this. You go to ', host, ' next.'),
      ...end,
    );
  }
  // Approved another agent before: the boxes start as they are for that one, and one line says
  // so. The boxes themselves are one press away.
  const same = info.same_as && sameAs(info, choices);
  const writes = (info.areas || []).some((a) => a.write);
  flow({ title: ['Connect ', client, '?'], wide: true, cls: 'consent', top },
    h('p', { cls: 'flow-lead' }, same ? 'It asks for access to your health data.' : writes ? 'It asks to read your health data and to remember things for you.' : 'It asks to read your health data.'),
    same,
    choices.el,
    !same && h('p', { cls: 'hint' }, CANNOT(writes)),
    h('p', { cls: 'hint' }, writes ? 'You can change this later, and undo what it saved, under Connections.' : 'You can change this later under Connections.'),
    h('p', { cls: 'notice is-warn' }, 'Approve only if you just started this yourself. ', ...(info.loopback
      ? ['You go back to an app on this computer (', host, '). Olna cannot check its name.']
      : ['You go to ', host, ' next. Check that it belongs to this app, because Olna cannot.'])),
    ...end,
  );
}

const CANNOT = (writes) => (writes ? 'It cannot change or delete your health data, or connect anything.' : 'It cannot change, add or delete anything.');

// What the ticked boxes come to, a line for each: "Read everything except meals, the menstrual
// cycle and pregnancy" and "Remember things for you".
function choiceLines(areas, ticked) {
  const on = (a) => ticked.includes(a.area);
  const reads = areas.filter((a) => !a.write);
  const sensitive = reads.filter((a) => a.area === 'events');
  const rest = reads.filter((a) => a.area !== 'events');
  const lower = (a) => a.name.charAt(0).toLowerCase() + a.name.slice(1);
  const read = !reads.some(on) ? null
    : reads.every(on) ? 'everything'
    : rest.length > 1 && rest.every(on) ? `everything except ${listText(sensitive.map(lower))}`
    : listText(reads.filter(on).map((a) => (a.area === 'briefing' || a.area === 'profile' ? `your ${lower(a)}` : lower(a))));
  const also = areas.filter((a) => a.write && on(a)).map((a) => WRITE_WORDS[a.area.replace(/^write:/, '')] ?? lower(a));
  if (!read) return [];
  return [`Read ${read}`, ...also.map((text) => text.charAt(0).toUpperCase() + text.slice(1))];
}

// The line that stands in for the boxes when they start the same as for another agent, with
// the way to the boxes.
function sameAs(info, choices) {
  const said = h('ul', { cls: 'may-list', id: 'consent-summary', 'aria-live': 'polite' });
  const line = (mark, text) => h('li', { cls: mark === 'check' ? '' : 'is-not' }, icon(mark, 18), h('span', {}, text));
  const say = () => {
    const lines = choiceLines(info.areas, choices.value());
    said.replaceChildren(...(lines.length ? lines.map((text) => line('check', text)) : [line('close', 'Nothing is ticked')]), line('close', CANNOT(info.areas.some((a) => a.write)).replace(/^It cannot/, 'Cannot').replace(/\.$/, '')));
  };
  say();
  choices.el.addEventListener('change', say);
  choices.el.hidden = true;
  choices.el.id = 'consent-choices';
  const change = h('button', { cls: 'link', type: 'button', id: 'consent-change', 'aria-expanded': 'false', 'aria-controls': choices.el.id }, 'Change');
  change.addEventListener('click', () => {
    choices.el.hidden = !choices.el.hidden;
    change.setAttribute('aria-expanded', String(!choices.el.hidden));
    change.textContent = choices.el.hidden ? 'Change' : 'Done';
    if (!choices.el.hidden) choices.el.querySelector('input')?.focus();
  });
  const { name, more } = info.same_as;
  return h('div', { cls: 'same-as', role: 'group', 'aria-labelledby': 'consent-same' },
    h('div', { cls: 'same-as-head' }, h('strong', { id: 'consent-same' }, `The same as ${name}`), change),
    said,
    more.length > 0 && h('p', { cls: 'hint', id: 'consent-more' }, `${name} may also ${listText(more.map((m) => (/^change/.test(m) ? m : `read ${m}`)))}. To allow that here too, choose Change.`),
  );
}

// "read everything and remember things for you": what an agent holds, in words.
const WRITE_WORDS = { memory: 'remember things for you', settings: 'change your settings' };
function mayAlready({ reads, writes = [] }) {
  return listText([`read ${reads}`, ...writes.map((w) => WRITE_WORDS[w] ?? w)]);
}

// ----------------------------------------------------------- approving more

// An agent or a key that needed a permission it lacks hands the person a link to /approve.
// It is read once, before anything changes the address bar.
const approvalId = location.pathname === '/approve' ? (new URLSearchParams(location.search).get('r') ?? '') : null;

// Shows what the agent asks for, and lets the person allow it or say no. Nothing is allowed
// without the click: the link only says what was asked.
async function renderApproval() {
  const gone = (message) => flow({ title: 'Nothing to approve', wide: true }, h('p', { cls: 'error', role: 'alert' }, message), h('p', { cls: 'hint' }, 'Nothing was changed. Ask the agent again if you still want this.'));
  let info;
  try {
    info = await api('/api/approvals/show', { method: 'POST', body: { id: approvalId } });
  } catch (err) {
    if (err.status === 401) return renderLogin('');
    return gone(err.message);
  }
  const error = h('p', { cls: 'error', role: 'alert' });
  const approve = h('button', { cls: 'btn btn-primary', type: 'button', id: 'approval-approve' }, 'Approve');
  const refuse = h('button', { cls: 'btn', type: 'button', id: 'approval-refuse' }, 'Refuse');
  const leave = () => {
    history.replaceState(null, '', '/');
    return start();
  };
  const decide = (yes) =>
    busy(yes ? approve : refuse, async () => {
      error.textContent = '';
      try {
        await api('/api/approvals/decide', { method: 'POST', body: { id: approvalId, approve: yes } });
        toast(yes ? `${info.name} may now ${listText(info.items.map((i) => (i.write ? i.short : `read ${i.short}`)))}.` : `Refused. What ${info.name} may do stays the same.`);
        await leave();
      } catch (err) {
        error.textContent = err.message;
      }
    });
  approve.addEventListener('click', () => decide(true));
  refuse.addEventListener('click', () => decide(false));
  flow({ title: 'Allow more?', wide: true, cls: 'consent' },
    h('p', { cls: 'flow-lead' }, h('strong', { id: 'approval-name' }, info.name), info.kind === 'agent' ? ' asks for more access:' : ' (a key) asks for more access:'),
    h('ul', { cls: 'plain consent-facts', id: 'approval-items' }, info.items.map((i) => h('li', {}, h('strong', {}, i.name), ' ', h('span', { cls: 'hint' }, i.detail)))),
    h('p', { cls: 'hint' }, 'You can take this back at any time, under Connections.'),
    error,
    h('div', { cls: 'flow-actions' }, refuse, approve),
  );
}

// -------------------------------------------------------------- onboarding

function renderOnboarding() {
  const ob = state.onboarding;
  const finish = async () => {
    localStorage.setItem('hale-onboarded', '1');
    state.onboarding = null;
    history.replaceState(null, '', '#/');
    await load().catch(() => {});
    render(true);
  };
  const skip = h('button', { cls: 'btn btn-quiet', type: 'button', onclick: finish }, 'Skip setup');

  if (ob.step === 1) {
    const next = h('button', { cls: 'btn btn-primary', type: 'button', disabled: true }, 'Continue');
    next.addEventListener('click', () => {
      state.onboarding = { step: 2 };
      render(true);
    });
    const panel = pairPanel({ onPaired: () => (next.disabled = false) });
    cleanup = panel.stop;
    return flowScreen({ title: 'Connect your iPhone', step: 1, of: 2, cls: 'onboarding' },
      panel.el,
      h('div', { cls: 'flow-actions' }, skip, next),
    );
  }

  // The second step is the pages of connectFlow, each drawn as a screen of this flow.
  let screen = h('main');
  const show = (title, lead, body, { picture, actions = [], back, focus } = {}) => {
    const parts = [body].flat(Infinity).filter(Boolean);
    const folded = (part) => part.matches?.('details');
    // Waiting starts once the main button is pressed, so it is said under that button.
    const waiting = (part) => actions.length > 0 && part.matches?.('.live');
    const next = flowScreen({ title, step: 2, of: 2, cls: 'onboarding', top: picture },
      lead && h('p', { cls: 'hint' }, lead),
      parts.filter((part) => !folded(part) && !waiting(part)),
      h('div', { cls: 'stack flow-stack' }, actions, parts.filter(waiting), back && h('button', { cls: 'btn btn-quiet btn-block', type: 'button', onclick: back }, 'Back')),
      // What is folded away is for the few who need it: it stands under the buttons.
      parts.filter(folded),
    );
    const moved = screen.isConnected;
    screen.replaceWith(next);
    screen = next;
    next.querySelector('h1').setAttribute('tabindex', '-1');
    if (moved) ((focus && next.querySelector(focus)) || next.querySelector('h1')).focus();
  };
  cleanup = connectFlow({ show, done: finish, first: [h('button', { cls: 'btn btn-quiet btn-block', type: 'button', id: 'connect-later', onclick: finish }, 'Not now')] }).stop;
  return screen;
}

// ------------------------------------------------------------------ today

// The last seven days as blocks: a day that counted has the colour.
function weekBlocks() {
  const end = state.briefing.date;
  return h('span', { cls: 'spark week', 'aria-hidden': 'true' }, [-6, -5, -4, -3, -2, -1, 0].map((n) => {
    const day = shiftDay(end, n);
    return h('span', { cls: state.strengthDays.has(day) ? 'is-on' : '' }, h('i', {}), new Date(`${day}T12:00:00`).toLocaleDateString('en-US', { weekday: 'narrow' }));
  }));
}

const pointsOf = (metric) => state.series.filter((r) => r[metric] != null).map((r) => ({ t: Date.parse(`${r.day}T00:00:00Z`), v: r[metric] }));
// The last month as a line.
const monthOf = (points) => {
  const since = Date.parse(`${state.briefing.date}T00:00:00Z`) - 29 * DAY;
  return spark(points.filter((p) => p.t >= since));
};

// The line in a tile is its number day by day, so it ends on the number beside it: each night, or
// the seven days up to each day, as an average or, for exercise minutes, a total.
function lineOf(code, period) {
  const end = Date.parse(state.briefing.as_of);
  if (code === 'sleep') return monthOf(state.series.filter((r) => r.sleep_min != null).map((r) => ({ t: Date.parse(r.day), v: r.sleep_night_min ?? r.sleep_min })));
  if (period === 'night') return monthOf(pointsOf(code));
  if (code === 'vo2max') return monthOf(pointsOf(code));
  if (code === 'exercise_min') return monthOf(rolling(pointsOf(minutesFromHeart(state.briefing) ? 'intensity_min' : code), { total: true, end }));
  // Today's steps are not all there yet.
  if (code === 'steps') return monthOf(rolling(pointsOf(code).filter((p) => p.t < end)));
  return monthOf(rolling(pointsOf(code)));
}

// One tile, one number, one chart. The number is the headline number of its kind (see metrics.js),
// so the chart behind it opens on the same one. The heading above the tiles says what it covers.
const shortDay = (t) => new Date(t).toLocaleDateString('en-US', { timeZone: 'UTC', month: 'short', day: 'numeric' });
const tile = (code, unit) => {
  const { v, period, t } = pillarLead(code, state.briefing);
  return { to: `#/data/${code}`, value: code === 'sleep' ? hm(v) : writerFor(metric(code))(v), unit, night: period === 'night' ? t : null, chart: () => lineOf(code, period) };
};
const PILLARS = {
  sleep: (f, goal) => tile('sleep', `of ${goalOf('sleep', goal).text}`),
  cardio(f, goal) {
    if (f.exercise_min_7d != null) return tile('exercise_min', `of ${goalOf('exercise_min', goal).text} min`);
    if (f.steps_avg_7d != null || f.steps_today != null) return tile('steps', `of ${goalOf('steps', goal).text} steps ${f.steps_avg_7d != null ? 'a day' : 'today'}`);
    if (f.vo2max == null) return tile('cardio_load', 'points a day');
    return tile('vo2max', `VO₂ max on ${shortDay(Date.parse(f.vo2max_measured))}`);
  },
  strength: (f, goal) => ({ value: String(f.last_7d_days), unit: `of ${plural(goal.strength_days_week, 'day')}`, chart: weekBlocks }),
  // HRV, or resting heart rate when that is further off: the briefing says which.
  recovery: (f) => tile(f.led_by, `${metric(f.led_by).unit} ${metricInText(f.led_by)}`),
};

// The last seven days as bars, each filled as far as it got of `full`.
function weekBars(code, full) {
  const end = state.briefing.date;
  const by = new Map(state.series.map((r) => [r.day, r[code]]));
  return h('span', { cls: 'spark week is-filled', 'aria-hidden': 'true' }, [-6, -5, -4, -3, -2, -1, 0].map((n) => {
    const day = shiftDay(end, n);
    const bar = h('b', {});
    bar.style.height = `${Math.round(100 * Math.min(1, (by.get(day) || 0) / full))}%`;
    return h('span', {}, h('i', {}, bar), new Date(`${day}T12:00:00`).toLocaleDateString('en-US', { weekday: 'narrow' }));
  }));
}

// What today can take and what tonight asks for. Neither is there when the numbers are of an
// earlier day.
function todayTiles() {
  const b = state.briefing;
  const facts = Object.fromEntries(b.pillars.map((p) => [p.id, p.facts || {}]));
  const { strain_pct: strain, strain_day: day, strain_target_low: low, strain_target_high: high, strain_needs: needs } = facts.cardio;
  const { need_tonight_min: need, lights_out: lights } = facts.sleep;
  if (b.stopped) return [];
  const most = Math.max(100, ...state.series.map((r) => r.strain || 0));
  return [
    strain != null && day === b.date && { p: { id: 'strain', name: 'Strain' }, to: '#/data/strain', value: `${strain}%`, unit: low == null ? 'so far' : `(target ${low}–${high}%)`, chart: () => weekBars('strain', most) },
    needs && { p: { id: 'strain', name: 'Strain' }, to: '#/settings/general', value: '–', unit: 'Add your birth year' },
    need != null && { p: { id: 'sleep', name: 'Sleep tonight' }, to: '#/data/sleep', value: hm(need), unit: lights ? `lights out ${lights}` : 'needed', chart: () => weekBars('sleep_min', goalOf('sleep', b.targets).v) },
  ].filter(Boolean);
}

// The night and the week apart, each under a heading that says what its numbers cover. A night that
// is not the one the heading names has its date beside the number.
function pillarBlocks() {
  const b = state.briefing;
  const asOf = new Date(b.as_of + 'T12:00:00').toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' });
  const tiles = b.pillars.map((p) => ({ p, ...(p.status !== 'no_data' && p.facts ? PILLARS[p.id](p.facts, b.targets) : { value: '–', unit: 'No data yet', night: p.id === 'sleep' ? 0 : null }) }));
  const newest = Math.max(...tiles.map((t) => t.night ?? 0));
  const cell = ({ p, to, value, unit, night, chart }) => h('li', { cls: `pillar is-${p.id}` },
    to ? h('a', { cls: 'pillar-name', href: to }, p.name, icon('chevron', 14)) : h('span', { cls: 'pillar-name' }, p.name),
    h('div', { cls: 'pillar-value' }, h('strong', {}, value), h('span', {}, night && night !== newest ? `${unit}, ${shortDay(night)}` : unit)),
    chart ? chart() : h('span', { cls: 'spark' }),
  );
  const block = (title, list) => list.length > 0 && h('section', { cls: 'pillar-block' }, h('h2', { cls: 'eyebrow' }, title), h('ul', { cls: 'pillars' }, list.map(cell)));
  return h('div', { cls: 'pillar-blocks' },
    block(!newest || newest === Date.parse(b.date) ? 'Last night' : `Night of ${shortDay(newest)}`, tiles.filter((t) => t.night != null)),
    block('Today', todayTiles()),
    block(b.stopped ? `7 days up to ${asOf}` : 'Last 7 days', tiles.filter((t) => t.night == null)),
  );
}

// What needs attention: what the server's health check found, and an address that is public
// but not protected. Shown on Today; every other page shows a dot on the Today tab.
function problems() {
  const list = (state.health?.problems || []).map(problemText);
  // Plain HTTP is fine on a home network, but not for an address the whole internet can reach.
  if (location.protocol !== 'https:' && state.status.reach === 'public') list.unshift('This address is public but not served over HTTPS, so keys and health data travel unprotected. Put HTTPS in front of the server.');
  return list;
}

function attention() {
  const list = problems();
  if (!list.length) return null;
  return h('div', { cls: 'alert', role: 'group', 'aria-labelledby': 'alert-title' },
    h('span', { cls: 'alert-mark' }, icon('warn')),
    h('div', { cls: 'alert-body' },
      h('h2', { id: 'alert-title', cls: list.length === 1 ? 'visually-hidden' : '' }, list.length === 1 ? 'One thing needs attention' : `${list.length} things need attention`),
      list.length === 1 ? h('p', {}, list[0]) : h('ul', {}, list.map((p) => h('li', {}, p))),
    ),
    (state.health?.problems || []).length > 0 && h('a', { cls: 'alert-link', href: '#/sources' }, 'Sources'),
  );
}

// The briefing exactly as an agent gets it, for whoever wants to check.
function openAgentView() {
  const text = state.briefing.text;
  openDialog('What your agent sees', h('pre', { cls: 'agent-text', tabindex: '0' }, text), { actions: [copyButton(text, { cls: 'btn' })] });
}

function renderToday() {
  const b = state.briefing;
  const date = new Date(b.date + 'T12:00:00').toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' });
  const sync = h('span', { cls: `sync ${b.stale ? 'is-stale' : ''}` }, h('span', { cls: 'dot', 'aria-hidden': 'true' }), !state.status.last_sync ? 'Not synced yet' : b.stopped ? `Newest data ${ago(Date.parse(b.data_until) / 1000)}` : `Synced ${ago(state.status.last_sync)}`);
  const head = pageHead(h('h1', {}, h('span', { cls: 'visually-hidden' }, 'Today, '), date), sync);
  const first = !todaySeen;
  todaySeen = true;

  if (!hasData()) {
    return page('today', head, attention(),
      h('div', { cls: 'empty' },
        h('span', { cls: 'empty-mark' }, icon('phone', 20)),
        h('h2', {}, 'No health data yet'),
        h('button', { cls: 'btn btn-primary', type: 'button', onclick: () => openPair() }, 'Pair iPhone'),
      ),
    );
  }

  // After days without a sync the pillars describe the last day the phone reported on.
  const behind = b.stopped;
  const asOf = new Date(b.as_of + 'T12:00:00').toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' });

  const focus = b.focus.map((text) => {
    const cut = text.indexOf(': ');
    const tagged = cut > 0 && cut < 12;
    const body = tagged ? text.slice(cut + 2) : text;
    return h('li', {}, tagged && h('span', { cls: 'tag' }, text.slice(0, cut)), h('span', {}, body.charAt(0).toUpperCase() + body.slice(1)));
  });

  return page(`today${first ? ' is-first' : ''}`, head,
    attention(),
    behind && h('p', { cls: 'notice is-warn' }, `No data since ${asOf}. Open Olna on your iPhone to sync.`),
    !behind && focus.length > 0 && h('section', { cls: 'focus-block' }, h('h2', { cls: 'eyebrow' }, 'Focus'), h('ol', { cls: 'focus' }, focus)),
    pillarBlocks(),
    h('p', { cls: 'page-foot-action' }, h('button', { cls: 'btn btn-quiet btn-small', type: 'button', id: 'agent-view', onclick: openAgentView }, icon('agent', 14), 'What your agent sees')),
  );
}

// ------------------------------------------------------------------ shell

const NAV = [
  ['today', 'Today', 'today', 't'],
  ['data', 'Data', 'data', 'd'],
  ['sources', 'Sources', 'sources', 's'],
  ['connections', 'Connections', 'connections', 'c'],
  ['settings', 'Settings', 'settings', ','],
];
const hashOf = (id) => (id === 'today' ? '#/' : `#/${id}`);

async function signOut() {
  await api('/api/logout', { method: 'POST', body: {} });
  history.replaceState(null, '', location.pathname);
  location.reload();
}

const SHORTCUTS = [
  ['Open the command menu', [MOD, 'K']],
  ['Show this list', ['?']],
  ...NAV.map(([, label, , key]) => [`Go to ${label}`, ['G', key.toUpperCase()]]),
  ['Close a dialog', ['Esc']],
];

function openShortcuts() {
  const toggle = h('input', { type: 'checkbox', role: 'switch', cls: 'switch', id: 'single-keys', checked: singleKeysOn() });
  toggle.addEventListener('change', () => setSingleKeys(toggle.checked));
  openDialog('Keyboard shortcuts', h('div', { cls: 'stack' },
    h('dl', { cls: 'shortcuts' }, SHORTCUTS.map(([what, keys]) => [h('dt', {}, what), h('dd', {}, kbd(...keys))])),
    h('div', { cls: 'row row-plain' }, h('div', { cls: 'row-main' }, h('label', { cls: 'row-name', for: 'single-keys' }, 'Shortcuts without Ctrl or ⌘'), h('div', { cls: 'row-sub' }, 'G then a letter, and ?')), toggle),
  ));
}

function openMenu() {
  const to = (hash) => () => goStill(hash);
  openCommandMenu([
    ...NAV.map(([id, label, glyph, key]) => ({ group: 'Go to', label, icon: glyph, keys: ['G', key.toUpperCase()], run: to(hashOf(id)) })),
    { group: 'Go to', label: 'Sources: deliveries', icon: 'sources', run: to('#/sources/deliveries'), words: 'log runs' },
    { group: 'Go to', label: 'Sources: which source counts', icon: 'sources', run: to('#/sources/priority'), words: 'priority prefer' },
    ...settingsPages().map((p) => ({ group: 'Go to', label: `Settings: ${p.label.toLowerCase()}`, icon: 'settings', run: to(`#/settings/${p.id}`), words: p.words })),
    { group: 'Actions', label: 'Pair iPhone', icon: 'phone', run: () => openPair(), words: 'phone qr' },
    { group: 'Actions', label: 'Connect an agent', icon: 'agent', run: () => openConnectAgent(), words: 'mcp claude chatgpt' },
    { group: 'Actions', label: 'Switch device', icon: 'sources', run: () => openSwitchDevice(), words: 'new watch band ring scale wearable change replace' },
    { group: 'Actions', label: 'Export everything', icon: 'download', run: () => h('a', { href: '/api/export', download: 'hale-export.ndjson.gz' }).click(), words: 'download backup' },
    { group: 'Actions', label: 'What your agent sees', icon: 'agent', run: openAgentView, words: 'briefing text' },
    { group: 'Actions', label: 'Keyboard shortcuts', icon: 'keyboard', keys: ['?'], run: openShortcuts, words: 'help keys' },
    { group: 'Actions', label: 'Sign out', icon: 'out', run: signOut, words: 'log out' },
  ]);
}

// entering: the person asked for this page (a link, a key), so it may move into place. A
// redraw because data changed does not move.
let lastPage = null;
function render(entering = false) {
  if (askingConsent) return;
  cleanup?.();
  cleanup = null;
  cleanups.splice(0).forEach((fn) => fn());
  if (state.onboarding) {
    root.replaceChildren(renderOnboarding());
    return;
  }
  const { page: current, part } = route();
  document.title = `${PAGE_TITLES[current]} · Olna`;
  const needs = problems().length > 0;
  const link = (cls, [id, label, glyph]) =>
    h('a', { href: hashOf(id), cls, 'aria-current': current === id ? 'page' : null },
      h('span', { cls: 'nav-icon' }, icon(glyph, 18), id === 'today' && needs && current !== 'today' && h('span', { cls: 'nav-dot' })),
      h('span', { cls: 'nav-label' }, label),
      id === 'today' && needs && current !== 'today' && h('span', { cls: 'visually-hidden' }, ', needs attention'),
    );
  const body = current === 'data' ? renderData(part) : current === 'sources' ? renderSources(part) : current === 'connections' ? renderConnections() : current === 'settings' ? renderSettings(part) : renderToday();
  // Between two parts of one page only the part moves; what is around it stays where it is.
  if (entering && !still) body.classList.add(current === lastPage ? 'is-part' : 'is-entering');
  root.replaceChildren(
    h('div', { cls: 'shell' },
      h('button', { cls: 'btn skip-link', type: 'button', onclick: () => root.querySelector('main')?.focus() }, 'Skip to content'),
      h('aside', { cls: 'sidebar' },
        h('a', { cls: 'brand', href: '#/' }, h('img', { src: '/icon.svg', alt: '', width: 20, height: 20 }), 'Olna'),
        h('button', { cls: 'side-search', type: 'button', id: 'open-menu', onclick: openMenu }, icon('search'), h('span', {}, 'Search'), kbd(MOD, 'K')),
        h('nav', { cls: 'side-nav', 'aria-label': 'Main' }, NAV.map((item) => link('side-link', item))),
        h('button', { cls: 'side-link side-foot', type: 'button', onclick: openShortcuts }, h('span', { cls: 'nav-icon' }, icon('keyboard', 18)), h('span', { cls: 'nav-label' }, 'Shortcuts'), kbd('?')),
      ),
      body,
      h('nav', { cls: 'tabbar', 'aria-label': 'Main' }, NAV.map((item) => link('tab', item))),
    ),
  );
  slideMarks(still);
  lastPage = current;
  still = false;
  // Not a stop for the Tab key, but a place focus can be sent to.
  root.querySelector('main')?.setAttribute('tabindex', '-1');
}

hooks.refresh = async function refreshPage(force = false) {
  let snapshot;
  try {
    snapshot = await load();
  } catch (err) {
    // Consent can become needed while the page is open, when the admin is no longer alone
    // on the server. The server then shows nothing, and the page asks.
    if (err.status === 403 && !askingConsent && (await api('/api/me').catch(() => null))?.consent?.needed) return start();
    throw err;
  }
  if (!force && snapshot === lastSnapshot) return;
  lastSnapshot = snapshot;
  // Never rebuild the page under an open dialog, an onboarding step or a field being edited.
  if (!force && (state.onboarding || ['INPUT', 'SELECT'].includes(document.activeElement?.tagName))) return;
  if (document.querySelector('dialog[open]:not([data-closing])')) return;
  render();
};

async function start() {
  // An invitation link carries the code in the fragment, which never reaches a server.
  const invited = /^#join=([A-Za-z0-9-]{1,40})$/.exec(location.hash)?.[1];
  if (invited) {
    history.replaceState(null, '', location.pathname);
    return renderJoin(invited);
  }
  const key = /^#key=(.+)$/.exec(location.hash)?.[1];
  if (key) {
    // The fragment never reaches the server; remove it from the address bar and history as well.
    history.replaceState(null, '', location.pathname);
    await api('/api/login', { method: 'POST', body: { key: decodeURIComponent(key) } }).catch(() => {});
  }
  // Consent for health data comes before everything else, also before an agent is approved:
  // without it the server shows and stores nothing for this person.
  const me = await api('/api/me').catch(() => null);
  if (me?.consent?.needed) {
    state.me = me;
    return renderDataConsent();
  }
  if (consentQuery != null) return renderConsent();
  if (approvalId != null && location.pathname === '/approve') return renderApproval();
  try {
    lastSnapshot = await load();
  } catch (err) {
    state.status = null;
    return renderLogin(err.status === 401 ? '' : err.message);
  }
  if (!hasData() && state.status.tokens.length === 0 && !(state.status.agents || []).length && !localStorage.getItem('hale-onboarded')) state.onboarding = { step: 1 };
  askingConsent = false;
  if (state.me?.consent?.needed) return renderDataConsent();
  render(true);
}

window.addEventListener('hashchange', () => {
  if (location.hash.startsWith('#key=') || location.hash.startsWith('#join=')) start();
  else if (state.status && !state.onboarding && !askingConsent && root.querySelector('.shell')) {
    document.querySelectorAll('dialog[open]').forEach((d) => d.dispatchEvent(new Event('cancel', { cancelable: true })));
    render(true);
    // A new page starts at its top, and a screen reader starts reading there.
    scrollTo(0, 0);
    root.querySelector('main')?.focus({ preventScroll: true });
  }
});
// When the system switches between light and dark, every colour changes at once. Colour
// transitions are held for that moment, so the page does not smear from one to the other.
matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => {
  const doc = document.documentElement;
  doc.classList.add('no-transitions');
  void document.body.offsetHeight;
  requestAnimationFrame(() => requestAnimationFrame(() => doc.classList.remove('no-transitions')));
});
// An open page keeps up with what arrives. It asks one small question, and loads again only
// when something changed. What changes as time passes, such as a source that has gone quiet or
// a disk that fills up, is not in that answer, so everything is loaded now and then anyway.
const LOOK_EVERY = 20_000;
const LOAD_ANYWAY = 5 * 60_000;
let looking = false;
async function look() {
  if (looking || !state.status || document.visibilityState !== 'visible' || !root.querySelector('.shell')) return;
  looking = true;
  try {
    // Asked before loading: what arrives in between is then seen the next time. No answer is
    // treated as a change, so loading finds out what is wrong.
    const revision = (await api('/api/changes').catch(() => null))?.revision ?? null;
    if (revision !== null && revision === lastRevision && Date.now() - loadedAt < LOAD_ANYWAY) return;
    await refresh();
    lastRevision = revision;
  } catch {
    // The next look tries again.
  } finally {
    looking = false;
  }
}
setInterval(look, LOOK_EVERY);
// Someone who comes back to the page does not wait for the next look.
document.addEventListener('visibilitychange', look);

installShortcuts({
  menu: openMenu,
  help: openShortcuts,
  go: Object.fromEntries(NAV.map(([id, , , key]) => [key, () => goStill(hashOf(id))])),
  // Only where there is a page to move around in: not while signing in or in a flow.
  ready: () => Boolean(root.querySelector('.shell')),
});

start();
