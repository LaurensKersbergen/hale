import { importFile } from './import.js';
import { qrMatrix, qrPath } from './qr.js';

// ---------------------------------------------------------------- helpers

const SVG_NS = 'http://www.w3.org/2000/svg';
const SVG_TAGS = new Set(['svg', 'path', 'circle', 'polyline']);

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

function openDialog(title, body, { onClose } = {}) {
  const dialog = h('dialog', { cls: 'dialog', 'aria-label': title });
  const close = () => dialog.close();
  dialog.append(
    h('div', { cls: 'dialog-head' }, h('h2', {}, title), h('button', { cls: 'icon-btn', type: 'button', 'aria-label': 'Close', onclick: close }, '×')),
    h('div', { cls: 'dialog-body' }, body),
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

// ------------------------------------------------------------------ state

const root = document.getElementById('root');
const state = { status: null, briefing: null, series: [], strengthDays: new Set(), onboarding: null };
let cleanup = null;
let lastSnapshot = '';

async function load() {
  const [status, briefing, series, workouts] = await Promise.all([
    api('/api/status'),
    api('/api/briefing'),
    api('/api/metrics?days=90&metrics=sleep_min,steps,exercise_min,vo2max,hrv,resting_hr,weight'),
    api('/api/workouts?days=7'),
  ]);
  Object.assign(state, { status, briefing, series: series.rows, strengthDays: new Set(workouts.workouts.filter((w) => w.strength).map((w) => w.day)) });
  return JSON.stringify([status, briefing.pillars, briefing.focus, briefing.stale]);
}

const hasData = () => state.status.coverage.length > 0 || state.status.workouts.n > 0;
const route = () => (['connections', 'settings'].includes(location.hash.slice(2)) ? location.hash.slice(2) : 'today');

// ------------------------------------------------------------------ login

function renderLogin(message) {
  const input = h('input', { id: 'owner-key', type: 'password', autocomplete: 'current-password', required: true, placeholder: 'Owner key', 'aria-label': 'Owner key' });
  const error = h('p', { cls: 'error', role: 'alert' }, message || '');
  const form = h('form', { cls: 'login-form' }, input, h('button', { cls: 'btn btn-primary btn-large', type: 'submit' }, 'Continue'), error);
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    error.textContent = '';
    try {
      await api('/api/login', { method: 'POST', body: { key: input.value.trim() } });
      await start();
    } catch (err) {
      error.textContent = err.status === 401 ? 'That key is not right.' : err.status === 429 ? 'Too many attempts. Try again in 15 minutes.' : err.message;
    }
  });
  root.replaceChildren(
    h('main', { cls: 'login' },
      h('img', { src: '/icon.svg', alt: '', width: 44, height: 44 }),
      h('h1', {}, 'Vitals'),
      h('p', { cls: 'muted' }, 'Your Apple Health data, for your own agents.'),
      form,
      h('p', { cls: 'hint' }, 'The sign-in link is shown in the terminal where Vitals started. The key is also saved in ', h('code', {}, 'data/owner-key'), '.'),
    ),
  );
  input.focus();
}

// ---------------------------------------------------------- pairing panel

const REACH_NOTE = {
  'this-device': 'This address only works on this computer. Open Vitals through an address your iPhone can reach, then pair again.',
  network: 'This is an address on your local network: your iPhone syncs whenever it is on the same Wi-Fi.',
};

function pairPanel({ onPaired } = {}) {
  const known = new Set(state.status.tokens.map((t) => t.id));
  const qrBox = h('div', { cls: 'qr' });
  const serverLine = h('code', {});
  const codeLine = h('code', { cls: 'pair-code' });
  const statusLine = h('div', { cls: 'live', 'aria-live': 'polite' });
  const reachLine = h('p', { cls: 'hint' });
  const openLink = h('a', { cls: 'btn only-touch' }, 'Open in the Vitals app');
  let paired = null;
  let timers = [];

  const setStatus = (kind, text) => statusLine.replaceChildren(h('span', { cls: `pulse ${kind}` }), text);

  async function newCode() {
    try {
      const p = await api('/api/pairing', { method: 'POST', body: {} });
      const matrix = qrMatrix(p.link);
      if (matrix) {
        const { d, size } = qrPath(matrix);
        qrBox.replaceChildren(h('svg', { viewBox: `0 0 ${size} ${size}`, role: 'img', 'aria-label': 'Pairing code for the Vitals iPhone app' }, h('path', { d })));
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
        h('li', {}, h('strong', {}, 'Install Vitals on your iPhone.'), ' ',
          appUrl ? h('a', { href: appUrl, target: '_blank', rel: 'noopener' }, 'Get the app') : h('span', { cls: 'muted' }, 'Build it once from the ios folder; the README shows how.')),
        h('li', {}, h('strong', {}, 'Point your iPhone camera at the code.'), ' ', h('span', { cls: 'muted' }, 'Tap the link that appears and allow access to Health.')),
      ),
      openLink,
      h('div', { cls: 'manual' }, h('div', { cls: 'muted' }, 'Or type it in the app'), h('div', { cls: 'manual-grid' }, h('span', {}, 'Server'), serverLine, h('span', {}, 'Code'), codeLine)),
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

// ------------------------------------------------------------ agent panel

const AGENTS = [
  {
    id: 'claude',
    name: 'Claude',
    steps: ['In Claude, open Settings and go to Connectors.', 'Add a custom connector, name it Vitals and paste the link.', 'Ask Claude: “How am I doing today?”'],
    fields: (b, t) => [copyField('Connector link', `${b}/mcp/${t}`, { secret: true })],
  },
  {
    id: 'chatgpt',
    name: 'ChatGPT',
    steps: ['In ChatGPT, open Settings, go to Connectors and turn on developer mode.', 'Create a connector, paste the link and choose “No authentication”.', 'Ask ChatGPT: “How am I doing today?”'],
    fields: (b, t) => [copyField('Connector link', `${b}/mcp/${t}`, { secret: true })],
  },
  {
    id: 'grok',
    name: 'Grok',
    steps: ['Add a remote MCP server to your Grok bot or xAI API request.', 'Use this server URL and authorization value.', 'Ask Grok: “How am I doing today?”'],
    fields: (b, t) => [copyField('Server URL', `${b}/mcp`), copyField('Authorization', `Bearer ${t}`, { secret: true })],
  },
  {
    id: 'other',
    name: 'Other',
    steps: ['Any MCP client works: use the link, or the server URL with the authorization header.', 'No MCP? Point your agent at the OpenAPI schema and use the same authorization.'],
    fields: (b, t) => [
      copyField('MCP link (key included)', `${b}/mcp/${t}`, { secret: true }),
      copyField('MCP server URL', `${b}/mcp`),
      copyField('Authorization', `Bearer ${t}`, { secret: true }),
      copyField('OpenAPI schema', `${b}/openapi.json`),
    ],
  },
];

function agentPanel({ onCreated } = {}) {
  const tabs = h('div', { cls: 'segmented', role: 'tablist' });
  const body = h('div', { cls: 'agent-body' });

  function show(agent, token) {
    tabs.replaceChildren(
      ...AGENTS.map((a) => h('button', { type: 'button', role: 'tab', 'aria-selected': a === agent ? 'true' : 'false', cls: a === agent ? 'is-active' : '', onclick: () => show(a) }, a.name)),
    );
    const steps = h('ol', { cls: 'steps' }, agent.steps.map((s) => h('li', {}, s)));
    const reach = state.status.reach !== 'public' && h('p', { cls: 'notice' }, 'Assistants that run in the cloud can only reach a public HTTPS address, and this server is not on one yet. The README shows a free way to add it; keys you create now keep working afterwards.');
    if (token) {
      body.replaceChildren(
        ...[reach].filter(Boolean),
        steps,
        ...agent.fields(state.status.base_url, token),
        h('p', { cls: 'hint' }, 'This key can only read. It is shown once, so copy it now; treat a link that contains it like a password. You can revoke it under Connections.'),
      );
      return;
    }
    const create = h('button', { cls: 'btn btn-primary', type: 'button' }, agent.id === 'other' ? 'Create key' : `Create key for ${agent.name}`);
    create.addEventListener('click', async () => {
      create.disabled = true;
      try {
        const t = await api('/api/tokens', { method: 'POST', body: { name: agent.id === 'other' ? 'Agent' : agent.name, scope: 'read' } });
        show(agent, t.token);
        onCreated?.(t);
      } catch (err) {
        create.disabled = false;
        body.append(h('p', { cls: 'error' }, err.message));
      }
    });
    body.replaceChildren(...[reach].filter(Boolean), steps, h('div', { cls: 'actions' }, create));
  }

  show(AGENTS[0]);
  return { el: h('div', { cls: 'agent' }, tabs, body) };
}

// -------------------------------------------------------------- onboarding

function renderOnboarding() {
  const ob = state.onboarding;
  const finish = async () => {
    localStorage.setItem('vitals-onboarded', '1');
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
      h('p', { cls: 'lead' }, 'Vitals sends the few Apple Health measurements that matter for a long, healthy life to this server. Nothing else leaves your phone.'),
      h('div', { cls: 'card' }, panel.el),
      h('div', { cls: 'onboarding-foot' }, skip, next),
    );
  }

  const done = h('button', { cls: 'btn btn-primary btn-large', type: 'button', onclick: finish }, 'Done');
  const panel = agentPanel();
  return h('main', { cls: 'onboarding' },
    dots,
    h('h1', {}, 'Connect your agent'),
    h('p', { cls: 'lead' }, 'Pick the assistant you use. It gets read-only access to your daily briefing and trends.'),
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
  steps: {
    value: (f) => (f.avg_7d != null ? [num(f.avg_7d), 'steps per day'] : [num(f.today), 'steps today']),
    sub: (f) => [f.avg_7d != null && f.today != null && `Today ${num(f.today)}`, f.to_go_today > 0 ? `${num(f.to_go_today)} to go` : f.today != null && 'target reached today'],
    chart: (s) => sparkline(seriesOf('steps'), s),
  },
  aerobic: {
    value: (f) => [num(f.last_7d_min), 'min in 7 days'],
    // After days without a sync, what is left to do this week is not known.
    sub: (f) => (state.briefing.stopped ? [] : [`This week ${num(f.week_to_date_min)} min`, f.remaining_this_week_min > 0 ? `${num(f.remaining_this_week_min)} to go` : 'weekly target reached']),
    chart: (s) => sparkline(rollingWeek('exercise_min'), s),
  },
  strength: {
    value: (f) => [String(f.last_7d_days), f.last_7d_days === 1 ? 'day in 7 days' : 'days in 7 days'],
    sub: (f) => [f.days_since_last == null ? 'No session on record' : f.days_since_last === 0 ? 'Trained today' : `Last session ${plural(f.days_since_last, 'day')} ago`],
    chart: (s) => weekDots(s),
  },
  fitness: {
    value: (f) => [num(f.vo2max, 1), 'VO₂max'],
    sub: (f) => [f.change_pct != null ? `${signed(f.change_pct, 1)}% vs 2–5 months ago` : 'Trend needs more history'],
    chart: (s) => sparkline(seriesOf('vo2max', 90), s),
  },
  recovery: {
    value: (f) => (f.hrv_7d_ms != null ? [num(f.hrv_7d_ms), 'ms HRV'] : [num(f.resting_hr_7d), 'bpm resting']),
    sub: (f) => [
      f.hrv_change_pct != null ? `${signed(f.hrv_change_pct)}% vs your baseline` : f.hrv_7d_ms != null && 'Baseline needs 14 days',
      f.hrv_7d_ms != null && f.resting_hr_7d != null && `resting HR ${f.resting_hr_7d}${f.resting_hr_delta != null ? ` (${signed(Math.round(f.resting_hr_delta))})` : ''}`,
    ],
    chart: (s) => sparkline(seriesOf(seriesOf('hrv').length > 1 ? 'hrv' : 'resting_hr'), s),
  },
  body: {
    value: (f) => (f.weight_kg != null ? [num(f.weight_kg, 1), 'kg'] : f.body_fat_pct != null ? [num(f.body_fat_pct, 1), '% body fat'] : [num(f.waist_cm, 1), 'cm waist']),
    sub: (f) => [
      f.weight_change_4w_kg != null && `${signed(f.weight_change_4w_kg, 1)} kg in 4 weeks`,
      f.weight_kg != null && f.body_fat_pct != null && `${num(f.body_fat_pct, 1)}% body fat`,
      f.weight_kg != null && f.waist_cm != null && `waist ${num(f.waist_cm, 1)} cm`,
    ],
    chart: (s) => sparkline(seriesOf('weight', 90), s),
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
    behind && h('p', { cls: 'notice' }, `No data since ${asOf}. Open Vitals on your iPhone to sync.`),
    !behind && h('section', {}, h('h2', { cls: 'section-title' }, 'Focus today'), h('ol', { cls: 'focus' }, focus)),
    h('section', {}, h('h2', { cls: 'section-title' }, behind ? `Pillars on ${asOf}` : 'Pillars'), h('ul', { cls: 'list' }, rows)),
    h('details', { cls: 'agent-view' }, h('summary', {}, 'What your agent sees'), h('pre', {}, b.text)),
  );
}

// ------------------------------------------------------------ connections

function renderConnections() {
  const row = (t) =>
    h('li', { cls: 'conn' },
      h('span', { cls: `avatar ${t.scope}`, 'aria-hidden': 'true' }, t.name.slice(0, 1).toUpperCase()),
      h('div', { cls: 'conn-main' },
        h('div', { cls: 'conn-name' }, t.name),
        h('div', { cls: 'conn-meta' }, t.scope === 'write' ? 'Can only send data' : 'Can only read', ' · ', t.last_used ? `active ${ago(t.last_used)}` : 'not used yet'),
      ),
      h('button', {
        cls: 'btn btn-small btn-quiet-danger', type: 'button',
        onclick: async () => {
          if (!confirm(`Revoke access for “${t.name}”? It stops working immediately.`)) return;
          await api(`/api/tokens/${t.id}`, { method: 'DELETE' });
          refresh(true);
        },
      }, 'Revoke'),
    );
  const group = (title, hint, tokens, button, emptyText) =>
    h('section', {},
      h('div', { cls: 'section-row' }, h('div', {}, h('h2', { cls: 'section-title' }, title), h('p', { cls: 'muted small' }, hint)), button),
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
  const agentBtn = h('button', { cls: 'btn', type: 'button' }, 'Connect agent');
  agentBtn.addEventListener('click', () => {
    openDialog('Connect agent', agentPanel().el, { onClose: () => refresh(true) });
  });

  const tokens = state.status.tokens;
  return h('main', { cls: 'page' },
    h('header', { cls: 'page-head' }, h('h1', {}, 'Connections')),
    group('iPhone', 'Sends your health measurements to this server.', tokens.filter((t) => t.scope === 'write'), pairBtn, 'No iPhone paired yet.'),
    group('Agents', 'Each agent has its own read-only key that you can revoke on its own.', tokens.filter((t) => t.scope === 'read'), agentBtn, 'No agent connected yet.'),
  );
}

// ---------------------------------------------------------------- settings

const TARGETS = [
  ['sleep_hours', 'Sleep', 'hours per night', { step: 0.25, min: 5, max: 10 }],
  ['steps', 'Daily movement', 'steps per day', { step: 500, min: 1000, max: 40000 }],
  ['aerobic_min_week', 'Aerobic exercise', 'minutes per week', { step: 10, min: 30, max: 1500 }],
  ['strength_days_week', 'Strength training', 'days per week', { step: 1, min: 1, max: 7 }],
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
      setTimeout(() => saved.classList.remove('is-on'), 1800);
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
      showImport(totals.samples + totals.workouts === 0 ? 'No relevant measurements found. Is this the export from the Health app?' : `Imported ${plural(totals.samples, 'measurement')} and ${plural(totals.workouts, 'workout')}.`, false);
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
        h('li', { cls: 'setting' }, h('div', { cls: 'setting-main' }, h('div', { cls: 'setting-name' }, 'Import Health export'), importState), file, h('label', { cls: 'btn btn-small', for: 'export-file' }, 'Choose file')),
        h('li', { cls: 'setting' }, h('div', { cls: 'setting-main' }, h('div', { cls: 'setting-name' }, 'Delete all health data'), h('div', { cls: 'setting-sub' }, 'Removes every stored measurement from this server.')), wipe),
      ),
    ),
    h('section', {},
      h('h2', { cls: 'section-title' }, 'Session'),
      h('ul', { cls: 'list' }, h('li', { cls: 'setting' }, h('div', { cls: 'setting-main' }, h('div', { cls: 'setting-name' }, 'Signed in as owner'), h('div', { cls: 'setting-sub' }, 'Stays signed in on this device for 30 days.')), signOut)),
    ),
  );
}

// ------------------------------------------------------------------ shell

function render() {
  cleanup?.();
  cleanup = null;
  if (state.onboarding) {
    root.replaceChildren(h('div', { cls: 'shell shell-bare' }, h('div', { cls: 'brand brand-center' }, h('img', { src: '/icon.svg', alt: '', width: 22, height: 22 }), 'Vitals'), renderOnboarding()));
    return;
  }
  const current = route();
  const link = (id, label) => h('a', { href: id === 'today' ? '#/' : `#/${id}`, cls: current === id ? 'is-active' : '', 'aria-current': current === id ? 'page' : null }, label);
  // Plain HTTP is fine on a home network, but not for an address the whole internet can reach.
  const insecure = location.protocol !== 'https:' && state.status.reach === 'public';
  root.replaceChildren(
    h('div', { cls: 'shell' },
      h('header', { cls: 'top' },
        h('a', { cls: 'brand', href: '#/' }, h('img', { src: '/icon.svg', alt: '', width: 22, height: 22 }), 'Vitals'),
        h('nav', { 'aria-label': 'Main' }, link('today', 'Today'), link('connections', 'Connections'), link('settings', 'Settings')),
      ),
      insecure && h('p', { cls: 'notice notice-bar' }, 'This address is public but not served over HTTPS, so keys and health data travel unprotected. Put HTTPS in front of the server.'),
      current === 'connections' ? renderConnections() : current === 'settings' ? renderSettings() : renderToday(),
    ),
  );
}

async function refresh(force = false) {
  const snapshot = await load();
  if (!force && snapshot === lastSnapshot) return;
  lastSnapshot = snapshot;
  // Never rebuild the page under an open dialog, an onboarding step or a field being edited.
  if (!force && (document.querySelector('dialog[open]') || state.onboarding || document.activeElement?.tagName === 'INPUT')) return;
  if (document.querySelector('dialog[open]')) return;
  render();
}

async function start() {
  const key = /^#key=(.+)$/.exec(location.hash)?.[1];
  if (key) {
    // The fragment never reaches the server; remove it from the address bar and history as well.
    history.replaceState(null, '', location.pathname);
    await api('/api/login', { method: 'POST', body: { key: decodeURIComponent(key) } }).catch(() => {});
  }
  try {
    lastSnapshot = await load();
  } catch (err) {
    return renderLogin(err.status === 401 ? '' : 'The server cannot be reached. Try again in a moment.');
  }
  if (!hasData() && state.status.tokens.length === 0 && !localStorage.getItem('vitals-onboarded')) state.onboarding = { step: 1 };
  render();
}

window.addEventListener('hashchange', () => {
  if (location.hash.startsWith('#key=')) start();
  else if (state.status && !state.onboarding) render();
});
setInterval(() => {
  if (state.status && document.visibilityState === 'visible') refresh().catch(() => {});
}, 20000);

start();
