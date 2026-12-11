import { buildBriefing } from './briefing.js';
import { DAILY_METRICS } from './metrics.js';
import { clampDays, metricsTable, tableToCsv, today, workouts } from './query.js';
import { eventsText, metricTypesText, readingsText, sleepText, sourcesText, workoutsText } from './read.js';
import { workoutStatsText, workoutsDetailed } from './workouts.js';
import { addDays } from './time.js';

const PROTOCOL_VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];

const INSTRUCTIONS =
  "Read-only access to the user's own health data. " +
  'Start with get_longevity_briefing: it already compares the data with the user\'s targets and names what to focus on today. ' +
  'The rest of the archive is there when the user asks for detail or a trend: list_metrics shows which kinds of readings exist, ' +
  'get_metrics reads any of them, get_sleep shows nights and naps, get_workouts sessions (with heart rate zones, or statistics over a period), get_events meals and the menstrual cycle when the user logs them, get_sources who delivered the data and whether it is current. ' +
  'Different kinds are not comparable even when they sound alike (hrv is SDNN, hrv_rmssd is RMSSD). Always give numbers with their unit. ' +
  'Keep advice short and concrete. This is personal health data: do not store or share it elsewhere.';

const RANGE = {
  days: { type: 'integer', minimum: 1, maximum: 1100, description: 'Number of days back from the end date.' },
  end: { type: 'string', description: 'Last day as YYYY-MM-DD. Defaults to today.' },
  from: { type: 'string', description: 'First day as YYYY-MM-DD, instead of days. With to, a range of any length.' },
  to: { type: 'string', description: 'Last day as YYYY-MM-DD, instead of end.' },
};
const READ_ONLY = { readOnlyHint: true, openWorldHint: false };

export const TOOLS = [
  {
    name: 'get_longevity_briefing',
    title: 'Longevity briefing',
    description:
      'Where the user stands on the four longevity pillars (sleep, cardio, strength, recovery) against their targets, with the one or two actions that matter most today. ' +
      'Call this first for any question about health, training, sleep, recovery or what to do today.',
    inputSchema: {
      type: 'object',
      properties: { date: { type: 'string', description: 'Day to evaluate as YYYY-MM-DD. Defaults to today in the user\'s time zone.' } },
      additionalProperties: false,
    },
    annotations: READ_ONLY,
  },
  {
    name: 'list_metrics',
    title: 'Kinds of readings that have data',
    description:
      'The kinds of readings stored, as CSV: code, unit, agg (how readings add up to a day: sum, avg, max, min, last), category, first and last day, number of readings, and which providers delivered them. ' +
      'Codes are not interchangeable: hrv is SDNN in ms, hrv_rmssd is RMSSD in ms, and the two cannot be compared. Call this before get_metrics when unsure what exists.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    annotations: READ_ONLY,
  },
  {
    name: 'get_metrics',
    title: 'Readings over time',
    description:
      'Any kind of reading over a range, as CSV with a units line. Codes come from list_metrics. The nine pillar metrics (steps, exercise_min, resting_hr, hrv, vo2max, weight, body_fat, waist) and the nightly values sleep_min, sleep_deep_min, sleep_rem_min, sleep_awake_min, sleep_onset, sleep_wake (local HH:MM) are the defaults. ' +
      'Readings in a bucket are combined the way the kind says (steps add up, heart rate is averaged, weight is the latest). Empty cells mean no reading. ' +
      'source best (default) uses one source per metric per day, the one the user prefers; all gives a column per source; a provider name uses only that provider. ' +
      'computed_by hale (default) is calculated from the readings; provider shows the day values a provider computed itself (day bucket only). ' +
      'At most 2000 rows come back: the answer says when it was cut and how to narrow the request. Different kinds (hrv and hrv_rmssd) and different providers\' scores are not comparable.',
    inputSchema: {
      type: 'object',
      properties: {
        metrics: { type: 'array', items: { type: 'string' }, maxItems: 12, description: 'Metric codes. Defaults to the pillar metrics and nightly sleep values.' },
        bucket: { type: 'string', enum: ['raw', '5min', '15min', 'hour', 'day', 'week', 'month'], description: 'Size of a row. Default day. Use week or month for long ranges, hour or less for a single day.' },
        group: { type: 'string', enum: ['day', 'week', 'month'], description: 'Older name for bucket. For the pillar metrics, week and month give per-day averages.' },
        ...RANGE,
        source: { type: 'string', description: 'best (default), all, or the name of a provider.' },
        computed_by: { type: 'string', enum: ['hale', 'provider'], description: 'hale (default) or provider.' },
      },
      additionalProperties: false,
    },
    annotations: READ_ONLY,
  },
  {
    name: 'get_sleep',
    title: 'Nights of sleep',
    description:
      'One row per night: minutes asleep, deep, REM and awake, onset and wake (local time) as Hale works them out from the stage readings, nap_min for sleep in the daytime (part of the total as well), plus what a provider reported for that night and whether that report is final (it may still change when final is no). Default last 7 nights.',
    inputSchema: { type: 'object', properties: { days: RANGE.days, end: RANGE.end, from: RANGE.from, to: RANGE.to }, additionalProperties: false },
    annotations: READ_ONLY,
  },
  {
    name: 'get_workouts',
    title: 'Workouts',
    description:
      'Recorded workouts with date, type, duration in minutes and whether they count as strength training. With details: the source and the detail columns it sent (energy_kcal, distance_m in metres, avg_hr and max_hr in bpm, elevation_m), ' +
      'and what the heart rate readings inside the session show: average and maximum when the source sent none, minutes in the moderate zone (64 to 77% of maximum heart rate) and the vigorous zone (77% or more), and a heart rate curve of at most 60 points. ' +
      'With summary: statistics over the period instead of the sessions, per type the number of sessions, total minutes, distance and energy, the longest session and the highest average heart rate.',
    inputSchema: {
      type: 'object',
      properties: {
        days: { type: 'integer', minimum: 1, maximum: 1100, description: 'Number of days back from today. Default 14.' },
        details: { type: 'boolean', description: 'Add the source, the detail columns, the heart rate zones and the heart rate curve. Default false.' },
        summary: { type: 'boolean', description: 'Statistics per type over the period instead of the list of sessions. Default false.' },
      },
      additionalProperties: false,
    },
    annotations: READ_ONLY,
  },
  {
    name: 'get_sources',
    title: 'Where the data comes from',
    description:
      'The providers and devices that delivered data, when each last delivered and last succeeded, and whether a provider has gone quiet (nothing for two days, so its latest numbers may be old). Also the scores providers computed in the last days (readiness, sleep score); those are on each provider\'s own scale.',
    inputSchema: { type: 'object', properties: { days: RANGE.days, end: RANGE.end, from: RANGE.from, to: RANGE.to }, additionalProperties: false },
    annotations: READ_ONLY,
  },
  {
    name: 'get_events',
    title: 'Meals, the menstrual cycle and other events',
    description:
      'Things the user logged that are more than one number, as CSV with a details column (JSON, as the source sent it). category meal: a food entry with its nutrients. category menstrual_cycle: flow and the related entries, type is the kind (menstrual_flow, ovulation_test_result, ...). category sleep: a night as a provider summarised it. ' +
      'Without a category all are listed. Default last 30 days. At most 500 events and 256 KB of details come back, the newest first in line: the answer says when events were left out or details were cut, and how to get the rest.',
    inputSchema: {
      type: 'object',
      properties: {
        category: { type: 'string', description: 'meal, menstrual_cycle, sleep or another category a source sent. Defaults to all.' },
        days: RANGE.days,
        end: RANGE.end,
      },
      additionalProperties: false,
    },
    annotations: READ_ONLY,
  },
];

// get_metrics as it was before the archive: day values of the pillar metrics, with group for
// the per-day averages. Same call, same answer.
const isPillarCall = (a) =>
  a.bucket == null && a.from == null && a.to == null && a.computed_by == null && (a.source == null || a.source === 'best') &&
  (a.metrics == null || (Array.isArray(a.metrics) && a.metrics.length > 0 && a.metrics.every((m) => DAILY_METRICS.includes(m))));

export function callTool(db, name, args = {}) {
  if (name === 'get_longevity_briefing') {
    return buildBriefing(db, { date: args.date }).text;
  }
  if (name === 'list_metrics') return metricTypesText(db);
  if (name === 'get_metrics') {
    if (!isPillarCall(args)) return readingsText(db, args);
    const table = metricsTable(db, args);
    if (table.rows.length === 0) return `No data between ${table.from} and ${table.to}.`;
    const note = table.group === 'day' ? '' : ` (per-day averages by ${table.group})`;
    return `${table.from} to ${table.to}${note}\n${tableToCsv(table)}`;
  }
  if (name === 'get_sleep') return sleepText(db, args);
  if (name === 'get_workouts') {
    const to = today(db);
    const from = addDays(to, -(clampDays(args.days, 14) - 1));
    if (args.summary === true) return workoutStatsText(db, { from, to });
    const details = args.details === true;
    return workoutsText(details ? workoutsDetailed(db, from, to) : workouts(db, from, to), from, to, details);
  }
  if (name === 'get_sources') return sourcesText(db, args);
  if (name === 'get_events') return eventsText(db, { category: args.category, days: args.days, end: args.end });
  return undefined;
}

// Minimal stateless MCP server (Streamable HTTP, JSON responses).
function handleMessage(db, msg) {
  const isNotification = msg?.id === undefined || msg?.id === null;
  const reply = (result) => ({ jsonrpc: '2.0', id: msg.id, result });
  const fail = (code, message) => ({ jsonrpc: '2.0', id: msg?.id ?? null, error: { code, message } });

  // Responses sent by the client need no answer.
  if (msg && msg.jsonrpc === '2.0' && msg.method === undefined && ('result' in msg || 'error' in msg)) return null;
  if (!msg || msg.jsonrpc !== '2.0' || typeof msg.method !== 'string') return fail(-32600, 'Invalid Request');
  if (isNotification) return null;

  switch (msg.method) {
    case 'initialize': {
      const wanted = msg.params?.protocolVersion;
      return reply({
        protocolVersion: PROTOCOL_VERSIONS.includes(wanted) ? wanted : PROTOCOL_VERSIONS[0],
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: 'hale', title: 'Hale (Apple Health)', version: '1.0.0' },
        instructions: INSTRUCTIONS,
      });
    }
    case 'ping':
      return reply({});
    case 'tools/list':
      return reply({ tools: TOOLS });
    case 'tools/call': {
      const name = msg.params?.name;
      if (!TOOLS.some((t) => t.name === name)) return fail(-32602, `Unknown tool: ${name}`);
      try {
        return reply({ content: [{ type: 'text', text: callTool(db, name, msg.params?.arguments || {}) }], isError: false });
      } catch (err) {
        if (!(err instanceof RangeError)) throw err;
        return reply({ content: [{ type: 'text', text: err.message }], isError: true });
      }
    }
    case 'resources/list':
      return reply({ resources: [] });
    case 'prompts/list':
      return reply({ prompts: [] });
    default:
      return fail(-32601, `Method not found: ${msg.method}`);
  }
}

// Returns the JSON-RPC response body, or null when nothing has to be sent back.
export function handleMcp(db, body) {
  if (Array.isArray(body)) {
    if (body.length === 0) return { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Invalid Request' } };
    const out = body.map((m) => handleMessage(db, m)).filter(Boolean);
    return out.length ? out : null;
  }
  return handleMessage(db, body);
}
