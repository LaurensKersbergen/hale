import { lineChart, timeOf } from './chart.js';

// The parts of the page that show what the server can do beyond the daily briefing: sources,
// deliveries, data, which source counts, the profile, keeping and leaving, Fitbit and the
// server itself. app.js hands in its own helpers, so every request goes through the same
// `api` (cookie session, same origin) and every element is built the same way.
export function createViews({ h, api, num, plural, ago, metricName, copyField, openDialog, state, refresh, addCleanup }) {
  // ---------------------------------------------------------------- helpers

  const kindName = metricName;
  // A name inside a sentence: "heart rate", but "HRV" and "VO₂ max" keep their capitals.
  const kindInText = (code) => (/[A-Z]/.test(kindName(code).slice(1)) ? kindName(code) : kindName(code).replace(/^./, (c) => c.toLowerCase()));
  const groupName = (code) => code.replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase());
  const dayText = (day) => new Date(day + 'T12:00:00').toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
  const bytes = (n) => (n == null ? 'unknown' : n < 1024 ? `${n} B` : n < 1048576 ? `${num(n / 1024, 1)} KB` : n < 1073741824 ? `${num(n / 1048576, 1)} MB` : `${num(n / 1073741824, 1)} GB`);
  const header = (title, ...more) => h('header', { cls: 'page-head' }, h('h1', {}, title), ...more);
  const section = (title, hint, ...body) => h('section', {}, h('h2', { cls: 'section-title' }, title), hint && h('p', { cls: 'muted small' }, hint), ...body);
  // A section whose heading would repeat the page title: the heading stays for the outline.
  const untitled = (title, ...body) => h('section', {}, h('h2', { cls: 'visually-hidden' }, title), ...body);
  const labelled = (text, control) => h('label', { cls: 'control' }, h('span', { cls: 'field-label' }, text), control);
  const row = (main, ...right) => h('li', { cls: 'setting' }, h('div', { cls: 'setting-main' }, ...main), ...right);
  const saidSaved = () => h('span', { cls: 'saved', 'aria-live': 'polite' });
  function flash(el, text, bad = false) {
    el.textContent = text;
    el.className = `saved is-on${bad ? ' is-bad' : ''}`;
    // A confirmation fades; an error stays until the next try.
    if (!bad) setTimeout(() => el.classList.contains('is-bad') || el.classList.remove('is-on'), 2200);
  }

  // A part of a page that loads on its own, with a loading state and a way to try again.
  function lazy(load, build) {
    const box = h('div', { cls: 'lazy' });
    const run = async () => {
      box.replaceChildren(h('p', { cls: 'muted small', role: 'status' }, 'Loading…'));
      try {
        box.replaceChildren(build(await load(), run));
      } catch (err) {
        box.replaceChildren(h('div', { cls: 'empty empty-small', role: 'alert' }, err.message, h('button', { cls: 'btn btn-small', type: 'button', onclick: run }, 'Try again')));
      }
    };
    run();
    return box;
  }

  // ----------------------------------------------------------- attention bar

  function attention() {
    const problems = state.health?.problems || [];
    if (!problems.length) return null;
    return h('section', { cls: 'alert', 'aria-labelledby': 'alert-title' },
      h('h2', { id: 'alert-title' }, problems.length === 1 ? 'One thing needs attention' : `${problems.length} things need attention`),
      h('ul', {}, problems.map((p) => h('li', {}, p))),
      h('a', { href: '#/sources' }, 'See sources and deliveries'),
    );
  }

  // ----------------------------------------------------------------- sources

  const RUN_KIND = { live: 'Live', historical: 'History', fetch: 'Fetch', import: 'Import', replay: 'Replay' };

  // Removes everything one provider delivered. The connection stays: a source that keeps
  // sending fills the archive again.
  function forgetButton(provider) {
    const button = h('button', { cls: 'btn btn-small btn-quiet-danger', type: 'button', 'aria-label': `Forget ${provider}` }, 'Forget');
    button.addEventListener('click', async () => {
      if (!confirm(`Delete what ${provider} delivered? Its readings, workouts, stored payloads and delivery log go. The day values are worked out again from your other sources. One thing stays: days whose detail retention has already removed keep their day values, and those may still include what ${provider} measured. This cannot be undone. The connection stays: disconnect it first if it should stop sending.`)) return;
      button.disabled = true;
      try {
        const done = await api('/api/sources/data', { method: 'DELETE', body: { provider } });
        // The answer says for how many days at most a day value was kept as it was.
        if (done.frozen_days) alert(done.frozen);
        await refresh(true);
      } catch (err) {
        button.disabled = false;
        alert(err.message);
      }
    });
    return button;
  }

  function sourcesSection() {
    const byProvider = new Map();
    for (const s of state.status.sources) {
      if (!byProvider.has(s.provider)) byProvider.set(s.provider, []);
      byProvider.get(s.provider).push(s);
    }
    if (!byProvider.size) return untitled('Providers', h('div', { cls: 'empty' }, h('h2', {}, 'Nothing has arrived yet'), h('p', { cls: 'muted' }, 'The devices and apps that deliver data show up here.'), h('a', { cls: 'btn', href: '#/connections' }, 'Pair iPhone')));
    const health = new Map((state.health?.providers || []).map((p) => [p.provider.toLowerCase(), p]));
    const rows = [...byProvider].map(([provider, devices]) => {
      const p = health.get(provider.toLowerCase());
      const [badge, text] = p?.disconnected ? ['', 'Disconnected'] : p?.quiet ? ['is-warn', `Quiet: last delivery ${ago(p.last_ok)}`] : p?.failing ? ['is-bad', 'Last delivery failed'] : ['is-ok', 'Delivering'];
      const seen = Math.max(...devices.map((d) => d.last_seen || 0));
      return h('li', { cls: 'source' },
        h('div', { cls: 'source-head' },
          h('div', { cls: 'setting-main' }, h('div', { cls: 'setting-name' }, provider), h('div', { cls: 'setting-sub' }, `${plural(devices.length, 'device')} · last seen ${ago(seen)}`)),
          h('span', { cls: `badge ${badge}` }, text),
          forgetButton(provider),
        ),
        h('ul', { cls: 'devices' }, devices.map((d) => h('li', {}, h('span', {}, d.name || d.device_model || 'Unnamed'), h('span', { cls: 'muted' }, [d.device_type !== 'unknown' && d.device_type, d.manufacturer, d.device_model].filter(Boolean).join(' · ') || ' '), h('span', { cls: 'muted' }, ago(d.last_seen))))),
      );
    });
    return untitled('Providers', h('ul', { cls: 'list' }, rows));
  }

  // ------------------------------------------------------------- deliveries

  function deliveriesSection() {
    let limit = 20;
    const box = h('div', {});
    const load = async () => {
      const { runs } = await api(`/api/sync-runs?limit=${limit}`);
      const items = runs.map((r) => {
        const count = Object.values(r.received || {}).reduce((n, v) => n + (Number(v) || 0), 0);
        const failed = r.status === 'error';
        return h('li', { cls: 'run' },
          h('div', { cls: 'setting-main' },
            h('div', { cls: 'setting-name' }, r.provider, h('span', { cls: 'muted' }, ` · ${RUN_KIND[r.kind] || r.kind}`)),
            h('div', { cls: 'setting-sub' }, [plural(count, 'record'), r.deleted > 0 && `${num(r.deleted)} removed`].filter(Boolean).join(' · ')),
            failed && h('div', { cls: 'run-error' }, `Failed: ${r.error || 'no reason given'}`),
          ),
          h('div', { cls: 'run-when' }, h('time', { datetime: new Date(r.started * 1000).toISOString(), title: new Date(r.started * 1000).toLocaleString('en-US') }, ago(r.started)), failed && h('span', { cls: 'badge is-bad' }, 'Failed'), r.status === 'disconnected' && h('span', { cls: 'badge' }, 'Disconnected')),
        );
      });
      const more = h('button', { cls: 'btn', type: 'button' }, 'Show more');
      more.addEventListener('click', () => {
        limit += 40;
        show().catch(() => {});
      });
      box.replaceChildren(...[items.length ? h('ul', { cls: 'list' }, items) : h('div', { cls: 'empty empty-small' }, 'No deliveries yet.'), runs.length >= limit && h('div', { cls: 'more-row' }, more)].filter(Boolean));
    };
    const show = () => load().catch((err) => box.replaceChildren(h('div', { cls: 'empty empty-small', role: 'alert' }, err.message)));
    show();
    return section('Deliveries', null, box);
  }

  // -------------------------------------------------- which source counts

  let priorityNote = '';

  function prioritiesSection() {
    const body = lazy(
      async () => ({ list: (await api('/api/priorities')).priorities, types: (await api('/api/metric-types')).metrics }),
      ({ list, types }, reload) => {
        const save = async (next, done) => {
          const res = await api('/api/priorities', { method: 'PUT', body: { priorities: next } });
          priorityNote = `${done} ${res.recomputed_days ? `${plural(res.recomputed_days, 'day')} counted again.` : ''}`.trim();
          reload();
        };
        const names = (code) => (code === '*' ? 'All kinds' : kindName(code));
        const metrics = [...new Set(list.map((r) => r.metric))];
        const current = metrics.map((m) => {
          const mine = list.filter((r) => r.metric === m).sort((a, b) => a.rank - b.rank);
          const reset = h('button', { cls: 'btn btn-small btn-quiet-danger', type: 'button', 'aria-label': `Reset ${names(m)}` }, 'Reset');
          reset.addEventListener('click', () => save(list.filter((r) => r.metric !== m), 'Reset.').catch((e) => alert(e.message)));
          return row([h('div', { cls: 'setting-name' }, names(m)), h('div', { cls: 'setting-sub' }, mine.map((r, i) => `${i + 1}. ${r.provider === '*' ? 'any provider' : r.provider}${r.device_type !== '*' ? ` (${r.device_type})` : ''}`).join(', '))], reset);
        });

        const shared = types.filter((t) => t.providers.length > 0);
        const kind = h('select', { name: 'kind' }, shared.map((t) => h('option', { value: t.code }, `${kindName(t.code)}${t.providers.length > 1 ? ` (${t.providers.length} providers)` : ''}`)));
        const who = h('select', { name: 'provider' });
        const fill = () => who.replaceChildren(...(shared.find((t) => t.code === kind.value)?.providers || []).map((p) => h('option', { value: p }, p)));
        kind.addEventListener('change', fill);
        fill();
        const error = h('p', { cls: 'error', role: 'alert' });
        const go = h('button', { cls: 'btn', type: 'submit' }, 'Count first');
        const form = h('form', { cls: 'controls' }, labelled('Kind', kind), labelled('Provider', who), go);
        form.addEventListener('submit', async (e) => {
          e.preventDefault();
          if (!kind.value || !who.value) return;
          error.textContent = '';
          // Same as `node hale prefer`: this provider is first for the kind, the others keep their order after it.
          const first = { metric: kind.value, provider: who.value, device_type: '*' };
          const same = (r) => r.metric === first.metric && r.provider === first.provider && r.device_type === first.device_type;
          const rest = list.filter((r) => r.metric === first.metric && !same(r)).sort((a, b) => a.rank - b.rank);
          const mine = [first, ...rest].map((r, i) => ({ metric: r.metric, provider: r.provider, device_type: r.device_type, rank: i + 1 }));
          try {
            await save([...list.filter((r) => r.metric !== first.metric), ...mine], `${who.value} now counts first for ${kindInText(first.metric)}.`);
          } catch (err) {
            error.textContent = err.message;
          }
        });
        const resetAll = h('button', { cls: 'btn btn-small btn-quiet-danger', type: 'button' }, 'Reset all');
        resetAll.addEventListener('click', () => {
          if (confirm('Reset every choice? Hale goes back to counting a watch before a band, and a band before a phone.')) save([], 'All choices reset.').catch((e) => alert(e.message));
        });
        const note = priorityNote;
        priorityNote = '';
        return h('div', { cls: 'stack' },
          current.length ? h('ul', { cls: 'list' }, current) : h('div', { cls: 'empty empty-small' }, 'No choices yet. Hale counts a watch before a band, and a band before a phone.'),
          current.length > 1 && h('div', { cls: 'more-row' }, resetAll),
          shared.length ? form : null,
          h('p', { cls: 'muted small', role: 'status' }, note),
          error,
        );
      },
    );
    return section('Which source counts', 'When two sources measured the same thing, Hale counts one of them.', body);
  }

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

  function dataBody(types) {
    if (!types.length) return h('div', { cls: 'empty' }, h('h2', {}, 'No readings yet'), h('p', { cls: 'muted' }, 'Once a device delivers readings, each kind shows up here.'));
    if (!types.some((t) => t.code === view.code)) view.code = (types.find((t) => t.code === 'heart_rate') || types[0]).code;

    const area = h('div', { cls: 'chart-area', 'aria-live': 'polite' });
    const kind = h('select', { name: 'kind' });
    const groups = new Map();
    for (const t of types) groups.set(t.category || 'other', [...(groups.get(t.category || 'other') || []), t]);
    for (const [cat, list] of groups) kind.append(h('optgroup', { label: groupName(cat) }, list.map((t) => h('option', { value: t.code }, kindName(t.code)))));
    kind.value = view.code;
    const source = h('select', { name: 'source' }, h('option', { value: 'best' }, 'Best source'), h('option', { value: 'all' }, 'All sources'));
    source.value = view.source;
    const buttons = RANGES.map((r) => h('button', { cls: 'btn btn-small seg', type: 'button', 'aria-pressed': String(r.days === view.days), onclick: () => (view.days = r.days, mark(), draw()) }, r.label));
    const mark = () => buttons.forEach((b, i) => b.setAttribute('aria-pressed', String(RANGES[i].days === view.days)));
    kind.addEventListener('change', () => ((view.code = kind.value), draw()));
    source.addEventListener('change', () => ((view.source = source.value), draw()));

    let ticket = 0;
    async function draw() {
      const mine = ++ticket;
      const type = types.find((t) => t.code === view.code);
      const range = RANGES.find((r) => r.days === view.days);
      area.replaceChildren(h('p', { cls: 'muted small', role: 'status' }, 'Loading…'));
      let data;
      try {
        data = await api(`/api/readings?metrics=${encodeURIComponent(view.code)}&days=${range.days}&bucket=${range.bucket}&source=${view.source}`);
      } catch (err) {
        if (mine === ticket) area.replaceChildren(h('div', { cls: 'empty empty-small', role: 'alert' }, err.message, h('button', { cls: 'btn btn-small', type: 'button', onclick: draw }, 'Try again')));
        return;
      }
      if (mine !== ticket) return;
      const [timeCol, ...cols] = data.columns;
      const unit = data.units?.[view.code] || type.unit || '';
      const series = cols.map((c) => ({ name: c.includes('@') ? c.split('@')[1] : 'Best source', col: c, points: data.rows.map((r) => ({ t: timeOf(r[timeCol]), v: typeof r[c] === 'number' ? r[c] : null })) }));
      const values = series.flatMap((s) => s.points.map((p) => p.v)).filter((v) => v != null);
      if (!values.length) {
        area.replaceChildren(h('div', { cls: 'empty empty-small' }, `No ${kindInText(view.code)} readings in the last ${range.label.toLowerCase()}. Try a longer range.`));
        return;
      }
      const low = Math.min(...values);
      const high = Math.max(...values);
      const label = `${kindName(view.code)}, last ${range.label.toLowerCase()}, one value per ${range.bucket}. Lowest ${fmt(low)}, highest ${fmt(high)} ${unit}. The same values are in the table below.`;
      const host = h('div', { cls: 'chart-host' });
      const paint = () => host.replaceChildren(lineChart(h, { series, width: Math.max(280, Math.floor(host.clientWidth) || 640), bucket: range.bucket, label }));
      let lastWidth = 0;
      const watcher = new ResizeObserver(() => {
        if (Math.abs(host.clientWidth - lastWidth) < 4) return;
        lastWidth = host.clientWidth;
        paint();
      });
      addCleanup(() => watcher.disconnect());

      const table = h('table', { cls: 'values' },
        h('caption', { cls: 'visually-hidden' }, `${kindName(view.code)} by ${range.bucket}${unit ? `, in ${unit}` : ''}`),
        h('thead', {}, h('tr', {}, h('th', { scope: 'col' }, range.bucket === 'hour' ? 'Hour' : range.bucket === 'week' ? 'Week of' : 'Day'), series.map((s) => h('th', { scope: 'col' }, series.length > 1 ? s.name : kindName(view.code))))),
        h('tbody', {}, data.rows.map((r) => h('tr', {}, h('th', { scope: 'row' }, r[timeCol]), series.map((s) => h('td', {}, typeof r[s.col] === 'number' ? fmt(r[s.col]) : '–'))))),
      );
      area.replaceChildren(
        ...[
        h('p', { cls: 'chart-sum' }, `Lowest ${fmt(low)}, highest ${fmt(high)}${unit ? ` ${unit}` : ''}`, h('span', { cls: 'muted' }, ` · ${plural(data.rows.length, range.bucket)}`)),
        series.length > 1 && h('ul', { cls: 'legend' }, series.map((s, i) => h('li', {}, h('span', { cls: `swatch s${i % 6}`, 'aria-hidden': 'true' }), s.name))),
        host,
        data.capped && h('p', { cls: 'notice is-warn' }, `Only part of this range is shown (${num(data.total_rows)} rows). Choose a shorter range.`),
        h('details', { cls: 'more' }, h('summary', {}, 'Show the values as a table'), h('div', { cls: 'table-wrap', tabindex: '0', role: 'region', 'aria-label': `${kindName(view.code)} values as a table` }, table)),
        ].filter(Boolean),
      );
      paint();
      lastWidth = host.clientWidth;
      watcher.observe(host);
    }
    draw();

    const info = (t) => `${plural(t.readings, 'reading')} · ${t.first_day ? `${dayText(t.first_day)} to ${dayText(t.last_day)}` : 'no days yet'} · ${t.providers.join(', ') || 'no provider'}`;
    const kinds = types.map((t) => {
      const pick = h('button', { cls: 'btn btn-small btn-quiet', type: 'button', 'aria-label': `Show ${kindName(t.code)}` }, 'Show');
      pick.addEventListener('click', () => {
        view.code = t.code;
        kind.value = t.code;
        draw();
        kind.focus();
      });
      return row([h('div', { cls: 'setting-name' }, kindName(t.code), h('span', { cls: 'muted' }, t.unit ? ` · ${t.unit}` : '')), h('div', { cls: 'setting-sub' }, info(t))], pick);
    });
    return h('div', { cls: 'stack' },
      h('div', { cls: 'controls' }, labelled('Kind', kind), labelled('Source', source), h('div', { cls: 'control', role: 'group', 'aria-label': 'Range' }, h('span', { cls: 'field-label' }, 'Range'), h('div', { cls: 'segmented' }, buttons))),
      area,
      section('Kinds', null, h('ul', { cls: 'list' }, kinds)),
    );
  }

  const renderData = () => h('main', { cls: 'page' }, header('Data'), lazy(async () => (await api('/api/metric-types')).metrics, dataBody));
  const renderSources = () => h('main', { cls: 'page' }, header('Sources'), sourcesSection(), deliveriesSection(), prioritiesSection());

  // ----------------------------------------------------------------- profile

  const MINUTES = { auto: 'Automatic', heart_rate: 'Heart rate', device: 'The device' };

  function profileSection() {
    const line = h('p', { cls: 'muted small', role: 'status' });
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
        const field = (key, text, limits) => {
          const saved = saidSaved();
          const input = h('input', { type: 'number', inputmode: 'numeric', name: key, value: p[key] ?? '', 'aria-label': text, placeholder: 'Not set', ...limits });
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
          return h('li', { cls: 'setting' }, h('div', { cls: 'setting-main' }, h('div', { cls: 'setting-name' }, text.split(',')[0]), h('div', { cls: 'setting-sub' }, text.split(',')[1].trim())), saved, input);
        };
        const mSaved = saidSaved();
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
            field('birth_year', 'Birth year, used when no maximum is set', { min: 1900, max: 2025, step: 1 }),
            field('max_hr', 'Maximum heart rate, in beats per minute', { min: 100, max: 230, step: 1 }),
            h('li', { cls: 'setting' }, h('div', { cls: 'setting-main' }, h('div', { cls: 'setting-name' }, 'Exercise minutes'), h('div', { cls: 'setting-sub' }, 'Where they are counted from. Automatic uses the device when it reports them.')), mSaved, from),
          ),
          line,
          job,
        );
      },
    );
    return section('Profile', 'Used to count exercise minutes from heart rate.', body);
  }

  // --------------------------------------------------------- keeping and leaving

  function keepingSection() {
    const s = state.status;
    const keep = h('select', { name: 'retention', 'aria-label': 'How long to keep readings' }, h('option', { value: 'all' }, 'Keep everything'), h('option', { value: 'days' }, 'Keep for a number of days'));
    const days = h('input', { type: 'number', name: 'retention_days', min: 30, max: 36500, step: 1, 'aria-label': 'Days to keep readings', value: s.retention_days ?? 365 });
    const sync = () => (days.hidden = keep.value === 'all');
    keep.value = s.retention_days == null ? 'all' : 'days';
    sync();
    keep.addEventListener('change', sync);
    const saved = saidSaved();
    const save = h('button', { cls: 'btn btn-small', type: 'button' }, 'Save');
    save.addEventListener('click', async () => {
      try {
        const wanted = keep.value === 'all' ? null : Number(days.value);
        if (wanted != null && !confirm(`Keep readings for ${wanted} days? Once a day, readings, workouts and events older than that are removed for good. The day values stay, so trends keep working.`)) return;
        const res = await api('/api/retention', { method: 'PUT', body: wanted == null ? { days: null } : { days: wanted, confirm: true } });
        state.status.retention_days = res.retention_days;
        state.status.retention_confirmed = wanted != null;
        flash(saved, 'Saved');
      } catch (err) {
        flash(saved, err.message, true);
      }
    });

    const raw = h('button', { cls: 'btn btn-small', type: 'button' }, s.raw_storage === 'off' ? 'Turn on' : 'Turn off');
    const rawNote = h('div', { cls: 'setting-sub', 'aria-live': 'polite' }, `Holds ${plural(s.archive.raw_payloads, 'payload')}, ${bytes(s.archive.raw_bytes)}. ${s.raw_storage === 'off' ? 'New payloads are not kept.' : 'Each delivery is kept as it arrived.'}`);
    raw.addEventListener('click', async () => {
      const turnOff = state.status.raw_storage !== 'off';
      // A payload holds every record as it was sent, also one that was deleted at the source
      // later. Turning this off can take the stored ones away too.
      const remove = turnOff && s.archive.raw_payloads > 0 && confirm(`Also remove the ${plural(s.archive.raw_payloads, 'payload')} stored so far? OK removes them for good: nothing can be read again from them, and your readings stay. Cancel keeps them and only stops keeping new ones.`);
      try {
        const res = await api('/api/raw-storage', { method: 'PUT', body: remove ? { enabled: false, remove: true } : { enabled: !turnOff } });
        state.status.raw_storage = res.raw_storage;
        if (remove) Object.assign(s.archive, { raw_payloads: 0, raw_bytes: 0 });
        raw.textContent = turnOff ? 'Turn on' : 'Turn off';
        rawNote.textContent = `Holds ${plural(s.archive.raw_payloads, 'payload')}, ${bytes(s.archive.raw_bytes)}. ${turnOff ? 'New payloads are not kept.' : 'Each delivery is kept as it arrived.'}`;
      } catch (err) {
        rawNote.textContent = err.message;
      }
    });
    const rawBox = h('input', { type: 'checkbox', id: 'export-raw' });
    rawBox.addEventListener('change', () => (exportLink.href = rawBox.checked ? '/api/export?raw=1' : '/api/export'));
    const exportLink = h('a', { cls: 'btn btn-small', href: '/api/export', download: 'hale-export.ndjson.gz' }, 'Download');
    return section('Keeping and leaving', null,
      h('ul', { cls: 'list' },
        row([h('div', { cls: 'setting-name' }, 'How long to keep readings'), h('div', { cls: 'setting-sub' }, s.retention_days != null && !s.retention_confirmed ? 'A number of days was set earlier, but nothing is removed until you save it again here.' : 'Older readings are removed once a day. The day values stay, so trends keep working.')], saved, keep, days, save),
        row([h('div', { cls: 'setting-name' }, 'Export everything'), h('div', { cls: 'setting-sub' }, 'One file of JSON lines, gzipped. It needs no Hale to read.'), h('label', { cls: 'check', for: 'export-raw' }, rawBox, ' Include the original payloads')], exportLink),
        row([h('div', { cls: 'setting-name' }, 'Back up the database'), h('div', { cls: 'setting-sub' }, 'A consistent copy of the database file.')], h('a', { cls: 'btn btn-small', href: '/api/backup', download: 'hale.db' }, 'Download')),
        row([h('div', { cls: 'setting-name' }, 'Keep original payloads'), rawNote], raw),
      ),
    );
  }

  // ------------------------------------------------------------------ server

  function serverSection() {
    const hl = state.health;
    if (!hl) return section('Server', null, h('div', { cls: 'empty empty-small' }, 'The server did not report how it is doing.'));
    const disk = hl.disk;
    const lines = [
      ['Version', hl.version],
      ['Disk', disk ? `${Math.round(disk.used * 100)}% full, ${bytes(disk.free_bytes)} free of ${bytes(disk.total_bytes)}` : 'unknown'],
      ['Database', hl.database ? `${bytes(hl.database.bytes)}, ${plural(hl.database.readings, 'reading')}` : 'unknown'],
      ['Running for', hl.uptime_seconds < 3600 ? `${Math.round(hl.uptime_seconds / 60)} min` : hl.uptime_seconds < 172800 ? `${Math.round(hl.uptime_seconds / 3600)} h` : `${Math.round(hl.uptime_seconds / 86400)} days`],
    ];
    // What needs attention is in the bar at the top of every page, so it is not said again here.
    return section('Server', null, h('dl', { cls: 'facts' }, lines.map(([k, v]) => [h('dt', {}, k), h('dd', {}, v)])));
  }

  // ------------------------------------------------------------------ people

  // For the admin of a server with several people: who is here, inviting and removing.
  // The server tells an admin how many people it has; that is how this part knows to show.
  function peopleSection() {
    if (!state.health?.server) return null;
    const note = h('p', { cls: 'muted small', role: 'status', 'aria-live': 'polite' });
    const body = lazy(
      async () => {
        const [{ users }, { invitations }] = await Promise.all([api('/api/admin/users'), api('/api/admin/invitations')]);
        return { users, invitations };
      },
      ({ users, invitations }, reload) => {
        const act = async (button, work) => {
          button.disabled = true;
          try {
            await work();
            reload();
          } catch (err) {
            note.textContent = err.message;
            button.disabled = false;
          }
        };
        const people = users.map((u) => {
          const remove = h('button', { cls: 'btn btn-small btn-quiet-danger', type: 'button', 'aria-label': `Remove ${u.name}` }, 'Remove');
          remove.addEventListener('click', () => {
            if (!confirm(`Remove ${u.name}? Their account and everything stored for them is deleted. This cannot be undone.`)) return;
            act(remove, async () => {
              await api('/api/admin/users', { method: 'DELETE', body: { id: u.id } });
              note.textContent = `${u.name} was removed.`;
            });
          });
          // For a member who lost their key. The admin gets a code, never a key: the server
          // makes the new key and shows it to whoever redeems the code on the sign-in page.
          const newKey = h('button', { cls: 'btn btn-small', type: 'button', 'aria-label': `Reset code for ${u.name}` }, 'Reset code');
          newKey.addEventListener('click', async () => {
            if (!confirm(`Make a reset code for ${u.name}? Nothing changes for them until the code is redeemed. Whoever redeems it gets their new key, and their old key and sign-ins stop working. Their data and connections stay as they are.`)) return;
            newKey.disabled = true;
            try {
              const made = await api('/api/admin/users/reset', { method: 'POST', body: { id: u.id } });
              openDialog(
                `Reset code for ${u.name}`,
                h('div', { cls: 'stack' },
                  h('p', {}, `Give this code to ${u.name} and to nobody else. It works once, for 24 hours, and is shown only now.`),
                  copyField('Reset code', made.code, { secret: true }),
                  h('p', {}, `They open the sign-in page, choose “I lost my key” and enter it. The server then shows them a new key. You never see it.`),
                  h('p', { cls: 'muted small' }, `Whoever redeems the code gets the new key. If you redeemed it yourself, you would be signed in as ${u.name}. They would notice: their key stops working, and their page says from then on that the key was replaced, and when.`),
                ),
              );
              note.textContent = `A reset code for ${u.name} is open. Their key works until the code is redeemed.`;
              reload();
            } catch (err) {
              note.textContent = err.message;
            }
            newKey.disabled = false;
          });
          const withdrawReset = h('button', { cls: 'btn btn-small', type: 'button', 'aria-label': `Withdraw the reset code for ${u.name}` }, 'Withdraw code');
          withdrawReset.addEventListener('click', () => act(withdrawReset, () => api('/api/admin/users/reset', { method: 'DELETE', body: { id: u.id } })));
          const resetText = u.reset?.state === 'open' ? ' · reset code open' : u.reset?.state === 'used' ? ` · reset code used ${ago(u.reset.at)}` : '';
          return row(
            [
              // The first account is called Admin unless it was renamed: the role is not said twice.
              h('div', { cls: 'setting-name' }, u.name, u.role === 'admin' && u.name.toLowerCase() !== 'admin' && h('span', { cls: 'badge' }, 'Admin')),
              h('div', { cls: 'setting-sub' }, `Joined ${dayText(new Date(u.created * 1000).toISOString().slice(0, 10))} · last delivery ${ago(u.last_delivery)} · ${bytes(u.bytes)}${resetText}`),
            ],
            u.reset?.state === 'open' && withdrawReset,
            u.role === 'member' && newKey,
            u.role === 'member' && remove,
          );
        });
        const open = invitations.filter((i) => !i.used && !i.expired).map((i) => {
          const withdraw = h('button', { cls: 'btn btn-small', type: 'button' }, 'Withdraw');
          withdraw.addEventListener('click', () => act(withdraw, () => api('/api/admin/invitations', { method: 'DELETE', body: { id: i.id } })));
          const daysLeft = Math.max(1, Math.ceil((i.expires - Date.now() / 1000) / 86400));
          return row([h('div', { cls: 'setting-name' }, 'Invitation, not used yet'), h('div', { cls: 'setting-sub' }, `Made ${ago(i.created)} · works for ${plural(daysLeft, 'more day')}`)], withdraw);
        });
        const invite = h('button', { cls: 'btn', type: 'button', id: 'invite' }, 'Invite someone');
        invite.addEventListener('click', async () => {
          invite.disabled = true;
          try {
            const made = await api('/api/admin/invitations', { method: 'POST', body: {} });
            openDialog(
              'Invitation',
              h('div', { cls: 'stack' },
                h('p', {}, 'Give this code or link to one person. It works once, for 7 days, and is shown only now.'),
                copyField('Code', made.code),
                copyField('Link', made.link),
                h('p', { cls: 'muted small' }, 'They choose a name and get a key of their own. You will see that they joined, not what they store.'),
              ),
              { onClose: reload },
            );
          } catch (err) {
            note.textContent = err.message;
          }
          invite.disabled = false;
        });
        return h('div', { cls: 'stack' }, h('ul', { cls: 'list' }, people, open), h('div', {}, invite));
      },
    );
    return section('People', 'Everyone has a database of their own. You see who is here and how much room they take, never their data.', body, note);
  }

  // ------------------------------------------------------------------ Fitbit

  function fitbitSection() {
    const note = h('p', { cls: 'muted small', role: 'status', 'aria-live': 'polite' });
    const body = lazy(
      async () => api('/api/providers'),
      ({ providers }, reload) => {
        const c = providers.find((p) => p.provider === 'google-health');
        const busy = async (button, text, work) => {
          button.disabled = true;
          note.textContent = text;
          try {
            await work();
          } catch (err) {
            note.textContent = err.message;
          }
          button.disabled = false;
        };
        const connect = h('button', { cls: 'btn', type: 'button' }, c ? 'Connect again' : 'Connect Fitbit');
        const toGoogle = () =>
          busy(connect, 'Asking Google for a sign-in address…', async () => {
            const res = await api('/api/providers/google-health/connect', { method: 'POST', body: {} });
            // A browser may block a window opened after a request, so the address is also shown as a link.
            const opened = window.open(res.url, '_blank', 'noopener');
            note.replaceChildren(opened ? 'Google opened in a new tab. Come back here when you are done. ' : '', h('a', { href: res.url, target: '_blank', rel: 'noopener' }, 'Open the Google sign-in'), h('span', { cls: 'muted' }, ` (valid for 10 minutes). Google must allow this return address: ${res.redirect_uri}`));
          });
        // Nobody is sent to Google before they have read what Hale will do there and pressed
        // Continue. The list follows the scopes in src/providers/google-health.js.
        connect.addEventListener('click', () => {
          let dialog = null;
          const go = h('button', { cls: 'btn btn-primary', type: 'button', id: 'fitbit-continue' }, 'Continue to Google');
          const cancel = h('button', { cls: 'btn', type: 'button' }, 'Cancel');
          go.addEventListener('click', () => {
            dialog.close();
            toGoogle();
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
            h('p', { cls: 'muted small' }, 'More in the ', h('a', { href: '/privacy', target: '_blank', rel: 'noopener' }, 'privacy statement'), '.'),
          ), { actions: [cancel, go] });
        });
        if (!c) return h('div', { cls: 'stack' }, h('ul', { cls: 'list' }, row([h('div', { cls: 'setting-name' }, 'Not connected'), h('div', { cls: 'setting-sub' }, 'Once connected, Hale fetches your Fitbit data every hour, through Google.')], connect)), note);
        const fetchNow = h('button', { cls: 'btn btn-small', type: 'button' }, 'Fetch now');
        fetchNow.addEventListener('click', () =>
          busy(fetchNow, 'Fetching…', async () => {
            await api('/api/providers/google-health/sync', { method: 'POST', body: {} });
            note.textContent = 'Done. New readings are in.';
            await refresh(true).catch(() => {});
            reload();
          }),
        );
        const leave = h('button', { cls: 'btn btn-small btn-quiet-danger', type: 'button' }, 'Disconnect');
        leave.addEventListener('click', async () => {
          if (!confirm('Disconnect Fitbit? Hale stops fetching and forgets the sign-in. Readings already stored are kept.')) return;
          await busy(leave, 'Disconnecting…', async () => {
            await api('/api/providers/google-health', { method: 'DELETE' });
            reload();
          });
        });
        const needs = c.status === 'reconnect';
        return h('div', { cls: 'stack' },
          h('ul', { cls: 'list' },
            row([h('div', { cls: 'setting-name' }, c.account || 'Google account', h('span', { cls: `badge ${needs ? 'is-bad' : c.quiet ? 'is-warn' : 'is-ok'}` }, needs ? 'Needs a new sign-in' : c.quiet ? 'Quiet' : 'Connected')), h('div', { cls: 'setting-sub' }, `Last fetched ${ago(c.last_synced)}`)]),
            c.last_error && row([h('div', { cls: 'setting-name' }, 'Last error'), h('div', { cls: 'run-error' }, c.last_error)]),
            row([h('div', { cls: 'setting-name' }, 'Actions')], needs && connect, fetchNow, leave),
          ),
          note,
        );
      },
    );
    return section('Fitbit', null, body);
  }

  return { attention, renderData, renderSources, profileSection, keepingSection, serverSection, peopleSection, fitbitSection };
}
