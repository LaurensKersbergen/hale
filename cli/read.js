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
  profile [name=value ...]    show or set birth_year, max_hr and exercise_minutes_from
                              (auto, heart_rate or device): what active minutes are counted with`,
    commands: {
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
