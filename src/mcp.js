import { buildBriefing } from './briefing.js';
import { DAILY_METRICS } from './metrics.js';
import { MAX_DAYS, requestedDay, today, workouts } from './query.js';
import { eventsText, metricTypesText, pillarText, range, readingsText, sleepText, sourcesText, workoutsText } from './read.js';
import { workoutStatsText, workoutsDetailed } from './workouts.js';

// Versions that begin with an initialize handshake, and the one that has none: there every
// request carries its version and the client's capabilities in _meta.
const PROTOCOL_VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];
const STATELESS_VERSION = '2026-07-28';
const SUPPORTED_VERSIONS = [STATELESS_VERSION, ...PROTOCOL_VERSIONS];
const META = 'io.modelcontextprotocol/';
// The list of tools changes with a new version of the server only.
const CACHE = { ttlMs: 60 * 60 * 1000, cacheScope: 'private' };

const INSTRUCTIONS =
  "Read-only access to the user's own health data. " +
  'Start with get_longevity_briefing: it already compares the data with the user\'s targets and names what to focus on today. ' +
  'The rest of the archive is there when the user asks for detail or a trend: list_metrics shows which kinds of readings exist, ' +
  'get_metrics reads any of them, get_sleep shows nights and naps, get_workouts sessions (with heart rate zones, or statistics over a period), get_events meals and the menstrual cycle when the user logs them, get_sources who delivered the data and whether it is current. ' +
  'Different kinds are not comparable even when they sound alike (hrv is SDNN, hrv_rmssd is RMSSD). ' +
  'So that the user hears the same number everywhere: call a kind by its name (Resting heart rate, not resting_hr), with its unit, rounded as given. ' +
  'For how a kind is doing, give its headline number and say what it covers (last night, a 7-day average, a total of the last 7 days, or the latest value); do not work out another average. HRV and resting heart rate are measured during sleep and counted on the day of waking up; judge them only against the usual range that is given with them. Resting heart rate is the average during sleep, so it can differ from the one in Apple Health. There is no recovery score: do not make one up. One day is one day: say which. ' +
  'Targets for a week are held against the last 7 days, not the calendar week. Write sleep as 6h15, not as 375 min. The minutes of a workout are its length; only exercise minutes count for the cardio target. ' +
  'Keep advice short and concrete. This is personal health data: do not store or share it elsewhere.';

// Every tool that reads a period takes the same four.
const RANGE = {
  days: { type: 'integer', minimum: 1, maximum: MAX_DAYS, description: 'Number of days, counted back from the last day. Not together with from.' },
  from: { type: 'string', description: 'First day as YYYY-MM-DD, instead of days. Up to 10 years before the last day.' },
  to: { type: 'string', description: 'Last day as YYYY-MM-DD. Defaults to today.' },
  end: { type: 'string', description: 'Another name for to.' },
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
      'The kinds of readings stored, as CSV: code, name (what to call it), unit, agg (how readings add up to a day: sum, avg, max, min, last), category, first and last day, number of readings, which providers delivered them, and headline: the number that stands for the kind now, with the period it covers. ' +
      'Codes are not interchangeable: hrv is SDNN in ms, hrv_rmssd is RMSSD in ms, and the two cannot be compared. Call this before get_metrics when unsure what exists.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    annotations: READ_ONLY,
  },
  {
    name: 'get_metrics',
    title: 'Readings over time',
    description:
      'Any kind of reading over a range, as CSV with a units line. Codes come from list_metrics. Without metrics you get the pillar metrics (steps, exercise_min, resting_hr, hrv, hrv_rmssd, vo2max, weight, body_fat, waist), the nightly values (sleep_min, sleep_deep_min, sleep_rem_min, sleep_awake_min, and sleep_onset and sleep_wake as local HH:MM) and the active minutes counted from heart rate (intensity_min, of which intensity_vigorous_min). ' +
      'Readings in a bucket are combined the way the kind says: steps add up, so a week or month is a total; heart rate is averaged; weight is the latest. Empty cells mean no reading. Under a table that reaches today are the headline numbers, the same as in the briefing: give those for how someone is doing, and the rows for a day or a trend. ' +
      'source best (default) uses one source per metric per day, the one the user prefers; all gives a column per source; a provider name uses only that provider. ' +
      'computed_by hale (default) is calculated from the readings; provider shows the day values a provider computed itself (day bucket only). ' +
      'A long answer is cut to what fits: it then says so and how to go on. Different kinds (hrv and hrv_rmssd) and different providers\' scores are not comparable.',
    inputSchema: {
      type: 'object',
      properties: {
        metrics: { type: 'array', items: { type: 'string' }, maxItems: 12, description: 'Metric codes. Defaults to the pillar metrics and nightly sleep values.' },
        bucket: { type: 'string', enum: ['raw', '5min', '15min', 'hour', 'day', 'week', 'month'], description: 'Size of a row. Default day. Use week or month for long ranges, hour or less for a single day.' },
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
      'One row per night: night_min, the minutes asleep that night, sleep_min, the same with naps, deep, REM and awake, onset and wake (local time) as Olna works them out from the stage readings, nap_min for sleep in the daytime, plus what a provider reported for that night and whether that report is final (it may still change when final is no). Default last 7 nights.',
    inputSchema: { type: 'object', properties: { ...RANGE }, additionalProperties: false },
    annotations: READ_ONLY,
  },
  {
    name: 'get_workouts',
    title: 'Workouts',
    description:
      'Recorded workouts with date, type, duration in minutes and whether they count as strength training. With details: the source and the detail columns it sent (energy_kcal, distance_m in metres, avg_hr and max_hr in bpm, elevation_m), ' +
      'and what the heart rate readings inside the session show: average and maximum when the source sent none, minutes in the moderate zone (64 to 77% of maximum heart rate) and the vigorous zone (77% or more), and a heart rate curve of at most 60 points. ' +
      'With summary: statistics over the period instead of the sessions, per type the number of sessions, total minutes, distance and energy, the longest session and the highest average heart rate; details is then ignored. Default last 14 days.',
    inputSchema: {
      type: 'object',
      properties: {
        ...RANGE,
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
    inputSchema: { type: 'object', properties: { ...RANGE }, additionalProperties: false },
    annotations: READ_ONLY,
  },
  {
    name: 'get_events',
    title: 'Meals, the menstrual cycle and other events',
    description:
      'Things the user logged that are more than one number, as CSV with a details column (JSON, as the source sent it). category meal: a food entry with its nutrients. category menstrual_cycle: flow and the related entries, type is the kind (menstrual_flow, ovulation_test_result, ...). category sleep: a night as a provider summarised it. ' +
      'Without a category all are listed, oldest first. Default last 30 days. When they do not all fit, the newest are kept and long details are cut: the answer says so and how to get the rest.',
    inputSchema: {
      type: 'object',
      properties: {
        category: { type: 'string', description: 'meal, menstrual_cycle, sleep or another category a source sent. Defaults to all.' },
        ...RANGE,
      },
      additionalProperties: false,
    },
    annotations: READ_ONLY,
  },
];

// Arguments a tool still understands but no longer lists: get_metrics had group before bucket.
const UNLISTED = { get_metrics: { group: { type: 'string', enum: ['day', 'week', 'month'] } } };

// The arguments of a call as the tool expects them, or a RangeError the model can act on. An
// argument that is quietly ignored gives a confident answer to another question: the last two
// weeks for someone who asked about November. A number or a yes/no that arrives as text is
// taken for what it is.
export function readArguments(tool, given) {
  if (given == null) return {};
  if (typeof given !== 'object' || Array.isArray(given)) throw new RangeError('arguments must be an object with the arguments by name.');
  const listed = tool.inputSchema.properties;
  const known = { ...listed, ...UNLISTED[tool.name] };
  const args = {};
  for (const [name, value] of Object.entries(given)) {
    const spec = Object.hasOwn(known, name) ? known[name] : null;
    if (!spec) {
      const takes = Object.keys(listed);
      throw new RangeError(`${tool.name} has no argument "${name}". ${takes.length ? `It takes: ${takes.join(', ')}.` : 'It takes no arguments.'}`);
    }
    if (value == null || value === '') continue;
    args[name] = readValue(name, spec, value);
  }
  return listed.days ? oneRange(args) : args;
}

function readValue(name, spec, value) {
  if (spec.type === 'integer') {
    const n = typeof value === 'string' && /^\d{1,9}$/.test(value.trim()) ? Number(value) : value;
    if (!Number.isInteger(n) || n < spec.minimum || n > spec.maximum) {
      throw new RangeError(`${name} must be a whole number from ${spec.minimum} to ${spec.maximum}.${name === 'days' ? ' For a longer or an exact period use from and to (YYYY-MM-DD).' : ''}`);
    }
    return n;
  }
  if (spec.type === 'boolean') {
    if (value === true || value === 'true') return true;
    if (value === false || value === 'false') return false;
    throw new RangeError(`${name} must be true or false.`);
  }
  if (spec.type === 'array') {
    const list = typeof value === 'string' ? value.split(',').map((v) => v.trim()).filter(Boolean) : value;
    if (!Array.isArray(list) || list.some((v) => typeof v !== 'string')) throw new RangeError(`${name} must be a list of metric codes, such as ["steps", "hrv"].`);
    return list;
  }
  if (typeof value !== 'string') throw new RangeError(`${name} must be text.`);
  if (spec.enum && !spec.enum.includes(value)) throw new RangeError(`${name} must be one of ${spec.enum.join(', ')}`);
  return value;
}

// end and to are the same day under two names, and a first day and a number of days are two
// ways to say where a period starts.
function oneRange({ end, to, ...args }) {
  if (end && to && end !== to) throw new RangeError('end and to both name the last day. Send one of them.');
  if (args.from && args.days) throw new RangeError('from and days both say where the period starts. Send from and to, or days and to.');
  const last = end ?? to;
  return { ...args, ...(last ? (args.from ? { to: last } : { end: last }) : {}) };
}

// get_metrics as it was before the archive: day values of the pillar metrics, with group for
// the per-day averages. Same call, same answer.
const isPillarCall = (a) =>
  a.bucket == null && a.from == null && a.to == null && a.computed_by == null && (a.source == null || a.source === 'best') &&
  (a.metrics == null || (Array.isArray(a.metrics) && a.metrics.length > 0 && a.metrics.every((m) => DAILY_METRICS.includes(m))));

export function callTool(db, name, args = {}) {
  if (name === 'get_longevity_briefing') {
    const now = today(db);
    if (requestedDay(db, args.date, 'date') > now) throw new RangeError(`${args.date} has not happened yet: today is ${now} in the user's time zone. Leave date out for today.`);
    return buildBriefing(db, { date: args.date }).text;
  }
  if (name === 'list_metrics') return metricTypesText(db);
  if (name === 'get_metrics') return isPillarCall(args) ? pillarText(db, args) : readingsText(db, args);
  if (name === 'get_sleep') return sleepText(db, args);
  if (name === 'get_workouts') {
    const { from, to } = range(db, args, 14);
    if (args.summary === true) return workoutStatsText(db, { from, to });
    const details = args.details === true;
    return workoutsText(details ? workoutsDetailed(db, from, to) : workouts(db, from, to), from, to, details);
  }
  if (name === 'get_sources') return sourcesText(db, args);
  if (name === 'get_events') return eventsText(db, args);
  return undefined;
}

const serverInfo = (version) => ({ name: 'hale', title: 'Olna (Apple Health)', version });
const rpcError = (id, code, message, data) => ({ jsonrpc: '2.0', id: id ?? null, error: { code, message, ...(data ? { data } : {}) } });

// The result of tools/call, or null when there is no such tool.
function toolResult(db, params) {
  const tool = TOOLS.find((t) => t.name === params?.name);
  if (!tool) return null;
  try {
    return { content: [{ type: 'text', text: callTool(db, tool.name, readArguments(tool, params.arguments)) }], isError: false };
  } catch (err) {
    if (!(err instanceof RangeError)) throw err;
    return { content: [{ type: 'text', text: err.message }], isError: true };
  }
}

// Minimal stateless MCP server (Streamable HTTP, JSON responses).
function handleMessage(db, msg, version) {
  const isNotification = msg?.id === undefined || msg?.id === null;
  const reply = (result) => ({ jsonrpc: '2.0', id: msg.id, result });
  const fail = (code, message) => rpcError(msg?.id, code, message);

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
        serverInfo: serverInfo(version),
        instructions: INSTRUCTIONS,
      });
    }
    case 'ping':
      return reply({});
    case 'tools/list':
      return reply({ tools: TOOLS });
    case 'tools/call': {
      const result = toolResult(db, msg.params);
      return result ? reply(result) : fail(-32602, `Unknown tool: ${msg.params?.name}`);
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
export function handleMcp(db, body, { version = '' } = {}) {
  if (Array.isArray(body)) {
    if (body.length === 0) return rpcError(null, -32600, 'Invalid Request');
    const out = body.map((m) => handleMessage(db, m, version)).filter(Boolean);
    return out.length ? out : null;
  }
  return handleMessage(db, body, version);
}

// A header value that is not plain text travels as =?base64?...?=.
function headerText(value) {
  const encoded = /^=\?base64\?(.*)\?=$/.exec(value ?? '');
  return encoded ? Buffer.from(encoded[1], 'base64').toString('utf8') : value;
}

// A request of version 2026-07-28: what it says about itself is checked first, against the
// headers that repeat it, so that a proxy that reads the headers and this server never see
// two different requests.
function answerStateless(db, msg, headers, version) {
  const fail = (status, code, message, data) => ({ status, body: rpcError(msg?.id, code, message, data) });
  if (!msg || Array.isArray(msg) || msg.jsonrpc !== '2.0' || typeof msg.method !== 'string') return fail(400, -32600, 'Invalid Request: send one JSON-RPC request.');
  if (msg.id === undefined || msg.id === null) return { status: 202, body: null };

  const meta = msg.params?._meta;
  const asked = meta?.[`${META}protocolVersion`];
  if (typeof asked !== 'string') return fail(400, -32602, `Invalid params: _meta needs ${META}protocolVersion.`);
  const repeated = [['MCP-Protocol-Version', asked], ['Mcp-Method', msg.method], ...(msg.method === 'tools/call' ? [['Mcp-Name', msg.params.name]] : [])];
  for (const [name, value] of repeated) {
    const sent = headers[name.toLowerCase()];
    if (sent === undefined) return fail(400, -32020, `Header mismatch: the ${name} header is missing.`);
    if ((name === 'Mcp-Name' ? headerText(sent) : sent) !== value) return fail(400, -32020, `Header mismatch: the ${name} header does not match the body.`);
  }
  if (asked !== STATELESS_VERSION) return fail(400, -32022, 'Unsupported protocol version', { supported: SUPPORTED_VERSIONS, requested: asked });
  const can = meta[`${META}clientCapabilities`];
  if (!can || typeof can !== 'object' || Array.isArray(can)) return fail(400, -32602, `Invalid params: _meta needs ${META}clientCapabilities.`);

  const reply = (result) => ({ status: 200, body: { jsonrpc: '2.0', id: msg.id, result: { resultType: 'complete', ...result, _meta: { [`${META}serverInfo`]: serverInfo(version) } } } });
  if (msg.method === 'server/discover') return reply({ supportedVersions: SUPPORTED_VERSIONS, capabilities: { tools: {} }, instructions: INSTRUCTIONS, ...CACHE });
  if (msg.method === 'tools/list') return reply({ tools: TOOLS, ...CACHE });
  if (msg.method === 'tools/call') {
    const result = toolResult(db, msg.params);
    return result ? reply(result) : fail(200, -32602, `Unknown tool: ${msg.params.name}`);
  }
  return fail(404, -32601, `Method not found: ${msg.method}`);
}

// The answer to one POST: { status, body }, body null when there is nothing to say. Which
// kind of client is asking shows in the request itself: the version in _meta, or in the
// MCP-Protocol-Version header. Clients from before that header send neither.
export function answerMcp(db, body, headers = {}, { version = '' } = {}) {
  const inBody = body?.params?._meta?.[`${META}protocolVersion`];
  const inHeader = headers['mcp-protocol-version'];
  if (inBody !== undefined || inHeader === STATELESS_VERSION) return answerStateless(db, body, headers, version);
  if (inHeader !== undefined && !PROTOCOL_VERSIONS.includes(inHeader)) {
    return { status: 400, body: rpcError(body?.id, -32022, 'Unsupported protocol version', { supported: SUPPORTED_VERSIONS, requested: inHeader }) };
  }
  const out = handleMcp(db, body, { version });
  return { status: out == null ? 202 : 200, body: out };
}
