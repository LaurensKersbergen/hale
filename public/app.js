import { importFile, importSummary } from './import.js';
import { qrMatrix, qrPath } from './qr.js';
import { createViews } from './views.js';

// ---------------------------------------------------------------- helpers

const SVG_NS = 'http://www.w3.org/2000/svg';
const SVG_TAGS = new Set(['svg', 'path', 'circle', 'polyline', 'line', 'text']);

// Builds DOM nodes without ever parsing strings as HTML.
function h(tag, props, ...children) {
  const el = SVG_TAGS.has(tag) ? document.createElementNS(SVG_NS, tag) : document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v === false || v == null) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else el.setAttribute(k === 'cls' ? 'class' : k, v === true ? '' : v);
  }
  for (const c of children.flat(Infinity)) if (c != null && c !== false) el.append(c);
  return el;
}

async function api(path, { method = 'GET', body } = {}) {
  const res = await fetch(path, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : {},
    body: body ? JSON.stringify(body) : undefined,
    credentials: 'same-origin',
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(data.error || `Request failed (${res.status})`);
    err.status = res.status;
    throw err;
  }
  return data;
}

const num = (n, digits = 0) => Number(n).toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits });
const signed = (n, digits = 0) => `${n > 0 ? '+' : n < 0 ? '−' : ''}${num(Math.abs(n), digits)}`;
const hm = (min) => `${Math.floor(Math.round(min) / 60)}h${String(Math.round(min) % 60).padStart(2, '0')}`;
const plural = (n, word) => `${num(n)} ${word}${n === 1 ? '' : 's'}`;
const shiftDay = (day, n) => new Date(Date.parse(day + 'T00:00:00Z') + n * 86400000).toISOString().slice(0, 10);

// The names people know for kinds of readings. Every screen takes them from here; a kind
// that is not listed gets its code with spaces and a capital.
const METRIC_NAMES = {
  vo2max: 'VO₂ max', hrv: 'HRV', spo2: 'SpO₂', resting_hr: 'Resting heart rate', heart_rate: 'Heart rate',
  exercise_min: 'Exercise minutes', sleep_min: 'Sleep', body_fat: 'Body fat', bmi: 'BMI',
  respiratory_rate: 'Breathing rate', active_energy: 'Active energy', resting_energy: 'Resting energy',
};
const metricName = (code) => METRIC_NAMES[code] || code.replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase());

function ago(epoch) {
  if (!epoch) return 'never';
  const min = Math.max(0, Math.round((Date.now() / 1000 - epoch) / 60));
  if (min < 1) return 'just now';
  if (min < 60) return `${min} min ago`;
  if (min < 48 * 60) return `${Math.round(min / 60)} h ago`;
  return `${Math.round(min / 1440)} days ago`;
}

function copyField(label, value, { secret = false } = {}) {
  const btn = h('button', { cls: 'btn btn-small', type: 'button' }, 'Copy');
  btn.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(value);
      btn.textContent = 'Copied';
      btn.classList.add('is-done');
    } catch {
      btn.textContent = 'Select and copy';
    }
    setTimeout(() => {
      btn.textContent = 'Copy';
      btn.classList.remove('is-done');
    }, 1800);
  });
  return h('div', { cls: 'field' }, h('div', { cls: 'field-label' }, label), h('div', { cls: 'field-box' }, h('code', { cls: secret ? 'is-secret' : '' }, value), btn));
}

// A text field under its visible label. The error line, when given, belongs to the field.
function textField(label, input, error) {
  if (error) {
    error.id = `${input.id}-error`;
    input.setAttribute('aria-describedby', error.id);
  }
  return h('div', { cls: 'field' }, h('label', { cls: 'field-label', for: input.id }, label), input, error);
}

const mark = () => h('img', { src: '/icon.svg', alt: '', width: 40, height: 40 });

// actions: the buttons that decide. They sit under the text and stay in view while it scrolls.
function openDialog(title, body, { onClose, actions } = {}) {
  const dialog = h('dialog', { cls: 'dialog', 'aria-label': title });
  const close = () => dialog.close();
  dialog.append(
    h('div', { cls: 'dialog-head' }, h('h2', {}, title), h('button', { cls: 'icon-btn', type: 'button', 'aria-label': 'Close', onclick: close }, h('svg', { viewBox: '0 0 16 16', 'aria-hidden': 'true' }, h('path', { d: 'M4 4l8 8M12 4l-8 8' })))),
    h('div', { cls: 'dialog-body' }, body),
    ...(actions ? [h('div', { cls: 'dialog-foot consent-actions' }, actions)] : []),
  );
  dialog.addEventListener('click', (e) => e.target === dialog && close());
  dialog.addEventListener('close', () => {
    onClose?.();
    dialog.remove();
  });
  document.body.append(dialog);
  dialog.showModal();
  return { close };
}

// ------------------------------------------------- the papers, and consent

// The privacy statement, the terms and the security page are pages of this server. They open
// next to this one, so a half-filled form is not lost.
const paper = (href, label) => h('a', { href, target: '_blank', rel: 'noopener' }, label);
const legalLinks = () => h('p', { cls: 'legal' }, paper('/privacy', 'Privacy statement'), ' · ', paper('/terms', 'Terms'), ' · ', paper('/security', 'Security'));

const CONSENT_MISSING = 'Hale stores health data only with your consent. Tick the box to agree.';

// What a person is told before they agree, and the box they tick. Never ticked for them.
//   admin  the person runs this server, so there is no account of theirs to remove
function consentBlock(id, { admin = false } = {}) {
  const box = h('input', { type: 'checkbox', id });
  const el = h('div', { cls: 'consent-data' },
    h('p', {}, h('strong', {}, 'What Hale stores for you on this server')),
    h('ul', { cls: 'plain consent-facts' },
      h('li', {}, 'The health data your sources send: from the iPhone app every kind you allow in Apple Health, with sleep and workouts, and what you connect or upload yourself. When you allow them, that includes kinds that say a lot about a person, such as the cycle log, pregnancy, blood glucose and blood pressure.'),
      h('li', {}, 'With each reading: the time, the unit and the device or app that measured it. A device name can hold a first name.'),
      h('li', {}, 'Day values Hale works out from it, a log of deliveries, and your settings.'),
      h('li', {}, 'Your name, when you agreed here and to which version of the privacy statement. Keys are kept as hashes.'),
    ),
    h('p', {}, 'It is kept in a database file of your own until you remove it. The agents you connect can read it; nobody else who signs in here can.'),
    h('p', {}, admin
      ? 'You can take your consent back at any time. Taking it back means removing the account, and yours is the server itself: stop the server and delete its data folder. Deleting all health data under Settings removes the data, and keeps the record that you agreed.'
      : 'You can take your consent back at any time by removing your account under Settings. That deletes everything stored for you.'),
    h('p', {}, 'The details are in the ', paper('/privacy', 'privacy statement'), ' and the ', paper('/terms', 'terms'), '.'),
    h('label', { cls: 'check consent-check', for: id }, box, h('span', {}, 'I agree that Hale stores and processes my health data on this server, as the privacy statement describes.')),
  );
  return { el, box };
}

// ------------------------------------------------------------------ state

const root = document.getElementById('root');
const state = { status: null, briefing: null, health: null, me: null, series: [], strengthDays: new Set(), onboarding: null };
// True while the screen that asks for consent is up: nothing draws over it.
let askingConsent = false;
let cleanup = null;
// Things a page starts (timers, observers) and must stop when it is drawn again.
const cleanups = [];
let lastSnapshot = '';

async function load() {
  const [status, briefing, series, workouts, health, me] = await Promise.all([
    api('/api/status'),
    api('/api/briefing'),
    api('/api/metrics?days=90&metrics=sleep_min,steps,exercise_min,vo2max,hrv,resting_hr'),
    api('/api/workouts?days=7'),
    // The page works without it, so a failing health check must not lock anyone out.
    api('/api/health').catch(() => null),
    api('/api/me').catch(() => null),
  ]);
  Object.assign(state, { status, briefing, health, me, series: series.rows, strengthDays: new Set(workouts.workouts.filter((w) => w.strength).map((w) => w.day)) });
  // Uptime and memory change all the time, so only what a person would act on is compared.
  return JSON.stringify([status, briefing.pillars, briefing.focus, briefing.stale, health?.problems, health?.providers]);
}

const hasData = () => state.status.coverage.length > 0 || state.status.workouts.n > 0;
const PAGES = ['data', 'sources', 'connections', 'settings'];
const PAGE_TITLES = { today: 'Today', data: 'Data', sources: 'Sources', connections: 'Connections', settings: 'Settings' };
const route = () => (PAGES.includes(location.hash.slice(2)) ? location.hash.slice(2) : 'today');

const views = createViews({ h, api, num, plural, ago, metricName, copyField, openDialog, state, refresh: (force) => refresh(force), addCleanup: (fn) => cleanups.push(fn) });

// ------------------------------------------------------------------ login

const tooMany = 'Too many attempts. Try again in 15 minutes.';

function renderLogin(message) {
  const input = h('input', { id: 'owner-key', name: 'key', type: 'password', autocomplete: 'current-password', required: true });
  const error = h('p', { cls: 'error', role: 'alert' }, message || '');
  const form = h('form', { cls: 'login-form' }, textField('Your key', input, error), h('button', { cls: 'btn btn-primary btn-large', type: 'submit' }, 'Sign in'));
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    error.textContent = '';
    try {
      await api('/api/login', { method: 'POST', body: { key: input.value.trim() } });
      await start();
    } catch (err) {
      error.textContent = err.status === 401 ? 'That key is not right. Check it and try again.' : err.status === 429 ? tooMany : err.message;
    }
  });
  const join = h('button', { cls: 'link', type: 'button', id: 'show-join' }, 'Join with an invitation code');
  join.addEventListener('click', () => renderJoin(''));
  const lost = h('button', { cls: 'link', type: 'button', id: 'show-reset' }, 'I lost my key');
  lost.addEventListener('click', () => renderReset());
  root.replaceChildren(
    h('main', { cls: 'login' },
      mark(),
      h('h1', {}, 'Hale'),
      h('p', { cls: 'muted' }, 'Your Apple Health data, for your own agents.'),
      consentQuery != null && h('p', { cls: 'notice', role: 'status' }, 'An app wants to connect to your data. Sign in first; you decide on the next screen.'),
      form,
      h('p', { cls: 'hint' }, join, ' · ', lost),
      h('details', { cls: 'more' },
        h('summary', {}, 'Where to find your key'),
        h('p', { cls: 'hint more-body' }, 'If you run this server, the sign-in link is shown in the terminal where Hale started. The key is also saved in ', h('code', {}, 'data/owner-key'), '. If someone invited you, your key was shown once when you joined.'),
      ),
      legalLinks(),
    ),
  );
  input.focus();
}

// ------------------------------------------------------------- a lost key

// Shown with the tick box that ends agent keys, send keys and connected agents with the key.
const END_AGENTS_WHY = 'If someone else may have signed in as you, they can have made a key or connected an agent that keeps working after your key is replaced. This ends them all. Your phone and your agents have to be connected again.';
// What the server ended, as a sentence, or nothing when it was not asked to.
const endedText = (ended) => (ended ? ` ${ended.keys} ${ended.keys === 1 ? 'key' : 'keys'} and ${ended.agents} connected ${ended.agents === 1 ? 'agent' : 'agents'} were ended.` : '');

// A member who lost their key asks the admin for a reset code and trades it here for a new
// key. The server makes the key and shows it once, on the next screen.
function renderReset() {
  const codeInput = h('input', { id: 'reset-code', name: 'code', type: 'text', autocomplete: 'off', autocapitalize: 'characters', spellcheck: 'false', required: true });
  const error = h('p', { cls: 'error', role: 'alert' });
  // On unless the member turns it off: a key someone else made while they had the account
  // would otherwise keep reading after the reset.
  const endAgents = h('input', { type: 'checkbox', id: 'reset-end-agents', checked: true });
  const form = h('form', { cls: 'login-form' },
    textField('Reset code', codeInput, error),
    h('div', { cls: 'field' },
      h('label', { cls: 'check', for: 'reset-end-agents' }, endAgents, h('span', {}, 'Also end every agent key, send key and connected agent')),
      h('p', { cls: 'hint' }, END_AGENTS_WHY),
    ),
    h('button', { cls: 'btn btn-primary btn-large', type: 'submit' }, 'Get a new key'),
  );
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    error.textContent = '';
    try {
      const made = await api('/api/reset', { method: 'POST', body: { code: codeInput.value.trim(), end_agents: endAgents.checked } });
      renderNewKey({ ...made, title: `A new key for ${made.name}`, note: endedText(made.ended) });
    } catch (err) {
      error.textContent = err.status === 401 ? 'That code is not right, was used already or has expired. Ask for a new one.' : err.status === 429 ? 'Too many attempts. Try again later.' : err.message;
    }
  });
  const back = h('button', { cls: 'link', type: 'button' }, 'Sign in with a key');
  back.addEventListener('click', () => renderLogin(''));
  root.replaceChildren(
    h('main', { cls: 'login' },
      mark(),
      h('h1', {}, 'I lost my key'),
      h('p', { cls: 'muted' }, 'Ask the person who runs this server for a reset code. It works once, for 24 hours. Enter it here and you get a new key. Your old key stops working and you are signed out everywhere. Your data stays.'),
      form,
      h('p', { cls: 'hint' }, 'Found your key? ', back),
    ),
  );
  codeInput.focus();
}

// ------------------------------------------------------------------- join

// Someone who was given an invitation code makes their account here. The server answers
// with their key once, so the page does not move on until they say they saved it.
function renderJoin(code) {
  const codeInput = h('input', { id: 'join-code', name: 'code', type: 'text', autocomplete: 'off', autocapitalize: 'characters', spellcheck: 'false', required: true, value: code || null });
  const nameInput = h('input', { id: 'join-name', name: 'name', type: 'text', autocomplete: 'name', required: true, maxlength: 40 });
  const error = h('p', { cls: 'error', role: 'alert' });
  const consent = consentBlock('join-consent');
  const form = h('form', { cls: 'login-form' }, textField('Invitation code', codeInput), textField('Your name', nameInput), consent.el, error, h('button', { cls: 'btn btn-primary btn-large', type: 'submit' }, 'Join'));
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    error.textContent = '';
    // The server refuses a join without it as well.
    if (!consent.box.checked) return void (error.textContent = CONSENT_MISSING);
    try {
      const joined = await api('/api/join', { method: 'POST', body: { code: codeInput.value.trim(), name: nameInput.value.trim(), consent: true } });
      renderNewKey(joined);
    } catch (err) {
      error.textContent = err.status === 401 ? 'That code is not right, was used already or has expired. Ask for a new one.' : err.status === 429 ? 'Too many attempts. Try again later.' : err.status === 404 ? 'This server does not take new people.' : err.message;
    }
  });
  const back = h('button', { cls: 'link', type: 'button' }, 'Sign in with a key');
  back.addEventListener('click', () => renderLogin(''));
  root.replaceChildren(
    h('main', { cls: 'login login-join' },
      mark(),
      h('h1', {}, 'Join Hale'),
      h('p', { cls: 'muted' }, 'You get a place of your own on this server. Nobody else who signs in here can read your data, also not the person who invited you. Whoever runs the server itself could still read its disk.'),
      form,
      h('p', { cls: 'hint' }, 'Already joined? ', back),
      legalLinks(),
    ),
  );
  (code ? nameInput : codeInput).focus();
}

// Someone who was on this server before consent was asked sees this once, after signing in.
function renderDataConsent() {
  askingConsent = true;
  const admin = state.me?.role === 'admin';
  const consent = consentBlock('data-consent', { admin });
  const error = h('p', { cls: 'error', role: 'alert' });
  const go = h('button', { cls: 'btn btn-primary btn-large', type: 'submit', id: 'consent-continue' }, 'Continue');
  const form = h('form', { cls: 'login-form' }, consent.el, error, go);
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    error.textContent = '';
    if (!consent.box.checked) return void (error.textContent = CONSENT_MISSING);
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
  const out = h('button', { cls: 'link', type: 'button' }, 'Sign out');
  out.addEventListener('click', async () => {
    await api('/api/logout', { method: 'POST', body: {} });
    askingConsent = false;
    renderLogin('');
  });
  root.replaceChildren(
    h('main', { cls: 'login login-join' },
      mark(),
      h('h1', {}, 'Your health data on this server'),
      h('p', { cls: 'muted' }, admin ? 'More than you now use this server, or it is run as a service. Hale asks everyone, once, to agree to the storing of their health data. That includes you.' : 'Hale now asks everyone, once, to agree to the storing of their health data. Nobody else who signs in here can read yours. Whoever runs the server itself could still read its disk.'),
      form,
      h('p', { cls: 'hint' }, 'Not now? ', out),
      legalLinks(),
    ),
  );
}

function renderNewKey({ name, key, title = `Welcome, ${name}`, note = '' }) {
  const saved = h('input', { type: 'checkbox', id: 'key-saved' });
  const go = h('button', { cls: 'btn btn-primary btn-large', type: 'button', id: 'key-continue', disabled: true }, 'Continue');
  const error = h('p', { cls: 'error', role: 'alert' });
  saved.addEventListener('change', () => (go.disabled = !saved.checked));
  go.addEventListener('click', async () => {
    try {
      await api('/api/login', { method: 'POST', body: { key } });
      await start();
    } catch (err) {
      error.textContent = err.status === 429 ? tooMany : err.message;
    }
  });
  root.replaceChildren(
    h('main', { cls: 'login login-wide' },
      mark(),
      h('h1', {}, title),
      h('p', { cls: 'notice is-warn', role: 'status' }, h('strong', {}, 'Save this key now.'), ' It is how you sign in, and it is shown this one time. Nobody can show it to you again, also not the person who runs this server. Put it in your password manager.', note),
      copyField('Your key', key),
      h('label', { cls: 'check', for: 'key-saved' }, saved, h('span', {}, 'I saved my key somewhere safe')),
      error,
      go,
    ),
  );
}

// ----------------------------------------------------------------- consent

// An agent that signs in through OAuth sends the browser to /oauth/authorize. The request
// it made is in the address; it is read once, before anything changes the address bar.
const consentQuery = location.pathname === '/oauth/authorize' ? location.search : null;

// Shows who is asking and what they get, and waits for the person to approve or refuse.
// Everything the app says about itself is put on the page as text.
async function renderConsent() {
  const frame = (...body) => root.replaceChildren(h('main', { cls: 'login login-wide consent' }, mark(), ...body));
  let info;
  try {
    info = await api('/api/oauth/consent', { method: 'POST', body: { query: consentQuery } });
  } catch (err) {
    if (err.status === 401) return renderLogin('');
    return frame(h('h1', {}, 'This request cannot be handled'), h('p', { cls: 'error', role: 'alert' }, err.message), h('p', { cls: 'hint' }, 'Nothing was connected. Start again from the app.'));
  }
  // The request itself is wrong: the app is told, as OAuth asks.
  if (info.redirect) return location.assign(info.redirect);

  const error = h('p', { cls: 'error', role: 'alert' });
  const approve = h('button', { cls: 'btn btn-primary btn-large', type: 'button', id: 'consent-approve' }, 'Approve');
  const refuse = h('button', { cls: 'btn btn-large', type: 'button', id: 'consent-refuse' }, 'Refuse');
  const decide = async (yes) => {
    approve.disabled = refuse.disabled = true;
    error.textContent = '';
    try {
      const { redirect } = await api('/api/oauth/decision', { method: 'POST', body: { query: consentQuery, ticket: info.ticket, approve: yes } });
      location.assign(redirect);
    } catch (err) {
      error.textContent = err.message;
      approve.disabled = refuse.disabled = false;
    }
  };
  approve.addEventListener('click', () => decide(true));
  refuse.addEventListener('click', () => decide(false));
  const other = h('button', { cls: 'link', type: 'button' }, 'Sign in as someone else');
  other.addEventListener('click', async () => {
    await api('/api/logout', { method: 'POST', body: {} });
    renderLogin('');
  });
  frame(
    h('h1', {}, 'Connect an agent?'),
    h('p', { cls: 'lead' }, h('strong', { id: 'consent-client' }, info.client.name), ' asks to read your health data on this server.'),
    h('ul', { cls: 'plain consent-facts' },
      h('li', {}, h('strong', {}, 'It may read: '), 'your briefing, readings, sleep, workouts and where they come from.'),
      h('li', {}, h('strong', {}, 'It cannot: '), 'change, add or delete anything.'),
      h('li', {}, h('strong', {}, 'After you approve, your browser goes to: '), h('code', { id: 'consent-host' }, info.redirect_host)),
      info.person && h('li', {}, h('strong', {}, 'You are signed in as: '), info.person),
    ),
    h('p', { cls: 'notice is-warn' }, info.loopback
      ? 'This app runs on the computer your browser is on, and Hale cannot check which app it is. The name above is what it says about itself. Approve only if you started this yourself a moment ago.'
      : 'The name above is what the app says about itself. Approve only if you started this yourself and the address above belongs to that app.'),
    error,
    h('div', { cls: 'consent-actions' }, refuse, approve),
    h('p', { cls: 'hint' }, 'You can end this at any time under Connections. ', other),
    legalLinks(),
  );
}

// ---------------------------------------------------------- pairing panel

const REACH_NOTE = {
  'this-device': 'This address only works on this computer. Open Hale through an address your iPhone can reach, then pair again.',
  network: 'This is an address on your local network: your iPhone syncs whenever it is on the same Wi-Fi.',
};

function pairPanel({ onPaired } = {}) {
  const known = new Set(state.status.tokens.map((t) => t.id));
  const qrBox = h('div', { cls: 'qr' });
  const serverLine = h('code', {});
  const codeLine = h('code', { cls: 'pair-code' });
  const statusLine = h('div', { cls: 'live', 'aria-live': 'polite' });
  const reachLine = h('p', { cls: 'hint' });
  const openLink = h('a', { cls: 'btn only-touch' }, 'Open in the Hale app');
  let paired = null;
  let timers = [];

  const setStatus = (kind, text) => statusLine.replaceChildren(h('span', { cls: `pulse ${kind}` }), text);

  async function newCode() {
    try {
      const p = await api('/api/pairing', { method: 'POST', body: {} });
      const matrix = qrMatrix(p.link);
      if (matrix) {
        const { d, size } = qrPath(matrix);
        qrBox.replaceChildren(h('svg', { viewBox: `0 0 ${size} ${size}`, role: 'img', 'aria-label': 'Pairing code for the Hale iPhone app' }, h('path', { d })));
      } else {
        qrBox.replaceChildren(h('p', { cls: 'muted small' }, 'This server address is too long for a code. Type the details in the app instead.'));
      }
      serverLine.textContent = p.server.replace(/^https?:\/\//, '');
      codeLine.textContent = `${p.code.slice(0, 4)}-${p.code.slice(4)}`;
      openLink.href = p.link;
      reachLine.textContent = REACH_NOTE[p.reach] || '';
      reachLine.hidden = !REACH_NOTE[p.reach];
      setStatus('waiting', 'Waiting for your iPhone…');
      timers.push(setTimeout(() => !paired && newCode(), (p.expires_in - 15) * 1000));
    } catch (err) {
      setStatus('bad', err.message);
    }
  }

  async function poll() {
    try {
      const status = await api('/api/status');
      const device = status.tokens.find((t) => t.scope === 'write' && !known.has(t.id));
      if (!device) return;
      if (!paired) {
        paired = device;
        qrBox.classList.add('is-done');
      }
      const days = status.coverage.reduce((n, c) => Math.max(n, c.days), 0);
      if (days > 0) setStatus('ok', `${device.name} is connected. ${plural(days, 'day')} of history received.`);
      else setStatus('ok', `${device.name} is connected. Waiting for the first sync…`);
      onPaired?.(status);
    } catch {}
  }

  newCode();
  timers.push(setInterval(poll, 2000));

  const appUrl = state.status.ios_app_url;
  const el = h('div', { cls: 'pair' },
    qrBox,
    h('div', { cls: 'pair-text' },
      h('ol', { cls: 'steps' },
        h('li', {}, h('strong', {}, 'Install Hale on your iPhone.'), ' ',
          appUrl ? h('a', { href: appUrl, target: '_blank', rel: 'noopener' }, 'Get the app') : h('span', { cls: 'muted' }, 'Build it once from the ios folder; the README shows how.')),
        h('li', {}, h('strong', {}, 'Point your iPhone camera at the code.'), ' ', h('span', { cls: 'muted' }, 'Tap the link that appears. iOS then asks what Hale may read from Health: the app sends every kind you allow there.')),
      ),
      openLink,
      h('div', { cls: 'manual' }, h('div', { cls: 'field-label' }, 'Or type it in the app'), h('div', { cls: 'manual-grid' }, h('span', {}, 'Server'), serverLine, h('span', {}, 'Code'), codeLine)),
      reachLine,
      statusLine,
    ),
  );
  return {
    el,
    stop: () => {
      timers.forEach((t) => {
        clearTimeout(t);
        clearInterval(t);
      });
      timers = [];
    },
  };
}

// ------------------------------------------------------------- link panel

// Why a link with a key in it is the older way, in one sentence.
const KEY_LINK_WHY = 'The key is part of the address, so it shows up in the request logs of whoever hosts this server.';

// One link per direction: an agent reads through its link, a source sends through its own.
const LINKS = {
  read: {
    lead: 'For an agent that cannot sign in. It gets a key that can only read.',
    placeholder: 'Name, for example Claude',
    name: 'Agent',
    button: 'Create agent link',
    after: (b, t) => {
      const inLink = state.status.key_in_link !== 'off';
      const other = [
        copyField('MCP address without the key', `${b}/mcp`),
        copyField('Authorization header', `Bearer ${t}`, { secret: true }),
        copyField('OpenAPI schema, for agents without MCP', `${b}/openapi.json`),
      ];
      if (!inLink) {
        return [
          h('p', {}, 'Links with a key in them are turned off, so this key works in an Authorization header only.'),
          ...other,
          h('p', { cls: 'hint' }, 'The key can only read and is shown once, so copy it now and treat it like a password. You can revoke it under Connections.'),
        ];
      }
      return [
        copyField('Agent link', `${b}/mcp/${t}`, { secret: true }),
        h('ol', { cls: 'steps' },
          h('li', {}, 'Paste it where your agent asks for an MCP server or connector, and choose “no authentication”: the key is in the link.'),
          h('li', {}, 'Ask it: “How am I doing today?”'),
        ),
        h('p', { cls: 'hint' }, KEY_LINK_WHY, ' Opened in a browser or fetched by a script, the same link shows today’s briefing as text. It can only read and is shown once, so copy it now and treat it like a password. You can revoke it under Connections.'),
        h('details', { cls: 'more' },
          h('summary', {}, 'Where to paste it, and other ways to connect'),
          h('div', { cls: 'more-body' },
            h('ul', { cls: 'plain' },
              h('li', {}, h('strong', {}, 'Claude: '), 'Settings › Connectors › Add custom connector.'),
              h('li', {}, h('strong', {}, 'ChatGPT: '), 'Settings › Connectors, turn on developer mode, then Create.'),
              h('li', {}, h('strong', {}, 'Grok and your own bots: '), 'add it as a remote MCP server, or use the address and header below.'),
            ),
            ...other,
          ),
        ),
      ];
    },
  },
  write: {
    lead: 'Anything that can send JSON can add measurements: a script, an automation, another tracker. One link, and it can only send.',
    placeholder: 'Name, for example Garmin script',
    name: 'Source',
    button: 'Create send link',
    after: (b, t) => state.status.key_in_link === 'off' ? [
      h('p', {}, 'Links with a key in them are turned off, so this key works in an Authorization header only.'),
      copyField('Address', `${b}/ingest`),
      copyField('Authorization header', `Bearer ${t}`, { secret: true }),
      h('p', {}, 'POST measurements to the address as JSON, with that header. The format, with an example, is in the ', h('a', { href: '/openapi.json', target: '_blank', rel: 'noopener' }, 'OpenAPI schema'), '.'),
      h('p', { cls: 'hint' }, 'This key cannot read anything back. It is shown once, so copy it now. You can revoke it under Connections.'),
    ] : [
      copyField('Send link', `${b}/ingest/${t}`, { secret: true }),
      h('p', {}, 'POST measurements to it as JSON. The format, with an example, is in the ', h('a', { href: '/openapi.json', target: '_blank', rel: 'noopener' }, 'OpenAPI schema'), '.'),
      h('p', { cls: 'hint' }, 'This link cannot read anything back. It is shown once, so copy it now. You can revoke it under Connections.'),
    ],
  },
};

function linkPanel(scope, { onCreated } = {}) {
  const def = LINKS[scope];
  const body = h('div', { cls: 'agent-body' });
  const reach = scope === 'read' && state.status.reach !== 'public' && h('p', { cls: 'notice is-warn' }, 'Assistants that run in the cloud can only reach a public HTTPS address, and this server is not on one yet. The README shows a free way to add it; links you create now keep working afterwards.');
  const name = h('input', { type: 'text', placeholder: def.placeholder, 'aria-label': 'Name', maxlength: 40, autocomplete: 'off' });
  const create = h('button', { cls: 'btn btn-primary', type: 'submit' }, def.button);
  const error = h('p', { cls: 'error', role: 'alert' });
  const form = h('form', { cls: 'inline-form' }, name, create);
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    create.disabled = true;
    error.textContent = '';
    try {
      const t = await api('/api/tokens', { method: 'POST', body: { name: name.value.trim() || def.name, scope } });
      body.replaceChildren(...[reach].filter(Boolean), ...def.after(state.status.base_url, t.token));
      onCreated?.(t);
    } catch (err) {
      create.disabled = false;
      error.textContent = err.message;
    }
  });
  if (scope !== 'read') {
    body.replaceChildren(h('p', {}, def.lead), form, error);
    return { el: h('div', { cls: 'agent' }, body) };
  }
  // An agent signs in: it gets the plain address, and the person approves it on this page.
  // The link with a key comes second, for agents that cannot do that.
  const b = state.status.base_url;
  body.replaceChildren(
    ...[reach].filter(Boolean),
    h('p', {}, 'Give your agent this address. It sends you back to this page to sign in and approve it, and it can only read. It works in Claude, ChatGPT, Grok and anything else that takes an MCP server and can sign in.'),
    copyField('MCP address', `${b}/mcp`),
    h('ol', { cls: 'steps' },
      h('li', {}, 'Paste it where your agent asks for an MCP server or connector.'),
      h('li', {}, 'When it opens this page, sign in and choose Approve.'),
      h('li', {}, 'Ask it: “How am I doing today?”'),
    ),
    h('details', { cls: 'more', id: 'key-link' },
      h('summary', {}, 'Older way: a link with a key in it'),
      h('div', { cls: 'more-body' },
        h('p', {}, def.lead, ' ', state.status.key_in_link === 'off' ? 'Links with a key in them are turned off, so the key works in an Authorization header only.' : KEY_LINK_WHY),
        form,
        error,
      ),
    ),
  );
  return { el: h('div', { cls: 'agent' }, body) };
}

// -------------------------------------------------------------- onboarding

function renderOnboarding() {
  const ob = state.onboarding;
  const finish = async () => {
    localStorage.setItem('hale-onboarded', '1');
    state.onboarding = null;
    history.replaceState(null, '', '#/');
    await load().catch(() => {});
    render();
  };
  const dots = h('div', { cls: 'progress', role: 'img', 'aria-label': `Step ${ob.step} of 2` }, [1, 2].map((i) => h('span', { cls: i === ob.step ? 'is-active' : i < ob.step ? 'is-done' : '' })));
  const skip = h('button', { cls: 'link', type: 'button', onclick: finish }, 'Skip setup');

  if (ob.step === 1) {
    const next = h('button', { cls: 'btn btn-primary btn-large', type: 'button', disabled: true }, 'Continue');
    next.addEventListener('click', () => {
      state.onboarding = { step: 2 };
      render();
    });
    const panel = pairPanel({ onPaired: () => (next.disabled = false) });
    cleanup = panel.stop;
    return h('main', { cls: 'onboarding' },
      dots,
      h('h1', {}, 'Connect your iPhone'),
      h('p', { cls: 'lead' }, 'The Hale app sends Apple Health data to this server: every kind of measurement you allow on the Health permission screen, with sleep, workouts, meals, the cycle log and pregnancy when you allow those, and the name of the device that measured it. What you do not allow there stays on your phone.'),
      h('div', { cls: 'card' }, panel.el),
      h('div', { cls: 'onboarding-foot' }, skip, next),
    );
  }

  const done = h('button', { cls: 'btn btn-primary btn-large', type: 'button', onclick: finish }, 'Done');
  const panel = linkPanel('read');
  return h('main', { cls: 'onboarding' },
    dots,
    h('h1', {}, 'Connect your agents'),
    h('p', { cls: 'lead' }, 'Every agent you use reads the same four pillars: sleep, cardio, strength and recovery.'),
    h('div', { cls: 'card' }, panel.el),
    h('div', { cls: 'onboarding-foot' }, skip, done),
  );
}

// ------------------------------------------------------------------ today

function sparkline(values, status) {
  if (values.length < 2) return h('span', { cls: 'spark' });
  const w = 96;
  const ht = 28;
  const min = Math.min(...values);
  const max = Math.max(...values);
  const span = max - min || 1;
  const pts = values.map((v, i) => [2 + (i / (values.length - 1)) * (w - 6), ht - 4 - ((v - min) / span) * (ht - 8)]);
  const [lx, ly] = pts[pts.length - 1];
  return h('svg', { cls: `spark ${status}`, viewBox: `0 0 ${w} ${ht}`, width: w, height: ht, 'aria-hidden': 'true' },
    h('polyline', { points: pts.map((p) => p.map((n) => n.toFixed(1)).join(',')).join(' ') }),
    h('circle', { cx: lx.toFixed(1), cy: ly.toFixed(1), r: 2.5 }),
  );
}

function weekDots(status) {
  const today = state.briefing.date;
  return h('span', { cls: `spark dots ${status}`, 'aria-hidden': 'true' }, [-6, -5, -4, -3, -2, -1, 0].map((n) => h('i', { cls: state.strengthDays.has(shiftDay(today, n)) ? 'is-on' : '' })));
}

const seriesOf = (metric, last = 30) => state.series.map((r) => r[metric]).filter((v) => v != null).slice(-last);

// Aerobic work is judged per week, so its trend line is a rolling 7-day total rather than spiky single days.
function rollingWeek(metric, last = 30) {
  const byDay = new Map(state.series.filter((r) => r[metric] != null).map((r) => [r.day, r[metric]]));
  const first = [...byDay.keys()].sort()[0];
  const out = [];
  for (let n = -(last - 1); n <= 0; n++) {
    const day = shiftDay(state.briefing.date, n);
    if (!first || shiftDay(day, -6) < first) continue;
    let sum = 0;
    for (let k = -6; k <= 0; k++) sum += byDay.get(shiftDay(day, k)) ?? 0;
    out.push(sum);
  }
  return out;
}

const nightLabel = (day) =>
  day === state.briefing.date ? 'Last night' : `Night of ${new Date(day + 'T12:00:00').toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}`;

const PILLARS = {
  sleep: {
    value: (f) => [hm(f.avg_7d_min), 'avg per night'],
    sub: (f) => [`${nightLabel(f.last_night_date)} ${hm(f.last_night_min)}`, f.bedtime_avg && `bedtime ${f.bedtime_avg}${f.bedtime_sd_min != null ? ` ± ${f.bedtime_sd_min} min` : ''}`],
    chart: (s) => sparkline(seriesOf('sleep_min'), s),
  },
  cardio: {
    value: (f) =>
      f.exercise_min_7d != null ? [num(f.exercise_min_7d), 'min in 7 days']
      : f.steps_avg_7d != null ? [num(f.steps_avg_7d), 'steps per day']
      : f.steps_today != null ? [num(f.steps_today), 'steps today']
      : [num(f.vo2max, 1), metricName('vo2max')],
    sub: (f) => {
      const steps = f.steps_avg_7d != null ? `${num(f.steps_avg_7d)} steps a day` : f.steps_today != null && `${num(f.steps_today)} steps today`;
      const fitness = f.vo2max != null && `${metricName('vo2max')} ${num(f.vo2max, 1)}`;
      if (f.exercise_min_7d != null) return [steps, fitness];
      if (steps) return [fitness];
      return [f.vo2max_change_pct != null ? `${signed(f.vo2max_change_pct, 1)}% vs 2–5 months ago` : 'Trend needs more history'];
    },
    chart: (s) => (seriesOf('exercise_min').length > 1 ? sparkline(rollingWeek('exercise_min'), s) : sparkline(seriesOf('steps'), s)),
  },
  strength: {
    value: (f) => [String(f.last_7d_days), f.last_7d_days === 1 ? 'day in 7 days' : 'days in 7 days'],
    sub: (f) => [f.days_since_last == null ? 'No session on record' : f.days_since_last === 0 ? 'Trained today' : `Last session ${plural(f.days_since_last, 'day')} ago`],
    chart: (s) => weekDots(s),
  },
  recovery: {
    value: (f) => (f.hrv_7d_ms != null ? [num(f.hrv_7d_ms), `ms ${metricName('hrv')}`] : [num(f.resting_hr_7d), 'bpm resting']),
    sub: (f) => [
      f.hrv_change_pct != null ? `${signed(f.hrv_change_pct)}% vs your baseline` : f.hrv_7d_ms != null && 'Baseline needs 14 days',
      f.hrv_7d_ms != null && f.resting_hr_7d != null && `resting heart rate ${f.resting_hr_7d}${f.resting_hr_delta != null ? ` (${signed(Math.round(f.resting_hr_delta))})` : ''}`,
    ],
    chart: (s) => sparkline(seriesOf(seriesOf('hrv').length > 1 ? 'hrv' : 'resting_hr'), s),
  },
};

const STATUS_LABEL = { on_track: 'On track', attention: 'Needs attention', off_track: 'Off track', info: 'No target', no_data: 'No data yet' };

function renderToday() {
  const b = state.briefing;
  const date = new Date(b.date + 'T12:00:00').toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' });
  const sync = h('span', { cls: `sync ${b.stale ? 'is-stale' : ''}` }, h('span', { cls: 'dot' }), !state.status.last_sync ? 'Not synced yet' : b.stopped ? `Newest data ${ago(Date.parse(b.data_until) / 1000)}` : `Synced ${ago(state.status.last_sync)}`);
  const head = h('header', { cls: 'page-head' }, h('h1', {}, date), sync);

  if (!hasData()) {
    return h('main', { cls: 'page' }, head,
      h('div', { cls: 'empty' },
        h('h2', {}, 'No health data yet'),
        h('p', { cls: 'muted' }, 'Pair your iPhone and your pillars appear here within a minute.'),
        h('a', { cls: 'btn btn-primary', href: '#/connections' }, 'Pair iPhone'),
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

  const rows = b.pillars.map((p) => {
    const def = PILLARS[p.id];
    const live = p.status !== 'no_data' && p.facts;
    const [value, unit] = live ? def.value(p.facts) : ['–', ''];
    return h('li', { cls: `pillar ${p.status}` },
      h('span', { cls: 'status-dot', title: STATUS_LABEL[p.status] }),
      h('div', { cls: 'pillar-main' },
        h('div', { cls: 'pillar-name' }, p.name, h('span', { cls: 'visually-hidden' }, `: ${STATUS_LABEL[p.status]}`)),
        h('div', { cls: 'pillar-sub' }, live ? def.sub(p.facts).filter(Boolean).join(' · ') : 'No recent measurements'),
      ),
      live ? def.chart(p.status) : h('span', { cls: 'spark' }),
      h('div', { cls: 'pillar-value' }, h('strong', {}, value), h('span', {}, unit)),
    );
  });

  return h('main', { cls: 'page' },
    head,
    behind && h('p', { cls: 'notice is-warn' }, `No data since ${asOf}. Open Hale on your iPhone to sync.`),
    !behind && h('section', {}, h('h2', { cls: 'section-title' }, 'Focus today'), h('ol', { cls: 'focus' }, focus)),
    h('section', {}, h('h2', { cls: 'section-title' }, behind ? `Pillars on ${asOf}` : 'Pillars'), h('ul', { cls: 'list' }, rows)),
    h('details', { cls: 'agent-view' }, h('summary', {}, 'What your agent sees'), h('pre', {}, b.text)),
  );
}

// ------------------------------------------------------------ connections

function renderConnections() {
  const row = (t) =>
    h('li', { cls: 'conn' },
      h('div', { cls: 'conn-main' },
        h('div', { cls: 'conn-name' }, t.name),
        h('div', { cls: 'conn-meta' }, t.scope === 'write' ? 'Can only send data' : 'Can only read', ' · ', t.last_used ? `active ${ago(t.last_used)}` : 'not used yet'),
      ),
      h('button', {
        cls: 'btn btn-small btn-quiet-danger', type: 'button', 'aria-label': `Revoke ${t.name}`,
        onclick: async () => {
          if (!confirm(`Revoke access for “${t.name}”? It stops working immediately.`)) return;
          await api(`/api/tokens/${t.id}`, { method: 'DELETE' });
          refresh(true);
        },
      }, 'Revoke'),
    );
  const group = (title, tokens, button, emptyText) =>
    h('section', {},
      h('div', { cls: 'section-row' }, h('h2', { cls: 'section-title' }, title), button),
      tokens.length ? h('ul', { cls: 'list' }, tokens.map(row)) : h('div', { cls: 'empty empty-small' }, emptyText),
    );

  const pairBtn = h('button', { cls: 'btn', type: 'button' }, 'Pair iPhone');
  pairBtn.addEventListener('click', () => {
    const panel = pairPanel();
    openDialog('Pair iPhone', panel.el, {
      onClose: () => {
        panel.stop();
        refresh(true);
      },
    });
  });
  const linkBtn = (label, title, scope) => {
    const btn = h('button', { cls: 'btn', type: 'button' }, label);
    btn.addEventListener('click', () => openDialog(title, linkPanel(scope).el, { onClose: () => refresh(true) }));
    return btn;
  };

  // Agents that signed in through OAuth: the name the app gave, when it connected, when it last read.
  const agentRow = (a) =>
    h('li', { cls: 'conn' },
      h('div', { cls: 'conn-main' },
        h('div', { cls: 'conn-name' }, a.name),
        h('div', { cls: 'conn-meta' }, 'Can only read', ' · ', `connected ${new Date(a.created * 1000).toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric' })}`, ' · ', a.last_used ? `last used ${ago(a.last_used)}` : 'not used yet'),
      ),
      h('button', {
        cls: 'btn btn-small btn-quiet-danger', type: 'button', 'aria-label': `Revoke ${a.name}`,
        onclick: async () => {
          if (!confirm(`Revoke access for “${a.name}”? It stops working immediately.`)) return;
          await api(`/api/oauth/grants/${a.id}`, { method: 'DELETE' });
          refresh(true);
        },
      }, 'Revoke'),
    );
  const agents = state.status.agents || [];
  const keyLinks = h('input', { type: 'checkbox', role: 'switch', cls: 'switch', id: 'key-in-link', checked: state.status.key_in_link !== 'off' });
  const keyLinksNote = h('span', { cls: 'saved', 'aria-live': 'polite' });
  keyLinks.addEventListener('change', async () => {
    try {
      state.status.key_in_link = (await api('/api/key-in-link', { method: 'PUT', body: { enabled: keyLinks.checked } })).key_in_link;
      keyLinksNote.textContent = 'Saved';
      keyLinksNote.className = 'saved is-on';
    } catch (err) {
      keyLinks.checked = !keyLinks.checked;
      keyLinksNote.textContent = err.message;
      keyLinksNote.className = 'saved is-on is-bad';
    }
    // A confirmation fades; an error stays until the next try.
    setTimeout(() => keyLinksNote.classList.contains('is-bad') || keyLinksNote.classList.remove('is-on'), 1800);
  });

  const tokens = state.status.tokens;
  return h('main', { cls: 'page' },
    h('header', { cls: 'page-head' }, h('h1', {}, 'Connections')),
    group('Sources', tokens.filter((t) => t.scope === 'write'), h('div', { cls: 'actions' }, linkBtn('Other source', 'Other source', 'write'), pairBtn), 'No source connected yet.'),
    h('section', { id: 'connected-agents' },
      h('div', { cls: 'section-row' }, h('h2', { cls: 'section-title' }, 'Connected agents'), linkBtn('Connect agent', 'Connect an agent', 'read')),
      agents.length ? h('ul', { cls: 'list' }, agents.map(agentRow)) : h('div', { cls: 'empty empty-small' }, 'No agent has signed in yet.'),
    ),
    h('section', { id: 'agent-keys' },
      h('h2', { cls: 'section-title' }, 'Agent keys'),
      h('p', { cls: 'muted small' }, 'For agents that cannot sign in. A key can only read.'),
      h('ul', { cls: 'list' },
        tokens.filter((t) => t.scope === 'read').map(row),
        h('li', { cls: 'setting' },
          h('div', { cls: 'setting-main' },
            h('label', { cls: 'setting-name', for: 'key-in-link' }, 'Allow links with a key in them'),
            h('div', { cls: 'setting-sub' }, KEY_LINK_WHY, ' This goes for agent links and send links alike. Turned off, a key works in an Authorization header only, and links you gave out before stop working. The iPhone app is not affected.'),
          ),
          keyLinksNote,
          keyLinks,
        ),
      ),
    ),
    views.fitbitSection(),
  );
}

// ---------------------------------------------------------------- settings

const TARGETS = [
  ['sleep_hours', 'Sleep', 'hours per night', { step: 0.25, min: 5, max: 10 }],
  ['aerobic_min_week', 'Cardio', 'exercise minutes per week', { step: 10, min: 30, max: 1500 }],
  ['steps', 'Cardio', 'steps per day', { step: 500, min: 1000, max: 40000 }],
  ['strength_days_week', 'Strength', 'days per week', { step: 1, min: 1, max: 7 }],
];

// An import can take minutes and the page redraws itself in the meantime, so its progress and
// result live here and not in the page.
const importing = { busy: false, text: null };
function showImport(text, busy) {
  Object.assign(importing, { text, busy });
  const line = document.getElementById('import-state');
  if (line) line.textContent = text;
  const input = document.getElementById('export-file');
  if (input) input.disabled = busy;
}

function renderSettings() {
  const targetRows = TARGETS.map(([key, name, unit, limits]) => {
    const saved = h('span', { cls: 'saved', 'aria-live': 'polite' });
    const input = h('input', { type: 'number', inputmode: 'decimal', name: key, value: state.status.targets[key], 'aria-label': `${name}, ${unit}`, ...limits });
    input.addEventListener('change', async () => {
      try {
        state.status.targets = await api('/api/targets', { method: 'PUT', body: { [key]: Number(input.value) } });
        saved.textContent = 'Saved';
        saved.className = 'saved is-on';
      } catch {
        saved.textContent = `Between ${limits.min} and ${limits.max}`;
        saved.className = 'saved is-on is-bad';
        input.value = state.status.targets[key];
      }
      setTimeout(() => saved.classList.contains('is-bad') || saved.classList.remove('is-on'), 1800);
    });
    return h('li', { cls: 'setting' }, h('div', { cls: 'setting-main' }, h('div', { cls: 'setting-name' }, name), h('div', { cls: 'setting-sub' }, unit)), saved, input);
  });

  const cov = state.status.coverage;
  const first = [...cov.map((c) => c.first), state.status.workouts.first].filter(Boolean).sort()[0];
  const days = cov.reduce((n, c) => Math.max(n, c.days), 0);
  const summary = hasData()
    ? `${plural(days, 'day')} of history since ${new Date(first + 'T12:00:00').toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric' })}, ${plural(state.status.workouts.n, 'workout')}.`
    : 'Nothing is stored yet.';

  const importState = h('div', { cls: 'setting-sub', id: 'import-state', 'aria-live': 'polite' }, importing.text ?? 'Load years of history from a Health export (export.zip). It is unpacked on this device.');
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
    if (!confirm('Delete all stored health data? Connections and targets are kept.')) return;
    await api('/api/data', { method: 'DELETE' });
    refresh(true);
  });
  // Only a member can remove their own account; it asks for their key once more.
  const isMember = state.me?.role === 'member';
  const leave = h('button', { cls: 'btn btn-small btn-quiet-danger', type: 'button', id: 'remove-account' }, 'Remove');
  leave.addEventListener('click', () => {
    const key = h('input', { id: 'remove-key', name: 'key', type: 'password', autocomplete: 'current-password', required: true });
    const error = h('p', { cls: 'error', role: 'alert' });
    const form = h('form', { cls: 'stack' },
      h('p', {}, 'This deletes your account and everything stored for you on this server: readings, keys and connections. It cannot be undone. Take an export first if you want to keep your data.'),
      textField('Your key', key, error),
      h('div', { cls: 'consent-actions' }, h('button', { cls: 'btn btn-danger', type: 'submit' }, 'Remove my account and data')),
    );
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        await api('/api/account', { method: 'DELETE', body: { key: key.value.trim() } });
        history.replaceState(null, '', location.pathname);
        location.reload();
      } catch (err) {
        error.textContent = err.status === 401 ? 'That is not your key. Nothing was removed.' : err.message;
      }
    });
    openDialog('Remove your account', form);
    key.focus();
  });
  // The record of consent, for whoever gave it: when, and for which version of the statement.
  const given = state.me?.consent;
  const agreed = given?.given_at ? `You agreed to the storing of your health data on ${new Date(given.given_at * 1000).toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric' })}, with version ${given.version} of the privacy statement.` : null;
  // A member replaces their own key; it asks for the one they have. The new key is shown once.
  const changeKey = h('button', { cls: 'btn btn-small', type: 'button', id: 'change-key' }, 'Change');
  changeKey.addEventListener('click', () => {
    const key = h('input', { id: 'current-key', name: 'key', type: 'password', autocomplete: 'current-password', required: true });
    const error = h('p', { cls: 'error', role: 'alert' });
    const endAgents = h('input', { type: 'checkbox', id: 'key-end-agents' });
    const form = h('form', { cls: 'stack' },
      h('p', {}, 'You get a new key, shown once. Your current key stops working and you are signed out on your other devices. Your data stays, and so do your connections unless you tick the box.'),
      textField('Your current key', key, error),
      h('div', { cls: 'field' },
        h('label', { cls: 'check', for: 'key-end-agents' }, endAgents, h('span', {}, 'Also end every agent key, send key and connected agent')),
        h('p', { cls: 'hint' }, END_AGENTS_WHY),
      ),
      h('div', { cls: 'consent-actions' }, h('button', { cls: 'btn btn-primary', type: 'submit' }, 'Make a new key')),
    );
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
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
    openDialog('Change your key', form);
    key.focus();
  });
  // Every time the key was replaced is shown, so a replacement the member did not make
  // themselves does not go unseen.
  const when = (at) => new Date(at * 1000).toLocaleDateString(undefined, { year: 'numeric', month: 'long', day: 'numeric' });
  const changes = state.me?.key_changes || [];
  const how = (c) => `${when(c.at)} (${c.how === 'self' ? 'by you, while signed in' : 'with a reset code from the admin'})`;
  const keyNotice = changes.length
    ? `Your key was replaced on ${how(changes[0])}.${changes.length > 1 ? ` Before that on ${changes.slice(1).map(how).join(', ')}.` : ''} If that was not you, someone else has signed in as you. Change your key now and tick "Also end every agent key, send key and connected agent": a key or an agent they added keeps working otherwise. Then look at the keys and connected agents on this page and at your data for anything you do not know.`
    : 'Replace the key you sign in with.';
  const signOut = h('button', { cls: 'btn btn-small', type: 'button', id: 'sign-out' }, 'Sign out');
  signOut.addEventListener('click', async () => {
    await api('/api/logout', { method: 'POST', body: {} });
    history.replaceState(null, '', location.pathname);
    location.reload();
  });

  return h('main', { cls: 'page' },
    h('header', { cls: 'page-head' }, h('h1', {}, 'Settings')),
    h('section', {}, h('h2', { cls: 'section-title' }, 'Targets'), h('p', { cls: 'muted small' }, 'The defaults follow scientific consensus. Change them only if you have a reason.'), h('ul', { cls: 'list' }, targetRows)),
    h('section', {},
      h('h2', { cls: 'section-title' }, 'Data'),
      h('p', { cls: 'muted small' }, summary),
      h('ul', { cls: 'list' },
        h('li', { cls: 'setting' }, h('div', { cls: 'setting-main' }, h('div', { cls: 'setting-name' }, 'Import Health export'), importState), h('span', { cls: 'file-pick' }, file, h('label', { cls: 'btn btn-small', for: 'export-file' }, 'Choose file'))),
        h('li', { cls: 'setting' }, h('div', { cls: 'setting-main' }, h('div', { cls: 'setting-name' }, 'Delete all health data'), h('div', { cls: 'setting-sub' }, 'Removes every stored measurement from this server. Your account, your keys and the record of your consent stay.')), wipe),
      ),
    ),
    views.profileSection(),
    views.keepingSection(),
    views.serverSection(),
    views.peopleSection(),
    h('section', {},
      h('h2', { cls: 'section-title' }, 'Session'),
      h('ul', { cls: 'list' },
        h('li', { cls: 'setting' }, h('div', { cls: 'setting-main' }, h('div', { cls: 'setting-name' }, isMember ? `Signed in as ${state.me.name}` : 'Signed in as owner'), h('div', { cls: 'setting-sub' }, 'Stays signed in on this device for 30 days.'), agreed && h('div', { cls: 'setting-sub', id: 'consent-record' }, agreed)), signOut),
        isMember && h('li', { cls: 'setting' }, h('div', { cls: 'setting-main' }, h('div', { cls: 'setting-name' }, 'Change my key'), h('div', { cls: 'setting-sub', id: 'key-replaced' }, keyNotice)), changeKey),
        isMember && h('li', { cls: 'setting' }, h('div', { cls: 'setting-main' }, h('div', { cls: 'setting-name' }, 'Remove my account'), h('div', { cls: 'setting-sub' }, 'Deletes your account and everything stored for you on this server. This is also how you take back your consent.')), leave),
      ),
    ),
  );
}

// ------------------------------------------------------------------ shell

function render() {
  if (askingConsent) return;
  cleanup?.();
  cleanup = null;
  cleanups.splice(0).forEach((fn) => fn());
  if (state.onboarding) {
    root.replaceChildren(h('div', { cls: 'shell shell-bare' }, h('div', { cls: 'brand brand-center' }, h('img', { src: '/icon.svg', alt: '', width: 22, height: 22 }), 'Hale'), renderOnboarding()));
    return;
  }
  const current = route();
  document.title = `${PAGE_TITLES[current]} · Hale`;
  const link = (id, label) => h('a', { href: id === 'today' ? '#/' : `#/${id}`, cls: current === id ? 'is-active' : '', 'aria-current': current === id ? 'page' : null }, label);
  // Plain HTTP is fine on a home network, but not for an address the whole internet can reach.
  const insecure = location.protocol !== 'https:' && state.status.reach === 'public';
  root.replaceChildren(
    h('div', { cls: 'shell' },
      h('button', { cls: 'btn skip-link', type: 'button', onclick: () => root.querySelector('main')?.focus() }, 'Skip to content'),
      h('header', { cls: 'top' },
        h('a', { cls: 'brand', href: '#/' }, h('img', { src: '/icon.svg', alt: '', width: 22, height: 22 }), 'Hale'),
        h('nav', { 'aria-label': 'Main' }, link('today', 'Today'), link('data', 'Data'), link('sources', 'Sources'), link('connections', 'Connections'), link('settings', 'Settings')),
      ),
      views.attention(),
      insecure && h('p', { cls: 'notice is-warn' }, 'This address is public but not served over HTTPS, so keys and health data travel unprotected. Put HTTPS in front of the server.'),
      current === 'data' ? views.renderData() : current === 'sources' ? views.renderSources() : current === 'connections' ? renderConnections() : current === 'settings' ? renderSettings() : renderToday(),
      h('footer', { cls: 'foot' }, legalLinks()),
    ),
  );
  // Not a stop for the Tab key, but a place focus can be sent to.
  root.querySelector('main')?.setAttribute('tabindex', '-1');
}

async function refresh(force = false) {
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
  if (!force && (document.querySelector('dialog[open]') || state.onboarding || ['INPUT', 'SELECT'].includes(document.activeElement?.tagName))) return;
  if (document.querySelector('dialog[open]')) return;
  render();
}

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
  try {
    lastSnapshot = await load();
  } catch (err) {
    return renderLogin(err.status === 401 ? '' : 'The server cannot be reached. Try again in a moment.');
  }
  if (!hasData() && state.status.tokens.length === 0 && !(state.status.agents || []).length && !localStorage.getItem('hale-onboarded')) state.onboarding = { step: 1 };
  askingConsent = false;
  if (state.me?.consent?.needed) return renderDataConsent();
  render();
}

window.addEventListener('hashchange', () => {
  if (location.hash.startsWith('#key=') || location.hash.startsWith('#join=')) start();
  else if (state.status && !state.onboarding && !askingConsent) {
    render();
    // A new page starts at its top, and a screen reader starts reading there.
    scrollTo(0, 0);
    root.querySelector('main')?.focus({ preventScroll: true });
  }
});
// When the system switches between light and dark, every colour changes at once. Colour
// transitions are held for that moment, so the page does not smear from one to the other.
matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => {
  const page = document.documentElement;
  page.classList.add('no-transitions');
  void document.body.offsetHeight;
  requestAnimationFrame(() => requestAnimationFrame(() => page.classList.remove('no-transitions')));
});
setInterval(() => {
  if (state.status && document.visibilityState === 'visible') refresh().catch(() => {});
}, 20000);

start();
