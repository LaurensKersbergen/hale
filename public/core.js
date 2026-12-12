// What every part of the page shares: the state, the one way to ask the server, how numbers,
// times and names are written, and the frame of a page.
import { h } from './ui.js';

export async function api(path, { method = 'GET', body } = {}) {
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

export const state = { status: null, briefing: null, health: null, me: null, series: [], strengthDays: new Set(), onboarding: null };

// Set by app.js, so the other files can ask for a redraw without importing it.
//   refresh(force)   load again and redraw
//   addCleanup(fn)   something to stop when the page is drawn again
export const hooks = { refresh: async () => {}, addCleanup: () => {} };
export const refresh = (force) => hooks.refresh(force);
export const addCleanup = (fn) => hooks.addCleanup(fn);

export const num = (n, digits = 0) => Number(n).toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits });
export const signed = (n, digits = 0) => `${n > 0 ? '+' : n < 0 ? '−' : ''}${num(Math.abs(n), digits)}`;
export const hm = (min) => `${Math.floor(Math.round(min) / 60)}h${String(Math.round(min) % 60).padStart(2, '0')}`;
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

// The names people know for kinds of readings. Every screen takes them from here; a kind
// that is not listed gets its code with spaces and a capital.
const METRIC_NAMES = {
  vo2max: 'VO₂ max', hrv: 'HRV', spo2: 'SpO₂', resting_hr: 'Resting heart rate', heart_rate: 'Heart rate',
  exercise_min: 'Exercise minutes', sleep_min: 'Sleep', body_fat: 'Body fat', bmi: 'BMI',
  respiratory_rate: 'Breathing rate', active_energy: 'Active energy', resting_energy: 'Resting energy',
};
export const metricName = (code) => METRIC_NAMES[code] || code.replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase());
// A name inside a sentence: "heart rate", but "HRV" and "VO₂ max" keep their capitals.
export const metricInText = (code) => (/[A-Z]/.test(metricName(code).slice(1)) ? metricName(code) : metricName(code).replace(/^./, (c) => c.toLowerCase()));

// The names people know for where readings come from. The server keeps its own codes; only
// what the page shows goes through here. "direct" is what the phone app delivers as.
const PROVIDER_NAMES = { direct: 'iPhone', fitbit: 'Fitbit', 'google-health': 'Fitbit', garmin: 'Garmin', oura: 'Oura', whoop: 'Whoop', withings: 'Withings', polar: 'Polar', unknown: 'Unknown source' };
export const providerName = (code) => PROVIDER_NAMES[String(code).toLowerCase()] || String(code).replace(/^./, (c) => c.toUpperCase());

// A sentence from the server's health check, with the provider written the way people know it.
// A command to type keeps the code.
export function problemText(text) {
  let out = text;
  for (const p of state.health?.providers || []) {
    out = out.split(`from ${p.provider} `).join(`from ${providerName(p.provider)} `).split(`to ${p.provider} `).join(`to ${providerName(p.provider)} `);
  }
  return out;
}

export const hasData = () => state.status.coverage.length > 0 || state.status.workouts.n > 0;

// ------------------------------------------------------------ page frame

// The privacy statement, the terms and the security page are pages of this server. They open
// next to this one, so a half-filled form is not lost.
export const paper = (href, label) => h('a', { href, target: '_blank', rel: 'noopener' }, label);
export const legalLinks = () => h('p', { cls: 'legal' }, paper('/privacy', 'Privacy statement'), ' · ', paper('/terms', 'Terms'), ' · ', paper('/security', 'Security'));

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
export const END_AGENTS_WHY = 'If someone else may have signed in as you, they can have made a key or connected an agent that keeps working after your key is replaced. This ends them all. Your phone and your agents have to be connected again.';
// What the server ended, as a sentence, or nothing when it was not asked to.
export const endedText = (ended) => (ended ? ` ${ended.keys} ${ended.keys === 1 ? 'key' : 'keys'} and ${ended.agents} connected ${ended.agents === 1 ? 'agent' : 'agents'} were ended.` : '');
