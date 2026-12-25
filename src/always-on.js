// "Always on" for one agent: it gets the person's health context at the start of every chat,
// before they ask (context.js). How that is done depends on the app (public/always-on.js):
//   line  a chat app reads one line in the person's own instructions, which asks it to read
//         Olna first. Olna cannot see that line, so this is what the person told it.
//   key   a hook or plugin in an app on the person's computer fetches the context with a key
//         of its own. Turning it on makes that key; turning it off ends it.
// Kept in the person's settings, by the id of the agent. Those ids are never used twice.
//
// An agent that ran the setup guide (setup-guide.js) says so itself, and sends the version of
// the instructions it holds with its calls. That is kept next to how it is on:
//   version  the version of the standing instructions it holds
//   where    where it keeps them, in its own words ("custom instructions", "memory")
//   daily    it has a daily check the person agreed to; daily_at, when they did (dailyRunner)
//   by       'agent' when the agent said so, 'person' when the person flipped the switch
//   at       when that was said; seen, the last day a call carried the version
import { SETUP_VERSION } from '../public/setup.js';
import { CONTEXT_AREAS } from './context.js';

const KEY = 'always_on';
export const HOWS = ['line', 'key'];

function read(db) {
  try {
    const map = JSON.parse(db.getSetting(KEY, '{}'));
    return map && typeof map === 'object' && !Array.isArray(map) ? map : {};
  } catch {
    return {};
  }
}

// How it stands for each agent: { [grantId]: 'line' | 'key' }. A key that was revoked on its
// own (under Advanced) no longer counts.
export function alwaysOn(db, auth) {
  const keys = new Set(auth.listTokens().map((t) => t.id));
  return Object.fromEntries(Object.entries(read(db)).filter(([, v]) => v.how === 'line' || keys.has(v.token)).map(([id, v]) => [id, v.how]));
}

// The one agent that runs the daily check, { id, name }, or null. Two of them would message the
// person about the same thing, so of the connected agents that have a check it is the one the
// person said yes to last; the others are told to stay quiet (mcp.js). When it stops or is
// revoked, the one before it is next, by itself.
export function dailyRunner(db) {
  const map = read(db);
  const agreed = ({ id }) => map[id].daily_at ?? map[id].at ?? '';
  const [runner] = db.all('SELECT id, client_name AS name FROM oauth_grants')
    .filter(({ id }) => map[id]?.daily === true)
    .sort((a, b) => agreed(b).localeCompare(agreed(a)) || b.id - a.id);
  return runner ? { id: runner.id, name: words(runner.name, 60) } : null;
}

// What is known of each agent's setup, for the page: { [grantId]: { version, current, where,
// daily, by, at, seen } }. current says whether it holds the newest instructions; null when
// the agent never said which it holds. daily is true for the one that runs the daily check.
export function setupOf(db) {
  const runner = dailyRunner(db)?.id;
  return Object.fromEntries(Object.entries(read(db)).map(([id, v]) => [id, {
    version: v.version ?? null,
    current: v.version == null ? null : v.version === SETUP_VERSION,
    where: v.where ?? null,
    daily: Number(id) === runner,
    by: v.by ?? 'person',
    at: v.at ?? null,
    seen: v.seen ?? null,
  }]));
}

const VERSION_RE = /^\d{1,3}(\.\d{1,3}){0,2}$/;
const words = (text, most) => String(text ?? '').replace(/[\u0000-\u001f\u007f\u2028\u2029]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, most);

// The agent says its setup is done: it is on from now, by its own word. An agent that is on
// with a key stays on with that key; what it said is kept next to it. Throws RangeError.
//   said  { version, where, daily }; daily undefined leaves what was said before, and true
//         makes this the agent that runs the daily check
export function agentSetUp(db, grantId, said, { now = new Date() } = {}) {
  const version = String(said?.version ?? '');
  if (!VERSION_RE.test(version)) throw new RangeError('instructions_version is the version of the Olna instructions you saved, such as "1.0".');
  const map = read(db);
  const was = map[grantId] ?? { how: 'line' };
  map[grantId] = { ...was, version, where: words(said.where, 60) || was.where || null, daily: said.daily ?? was.daily ?? false, ...(said.daily ? { daily_at: now.toISOString() } : {}), by: 'agent', at: now.toISOString(), seen: now.toISOString().slice(0, 10) };
  db.setSetting(KEY, JSON.stringify(map));
  return map[grantId];
}

// A call carried the version of the instructions the agent holds: that it reads Olna by its
// instructions is now something Olna saw. Written once a day at most, and only for an agent
// that is on or says a version worth keeping; a wrong value is ignored, never an error.
export function versionSeen(db, grantId, version, { now = new Date() } = {}) {
  if (!VERSION_RE.test(String(version ?? ''))) return false;
  const map = read(db);
  const was = map[grantId];
  const day = now.toISOString().slice(0, 10);
  if (was && was.version === version && was.seen === day) return false;
  map[grantId] = was ? { ...was, version, seen: day } : { how: 'line', version, where: null, daily: false, by: 'agent', at: now.toISOString(), seen: day };
  db.setSetting(KEY, JSON.stringify(map));
  return true;
}

// Turns it off for an agent, and ends its key. Also called when the agent itself is revoked.
export function turnOff(db, auth, grantId) {
  const map = read(db);
  const was = map[grantId];
  if (!was) return false;
  if (was.how === 'key') auth.revokeToken(was.token);
  delete map[grantId];
  db.setSetting(KEY, JSON.stringify(map));
  return true;
}

// After the person changed what an agent may read: its key follows, so what they took away is
// gone there too. With nothing left of the context the key has no use, and it ends.
export function follow(db, auth, agent) {
  const now = read(db)[agent.id];
  if (now?.how !== 'key') return;
  const areas = CONTEXT_AREAS.filter((area) => agent.areas == null || agent.areas.includes(area));
  if (areas.length === 0) turnOff(db, auth, agent.id);
  else auth.limitToken(now.token, { areas });
}

// Turns it on. With how 'key' the answer holds the key, this one time. The key reads what the
// context is made of and the agent may read, and nothing else: the agent's own sign-in is for
// the rest.
//   agent  the agent as grants.list() gives it
export function turnOn(db, auth, agent, how) {
  if (!HOWS.includes(how)) throw new RangeError('how must be "line" or "key".');
  turnOff(db, auth, agent.id);
  const map = read(db);
  let made = null;
  if (how === 'key') {
    const areas = CONTEXT_AREAS.filter((area) => agent.areas == null || agent.areas.includes(area));
    if (areas.length === 0) throw new RangeError(`${agent.name} may read neither your briefing nor your profile, so there is nothing to give it at the start of a chat. Allow one of them under What it can read first.`);
    made = auth.createToken(`${agent.name.slice(0, 28)} · always on`, 'read', { areas });
    map[agent.id] = { how, token: made.id, by: 'person', at: new Date().toISOString() };
  } else {
    map[agent.id] = { how, by: 'person', at: new Date().toISOString() };
  }
  db.setSetting(KEY, JSON.stringify(map));
  return made ? { how, key: made.token } : { how };
}
