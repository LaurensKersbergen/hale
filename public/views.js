import { lineChart, timeOf } from './chart.js';
import { api, state, refresh, addCleanup, num, plural, ago, bytes, dayText, metricName, metricInText, providerName, page, pageHead, lazy, row, rowName, rowSub, savedMark, flash, more } from './core.js';
import { h, icon, busy, copyField, openDialog, ask, confirmAction, tell, toast } from './ui.js';

// The parts of the page that show what the server holds beyond the daily briefing: readings,
// sources and deliveries, which source counts, the profile, keeping and leaving, Fitbit, the
// people on the server and the server itself. Every request goes through the same `api`
// (cookie session, same origin) and every element is built the same way.

const groupName = (code) => code.replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase());
const badge = (kind, text) => h('span', { cls: `badge ${kind}` }, h('span', { cls: 'badge-mark', 'aria-hidden': 'true' }), text);
// The parts of a page as a row of links: one is shown at a time.
const parts = (label, base, current, list) => h('nav', { cls: 'segmented', 'aria-label': label }, list.map(([id, text]) => h('a', { cls: 'seg', href: id ? `${base}/${id}` : base, 'aria-current': (current || '') === id ? 'page' : null }, text)));

// -------------------------------------------------------------------- data

const RANGES = [
  { days: 7, label: '7 days', bucket: 'hour' },
  { days: 30, label: '30 days', bucket: 'day' },
  { days: 90, label: '90 days', bucket: 'day' },
  { days: 365, label: 'A year', bucket: 'week' },
];
// What the person picked stays picked while the page redraws.
const view = { code: null, days: 30, source: 'best' };
const fmt = (v) => (v == null ? '' : num(v, Math.abs(v) >= 100 ? 0 : Math.abs(v) >= 10 ? 1 : 2));
// "2026-12-05 14:00" as "Dec 5, 14:00", and "2026-12-05" as "Dec 5".
const whenText = (label, bucket) => {
  const [day, time] = String(label).split(' ');
  const text = new Date(day + 'T12:00:00').toLocaleDateString('en-US', { month: 'short', day: 'numeric', ...(bucket === 'week' ? { year: 'numeric' } : {}) });
  return `${bucket === 'week' ? 'week of ' : ''}${text}${time ? `, ${time}` : ''}`;
};
// The chart draws itself in once per visit to the page, not on every change of range.
let chartSeen = false;

function dataBody(types) {
  if (!types.length) {
    return h('div', { cls: 'empty' }, h('span', { cls: 'empty-mark' }, icon('data', 20)), h('h2', {}, 'No readings yet'), h('p', {}, 'Each kind of reading shows up here once a device delivers it.'), h('a', { cls: 'btn', href: '#/connections' }, 'Connect a source'));
  }
  if (!types.some((t) => t.code === view.code)) view.code = (types.find((t) => t.code === 'heart_rate') || types[0]).code;

  const area = h('div', { cls: 'chart-area', 'aria-live': 'polite' });
  const kind = h('select', { name: 'kind', cls: 'select-title', 'aria-label': 'Kind of reading' });
  const groups = new Map();
  for (const t of types) groups.set(t.category || 'other', [...(groups.get(t.category || 'other') || []), t]);
  for (const [cat, list] of groups) kind.append(h('optgroup', { label: groupName(cat) }, list.map((t) => h('option', { value: t.code }, metricName(t.code)))));
  kind.value = view.code;
  const typeNow = () => types.find((t) => t.code === view.code);
  // Only a kind that two sources measured has anything to compare.
  const syncSource = () => typeNow().providers.length > 1 || (view.source = 'best');
  syncSource();
  const buttons = RANGES.map((r) => h('button', { cls: 'seg', type: 'button', 'aria-pressed': String(r.days === view.days), onclick: () => ((view.days = r.days), mark(), draw()) }, r.label));
  const mark = () => buttons.forEach((b, i) => b.setAttribute('aria-pressed', String(RANGES[i].days === view.days)));
  kind.addEventListener('change', () => ((view.code = kind.value), syncSource(), draw()));

  let ticket = 0;
  async function draw() {
    const mine = ++ticket;
    const type = typeNow();
    const range = RANGES.find((r) => r.days === view.days);
    // What is on screen stays, dimmed, until the new values are here: no jump to an empty box.
    if (area.firstChild) area.classList.add('is-loading');
    else area.replaceChildren(h('div', { cls: 'skeleton skeleton-chart', role: 'status', 'aria-label': 'Loading' }));
    let data;
    try {
      data = await api(`/api/readings?metrics=${encodeURIComponent(view.code)}&days=${range.days}&bucket=${range.bucket}&source=${view.source}`);
    } catch (err) {
      if (mine === ticket) {
        area.classList.remove('is-loading');
        area.replaceChildren(h('div', { cls: 'empty empty-small', role: 'alert' }, err.message, h('button', { cls: 'btn btn-small', type: 'button', onclick: draw }, 'Try again')));
      }
      return;
    }
    if (mine !== ticket) return;
    area.classList.remove('is-loading');
    const [timeCol, ...cols] = data.columns;
    const unit = data.units?.[view.code] || type.unit || '';
    const series = cols.map((c) => ({ name: c.includes('@') ? providerName(c.split('@')[1]) : 'Best source', col: c, points: data.rows.map((r) => ({ t: timeOf(r[timeCol]), v: typeof r[c] === 'number' ? r[c] : null })) }));
    const values = series.flatMap((s) => s.points.map((p) => p.v)).filter((v) => v != null);
    if (!values.length) {
      const longer = RANGES[RANGES.indexOf(range) + 1];
      area.replaceChildren(h('div', { cls: 'empty empty-small' }, `No ${metricInText(view.code)} readings in the last ${range.label.toLowerCase()}.`, longer && h('button', { cls: 'btn btn-small', type: 'button', onclick: () => ((view.days = longer.days), mark(), draw()) }, `Show ${longer.label.toLowerCase()}`)));
      return;
    }
    const low = Math.min(...values);
    const high = Math.max(...values);
    const label = `${metricName(view.code)}, last ${range.label.toLowerCase()}, one value per ${range.bucket}. Lowest ${fmt(low)}, highest ${fmt(high)} ${unit}. The same values are in the table below.`;
    // The newest value is the headline; under the pointer it becomes the value at that point.
    const lastRow = [...data.rows].reverse().find((r) => series.some((s) => typeof r[s.col] === 'number'));
    const stat = h('div', { cls: 'chart-stat' });
    const say = (r) => {
      const shown = series.filter((s) => typeof r[s.col] === 'number');
      stat.replaceChildren(
        h('div', { cls: 'chart-values' }, shown.map((s) => h('span', { cls: 'chart-value' }, series.length > 1 && h('span', { cls: `swatch s${series.indexOf(s) % 6}`, 'aria-hidden': 'true' }), h('strong', {}, fmt(r[s.col])), h('span', {}, series.length > 1 ? s.name : unit)))),
        h('div', { cls: 'chart-when' }, r === lastRow ? `Newest, ${whenText(r[timeCol], range.bucket)}` : whenText(r[timeCol], range.bucket), series.length > 1 && unit ? ` · ${unit}` : ''),
      );
    };
    say(lastRow);
    const host = h('div', { cls: 'chart-host' });
    const animate = !chartSeen;
    chartSeen = true;
    const paint = (first) => host.replaceChildren(lineChart(h, { series, width: Math.max(280, Math.floor(host.clientWidth) || 640), bucket: range.bucket, label, animate: first && animate, onPoint: (i) => say(i == null ? lastRow : data.rows[i]) }));
    let lastWidth = 0;
    const watcher = new ResizeObserver(() => {
      if (Math.abs(host.clientWidth - lastWidth) < 4) return;
      lastWidth = host.clientWidth;
      paint(false);
    });
    addCleanup(() => watcher.disconnect());

    const table = h('table', { cls: 'values' },
      h('caption', { cls: 'visually-hidden' }, `${metricName(view.code)} by ${range.bucket}${unit ? `, in ${unit}` : ''}`),
      h('thead', {}, h('tr', {}, h('th', { scope: 'col' }, range.bucket === 'hour' ? 'Hour' : range.bucket === 'week' ? 'Week of' : 'Day'), series.map((s) => h('th', { scope: 'col' }, series.length > 1 ? s.name : metricName(view.code))))),
      h('tbody', {}, data.rows.map((r) => h('tr', {}, h('th', { scope: 'row' }, whenText(r[timeCol], range.bucket).replace(/^week of /, '')), series.map((s) => h('td', {}, typeof r[s.col] === 'number' ? fmt(r[s.col]) : '–'))))),
    );
    area.replaceChildren(
      ...[
        stat,
        host,
        h('div', { cls: 'chart-foot' },
          h('p', { cls: 'chart-sum' }, `Lowest ${fmt(low)}, highest ${fmt(high)}${unit ? ` ${unit}` : ''} · ${plural(type.readings, 'reading')} from ${type.providers.map(providerName).join(', ') || 'no source'}`),
          type.providers.length > 1 && h('button', { cls: 'btn btn-small btn-quiet', type: 'button', id: 'compare-sources', 'aria-pressed': String(view.source === 'all'), onclick: () => ((view.source = view.source === 'all' ? 'best' : 'all'), draw()) }, 'Compare sources'),
        ),
        data.capped && h('p', { cls: 'notice is-warn' }, `Only part of this range is shown (${num(data.total_rows)} rows). Choose a shorter range.`),
        more('Values as a table', h('div', { cls: 'table-wrap', tabindex: '0', role: 'region', 'aria-label': `${metricName(view.code)} values as a table` }, table)),
      ].filter(Boolean),
    );
    paint(true);
    lastWidth = host.clientWidth;
    watcher.observe(host);
  }
  draw();

  return h('div', { cls: 'stack' },
    h('div', { cls: 'toolbar' }, kind, h('div', { cls: 'segmented', role: 'group', 'aria-label': 'Range' }, buttons)),
    area,
  );
}

export function renderData() {
  chartSeen = false;
  return page('data', pageHead('Data'), lazy(async () => (await api('/api/metric-types')).metrics, dataBody, 5));
}

// ----------------------------------------------------------------- sources

const RUN_KIND = { live: 'Live', historical: 'History', fetch: 'Fetch', import: 'Import', replay: 'Replay' };

// Removes everything one provider delivered. The connection stays: a source that keeps
// sending fills the archive again.
async function forget(provider, button, close) {
  const name = providerName(provider);
  const sure = await confirmAction({
    title: `Forget what ${name} delivered?`,
    body: `Its readings, workouts, stored payloads and delivery log go. The day values are worked out again from your other sources. One thing stays: days whose detail retention has already removed keep their day values, and those may still include what ${name} measured. This cannot be undone. The connection stays: disconnect it first if it should stop sending.`,
    action: 'Forget',
    danger: true,
  });
  if (!sure) return;
  await busy(button, async () => {
    try {
      const done = await api('/api/sources/data', { method: 'DELETE', body: { provider } });
      // The answer says for how many days at most a day value was kept as it was.
      if (done.frozen_days) await tell('Some day values stayed', done.frozen);
      close();
      toast(`${name} forgotten`);
      await refresh(true);
    } catch (err) {
      toast(err.message, { error: true });
    }
  });
}

function providersPart() {
  const byProvider = new Map();
  for (const s of state.status.sources) {
    if (!byProvider.has(s.provider)) byProvider.set(s.provider, []);
    byProvider.get(s.provider).push(s);
  }
  if (!byProvider.size) return h('div', { cls: 'empty' }, h('span', { cls: 'empty-mark' }, icon('sources', 20)), h('h2', {}, 'Nothing has arrived yet'), h('p', {}, 'The devices and apps that deliver data show up here.'), h('a', { cls: 'btn', href: '#/connections' }, 'Connect a source'));
  const health = new Map((state.health?.providers || []).map((p) => [p.provider.toLowerCase(), p]));
  const rows = [...byProvider].map(([provider, devices]) => {
    const p = health.get(provider.toLowerCase());
    const [kind, text] = p?.disconnected ? ['', 'Disconnected'] : p?.quiet ? ['is-warn', `Quiet: last delivery ${ago(p.last_ok)}`] : p?.failing ? ['is-bad', 'Last delivery failed'] : ['is-ok', 'Delivering'];
    const name = providerName(provider);
    const names = devices.map((d) => d.name || d.device_model || 'Unnamed');
    const open = () => {
      const forgetBtn = h('button', { cls: 'btn btn-quiet-danger', type: 'button', 'aria-label': `Forget ${name}` }, 'Forget');
      forgetBtn.addEventListener('click', () => forget(provider, forgetBtn, () => sheet.close()));
      const sheet = openDialog(name, h('div', { cls: 'stack' },
        h('p', { cls: 'sheet-status' }, badge(kind, text)),
        h('ul', { cls: 'devices' }, devices.map((d) => h('li', {}, h('span', { cls: 'row-name' }, d.name || d.device_model || 'Unnamed'), h('span', { cls: 'row-sub' }, [d.device_type !== 'unknown' && d.device_type, d.manufacturer, d.device_model, `seen ${ago(d.last_seen)}`].filter(Boolean).join(' · '))))),
      ), { actions: [forgetBtn] });
    };
    return h('li', { cls: 'row row-link source' },
      h('button', { cls: 'row-press', type: 'button', 'aria-label': `${name}, ${text}. Show devices`, onclick: open },
        h('span', { cls: 'row-main' }, h('span', { cls: 'row-name' }, name), h('span', { cls: 'row-sub' }, `${names.slice(0, 3).join(', ')}${names.length > 3 ? ` and ${names.length - 3} more` : ''}`)),
        // The row says it in a word; the sheet has the whole sentence.
        badge(kind, text.split(':')[0]),
        h('span', { cls: 'row-chevron' }, icon('chevron')),
      ),
    );
  });
  return h('ul', { cls: 'list' }, rows);
}

function deliveriesPart() {
  let limit = 20;
  const box = h('div', {}, h('div', { cls: 'skeleton', role: 'status', 'aria-label': 'Loading' }, Array.from({ length: 4 }, () => h('div', { cls: 'skeleton-row' }, h('span', {}), h('span', {})))));
  const load = async () => {
    const { runs } = await api(`/api/sync-runs?limit=${limit}`);
    const items = runs.map((r) => {
      const count = Object.values(r.received || {}).reduce((n, v) => n + (Number(v) || 0), 0);
      const failed = r.status === 'error';
      return h('li', { cls: 'row run' },
        h('div', { cls: 'row-main' },
          rowName(providerName(r.provider), h('span', { cls: 'muted' }, ` · ${RUN_KIND[r.kind] || r.kind}`)),
          rowSub([plural(count, 'record'), r.deleted > 0 && `${num(r.deleted)} removed`].filter(Boolean).join(' · ')),
          failed && h('div', { cls: 'run-error' }, `Failed: ${r.error || 'no reason given'}`),
        ),
        failed && badge('is-bad', 'Failed'),
        r.status === 'disconnected' && badge('', 'Disconnected'),
        h('time', { cls: 'run-when', datetime: new Date(r.started * 1000).toISOString(), title: new Date(r.started * 1000).toLocaleString('en-US') }, ago(r.started)),
      );
    });
    const moreBtn = h('button', { cls: 'btn', type: 'button' }, 'Show more');
    moreBtn.addEventListener('click', () => {
      limit += 40;
      busy(moreBtn, () => show());
    });
    box.replaceChildren(...[items.length ? h('ul', { cls: 'list' }, items) : h('div', { cls: 'empty empty-small' }, 'No deliveries yet.'), runs.length >= limit && h('div', { cls: 'more-row' }, moreBtn)].filter(Boolean));
  };
  const show = () => load().catch((err) => box.replaceChildren(h('div', { cls: 'empty empty-small', role: 'alert' }, err.message)));
  show();
  return box;
}

// When two sources measured the same thing, Hale counts one of them. Here the person says which.
function priorityPart() {
  return lazy(
    async () => ({ list: (await api('/api/priorities')).priorities, types: (await api('/api/metric-types')).metrics }),
    ({ list, types }, reload) => {
      const put = (next) => api('/api/priorities', { method: 'PUT', body: { priorities: next } });
      const plain = (rows) => rows.map((r) => ({ metric: r.metric, provider: r.provider, device_type: r.device_type, rank: r.rank }));
      // Every change here can be taken back: the list as it was is put back.
      const save = async (next, done) => {
        const before = plain(list);
        const res = await put(next);
        toast(`${done}${res.recomputed_days ? ` ${plural(res.recomputed_days, 'day')} counted again.` : ''}`, { undo: () => put(before).then(reload, (e) => toast(e.message, { error: true })) });
        reload();
      };
      const failed = (e) => toast(e.message, { error: true });
      const names = (code) => (code === '*' ? 'All kinds' : metricName(code));
      const metrics = [...new Set(list.map((r) => r.metric))];
      const current = metrics.map((m) => {
        const mine = list.filter((r) => r.metric === m).sort((a, b) => a.rank - b.rank);
        const reset = h('button', { cls: 'btn btn-small btn-quiet', type: 'button', 'aria-label': `Reset ${names(m)}` }, 'Reset');
        reset.addEventListener('click', () => busy(reset, () => save(list.filter((r) => r.metric !== m), `${names(m)} reset.`).catch(failed)));
        return row([rowName(names(m)), rowSub(mine.map((r, i) => `${i + 1}. ${r.provider === '*' ? 'any source' : providerName(r.provider)}${r.device_type !== '*' ? ` (${r.device_type})` : ''}`).join(', '))], reset);
      });

      const shared = types.filter((t) => t.providers.length > 0);
      const kind = h('select', { name: 'kind', id: 'priority-kind' }, shared.map((t) => h('option', { value: t.code }, `${metricName(t.code)}${t.providers.length > 1 ? ` (${t.providers.length} sources)` : ''}`)));
      const who = h('select', { name: 'provider', id: 'priority-provider' });
      const fill = () => who.replaceChildren(...(shared.find((t) => t.code === kind.value)?.providers || []).map((p) => h('option', { value: p }, providerName(p))));
      kind.addEventListener('change', fill);
      // Start on a kind where there is something to choose.
      const contested = shared.find((t) => t.providers.length > 1);
      if (contested) kind.value = contested.code;
      fill();
      const submit = h('button', { cls: 'btn btn-small', type: 'submit' }, 'Count first');
      const form = h('form', { cls: 'controls' },
        h('label', { cls: 'control', for: 'priority-kind' }, h('span', { cls: 'field-label' }, 'Kind'), kind),
        h('label', { cls: 'control', for: 'priority-provider' }, h('span', { cls: 'field-label' }, 'Source'), who),
        submit,
      );
      form.addEventListener('submit', (e) => {
        e.preventDefault();
        if (!kind.value || !who.value) return;
        // Same as `node hale prefer`: this provider is first for the kind, the others keep their order after it.
        const first = { metric: kind.value, provider: who.value, device_type: '*' };
        const same = (r) => r.metric === first.metric && r.provider === first.provider && r.device_type === first.device_type;
        const rest = list.filter((r) => r.metric === first.metric && !same(r)).sort((a, b) => a.rank - b.rank);
        const mine = [first, ...rest].map((r, i) => ({ metric: r.metric, provider: r.provider, device_type: r.device_type, rank: i + 1 }));
        busy(submit, () => save([...plain(list.filter((r) => r.metric !== first.metric)), ...mine], `${providerName(who.value)} now counts first for ${metricInText(first.metric)}.`).catch(failed));
      });
      const resetAll = h('button', { cls: 'btn btn-small btn-quiet', type: 'button' }, 'Reset all');
      resetAll.addEventListener('click', async () => {
        if (await confirmAction({ title: 'Reset every choice?', body: 'Hale goes back to counting a watch before a band, and a band before a phone.', action: 'Reset all' })) busy(resetAll, () => save([], 'All choices reset.').catch(failed));
      });
      return h('div', { cls: 'stack' },
        shared.length ? form : null,
        current.length ? h('ul', { cls: 'list' }, current) : h('div', { cls: 'empty empty-small' }, 'No choices yet. Hale counts a watch before a band, and a band before a phone.'),
        current.length > 1 && h('div', { cls: 'more-row' }, resetAll),
      );
    },
  );
}

export function renderSources(part) {
  const current = ['deliveries', 'priority'].includes(part) ? part : '';
  return page('sources', pageHead('Sources'),
    parts('Sources', '#/sources', current, [['', 'Sources'], ['deliveries', 'Deliveries'], ['priority', 'Which counts']]),
    h('section', {}, h('h2', { cls: 'visually-hidden' }, current === 'deliveries' ? 'Deliveries' : current === 'priority' ? 'Which source counts' : 'Sources'), current === 'deliveries' ? deliveriesPart() : current === 'priority' ? priorityPart() : providersPart()),
  );
}

// ----------------------------------------------------------------- profile

const MINUTES = { auto: 'Automatic', heart_rate: 'Heart rate', device: 'The device' };

// What Hale needs to know about the person to count exercise minutes from heart rate.
export function profileSection() {
  const line = h('p', { cls: 'caption', role: 'status' });
  const job = h('p', { cls: 'notice', role: 'status', hidden: true });
  let timer = null;
  let seen = false;
  const watchJobs = () => {
    clearInterval(timer);
    const look = async () => {
      try {
        const running = (await api('/api/jobs')).jobs.filter((j) => j.status === 'running');
        if (running.length) seen = true;
        job.hidden = running.length === 0;
        job.textContent = running.map((j) => `Working in the background: ${j.name}${j.total ? `, ${num(j.done)} of ${num(j.total)}` : ''}…`).join(' ');
        if (!running.length) {
          clearInterval(timer);
          // Redraw only when a recount really finished, or the page would redraw itself forever.
          if (seen) refresh(true).catch(() => {});
        }
      } catch {
        clearInterval(timer);
      }
    };
    timer = setInterval(look, 1500);
    look();
  };
  addCleanup(() => clearInterval(timer));
  const body = lazy(
    async () => api('/api/profile'),
    (p) => {
      const hrNote = (x) => (x.max_hr_used ? `Heart rate zones count from ${x.max_hr_used} bpm.` : 'Without a birth year or a maximum, zones cannot be worked out.');
      line.textContent = hrNote(p);
      const field = (key, name, sub, limits) => {
        const saved = savedMark();
        const input = h('input', { type: 'number', inputmode: 'numeric', name: key, value: p[key] ?? '', 'aria-label': `${name}, ${sub}`, placeholder: 'Not set', ...limits });
        input.addEventListener('change', async () => {
          try {
            const res = await api('/api/profile', { method: 'PUT', body: { [key]: input.value === '' ? null : Number(input.value) } });
            line.textContent = hrNote(res);
            flash(saved, res.recounting ? 'Saved. Counting again' : 'Saved');
            if (res.recounting) watchJobs();
          } catch (err) {
            flash(saved, err.message, true);
            input.value = p[key] ?? '';
          }
        });
        return row([rowName(name), rowSub(sub)], saved, input);
      };
      const mSaved = savedMark();
      const from = h('select', { name: 'exercise_minutes_from', 'aria-label': 'Exercise minutes come from' }, Object.entries(MINUTES).map(([v, t]) => h('option', { value: v }, t)));
      from.value = p.exercise_minutes_from;
      from.addEventListener('change', async () => {
        try {
          await api('/api/profile', { method: 'PUT', body: { exercise_minutes_from: from.value } });
          flash(mSaved, 'Saved');
        } catch (err) {
          flash(mSaved, err.message, true);
        }
      });
      watchJobs();
      return h('div', { cls: 'stack' },
        h('ul', { cls: 'list' },
          field('birth_year', 'Birth year', 'used when no maximum is set', { min: 1900, max: 2025, step: 1 }),
          field('max_hr', 'Maximum heart rate', 'beats per minute', { min: 100, max: 230, step: 1 }),
        ),
        line,
        job,
        more('Advanced', h('ul', { cls: 'list' }, row([rowName('Exercise minutes'), rowSub('Automatic uses the device when it reports them.')], mSaved, from))),
      );
    },
    2,
  );
  return h('section', {}, h('h3', { cls: 'eyebrow' }, 'Heart rate'), body);
}

// --------------------------------------------------------- keeping and leaving

// The settings about how long things are kept and how they leave: the rows a person rarely
// needs. The export link is given, so its row and the box that changes it stay in step.
export function keepingRows(exportLink) {
  const s = state.status;
  const keep = h('select', { name: 'retention', 'aria-label': 'How long to keep readings' }, h('option', { value: 'all' }, 'Keep everything'), h('option', { value: 'days' }, 'Keep for a number of days'));
  const days = h('input', { type: 'number', name: 'retention_days', min: 30, max: 36500, step: 1, 'aria-label': 'Days to keep readings', value: s.retention_days ?? 365 });
  const sync = () => (days.hidden = keep.value === 'all');
  keep.value = s.retention_days == null ? 'all' : 'days';
  sync();
  keep.addEventListener('change', sync);
  const saved = savedMark();
  const save = h('button', { cls: 'btn btn-small', type: 'button' }, 'Save');
  save.addEventListener('click', async () => {
    const wanted = keep.value === 'all' ? null : Number(days.value);
    if (wanted != null && !(await confirmAction({ title: `Keep readings for ${wanted} days?`, body: 'Once a day, readings, workouts and events older than that are removed for good. The day values stay, so trends keep working.', action: 'Keep for this long', danger: true }))) return;
    busy(save, async () => {
      try {
        const res = await api('/api/retention', { method: 'PUT', body: wanted == null ? { days: null } : { days: wanted, confirm: true } });
        state.status.retention_days = res.retention_days;
        state.status.retention_confirmed = wanted != null;
        flash(saved, 'Saved');
      } catch (err) {
        flash(saved, err.message, true);
      }
    });
  });

  const raw = h('button', { cls: 'btn btn-small', type: 'button' }, s.raw_storage === 'off' ? 'Turn on' : 'Turn off');
  const rawText = (off) => `Holds ${plural(s.archive.raw_payloads, 'payload')}, ${bytes(s.archive.raw_bytes)}. ${off ? 'New payloads are not kept.' : 'Each delivery is kept as it arrived.'}`;
  const rawNote = h('div', { cls: 'row-sub', 'aria-live': 'polite' }, rawText(s.raw_storage === 'off'));
  raw.addEventListener('click', async () => {
    const turnOff = state.status.raw_storage !== 'off';
    // A payload holds every record as it was sent, also one that was deleted at the source
    // later. Turning this off can take the stored ones away too.
    let remove = false;
    if (turnOff && s.archive.raw_payloads > 0) {
      const answer = await ask({
        title: 'Stop keeping original payloads?',
        body: `${plural(s.archive.raw_payloads, 'payload')} ${s.archive.raw_payloads === 1 ? 'is' : 'are'} stored so far. Removing them is for good: nothing can be read again from them. Your readings stay either way.`,
        choices: [{ label: 'Stop and keep them', value: 'keep', quiet: true }, { label: 'Stop and remove them', value: 'remove', danger: true }],
      });
      if (answer == null) return;
      remove = answer === 'remove';
    }
    busy(raw, async () => {
      try {
        const res = await api('/api/raw-storage', { method: 'PUT', body: remove ? { enabled: false, remove: true } : { enabled: !turnOff } });
        state.status.raw_storage = res.raw_storage;
        if (remove) Object.assign(s.archive, { raw_payloads: 0, raw_bytes: 0 });
        raw.textContent = turnOff ? 'Turn on' : 'Turn off';
        rawNote.textContent = rawText(turnOff);
      } catch (err) {
        rawNote.textContent = err.message;
      }
    });
  });
  const rawBox = h('input', { type: 'checkbox', role: 'switch', cls: 'switch', id: 'export-raw' });
  rawBox.addEventListener('change', () => (exportLink.href = rawBox.checked ? '/api/export?raw=1' : '/api/export'));
  return [
    row([rowName('How long to keep readings'), rowSub(s.retention_days != null && !s.retention_confirmed ? 'A number of days was set earlier, but nothing is removed until you save it again here.' : 'Older readings are removed once a day. The day values stay, so trends keep working.')], saved, h('div', { cls: 'row-controls' }, keep, days, save)),
    row([rowName('Keep original payloads'), rawNote], raw),
    row([h('label', { cls: 'row-name', for: 'export-raw' }, 'Export with the original payloads'), rowSub('The next export also holds each delivery as it arrived.')], rawBox),
    row([rowName('Back up the database'), rowSub('A consistent copy of the database file.')], h('a', { cls: 'btn btn-small', href: '/api/backup', download: 'hale.db' }, 'Download')),
  ];
}

// ------------------------------------------------------------------ server

export function serverSection() {
  const hl = state.health;
  if (!hl) return h('div', { cls: 'empty empty-small' }, 'The server did not report how it is doing.');
  const disk = hl.disk;
  const lines = [
    ['Version', hl.version],
    ['Disk', disk ? `${Math.round(disk.used * 100)}% full, ${bytes(disk.free_bytes)} free of ${bytes(disk.total_bytes)}` : 'unknown'],
    ['Database', hl.database ? `${bytes(hl.database.bytes)}, ${plural(hl.database.readings, 'reading')}` : 'unknown'],
    ['Running for', hl.uptime_seconds < 3600 ? `${Math.round(hl.uptime_seconds / 60)} min` : hl.uptime_seconds < 172800 ? `${Math.round(hl.uptime_seconds / 3600)} h` : `${Math.round(hl.uptime_seconds / 86400)} days`],
  ];
  // What needs attention is on Today, so it is not said again here.
  return h('dl', { cls: 'facts' }, lines.map(([k, v]) => [h('dt', {}, k), h('dd', {}, v)]));
}

// ------------------------------------------------------------------ people

// For the admin of a server with several people: who is here, inviting and removing.
// The server tells an admin how many people it has; that is how this part knows to show.
export function peopleSection() {
  if (!state.health?.server) return null;
  const failed = (err) => toast(err.message, { error: true });
  return lazy(
    async () => {
      const [{ users }, { invitations }] = await Promise.all([api('/api/admin/users'), api('/api/admin/invitations')]);
      return { users, invitations };
    },
    ({ users, invitations }, reload) => {
      const people = users.map((u) => {
        const remove = h('button', { cls: 'btn btn-small btn-quiet-danger', type: 'button', 'aria-label': `Remove ${u.name}` }, 'Remove');
        remove.addEventListener('click', async () => {
          if (!(await confirmAction({ title: `Remove ${u.name}?`, body: 'Their account and everything stored for them is deleted. This cannot be undone.', action: 'Remove', danger: true }))) return;
          busy(remove, async () => {
            await api('/api/admin/users', { method: 'DELETE', body: { id: u.id } });
            toast(`${u.name} was removed.`);
            reload();
          }).catch(failed);
        });
        // For a member who lost their key. The admin gets a code, never a key: the server
        // makes the new key and shows it to whoever redeems the code on the sign-in page.
        const newKey = h('button', { cls: 'btn btn-small', type: 'button', 'aria-label': `Reset code for ${u.name}` }, 'Reset code');
        newKey.addEventListener('click', async () => {
          if (!(await confirmAction({ title: `Make a reset code for ${u.name}?`, body: 'Nothing changes for them until the code is redeemed. Whoever redeems it gets their new key, and their old key and sign-ins stop working. Their data and connections stay as they are.', action: 'Make code' }))) return;
          busy(newKey, async () => {
            const made = await api('/api/admin/users/reset', { method: 'POST', body: { id: u.id } });
            openDialog(
              `Reset code for ${u.name}`,
              h('div', { cls: 'stack' },
                h('p', {}, `Give this code to ${u.name} and to nobody else. It works once, for 24 hours, and is shown only now.`),
                copyField('Reset code', made.code, { secret: true }),
                h('p', {}, `They open the sign-in page, choose “Lost key” and enter it. The server then shows them a new key. You never see it.`),
                h('p', { cls: 'caption' }, `Whoever redeems the code gets the new key. If you redeemed it yourself, you would be signed in as ${u.name}. They would notice: their key stops working, and their page says from then on that the key was replaced, and when.`),
              ),
              { onClose: reload },
            );
          }).catch(failed);
        });
        const withdrawReset = h('button', { cls: 'btn btn-small', type: 'button', 'aria-label': `Withdraw the reset code for ${u.name}` }, 'Withdraw code');
        withdrawReset.addEventListener('click', () => busy(withdrawReset, async () => {
          await api('/api/admin/users/reset', { method: 'DELETE', body: { id: u.id } });
          toast('Reset code withdrawn');
          reload();
        }).catch(failed));
        const resetText = u.reset?.state === 'open' ? ' · reset code open' : u.reset?.state === 'used' ? ` · reset code used ${ago(u.reset.at)}` : '';
        return row(
          [
            // The first account is called Admin unless it was renamed: the role is not said twice.
            rowName(u.name, u.role === 'admin' && u.name.toLowerCase() !== 'admin' && h('span', { cls: 'badge' }, 'Admin')),
            rowSub(`Joined ${dayText(new Date(u.created * 1000).toISOString().slice(0, 10))} · last delivery ${ago(u.last_delivery)} · ${bytes(u.bytes)}${resetText}`),
          ],
          (u.reset?.state === 'open' || u.role === 'member') && h('div', { cls: 'row-controls' }, u.reset?.state === 'open' && withdrawReset, u.role === 'member' && newKey, u.role === 'member' && remove),
        );
      });
      const open = invitations.filter((i) => !i.used && !i.expired).map((i) => {
        const withdraw = h('button', { cls: 'btn btn-small', type: 'button' }, 'Withdraw');
        withdraw.addEventListener('click', () => busy(withdraw, async () => {
          await api('/api/admin/invitations', { method: 'DELETE', body: { id: i.id } });
          toast('Invitation withdrawn');
          reload();
        }).catch(failed));
        const daysLeft = Math.max(1, Math.ceil((i.expires - Date.now() / 1000) / 86400));
        return row([rowName('Invitation, not used yet'), rowSub(`Made ${ago(i.created)} · works for ${plural(daysLeft, 'more day')}`)], withdraw);
      });
      const invite = h('button', { cls: 'btn', type: 'button', id: 'invite' }, 'Invite someone');
      invite.addEventListener('click', () => busy(invite, async () => {
        const made = await api('/api/admin/invitations', { method: 'POST', body: {} });
        openDialog(
          'Invitation',
          h('div', { cls: 'stack' },
            h('p', {}, 'Give this code or link to one person. It works once, for 7 days, and is shown only now.'),
            copyField('Code', made.code),
            copyField('Link', made.link),
            h('p', { cls: 'caption' }, 'They choose a name and get a key of their own. You will see that they joined, not what they store.'),
          ),
          { onClose: reload },
        );
      }).catch(failed));
      return h('div', { cls: 'stack' }, h('ul', { cls: 'list' }, people, open), h('div', {}, invite), h('p', { cls: 'caption' }, 'Everyone has a database of their own. You see who is here and how much room they take, never their data.'));
    },
  );
}

// ------------------------------------------------------------------ Fitbit

// The Fitbit row of Connections: whether it is connected, and the one thing to do next.
// Returns the row and a line under the list for what happens after the person goes to Google.
export function fitbitRow() {
  const note = h('p', { cls: 'caption conn-note', role: 'status', 'aria-live': 'polite' });
  const sub = h('span', { cls: 'row-sub' }, h('span', { cls: 'skeleton-text', role: 'status', 'aria-label': 'Loading' }));
  const end = h('span', { cls: 'row-end' });
  const li = h('li', { cls: 'row conn' }, h('span', { cls: 'row-icon' }, icon('pulse', 18)), h('div', { cls: 'row-main' }, rowName('Fitbit'), sub), end);

  const toGoogle = (button) =>
    busy(button, async () => {
      try {
        const res = await api('/api/providers/google-health/connect', { method: 'POST', body: {} });
        // A browser may block a window opened after a request, so the address is also shown as a link.
        const opened = window.open(res.url, '_blank', 'noopener');
        note.replaceChildren(opened ? 'Google opened in a new tab. Come back here when you are done. ' : '', h('a', { href: res.url, target: '_blank', rel: 'noopener' }, 'Open the Google sign-in'), h('span', {}, ` (valid for 10 minutes). Google must allow this return address: ${res.redirect_uri}`));
      } catch (err) {
        note.textContent = err.message;
      }
    });
  // Nobody is sent to Google before they have read what Hale will do there and pressed
  // Continue. The list follows the scopes in src/providers/google-health.js.
  const disclose = (button) => {
    let dialog = null;
    const goOn = h('button', { cls: 'btn btn-primary', type: 'button', id: 'fitbit-continue' }, 'Continue to Google');
    const cancel = h('button', { cls: 'btn', type: 'button' }, 'Cancel');
    goOn.addEventListener('click', () => {
      dialog.close();
      toGoogle(button);
    });
    cancel.addEventListener('click', () => dialog.close());
    dialog = openDialog('Before you go to Google', h('div', { cls: 'disclosure', id: 'fitbit-disclosure' },
      h('p', {}, 'Google will ask whether Hale may read your Fitbit data. This is what Hale does with it.'),
      h('ul', { cls: 'plain' },
        h('li', {}, h('strong', {}, 'What Hale reads: '), 'three groups of data, read-only: activity and fitness, health metrics and measurements, and sleep. Of those it fetches steps, heart rate, SpO2, weight, body fat, HRV, active zone minutes, cardio fitness, resting heart rate, breathing rate, sleep and workouts. It also reads the e-mail address of your Google account, to show which account is connected.'),
        h('li', {}, h('strong', {}, 'What Hale cannot do: '), 'change or delete anything at Google or Fitbit. Hale sends Google no health data.'),
        h('li', {}, h('strong', {}, 'Where it goes: '), 'into your own database file on this server, fetched once an hour. Hale uses it for your daily briefing and keeps it in your archive. Each fetch is also kept in its original form, like a delivery from a phone, unless Keep original payloads is turned off under Settings. The sign-in Google gives Hale is stored encrypted. The agents you connect can read the readings; nobody else who signs in here can.'),
        h('li', {}, h('strong', {}, 'How to stop: '), 'choose Disconnect here under Connections. Hale asks Google to withdraw the access and forgets the sign-in. You can also remove Hale in your Google account.'),
        h('li', {}, h('strong', {}, 'How to delete: '), 'readings already fetched stay until you remove them: Forget under Sources removes what Fitbit delivered, and Delete all health data under Settings removes everything.'),
      ),
      h('p', { cls: 'caption' }, 'More in the ', h('a', { href: '/privacy', target: '_blank', rel: 'noopener' }, 'privacy statement'), '.'),
    ), { actions: [cancel, goOn] });
  };

  const load = async () => {
    let c;
    try {
      c = (await api('/api/providers')).providers.find((p) => p.provider === 'google-health');
    } catch (err) {
      sub.textContent = err.message;
      return;
    }
    if (!c) {
      sub.textContent = 'Not connected';
      const connect = h('button', { cls: 'btn btn-small', type: 'button', 'aria-label': 'Connect Fitbit' }, 'Connect');
      connect.addEventListener('click', () => disclose(connect));
      end.replaceChildren(connect);
      return;
    }
    const needs = c.status === 'reconnect';
    const state_ = needs ? ['is-bad', 'Needs a new sign-in'] : c.quiet ? ['is-warn', 'Quiet'] : ['is-ok', 'Connected'];
    sub.replaceChildren(`${c.account || 'Google account'} · fetched ${ago(c.last_synced)}`);
    const manage = h('button', { cls: 'btn btn-small', type: 'button', 'aria-label': 'Manage Fitbit' }, 'Manage');
    manage.addEventListener('click', () => {
      let dialog = null;
      const said = h('p', { cls: 'caption', role: 'status', 'aria-live': 'polite' });
      const fetchNow = h('button', { cls: 'btn', type: 'button' }, 'Fetch now');
      fetchNow.addEventListener('click', () => busy(fetchNow, async () => {
        try {
          await api('/api/providers/google-health/sync', { method: 'POST', body: {} });
          said.textContent = 'Done. New readings are in.';
        } catch (err) {
          said.textContent = err.message;
        }
      }));
      const again = needs && h('button', { cls: 'btn btn-primary', type: 'button' }, 'Connect again');
      if (again) again.addEventListener('click', () => (dialog.close(), disclose(manage)));
      const leave = h('button', { cls: 'btn btn-quiet-danger', type: 'button' }, 'Disconnect');
      leave.addEventListener('click', async () => {
        if (!(await confirmAction({ title: 'Disconnect Fitbit?', body: 'Hale stops fetching and forgets the sign-in. Readings already stored are kept.', action: 'Disconnect', danger: true }))) return;
        busy(leave, async () => {
          try {
            await api('/api/providers/google-health', { method: 'DELETE' });
            toast('Fitbit disconnected');
            dialog.close();
          } catch (err) {
            said.textContent = err.message;
          }
        });
      });
      dialog = openDialog('Fitbit', h('div', { cls: 'stack' },
        h('dl', { cls: 'facts' },
          h('dt', {}, 'Account'), h('dd', {}, c.account || 'Google account'),
          h('dt', {}, 'Status'), h('dd', {}, badge(...state_)),
          h('dt', {}, 'Last fetched'), h('dd', {}, ago(c.last_synced)),
          c.last_error && [h('dt', {}, 'Last error'), h('dd', { cls: 'run-error' }, c.last_error)],
        ),
        said,
      ), { actions: [leave, fetchNow, again].filter(Boolean), onClose: () => refresh(true) });
    });
    end.replaceChildren(badge(...state_), manage);
  };
  load();
  return { row: li, note };
}
