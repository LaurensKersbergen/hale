import { importFile } from './import.js';

const $ = (id) => document.getElementById(id);

// Builds DOM nodes without ever parsing strings as HTML.
function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (k === 'class') el.className = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (v !== false && v != null) el.setAttribute(k, v);
  }
  for (const c of children.flat()) if (c != null && c !== false) el.append(c);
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
    const err = new Error(data.error || `Fout ${res.status}`);
    err.status = res.status;
    throw err;
  }
  return data;
}

function copyButton(text) {
  const btn = h('button', { class: 'mini', type: 'button' }, 'Kopieer');
  btn.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(text);
      btn.textContent = 'Gekopieerd';
    } catch {
      btn.textContent = 'Selecteer en kopieer zelf';
    }
    setTimeout(() => (btn.textContent = 'Kopieer'), 2000);
  });
  return btn;
}

const secret = (label, value) => [h('div', { class: 'field-label' }, label), h('div', { class: 'secret' }, h('code', {}, value), copyButton(value))];

const fmtH = (min) => `${Math.floor(Math.round(min) / 60)}u${String(Math.round(min) % 60).padStart(2, '0')}`;
const nl = (n, digits = 0) => Number(n).toLocaleString('nl-NL', { minimumFractionDigits: digits, maximumFractionDigits: digits });
const sign = (n, digits = 0) => `${n > 0 ? '+' : n < 0 ? '−' : ''}${nl(Math.abs(n), digits)}`;
const ago = (epoch) => {
  if (!epoch) return 'nog nooit';
  const min = Math.max(0, Math.round((Date.now() / 1000 - epoch) / 60));
  if (min < 1) return 'zojuist';
  if (min < 60) return `${min} min geleden`;
  if (min < 48 * 60) return `${Math.round(min / 60)} uur geleden`;
  return `${Math.round(min / 1440)} dagen geleden`;
};

const STATUS = { on_track: 'Op koers', attention: 'Aandacht', off_track: 'Uit koers', info: 'Info', no_data: 'Geen data' };

// Dutch rendering of each pillar from the facts the agents also get.
const PILLARS = {
  sleep: {
    name: 'Slaap',
    value: (f) => [fmtH(f.avg_7d_min), 'gem. per nacht'],
    sub: (f) => [`laatste nacht ${fmtH(f.last_night_min)}`, f.bedtime_avg && `bedtijd ${f.bedtime_avg}${f.bedtime_sd_min != null ? ` ± ${f.bedtime_sd_min} min` : ''}`],
  },
  steps: {
    name: 'Dagelijkse beweging',
    value: (f) => (f.avg_7d != null ? [nl(f.avg_7d), 'stappen per dag'] : [nl(f.today), 'stappen vandaag']),
    sub: (f) => [f.avg_7d != null && f.today != null && `vandaag ${nl(f.today)}`, f.to_go_today > 0 && `nog ${nl(f.to_go_today)}`],
  },
  aerobic: {
    name: 'Aerobe training',
    value: (f) => [nl(f.last_7d_min), 'min in 7 dagen'],
    sub: (f) => [`deze week ${nl(f.week_to_date_min)} min`, f.remaining_this_week_min > 0 && `nog ${nl(f.remaining_this_week_min)}`],
  },
  strength: {
    name: 'Krachttraining',
    value: (f) => [String(f.last_7d_days), f.last_7d_days === 1 ? 'dag in 7 dagen' : 'dagen in 7 dagen'],
    sub: (f) => [f.days_since_last == null ? 'nog geen sessie' : f.days_since_last === 0 ? 'vandaag getraind' : `laatste sessie ${f.days_since_last} d geleden`],
  },
  fitness: {
    name: 'Conditie (VO₂max)',
    value: (f) => [nl(f.vo2max, 1), 'ml/kg/min'],
    sub: (f) => [f.change_pct != null ? `${sign(f.change_pct, 1)}% t.o.v. 2–5 maanden geleden` : 'nog geen trend'],
  },
  recovery: {
    name: 'Herstel',
    value: (f) => (f.hrv_7d_ms != null ? [nl(f.hrv_7d_ms), 'ms HRV'] : [nl(f.resting_hr_7d), 'bpm in rust']),
    sub: (f) => [
      f.hrv_change_pct != null && `HRV ${sign(f.hrv_change_pct)}% t.o.v. basislijn`,
      f.hrv_7d_ms != null && f.resting_hr_7d != null && `rusthartslag ${f.resting_hr_7d}${f.resting_hr_delta != null ? ` (${sign(f.resting_hr_delta)})` : ''}`,
    ],
  },
  body: {
    name: 'Lichaamssamenstelling',
    value: (f) => (f.weight_kg != null ? [nl(f.weight_kg, 1), 'kg'] : f.body_fat_pct != null ? [nl(f.body_fat_pct, 1), '% vet'] : [nl(f.waist_cm, 1), 'cm taille']),
    sub: (f) => [
      f.weight_change_4w_kg != null && `${sign(f.weight_change_4w_kg, 1)} kg in 4 weken`,
      f.weight_kg != null && f.body_fat_pct != null && `vet ${nl(f.body_fat_pct, 1)}%`,
      f.weight_kg != null && f.waist_cm != null && `taille ${nl(f.waist_cm, 1)} cm`,
    ],
  },
};

function renderBriefing(b) {
  $('today-date').textContent = new Date(b.date + 'T12:00:00').toLocaleDateString('nl-NL', { weekday: 'long', day: 'numeric', month: 'long' });
  $('briefing-text').textContent = b.text;
  const box = $('pillars');
  box.replaceChildren();
  if (b.pillars.every((p) => p.status === 'no_data')) {
    box.className = 'empty';
    box.textContent = 'Nog geen gezondheidsdata. Koppel hieronder je iPhone of laad je historie in; daarna verschijnen hier je pijlers.';
    return;
  }
  box.className = 'pillars';
  for (const p of b.pillars) {
    const def = PILLARS[p.id];
    const card = h('div', { class: `pillar ${p.status}` }, h('div', { class: 'pillar-head' }, h('span', {}, def.name), h('span', { class: 'pillar-status' }, STATUS[p.status])));
    if (p.status === 'no_data' || !p.facts) {
      card.append(h('div', { class: 'pillar-sub' }, 'Nog geen recente metingen.'));
    } else {
      const [value, unit] = def.value(p.facts);
      card.append(h('div', { class: 'pillar-value' }, value, ' ', h('small', {}, unit)));
      card.append(h('div', { class: 'pillar-sub' }, def.sub(p.facts).filter(Boolean).join(' · ')));
    }
    box.append(card);
  }
}

const METRIC_NAMES = {
  steps: 'Stappen', exercise_min: 'Trainingsminuten', resting_hr: 'Rusthartslag', hrv: 'HRV', vo2max: 'VO₂max', weight: 'Gewicht',
  body_fat: 'Vetpercentage', waist: 'Taille', sleep_min: 'Slaap',
};

function renderStatus(s) {
  $('sync-state').textContent = `Laatste sync: ${ago(s.last_sync)}`;

  const tokens = $('tokens');
  tokens.replaceChildren();
  if (s.tokens.length === 0) {
    tokens.append(h('p', { class: 'muted small' }, 'Nog geen sleutels. Maak er hierboven één per apparaat of agent.'));
  } else {
    const rows = s.tokens.map((t) =>
      h('tr', {},
        h('td', {}, t.name),
        h('td', {}, t.scope === 'read' ? 'Lezen (agent)' : 'Schrijven (iPhone)'),
        h('td', {}, t.last_used ? ago(t.last_used) : 'nog niet gebruikt'),
        h('td', {}, h('button', {
          class: 'mini danger', type: 'button',
          onclick: async () => {
            if (!confirm(`Sleutel "${t.name}" intrekken? Dit apparaat of deze agent heeft daarna geen toegang meer.`)) return;
            await api(`/api/tokens/${t.id}`, { method: 'DELETE' });
            refresh();
          },
        }, 'Intrekken')),
      ));
    tokens.append(h('div', { class: 'table-wrap' }, h('table', {}, h('thead', {}, h('tr', {}, ...['Naam', 'Toegang', 'Laatst gebruikt', ''].map((t) => h('th', {}, t)))), h('tbody', {}, rows))));
  }

  const cov = $('coverage');
  cov.replaceChildren();
  const shown = s.coverage.filter((c) => METRIC_NAMES[c.metric]);
  if (shown.length === 0 && !s.workouts.n) {
    cov.append(h('p', { class: 'muted small' }, 'Er is nog niets opgeslagen.'));
  } else {
    const rows = shown.map((c) => h('tr', {}, h('td', {}, METRIC_NAMES[c.metric]), h('td', { class: 'num' }, nl(c.days)), h('td', { class: 'num' }, c.first), h('td', { class: 'num' }, c.last)));
    if (s.workouts.n) rows.push(h('tr', {}, h('td', {}, 'Work-outs'), h('td', { class: 'num' }, `${nl(s.workouts.n)} sessies`), h('td', { class: 'num' }, s.workouts.first), h('td', { class: 'num' }, s.workouts.last)));
    cov.append(h('div', { class: 'table-wrap' }, h('table', {}, h('thead', {}, h('tr', {}, ...['Meting', 'Dagen', 'Eerste', 'Laatste'].map((t) => h('th', {}, t)))), h('tbody', {}, rows))));
  }

  const form = $('targets-form');
  if (!form.dataset.loaded) {
    for (const [k, v] of Object.entries(s.targets)) if (form.elements[k]) form.elements[k].value = v;
    form.dataset.loaded = '1';
  }
  return s;
}

let baseUrl = location.origin;

async function refresh() {
  const [status, briefing] = await Promise.all([api('/api/status'), api('/api/briefing')]);
  baseUrl = status.base_url;
  renderStatus(status);
  renderBriefing(briefing);
}

const SHORTCUT_FIELDS = [
  ['Stappen (Steps)', 'steps', true],
  ['Trainingsminuten (Exercise Minutes)', 'exercise_min', true],
  ['Slaap (Sleep)', 'sleep', true],
  ['Hartslag in rust (Resting Heart Rate)', 'resting_hr', false],
  ['Hartslagvariabiliteit (Heart Rate Variability)', 'hrv', false],
  ['VO₂ max', 'vo2max', false],
  ['Gewicht (Weight)', 'weight', false],
  ['Lichaamsvetpercentage (Body Fat Percentage)', 'body_fat', false],
];

function phoneSetup(token) {
  const fieldRows = SHORTCUT_FIELDS.map(([label, key, interval]) =>
    h('tr', {}, h('td', {}, label), h('td', {}, h('code', {}, key)), h('td', {}, h('code', {}, `${key}_start`)), h('td', {}, interval ? h('code', {}, `${key}_end`) : '–')));
  return h('div', { class: 'reveal' },
    h('p', {}, h('strong', {}, 'Sync-sleutel gemaakt.'), ' Hij wordt maar één keer getoond; bewaar hem in de Opdracht.'),
    secret('Adres', `${baseUrl}/ingest`),
    secret('Koptekst Authorization', `Bearer ${token}`),
    h('p', {}, h('strong', {}, 'Eenmalig instellen in de Opdrachten-app:')),
    h('ol', { class: 'steps' },
      h('li', {}, 'Maak een nieuwe opdracht, bijvoorbeeld “Health sync”.'),
      h('li', {}, 'Voeg voor elke meting uit de tabel de actie ', h('em', {}, 'Zoek gezondheidsmonsters'), ' (Find Health Samples) toe met het filter ', h('em', {}, 'Begindatum is in de laatste 3 dagen'), '. Metingen die je niet bijhoudt sla je over.'),
      h('li', {}, 'Sluit af met de actie ', h('em', {}, 'Haal inhoud van URL op'), ' (Get Contents of URL): methode POST, het adres en de koptekst van hierboven, aanvraagtekst JSON.'),
      h('li', {}, 'Voeg in die aanvraagtekst per meting tekstvelden toe en kies als waarde telkens de monsters van die meting: bij “waarde” de eigenschap ', h('em', {}, 'Waarde'), ', bij “begin” de ', h('em', {}, 'Begindatum'), ' en bij “einde” de ', h('em', {}, 'Einddatum'), ', beide bij voorkeur met datumnotatie ISO 8601 inclusief tijd. De standaardnotatie werkt ook, maar is minder nauwkeurig.'),
      h('li', {}, 'Automatisering → ', h('em', {}, 'App'), ' → kies de app van je agent → ', h('em', {}, 'Is geopend'), ' → Voer direct uit → kies je opdracht. Zo is je data vers op het moment dat je je agent iets vraagt. Je iPhone moet ontgrendeld zijn om Gezondheid te lezen, vandaar deze trigger.'),
      h('li', {}, 'Voor krachttraining: Automatisering → ', h('em', {}, 'Apple Watch-work-out'), ' → Krachttraining → ', h('em', {}, 'Eindigt'), ' → ', h('em', {}, 'Haal inhoud van URL op'), ' met hetzelfde adres en dezelfde koptekst, en één tekstveld ', h('code', {}, 'workout'), ' met de waarde ', h('code', {}, 'strength'), '.'),
    ),
    h('div', { class: 'table-wrap' }, h('table', {},
      h('thead', {}, h('tr', {}, ...['Meting in Gezondheid', 'Veld: waarde', 'Veld: begin', 'Veld: einde'].map((t) => h('th', {}, t)))),
      h('tbody', {}, fieldRows))),
    h('p', { class: 'small muted' }, 'Draai de opdracht één keer met de hand. Bovenaan deze pagina zie je daarna “Laatste sync: zojuist”. Klopt er iets niet, dan staat in het antwoord van de server precies welk veld niet goed is.'),
  );
}

function agentSetup(name, token) {
  return h('div', { class: 'reveal' },
    h('p', {}, h('strong', {}, `Sleutel voor ${name} gemaakt.`), ' Hij wordt maar één keer getoond.'),
    secret('MCP-adres met sleutel erin (Claude, ChatGPT en andere apps waar je alleen een URL kunt invullen)', `${baseUrl}/mcp/${token}`),
    secret('MCP-adres voor agents die een header kunnen meesturen (Grok API, eigen bots)', `${baseUrl}/mcp`),
    secret('Authorization-header of API-sleutel', `Bearer ${token}`),
    secret('OpenAPI-schema voor agents zonder MCP (bijvoorbeeld een custom GPT, authenticatie: Bearer)', `${baseUrl}/openapi.json`),
    h('p', { class: 'small muted' }, 'Behandel het adres met de sleutel erin als een wachtwoord. Vraag je agent daarna: “Hoe sta ik ervoor vandaag?”'),
  );
}

function showApp() {
  $('login').hidden = true;
  $('app').hidden = false;
  $('insecure').hidden = location.protocol === 'https:' || ['localhost', '127.0.0.1'].includes(location.hostname);
}

function showLogin() {
  $('app').hidden = true;
  $('login').hidden = false;
  $('owner-key').focus();
}

async function start() {
  try {
    await refresh();
    showApp();
  } catch (err) {
    if (err.status === 401) showLogin();
    else {
      showLogin();
      $('login-error').textContent = 'De server is niet bereikbaar. Probeer het zo opnieuw.';
      $('login-error').hidden = false;
    }
  }
}

$('login-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const error = $('login-error');
  error.hidden = true;
  try {
    await api('/api/login', { method: 'POST', body: { key: $('owner-key').value.trim() } });
    $('owner-key').value = '';
    await start();
  } catch (err) {
    error.textContent = err.status === 401 ? 'Die sleutel klopt niet.' : err.status === 429 ? 'Te veel pogingen. Probeer het over een kwartier opnieuw.' : err.message;
    error.hidden = false;
  }
});

$('logout').addEventListener('click', async () => {
  await api('/api/logout', { method: 'POST', body: {} });
  location.reload();
});

$('new-phone-token').addEventListener('click', async () => {
  const t = await api('/api/tokens', { method: 'POST', body: { name: 'iPhone', scope: 'write' } });
  const box = $('phone-setup');
  box.replaceChildren(phoneSetup(t.token));
  box.hidden = false;
  refresh();
});

$('agent-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const name = $('agent-name').value.trim();
  const t = await api('/api/tokens', { method: 'POST', body: { name, scope: 'read' } });
  const box = $('agent-setup');
  box.replaceChildren(agentSetup(t.name, t.token));
  box.hidden = false;
  $('agent-name').value = '';
  refresh();
});

$('targets-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const form = e.currentTarget;
  const state = $('targets-state');
  const body = Object.fromEntries(['sleep_hours', 'steps', 'aerobic_min_week', 'strength_days_week'].map((k) => [k, Number(form.elements[k].value)]));
  try {
    await api('/api/targets', { method: 'PUT', body });
    state.textContent = 'Opgeslagen.';
    refresh();
  } catch (err) {
    state.textContent = err.message;
  }
});

$('wipe').addEventListener('click', async () => {
  if (!confirm('Alle opgeslagen gezondheidsdata definitief wissen? Sleutels en doelen blijven bestaan.')) return;
  await api('/api/data', { method: 'DELETE' });
  refresh();
});

$('export-file').addEventListener('change', async (e) => {
  const file = e.target.files[0];
  if (!file) return;
  const state = $('import-state');
  const bar = $('import-progress');
  state.className = 'small';
  bar.hidden = false;
  bar.value = 0;
  e.target.disabled = true;
  try {
    const totals = await importFile(file, {
      upload: (batch) => api('/ingest', { method: 'POST', body: batch }),
      onProgress: ({ samples, workouts, fraction }) => {
        bar.value = fraction;
        state.textContent = `Bezig: ${Math.round(fraction * 100)}% gelezen, ${nl(samples)} metingen en ${nl(workouts)} work-outs gevonden…`;
      },
    });
    state.textContent =
      totals.samples + totals.workouts === 0
        ? 'Het bestand bevat geen metingen van de pijlers. Is dit de export uit de Gezondheid-app?'
        : `Klaar: ${nl(totals.samples)} metingen en ${nl(totals.workouts)} work-outs ingeladen.`;
  } catch (err) {
    const known = {
      'not-a-zip': 'Dit is geen geldig zip- of xml-bestand. Kies de export.zip uit de Gezondheid-app.',
      'no-export-xml': 'In deze zip zit geen export.xml. Kies de export.zip uit de Gezondheid-app.',
      'unsupported-compression': 'Deze zip gebruikt een compressie die niet wordt ondersteund. Pak hem uit en kies export.xml.',
    };
    state.textContent = known[err.message] || `Inladen mislukt: ${err.message}`;
    state.className = 'small error';
  } finally {
    bar.hidden = true;
    e.target.disabled = false;
    e.target.value = '';
    refresh().catch(() => {});
  }
});

// Picks up a sync from the phone while the page is open.
setInterval(() => {
  if (!$('app').hidden && document.visibilityState === 'visible') refresh().catch(() => {});
}, 15000);

start();
