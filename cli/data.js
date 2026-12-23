// Commands that read your data for "node hale <command>": nights, workouts, readings over time.
// h: { api, download, fail, table, num, plural, ago, size, stamp, asJson, flags, rest, base }
// The server writes the text (format=text): it is what an agent gets from the matching MCP tool.
import { MAX_DAYS } from '../src/query.js';

const PERIOD = ['days', 'from', 'to'];

export default function commands(h) {
  // Splits what follows the command into words and name=value options. The JSON routes pass over
  // an option they do not know or cannot use, so those are refused here: a wrong period would
  // otherwise look like an answer.
  const read = (names) => {
    const words = h.rest.filter((x) => !x.includes('='));
    const options = {};
    for (const pair of h.rest.filter((x) => x.includes('='))) {
      const at = pair.indexOf('=');
      const [name, value] = [pair.slice(0, at), pair.slice(at + 1)];
      if (!names.includes(name) || value === '') h.fail(`Write an option as name=value. The names are: ${names.join(', ')}.`);
      options[name] = value;
    }
    const { days, from, to, ...other } = options;
    if (days && from) h.fail('from and days both say where the period starts. Give from and to, or days and to.');
    if (days && !(/^\d+$/.test(days) && days >= 1 && days <= MAX_DAYS)) h.fail(`days must be a whole number from 1 to ${MAX_DAYS}. For a longer or an exact period use from and to (YYYY-MM-DD).`);
    // The routes count days back from "end"; "to" belongs with "from".
    return { words, query: { ...other, ...(days ? { days } : {}), ...(from ? { from } : {}), ...(to ? { [from ? 'to' : 'end']: to } : {}) } };
  };

  const show = async (path, query) => {
    const answer = await h.api(`${path}?${new URLSearchParams({ ...query, ...(h.asJson ? {} : { format: 'text' }) })}`);
    if (h.asJson) return console.log(JSON.stringify(answer));
    if (typeof answer.text !== 'string') h.fail('This server is too old to answer this as text. Update it, or add --json.');
    console.log(answer.text);
  };

  const listKinds = async () => {
    const { metrics } = await h.api('/api/metric-types');
    if (h.asJson) return console.log(JSON.stringify(metrics));
    if (metrics.length === 0) return console.log('No readings yet.');
    const head = ['code', 'unit', 'agg', 'first', 'last', 'readings', 'from'];
    const rows = metrics.map((m) => [m.code, m.unit, m.agg, m.first_day, m.last_day, h.num(m.readings), m.providers.join(', ')]);
    const width = head.map((x, i) => Math.max(x.length, ...rows.map((r) => String(r[i]).length)));
    for (const r of [head, ...rows]) console.log('  ' + r.map((c, i) => (i === 5 ? String(c).padStart(width[i]) : String(c).padEnd(width[i]))).join('   ').trimEnd());
  };

  return {
    usage: `  sleep                       your nights, the last 7 days
  workouts [--details]        your workouts, the last 14 days; --details adds distance, energy
                              and heart rate
  workouts stats              what your workouts add up to per type, the last 30 days
  metrics                     the kinds of readings you have, with unit, first and last day, count
  metrics <code ...>          readings of one or more kinds, a row per day, the last 14 days.
                              bucket=raw, 5min, 15min, hour, week or month changes the rows;
                              source=all shows every source, source=<provider> only that one;
                              computed_by=provider shows a provider's own day values
  events [category]           meals, the menstrual cycle and other things you logged, the last
                              30 days
                              For another period, add days=30, or from=2026-01-01 and
                              to=2026-01-31, to any of these except the list of kinds`,
    commands: {
      async sleep() {
        const { words, query } = read(PERIOD);
        if (words.length) h.fail('Usage: node hale sleep [days=30] [from=2026-01-01] [to=2026-01-31]');
        await show('/api/sleep', query);
      },

      async workouts() {
        const { words, query } = read(PERIOD);
        if (words.length > 1 || (words.length && words[0] !== 'stats')) h.fail('Usage: node hale workouts [stats] [days=30] [from=2026-01-01] [to=2026-01-31] [--details]');
        if (words.length) return show('/api/workouts/stats', query);
        await show('/api/workouts', { ...query, ...(h.flags.has('--details') ? { details: 'true' } : {}) });
      },

      async metrics() {
        if (h.rest.length === 0) return listKinds();
        const { words, query } = read([...PERIOD, 'bucket', 'source', 'computed_by']);
        const codes = words.flatMap((w) => w.split(',')).filter(Boolean);
        if (codes.length === 0) h.fail('Which kinds? For example: node hale metrics steps hrv days=30. "node hale metrics" shows the codes.');
        await show('/api/readings', { metrics: codes.join(','), ...query });
      },

      async events() {
        const { words, query } = read(PERIOD);
        if (words.length > 1) h.fail('Usage: node hale events [category] [days=30] [from=2026-01-01] [to=2026-01-31]');
        await show('/api/events', { ...query, ...(words.length ? { category: words[0] } : {}) });
      },
    },
  };
}
