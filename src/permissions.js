// What an agent or a key may read. One list of areas for every way in: the MCP tools, the
// REST API and the briefing as plain text. The person decides per agent and per key, when
// they approve it and at any time after.
//
// Where it is kept, in the person's own database:
//   an agent that signed in   oauth_grants.scope, as an OAuth scope: "read" is everything,
//                             "read:sleep read:workouts" is those two areas
//   an agent key              tokens.areas, a JSON list; NULL is everything
//   a key for a website       tokens.limited_to (auth.js). It keeps its own, narrower rules:
//                             REST only, and metric codes one by one
// Everything that was connected before areas existed has NULL or "read", and so keeps
// reading everything.
//
// On a request, who.token.areas is the list of areas an agent or agent key may read, or null
// for everything. permissionsOf(who) turns any caller into one answer for the checks below.
//
// Writing is separate from reading, and never part of "everything": an agent writes only
// what the person allowed it to write by name (WRITE_AREAS). In a grant that is a scope such
// as "write:memory" next to the read scopes; for an agent key it is tokens.writes, a JSON list
// (NULL is nothing). A grant or a key from before writing existed has neither, so it keeps
// reading what it read and writes nothing. A key for a website and a send key never write.

export const AREAS = ['briefing', 'profile', 'sleep', 'workouts', 'readings', 'events', 'sources'];

// What the person reads next to each box (name, detail), and in a list of what an agent may
// read (short).
export const AREA_TEXT = {
  briefing: { name: 'Briefing', short: 'briefing', detail: 'Where you stand on the four pillars today, and what to focus on' },
  profile: { name: 'Profile', short: 'profile', detail: 'What you wrote about yourself for every assistant, with your targets, birth year and maximum heart rate' },
  sleep: { name: 'Sleep', short: 'sleep', detail: 'Nights and naps, with stages, bedtime and wake-up' },
  workouts: { name: 'Workouts', short: 'workouts', detail: 'Sessions with their heart rate, distance and energy' },
  readings: { name: 'Readings', short: 'readings', detail: 'Steps, heart rate, HRV, weight and every other kind of measurement' },
  events: { name: 'Meals, the menstrual cycle and pregnancy', short: 'events (meals, cycle, pregnancy)', detail: 'Food you logged, and the cycle log with periods, ovulation, contraception and pregnancy' },
  sources: { name: 'Sources', short: 'sources', detail: 'Which devices and apps sent data, and when; which agents and keys are connected, and what they read or changed' },
};

// The areas a new agent gets unless the person ticks more. Meals, the cycle and pregnancy
// say the most about a person, so an agent reads them only when the person says so.
export const DEFAULT_AREAS = AREAS.filter((area) => area !== 'events');

// What an agent can be allowed to write. memory: remember facts and notes for the person,
// forget them, and change the text of the profile (memory.js). settings: the targets, birth
// year and maximum heart rate, so an agent can set Olna up for the person. Neither reaches
// keys, connections, other agents' permissions, people or the health data itself. Every write
// is in the activity log with what it takes to undo it.
export const WRITE_AREAS = ['memory', 'settings'];
export const WRITE_TEXT = {
  memory: {
    name: 'Remember for you',
    short: 'remember',
    detail: 'Save what you tell it (goals, conditions, medication, how you felt) and keep your profile up to date. Every agent you connect reads it. You can see and undo every change.',
  },
  settings: {
    name: 'Change your settings',
    short: 'change your settings',
    detail: 'Set your targets, birth year and maximum heart rate. It cannot connect or remove anything, make keys or delete data. You can see and undo every change.',
  },
};
// Ticked on the approval screen for an agent that asks for nothing in particular, as in
// Supermemory: agents remember by default. The person sees the box and can untick it.
// Settings are never ticked by themselves: an agent asks for them when it needs them.
export const DEFAULT_WRITES = ['memory'];

export const SCOPE_ALL = 'read';
export const writeScope = (area) => `write:${area}`;
export const SCOPES = [SCOPE_ALL, ...AREAS.map((area) => `read:${area}`), ...WRITE_AREAS.map(writeScope)];

// Which areas each MCP tool reads. A tool is offered when any of its areas is allowed;
// get_metrics then reads only the codes of the allowed areas (areaOfCode).
export const TOOL_AREAS = {
  get_longevity_briefing: ['briefing'],
  get_profile: ['profile'],
  list_metrics: ['readings'],
  get_metrics: ['readings', 'sleep'],
  get_sleep: ['sleep'],
  get_workouts: ['workouts'],
  get_events: ['events'],
  get_sources: ['sources'],
  // What agents and the person saved (memory.js) is part of the profile.
  recall: ['profile'],
  // What is connected and what agents did: where the data comes from and who reads it. No
  // key, token or account address is in either.
  list_connections: ['sources'],
  get_activity: ['sources'],
  // Setting Olna up with the agent (setup-guide.js): for whoever gets the health context.
  get_setup_guide: ['briefing', 'profile'],
  complete_setup: ['briefing', 'profile'],
};

// The tools that write, and what each one writes. A tool that writes is offered only to a
// caller that may write that (mayUseTool).
export const TOOL_WRITES = {
  remember: 'memory',
  forget: 'memory',
  update_profile: 'memory',
  set_targets: 'settings',
  set_body: 'settings',
};

// Which areas each MCP resource and prompt reads (mcp.js). Like a tool, one is offered when any
// of its areas is allowed, and then holds only what the caller may read.
export const RESOURCE_AREAS = {
  'olna://context': ['briefing', 'profile'],
  'olna://profile': ['profile'],
  'olna://briefing/today': ['briefing'],
  // The template olna://briefing/{date}.
  'olna://briefing/': ['briefing'],
};
export const PROMPT_AREAS = {
  health_check_in: ['briefing', 'profile'],
  plan_today: ['briefing'],
  review_week: ['briefing'],
  // Setting Olna up and keeping the profile current start from what is saved already.
  set_up_olna: ['profile'],
  update_my_profile: ['profile'],
};

// Which areas each address an agent can read answers from. The paths are those after /api/v1
// is made /api. An address that reads and is not here is refused to every key and agent.
export const ROUTE_AREAS = {
  '/api/briefing': ['briefing'],
  '/api/profile': ['profile'],
  '/api/memories': ['profile'],
  // The health context (context.js): the briefing and the profile, each only when allowed.
  '/api/context': ['briefing', 'profile'],
  '/api/sleep': ['sleep'],
  '/api/workouts': ['workouts'],
  '/api/workouts/stats': ['workouts'],
  '/api/workouts/detail': ['workouts'],
  '/api/metrics': ['readings', 'sleep'],
  '/api/readings': ['readings', 'sleep'],
  '/api/metric-types': ['readings'],
  '/api/events': ['events'],
  '/api/sources': ['sources'],
  // The briefing as plain text, for whatever opens the MCP address or an agent link.
  '/mcp': ['briefing'],
};
// The addresses that read kinds of readings by their code (?metrics=).
export const CODE_ROUTES = ['/api/metrics', '/api/readings'];

// sleep and the day values worked out from it (sleep_min, sleep_onset, ...) are sleep; every
// other kind of reading is a reading.
export const areaOfCode = (code) => {
  const c = String(code).toLowerCase();
  return c === 'sleep' || c.startsWith('sleep_') ? 'sleep' : 'readings';
};

// --- reading lists ------------------------------------------------------------------------

// A list the person gave (on the page, in the API or in the terminal): an array or "a,b,c".
// "all" or null is everything, including areas added later. Answers the areas in their usual
// order, or null for everything. Throws an Error that says what is wrong.
export function checkAreas(input) {
  if (input == null || input === 'all' || (Array.isArray(input) && input.length === 1 && input[0] === 'all')) return null;
  const items = typeof input === 'string' ? input.split(',') : input;
  if (!Array.isArray(items)) throw new Error(`areas must be a list, such as ["sleep", "workouts"], or "all". The areas are: ${AREAS.join(', ')}.`);
  const clean = new Set(items.map((x) => (typeof x === 'string' ? x.trim().toLowerCase() : '')).filter(Boolean));
  if (clean.size === 0) throw new Error(`Choose at least one area: ${AREAS.join(', ')}. To stop an agent reading anything, revoke it.`);
  const wrong = [...clean].find((x) => !AREAS.includes(x));
  if (wrong) throw new Error(`"${wrong.slice(0, 40)}" is not an area. The areas are: ${AREAS.join(', ')}.`);
  return AREAS.filter((area) => clean.has(area));
}

// A list of what may be written, as the person gave it: ["memory"], "memory" or "none".
// Answers the write areas in their usual order; an empty list is nothing.
export function checkWrites(input) {
  if (input == null || input === 'none' || input === '') return [];
  const items = typeof input === 'string' ? input.split(',') : input;
  if (!Array.isArray(items)) throw new Error(`writes must be a list, such as ["memory"], or "none". What can be written: ${WRITE_AREAS.join(', ')}.`);
  const clean = new Set(items.map((x) => (typeof x === 'string' ? x.trim().toLowerCase().replace(/^write:/, '') : '')).filter(Boolean));
  clean.delete('none');
  const wrong = [...clean].find((x) => !WRITE_AREAS.includes(x));
  if (wrong) throw new Error(`"${wrong.slice(0, 40)}" is not something an agent can write. What can be written: ${WRITE_AREAS.join(', ')}.`);
  return WRITE_AREAS.filter((area) => clean.has(area));
}

// A list from the approval screen or the API that holds both: read areas as they are, and
// what may be written as write:<area>. Answers { areas, writes }; writes is undefined when the
// list names nothing to write and whether to change it is left to the caller.
export function splitChoices(input) {
  const items = typeof input === 'string' ? input.split(',') : input;
  if (!Array.isArray(items)) return { areas: checkAreas(input), writes: undefined };
  const isWrite = (x) => typeof x === 'string' && /^\s*write:/i.test(x);
  const writes = items.filter(isWrite);
  return { areas: checkAreas(items.filter((x) => !isWrite(x))), writes: writes.length ? checkWrites(writes) : undefined };
}

// The OAuth scope for a list of areas: "read" for everything, otherwise one read:<area> each,
// and one write:<area> for each thing it may write.
export const scopeOf = (areas, writes = []) =>
  [areas == null ? SCOPE_ALL : areas.map((area) => `read:${area}`).join(' '), ...(writes ?? []).map(writeScope)].filter(Boolean).join(' ');

// What a client asked for in its scope. Values this server does not know are left out, as
// OAuth allows; null when the request names no area at all (no scope, or only "read").
export function requestedAreas(scope) {
  const parts = typeof scope === 'string' ? scope.split(/\s+/).filter(Boolean) : [];
  if (parts.includes(SCOPE_ALL)) return null;
  const asked = new Set(parts.filter((p) => p.startsWith('read:')).map((p) => p.slice(5)));
  const areas = AREAS.filter((area) => asked.has(area));
  return areas.length ? areas : null;
}

// What a client asked to write: the write areas its scope names, an empty list when it names
// read areas and nothing to write (it wants to read only), or null when it names no area at
// all and the approval screen proposes what it proposes to every new agent.
export function requestedWrites(scope) {
  const parts = typeof scope === 'string' ? scope.split(/\s+/).filter(Boolean) : [];
  const writes = WRITE_AREAS.filter((area) => parts.includes(writeScope(area)));
  if (writes.length) return writes;
  return requestedAreas(scope) == null ? null : [];
}

// The boxes for writing ticked by themselves: what the client asked for, or the defaults.
export const proposedWrites = (requested) => (requested ?? DEFAULT_WRITES).filter((area) => DEFAULT_WRITES.includes(area));

// What a stored grant may read: null for everything. A scope that cannot be read gives
// nothing rather than everything.
export function grantedAreas(scope) {
  const parts = typeof scope === 'string' ? scope.split(/\s+/).filter(Boolean) : [];
  if (parts.includes(SCOPE_ALL)) return null;
  return AREAS.filter((area) => parts.includes(`read:${area}`));
}

// What a stored grant may write. Only what it names: "read" is everything to read and
// nothing to write.
export function grantedWrites(scope) {
  const parts = typeof scope === 'string' ? scope.split(/\s+/).filter(Boolean) : [];
  return WRITE_AREAS.filter((area) => parts.includes(writeScope(area)));
}

// The boxes ticked when a person is asked: what the client asked for, or everything, but
// never meals, the cycle and pregnancy on their own.
export const proposedAreas = (requested) => (requested ?? AREAS).filter((area) => DEFAULT_AREAS.includes(area));

// The boxes as they start when the person approved another agent before: the same as for the
// newest of those, so every agent ends up reading the same. Only boxes that are ticked by
// themselves follow it. Meals, the cycle and pregnancy, and changing settings, stay unticked
// whatever the other agent may do: the person ticks those for each agent.
//   grants    the person's agents as grants.list() gives them, oldest first
//   clientId  the app that asks now; its own earlier approval is a step-up, not an example
// Answers { name, areas, writes, more } or null. more: what the other agent may do that is
// not carried over, in words.
export function sameAsLast(grants, clientId, { requested = null, requestedWrites = null } = {}) {
  const last = (grants ?? []).filter((g) => g.client_id !== clientId).at(-1);
  if (!last) return null;
  const held = last.areas ?? AREAS;
  const areas = proposedAreas(requested).filter((area) => held.includes(area));
  if (areas.length === 0) return null;
  const writes = proposedWrites(requestedWrites).filter((area) => (last.writes ?? []).includes(area));
  const more = [
    ...(requested ?? AREAS).filter((area) => !DEFAULT_AREAS.includes(area) && held.includes(area)).map((area) => AREA_TEXT[area].name.replace(/^./, (c) => c.toLowerCase())),
    ...(requestedWrites ?? WRITE_AREAS).filter((area) => !DEFAULT_WRITES.includes(area) && (last.writes ?? []).includes(area)).map((area) => WRITE_TEXT[area].short),
  ];
  return { name: last.name, areas, writes, more };
}

// The areas with their names, for a page that shows the boxes.
export const areaList = () => AREAS.map((area) => ({ area, ...AREA_TEXT[area] }));
// What can be written, with its name. Its box is named write:<area>, next to the read areas.
export const writeList = () => WRITE_AREAS.map((area) => ({ area: writeScope(area), write: true, ...WRITE_TEXT[area] }));

// "remember" in plain words, or "nothing".
export function writesText(writes) {
  const names = (writes ?? []).filter((area) => Object.hasOwn(WRITE_TEXT, area)).map((area) => WRITE_TEXT[area].short);
  return names.length ? names.join(' and ') : 'nothing';
}

// "sleep, workouts and readings" in plain words, or "everything".
export function areasText(areas) {
  if (areas == null || AREAS.every((area) => areas.includes(area))) return 'everything';
  const names = areas.filter((area) => Object.hasOwn(AREA_TEXT, area)).map((area) => AREA_TEXT[area].short);
  if (names.length === 0) return 'nothing';
  return names.length === 1 ? names[0] : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`;
}

// --- checking a caller -------------------------------------------------------------------

const NOTHING = Object.freeze(new Set());
const PERSON = Object.freeze({ all: true, areas: new Set(AREAS), codes: null, website: false, writes: new Set(WRITE_AREAS), person: true });

// What a caller may read and write:
//   { all, areas: Set of areas, codes: null | the metric codes a website key may read, website,
//     writes: Set of what it may write, person: true for the person themselves }
// The person themselves (a session without a key) reads and writes everything. A key or an
// agent that was never limited reads everything, and writes only what it was allowed.
export function permissionsOf(who) {
  const token = who?.token;
  if (!token) return PERSON;
  if (token.limited_to) {
    const list = token.limited_to;
    const codes = list.filter((x) => x !== 'sleep' && x !== 'workouts');
    const areas = new Set(list.filter((x) => x === 'sleep' || x === 'workouts'));
    if (codes.length) areas.add('readings');
    return { all: false, areas, codes, website: true, writes: NOTHING, person: false };
  }
  // Only a key or an agent that reads can be allowed to write; a send key never is.
  const writes = token.scope === 'read' && Array.isArray(token.writes) ? new Set(token.writes.filter((w) => WRITE_AREAS.includes(w))) : NOTHING;
  if (token.areas == null) return { all: true, areas: new Set(AREAS), codes: null, website: false, writes, person: false };
  return { all: false, areas: new Set(token.areas), codes: null, website: false, writes, person: false };
}

export const mayRead = (perm, area) => perm.all || perm.areas.has(area);
export const mayWrite = (perm, area) => Boolean(perm.writes?.has(area));

// One kind of reading, by its code. A website key reads the codes on its list, and the sleep
// values when sleep is on it; anyone else reads the codes of the areas they may read.
export function mayReadCode(perm, code) {
  if (perm.all) return true;
  if (perm.website) return perm.codes.includes(code) || (areaOfCode(code) === 'sleep' && perm.areas.has('sleep'));
  return perm.areas.has(areaOfCode(code));
}

// Unknown tools are refused: a tool without an area is never offered (test/permissions.test.js).
export const mayUseTool = (perm, name) =>
  Object.hasOwn(TOOL_WRITES, name) ? mayWrite(perm, TOOL_WRITES[name]) : Object.hasOwn(TOOL_AREAS, name) && TOOL_AREAS[name].some((area) => mayRead(perm, area));

// The areas a tool or address is about, for the activity log: the first one allowed, or the first.
export function areaFor(areas, perm) {
  if (!areas || areas.length === 0) return null;
  return areas.find((area) => mayRead(perm, area)) ?? areas[0];
}

// What an agent is told when it reaches for what it may not read. It says who decides and where.
export function refusal(areas, { codes = null } = {}) {
  const what = codes?.length ? codes.join(', ') : areasText(areas);
  return `Not allowed: the user has not let this agent read ${what}. The user can change what it may read in Olna, under Connections.`;
}

// The same for writing.
export function writeRefusal(area) {
  return `Not allowed: the user has not let this agent ${WRITE_TEXT[area]?.short ?? 'write'} in Olna. The user can allow it in Olna, under Connections.`;
}

// The scope a caller would need for a tool it may not use: write:<area>, or read:<area> for
// the first area of a tool that reads.
export function scopeForTool(name) {
  if (Object.hasOwn(TOOL_WRITES, name)) return writeScope(TOOL_WRITES[name]);
  const areas = TOOL_AREAS[name];
  return areas?.length ? `read:${areas[0]}` : null;
}

// A list of scopes, such as "read:sleep write:memory", as { areas, writes }; "read" is every area.
export function scopeParts(scope) {
  const parts = new Set((typeof scope === 'string' ? scope : (scope ?? []).join(' ')).split(/\s+/).filter(Boolean));
  const areas = parts.has(SCOPE_ALL) ? [...AREAS] : AREAS.filter((area) => parts.has(`read:${area}`));
  return { areas, writes: WRITE_AREAS.filter((area) => parts.has(writeScope(area))) };
}

// What a caller holds now, as scopes: "read" when it reads everything.
export function scopesOf(perm) {
  return [...(perm.all ? [SCOPE_ALL] : AREAS.filter((area) => perm.areas.has(area)).map((area) => `read:${area}`)), ...WRITE_AREAS.filter((area) => perm.writes?.has(area)).map(writeScope)];
}
