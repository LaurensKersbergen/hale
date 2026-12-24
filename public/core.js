// What every part of the page shares: the state, the one way to ask the server, how numbers,
// times and names are written, and the frame of a page.
import { h } from './ui.js';
import { hm, metricInText, metricName, num } from './metrics.js';

export { hm, metricInText, metricName, num };

// What went wrong is shown as it is thrown here, so each message says what to do next. A 401 that
// means something else than an ended session (a wrong key or code) is told by the form that asked.
export async function api(path, { method = 'GET', body } = {}) {
  const res = await fetch(path, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : {},
    body: body ? JSON.stringify(body) : undefined,
    credentials: 'same-origin',
  }).catch(() => {
    throw new Error('The server cannot be reached. Check your connection and try again.');
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(res.status === 401 ? 'You are signed out. Reload the page and sign in again.' : data.error || `The server could not answer (status ${res.status}). Try again in a moment.`);
    err.status = res.status;
    throw err;
  }
  return data;
}

export const state = { status: null, briefing: null, health: null, me: null, series: [], strengthDays: new Set(), onboarding: null };

// Set by app.js, so the other files can ask for a redraw without importing it.
//   refresh(force)   load again and redraw
//   addCleanup(fn)   something to stop when the page is drawn again
export const hooks = { refresh: async () => {}, addCleanup: () => {} };
export const refresh = (force) => hooks.refresh(force);
export const addCleanup = (fn) => hooks.addCleanup(fn);

export const signed = (n, digits = 0) => `${n > 0 ? '+' : n < 0 ? '−' : ''}${num(Math.abs(n), digits)}`;
// "sleep, workouts and readings".
export const listText = (items) => new Intl.ListFormat('en-GB', { type: 'conjunction' }).format(items);
export const plural = (n, word) => `${num(n)} ${word}${n === 1 ? '' : 's'}`;
export const shiftDay = (day, n) => new Date(Date.parse(day + 'T00:00:00Z') + n * 86400000).toISOString().slice(0, 10);
export const dayText = (day) => new Date(day + 'T12:00:00').toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
export const dateText = (epoch) => new Date(epoch * 1000).toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric' });
export const bytes = (n) => (n == null ? 'unknown' : n < 1024 ? `${n} B` : n < 1048576 ? `${num(n / 1024, 1)} KB` : n < 1073741824 ? `${num(n / 1048576, 1)} MB` : `${num(n / 1073741824, 1)} GB`);

export function ago(epoch) {
  if (!epoch) return 'never';
  const min = Math.max(0, Math.round((Date.now() / 1000 - epoch) / 60));
  if (min < 1) return 'just now';
  if (min < 60) return `${min} min ago`;
  if (min < 48 * 60) return `${Math.round(min / 60)} h ago`;
  return `${Math.round(min / 1440)} days ago`;
}

// The names people know for where readings come from. The server keeps its own codes; only
// what the page shows goes through here. "direct" is what the phone app delivers as.
const PROVIDER_NAMES = { direct: 'iPhone', fitbit: 'Fitbit', 'google-health': 'Fitbit', garmin: 'Garmin', oura: 'Oura', whoop: 'Whoop', withings: 'Withings', polar: 'Polar', unknown: 'Unknown source' };
export const providerName = (code) => PROVIDER_NAMES[String(code).toLowerCase()] || String(code).replace(/^./, (c) => c.toUpperCase());

// Where the health check names a command, or stops at what is wrong, the page says where to go on
// the page: not everyone who reads it can open a terminal on the server.
const NEXT_STEPS = [
  [/ See: node hale runs .+$/, ' The reason is under Sources › Deliveries.'],
  [/(needs a new sign-in\.)$/, '$1 Choose Manage next to it under Connections.'],
  [/^(Nothing has arrived from iPhone .+)$/, '$1 Open Olna on your iPhone to sync.'],
  [/^(Nothing has arrived from (?!iPhone ).+)$/, '$1 Check the app or connection that sends it.'],
  [/^Retention is set to (\d+) days but not confirmed;.*$/, 'Readings are set to be kept for $1 days, but nothing is removed until you confirm. Save the number of days again under Settings › Data › Advanced.'],
];

// A sentence from the server's health check, with the provider written the way people know it and
// the next step on this page.
export function problemText(text) {
  let out = text;
  for (const p of state.health?.providers || []) {
    out = out.split(`from ${p.provider} `).join(`from ${providerName(p.provider)} `).split(`to ${p.provider} `).join(`to ${providerName(p.provider)} `);
  }
  return NEXT_STEPS.reduce((text, [found, next]) => text.replace(found, next), out);
}

export const hasData = () => state.status.coverage.length > 0 || state.status.workouts.n > 0;

// ------------------------------------------------------------ page frame

// The privacy statement, the terms and the security page are pages of this server. They open
// next to this one, so a half-filled form is not lost.
export const paper = (href, label) => h('a', { href, target: '_blank', rel: 'noopener' }, label);
export const legalLinks = () => h('p', { cls: 'legal' }, paper('/privacy', 'Privacy'), paper('/terms', 'Terms'), paper('/security', 'Security'));

// The bar at the top of a page: its title, and at most a status or one action.
export const pageHead = (title, ...more) => h('header', { cls: 'page-head' }, typeof title === 'string' ? h('h1', {}, title) : title, ...more);
// A page: its bar, its content in one column, and the papers at the foot.
export const page = (name, head, ...body) => h('main', { cls: `page page-${name}` }, head, h('div', { cls: 'page-body' }, ...body, h('footer', { cls: 'foot' }, legalLinks())));

// A part of a page that loads on its own: grey rows first, then the content, or a way to try again.
export function lazy(load, build, rows = 3) {
  const box = h('div', { cls: 'lazy' });
  const run = async () => {
    box.replaceChildren(h('div', { cls: 'skeleton', role: 'status', 'aria-label': 'Loading' }, Array.from({ length: rows }, () => h('div', { cls: 'skeleton-row' }, h('span', {}), h('span', {})))));
    try {
      box.replaceChildren(build(await load(), run));
    } catch (err) {
      box.replaceChildren(h('div', { cls: 'empty empty-small', role: 'alert' }, err.message, h('button', { cls: 'btn btn-small', type: 'button', onclick: run }, 'Try again')));
    }
  };
  run();
  return box;
}

// A row of a list: what it is, one line about it, and its control at the end.
export const row = (main, ...right) => h('li', { cls: 'row' }, h('div', { cls: 'row-main' }, ...main), ...right);
export const rowName = (...text) => h('div', { cls: 'row-name' }, ...text);
export const rowSub = (...text) => h('div', { cls: 'row-sub' }, ...text);
// A small "Saved" beside a field that saves by itself. It fades; an error stays until the next try.
export const savedMark = () => h('span', { cls: 'saved', 'aria-live': 'polite' });
export function flash(el, text, bad = false) {
  el.textContent = text;
  el.className = `saved is-on${bad ? ' is-bad' : ''}`;
  if (!bad) setTimeout(() => el.classList.contains('is-bad') || el.classList.remove('is-on'), 2200);
}
// Things needed sometimes sit behind a line that names what it holds.
export const more = (label, ...body) => h('details', { cls: 'more' }, h('summary', {}, label), h('div', { cls: 'more-body' }, ...body));

// Shown with the tick box that ends agent keys, send keys and connected agents with the key.
export const END_AGENTS_WHY = 'Ends anything someone else may have added. You connect your phone and agents again afterwards.';
// What the server ended, as a sentence, or nothing when it was not asked to.
export const endedText = (ended) => (ended ? ` ${ended.keys} ${ended.keys === 1 ? 'key' : 'keys'} and ${ended.agents} connected ${ended.agents === 1 ? 'agent' : 'agents'} were ended.` : '');
