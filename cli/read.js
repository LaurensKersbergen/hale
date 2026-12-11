// Commands of this part of Hale for "node hale <command>".
// h: { api, download, fail, table, num, plural, ago, size, stamp, asJson, flags, rest, base }
//   api(path, { method, body }) calls the server as the owner and returns the parsed JSON.
// Return the lines for the usage text and the commands by name.
import { putFirst } from '../src/priorities.js';

export default function commands(h) {
  const show = (list) => {
    if (list.length === 0) return 'No preferences: the built-in order counts (watch, band, ring, ... phone).';
    return list.map((r) => `  ${r.metric.padEnd(24)} ${String(r.rank).padStart(3)}   ${r.provider}${r.device_type !== '*' ? ` ${r.device_type}` : ''}`).join('\n');
  };

  return {
    usage: `  metrics                     the kinds of readings you have, with unit, first and last day, count
  prefer [metric provider [device_type]]
                              show which source counts, or put a provider first for a metric
                              (use * for all metrics); --reset goes back to the built-in order
  retention [days|forever] [--apply]
                              show or set how long readings are kept; --apply removes what is
                              older now (it also happens once a day). Day values are kept.
                              A number of days removes data for good and needs --yes
  forget <provider> [source id] --yes
                              remove everything one provider (or one device of it) delivered
  profile [name=value ...]    show or set birth_year, max_hr and exercise_minutes_from
                              (auto, heart_rate or device): what active minutes are counted with`,
    commands: {
      // How long readings are kept, and removing what is older. The server acts on the setting
      // once a day; --apply does it now.
      async retention() {
        let { retention_days: days, retention_confirmed: confirmed } = await h.api('/api/status');
        if (h.rest[0]) {
          const wanted = /^(forever|off|all)$/i.test(h.rest[0]) ? null : Number(h.rest[0]);
          if (wanted !== null && !Number.isInteger(wanted)) h.fail('Give a number of days, or "forever".');
          if (wanted !== null && !h.flags.has('--yes')) {
            h.fail(`This removes readings, workouts, events, provider values, stored payloads and delivery log rows older than ${wanted} days: a first time within minutes, then once a day. It cannot be undone. The day values stay. To go ahead: node hale retention ${wanted} --yes`);
          }
          days = (await h.api('/api/retention', { method: 'PUT', body: { days: wanted, ...(wanted !== null ? { confirm: true } : {}) } })).retention_days;
          confirmed = days != null;
        }
        const applied = h.flags.has('--apply') ? await h.api('/api/retention/apply', { method: 'POST', body: {} }) : null;
        const last = applied ? applied.retention : (await h.api('/api/health')).retention;
        if (h.asJson) return console.log(JSON.stringify({ retention_days: days, retention_confirmed: confirmed, ...(applied ? { applied: applied.applied } : {}), last_run: last?.last_run ?? null, removed_before: last?.removed_before ?? null, removed: last?.removed ?? null }));
        if (days == null) return console.log('Everything is kept. Nothing is removed while no number of days is set.');
        if (!confirmed) return console.log(`Retention is set to ${h.num(days)} days but not confirmed; nothing is removed until you confirm.\nTo confirm: node hale retention ${days} --yes. To keep everything: node hale retention forever`);
        console.log(`Readings, workouts, events, provider values, stored payloads and the delivery log are kept for ${h.num(days)} days. What is older is removed once a day; the day values stay.`);
        if (last?.last_run == null) return console.log('Nothing has been removed yet. To do it now: node hale retention --apply');
        const parts = Object.entries(last.removed).filter(([, n]) => n > 0).map(([table, n]) => `${h.num(n)} ${table}`);
        console.log(`${applied ? 'Removed now' : `Last run ${h.ago(last.last_run)}`}: ${parts.join(', ') || 'nothing was old enough'} (everything before ${last.removed_before}).`);
      },

      async forget() {
        const [provider, source] = h.rest;
        if (!provider) h.fail('Usage: node hale forget <provider> [source id] --yes\nnode hale status lists the providers and the ids of their sources.');
        if (source != null && !/^\d+$/.test(source)) h.fail('The source id is a number: node hale status --json lists them under "sources".');
        if (!h.flags.has('--yes')) h.fail(`This deletes everything ${provider} delivered${source != null ? ` from source ${source}` : ''}; the day values are worked out again from the other sources. To go ahead: node hale forget ${provider}${source != null ? ` ${source}` : ''} --yes`);
        const done = await h.api('/api/sources/data', { method: 'DELETE', body: { provider, ...(source != null ? { source_id: Number(source) } : {}) } });
        if (h.asJson) return console.log(JSON.stringify(done));
        const parts = Object.entries(done.removed).filter(([, n]) => n > 0).map(([table, n]) => `${h.num(n)} ${table}`);
        console.log(`Removed from ${done.provider}: ${parts.join(', ') || 'nothing'}. ${h.plural(done.recomputed_days, 'day')} worked out again.`);
        console.log(done.kept);
        if (done.frozen) console.log(done.frozen);
        if (done.workouts) console.log(done.workouts);
      },

      async profile() {
        const changes = {};
        for (const pair of h.rest) {
          const [name, value] = pair.split('=');
          if (!['birth_year', 'max_hr', 'exercise_minutes_from'].includes(name) || value === undefined) h.fail('Write a setting as name=value. The names are: birth_year, max_hr, exercise_minutes_from. An empty value clears it.');
          changes[name] = name === 'exercise_minutes_from' ? value : value === '' ? null : Number(value);
        }
        const p = await h.api('/api/profile', h.rest.length ? { method: 'PUT', body: changes } : {});
        if (h.asJson) return console.log(JSON.stringify(p));
        console.log(h.table([
          ['birth_year', p.birth_year ?? 'not set'],
          ['max_hr', p.max_hr ?? (p.max_hr_used ? `not set; ${p.max_hr_used} from your age` : 'not set')],
          ['exercise_minutes_from', p.exercise_minutes_from],
        ].map(([k, v]) => [k, String(v)])));
        if (p.recounting) console.log('\nActive minutes are being counted again in the background: node hale health shows when it is done.');
        if (!p.max_hr_used) console.log('\nWithout a birth year or a maximum heart rate, active minutes cannot be counted from heart rate.');
      },

      async metrics() {
        const { metrics } = await h.api('/api/metric-types');
        if (h.asJson) return console.log(JSON.stringify(metrics));
        if (metrics.length === 0) return console.log('No readings yet.');
        const head = ['code', 'unit', 'agg', 'first', 'last', 'readings', 'from'];
        const rows = metrics.map((m) => [m.code, m.unit, m.agg, m.first_day, m.last_day, h.num(m.readings), m.providers.join(', ')]);
        const width = head.map((x, i) => Math.max(x.length, ...rows.map((r) => String(r[i]).length)));
        for (const r of [head, ...rows]) console.log('  ' + r.map((c, i) => (i === 5 ? String(c).padStart(width[i]) : String(c).padEnd(width[i]))).join('   ').trimEnd());
      },

      async prefer() {
        const [metric, provider, deviceType] = h.rest;
        if (h.flags.has('--reset')) {
          const done = await h.api('/api/priorities', { method: 'PUT', body: { priorities: [] } });
          return console.log(h.asJson ? JSON.stringify(done) : `Back to the built-in order. ${h.plural(done.recomputed_days, 'day')} worked out again.`);
        }
        const { priorities } = await h.api('/api/priorities');
        if (metric == null) return console.log(h.asJson ? JSON.stringify(priorities) : show(priorities));
        if (provider == null) h.fail('Usage: node hale prefer <metric|*> <provider> [device_type]');
        const next = putFirst(priorities, { metric, provider, device_type: deviceType ?? '*' });
        const done = await h.api('/api/priorities', { method: 'PUT', body: { priorities: next } });
        console.log(h.asJson ? JSON.stringify(done) : `${show(done.priorities)}\n\n${h.plural(done.recomputed_days, 'day')} worked out again.`);
      },
    },
  };
}
