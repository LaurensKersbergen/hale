// What an agent may do to set Olna up for the person (mcp.js): change the targets, the birth
// year and the maximum heart rate (write:settings), and look at what is connected and what
// agents did (read area sources). Nothing here makes or shows a key, connects or removes a
// source, changes what another agent may do, invites anyone or deletes data: those stay with
// the person, on the page and in the terminal.
import { listActivity } from './activity.js';
import { TARGET_LIMITS, getTargets, setTargets } from './briefing.js';
import { PROFILE_LIMITS, getProfile as getNumbers, setProfile as setNumbers } from './intensity.js';
import { checkLimits } from './memory.js';
import { areasText, grantedAreas, grantedWrites, writesText } from './permissions.js';

const TARGET_NAMES = {
  sleep_hours: 'sleep, hours a night',
  steps: 'steps a day',
  aerobic_min_week: 'exercise, minutes a week',
  strength_days_week: 'strength training, days a week',
};
const BODY_NAMES = { birth_year: 'birth year', max_hr: 'maximum heart rate (bpm)' };
const show = (values, names) => Object.keys(names).map((k) => `${names[k]} ${values[k] ?? 'not set'}`).join(', ');

// set_targets: the targets the briefing measures against. Only those given change.
export function changeTargets(db, args, { by, now = Date.now() / 1000 } = {}) {
  const given = Object.keys(TARGET_LIMITS).filter((k) => args[k] != null);
  if (given.length === 0) throw new RangeError(`Give at least one target: ${Object.keys(TARGET_LIMITS).join(', ')}.`);
  checkLimits(db, by, { now });
  const before = getTargets(db);
  const after = setTargets(db, Object.fromEntries(given.map((k) => [k, args[k]])));
  if (given.every((k) => before[k] === after[k])) return { text: `The targets already are: ${show(after, TARGET_NAMES)}. Nothing was changed.`, undo: null, summary: 'targets unchanged' };
  return {
    text: `Saved. The targets now are: ${show(after, TARGET_NAMES)}. The briefing measures against them from now on; the user can undo this in Olna.`,
    undo: { op: 'targets', before: Object.fromEntries(Object.keys(TARGET_LIMITS).map((k) => [k, before[k]])) },
    summary: `targets ${given.join(', ')}`,
  };
}

// set_body: birth year and maximum heart rate, which set the heart rate zones. Changing either
// counts active minutes again (intensity.js): in slices through later when it is given.
export function changeBody(db, args, { by, now = Date.now() / 1000, later = null } = {}) {
  const given = Object.keys(PROFILE_LIMITS).filter((k) => k in args);
  if (given.length === 0) throw new RangeError('Give birth_year, max_hr or both.');
  checkLimits(db, by, { now });
  const before = getNumbers(db);
  const after = setNumbers(db, Object.fromEntries(given.map((k) => [k, args[k]])), { later });
  if (given.every((k) => before[k] === after[k])) return { text: `Already saved: ${show(after, BODY_NAMES)}. Nothing was changed.`, undo: null, summary: 'body unchanged' };
  return {
    text: `Saved: ${show(after, BODY_NAMES)}. Olna counts the heart rate zones again with it, which can take a minute; the user can undo this in Olna.`,
    undo: { op: 'body', before: { birth_year: before.birth_year ?? null, max_hr: before.max_hr ?? null } },
    summary: `body ${given.join(', ')}`,
  };
}

// A name an app gave itself, or the person gave a key, goes into another agent's context: one
// short line, so it cannot pass for a heading or a line from Olna.
const nameOf = (name) => String(name ?? '').replace(/[\u0000-\u001f\u007f\u2028\u2029]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80) || '(unnamed)';

const ago = (epoch, now) => {
  if (!epoch) return 'never';
  const h = Math.max(0, Math.round((now - epoch) / 3600));
  return h < 1 ? 'within the hour' : h < 48 ? `${h} h ago` : `${Math.round(h / 24)} days ago`;
};
const list = (json) => {
  try {
    const value = JSON.parse(json);
    return Array.isArray(value) ? value : null;
  } catch {
    return null;
  }
};

// list_connections: what sends data in, which agents and keys read it and what each may do,
// and the providers Olna fetches from. Names and dates only: no key, token, hash or account.
export function connectionsText(db, { now = Date.now() / 1000 } = {}) {
  const tokens = db.all('SELECT id, name, scope, created, last_used, limited_to, areas, writes FROM tokens ORDER BY id');
  const grants = db.all('SELECT id, client_name AS name, created, last_used, scope FROM oauth_grants ORDER BY id');
  const providers = db.all('SELECT provider, status, connected, last_synced, last_error FROM connections ORDER BY provider');
  const may = (areas, writes) => `reads ${areasText(areas)}${writes?.length ? `, may ${writesText(writes)}` : ''}`;
  const out = ['What is connected to Olna. The user manages all of it in Olna, under Connections; an agent cannot add, change or remove a connection.', ''];
  const senders = tokens.filter((t) => t.scope === 'write');
  out.push('## Sending data in', '');
  if (senders.length === 0 && providers.length === 0) out.push('Nothing yet. The user pairs the Olna iPhone app in Olna (Connections › iPhone › Pair), or runs node hale pair.');
  for (const t of senders) out.push(`- ${nameOf(t.name)}: phone or script, last sent ${ago(t.last_used, now)}`);
  for (const p of providers) out.push(`- ${p.provider}: ${p.status === 'active' ? 'connected' : p.status}, last fetched ${ago(p.last_synced, now)}${p.last_error ? ', last fetch failed' : ''}`);
  out.push('', '## Agents and keys that read', '');
  const readers = [
    ...grants.map((g) => `- ${nameOf(g.name)} (agent a${g.id}, signed in): ${may(grantedAreas(g.scope), grantedWrites(g.scope))}; last used ${ago(g.last_used, now)}`),
    ...tokens.filter((t) => t.scope === 'read').map((t) => (t.limited_to
      ? `- ${nameOf(t.name)} (key ${t.id}, for a website): reads ${list(t.limited_to)?.join(', ') ?? 'nothing'} only; last used ${ago(t.last_used, now)}`
      : `- ${nameOf(t.name)} (key ${t.id}): ${may(t.areas == null ? null : list(t.areas) ?? [], list(t.writes) ?? [])}; last used ${ago(t.last_used, now)}`)),
  ];
  out.push(...(readers.length ? readers : ['None.']));
  return out.join('\n');
}

// get_activity: the newest lines of what agents and keys read and changed. Who, when, what
// was asked for and whether it was allowed: never an answer or a saved text.
export function activityText(db, { who = null, limit = 30 } = {}) {
  // A key's number can be given again once the newest key is revoked: its lines start when it was made.
  const key = who && !who.startsWith('a') ? db.get('SELECT created FROM tokens WHERE id = ?', Number(who)) : null;
  const entries = listActivity(db, { who, since: key?.created ?? null, limit: Math.min(Math.max(limit, 1), 100) });
  if (entries.length === 0) return who ? `Nothing from ${who} in the activity log.` : 'The activity log is empty: no agent or key has read anything yet.';
  const lines = entries.map((e) => {
    const when = new Date(e.at * 1000).toISOString().slice(0, 16).replace('T', ' ');
    const outcome = e.write ? (e.undone ? 'changed, since undone' : 'changed') : e.outcome;
    return `- ${when} UTC · ${nameOf(e.who.name)} (${e.who.id}) · ${e.how} ${e.what}${e.summary ? ` · ${e.summary}` : ''} · ${outcome}`;
  });
  return [`The ${entries.length} newest lines of Olna's activity log, newest first. The user can undo a change in Olna, under Connections › Activity.`, '', ...lines].join('\n');
}

