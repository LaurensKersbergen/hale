import { buildBriefing } from './briefing.js';
import { DAILY_METRICS } from './metrics.js';
import { clampDays, metricsTable, tableToCsv, today, validDay, workouts } from './query.js';
import { addDays } from './time.js';

const PROTOCOL_VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];

const INSTRUCTIONS =
  "Read-only access to the user's own Apple Health data, limited to the proven longevity pillars: sleep, daily movement, " +
  'aerobic exercise, strength training, cardiorespiratory fitness, recovery and body composition. ' +
  'Start with get_longevity_briefing: it already compares the data with the user\'s targets and names what to focus on today. ' +
  'Use get_metrics or get_workouts only when the user asks for detail or a longer trend. ' +
  'Keep advice short, concrete and limited to these pillars. This is personal health data: do not store or share it elsewhere.';

export const TOOLS = [
  {
    name: 'get_longevity_briefing',
    title: 'Longevity briefing',
    description:
      'Daily status of every longevity pillar against the user\'s targets, with the one or two actions that matter most today. ' +
      'Call this first for any question about health, training, sleep, recovery or what to do today.',
    inputSchema: {
      type: 'object',
      properties: { date: { type: 'string', description: 'Day to evaluate as YYYY-MM-DD. Defaults to today in the user\'s time zone.' } },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  {
    name: 'get_metrics',
    title: 'Health metrics over time',
    description:
      'Daily values (or weekly/monthly per-day averages) as CSV. Metrics: steps, exercise_min, resting_hr (bpm), hrv (ms SDNN), ' +
      'vo2max (ml/kg/min), weight (kg), body_fat (%), waist (cm), sleep_min, sleep_deep_min, sleep_rem_min, sleep_awake_min, ' +
      'sleep_onset and sleep_wake (local HH:MM). Empty cells mean no measurement that day.',
    inputSchema: {
      type: 'object',
      properties: {
        metrics: { type: 'array', items: { type: 'string', enum: DAILY_METRICS }, description: 'Metrics to include. Defaults to all.' },
        days: { type: 'integer', minimum: 1, maximum: 1100, description: 'Number of days back from the end date. Default 14.' },
        group: { type: 'string', enum: ['day', 'week', 'month'], description: 'Use week or month for long ranges. Default day.' },
        end: { type: 'string', description: 'Last day as YYYY-MM-DD. Defaults to today.' },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  {
    name: 'get_workouts',
    title: 'Workouts',
    description: 'Recorded workouts with date, type, duration and whether they count as strength training.',
    inputSchema: {
      type: 'object',
      properties: { days: { type: 'integer', minimum: 1, maximum: 1100, description: 'Number of days back from today. Default 14.' } },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
];

export function callTool(db, name, args = {}) {
  if (name === 'get_longevity_briefing') {
    if (args.date != null && !validDay(args.date)) throw new RangeError('date must be YYYY-MM-DD');
    return buildBriefing(db, { date: args.date }).text;
  }
  if (name === 'get_metrics') {
    const table = metricsTable(db, args);
    if (table.rows.length === 0) return `No data between ${table.from} and ${table.to}.`;
    const note = table.group === 'day' ? '' : ` (per-day averages by ${table.group})`;
    return `${table.from} to ${table.to}${note}\n${tableToCsv(table)}`;
  }
  if (name === 'get_workouts') {
    const to = today(db);
    const from = addDays(to, -(clampDays(args.days, 14) - 1));
    const list = workouts(db, from, to);
    if (list.length === 0) return `No workouts between ${from} and ${to}.`;
    return ['date,start,type,minutes,strength', ...list.map((w) => `${w.day},${w.start_time},${w.type},${w.minutes},${w.strength ? 'yes' : 'no'}`)].join('\n');
  }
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
        serverInfo: { name: 'vitals', title: 'Vitals (Apple Health)', version: '1.0.0' },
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
