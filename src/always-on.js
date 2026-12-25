// "Always on" for one agent: it gets the person's health context at the start of every chat,
// before they ask (context.js). How that is done depends on the app (public/always-on.js):
//   line  a chat app reads one line in the person's own instructions, which asks it to read
//         Olna first. Olna cannot see that line, so this is what the person told it.
//   key   a hook or plugin in an app on the person's computer fetches the context with a key
//         of its own. Turning it on makes that key; turning it off ends it.
// Kept in the person's settings, by the id of the agent. Those ids are never used twice.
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
    map[agent.id] = { how, token: made.id };
  } else {
    map[agent.id] = { how };
  }
  db.setSetting(KEY, JSON.stringify(map));
  return made ? { how, key: made.token } : { how };
}
