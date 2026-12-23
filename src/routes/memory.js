// Routes of the memory (memory.js), for agents that do not speak MCP (custom GPT actions,
// scripts) and for the person's own page. The same rules as the MCP tools: reading needs the
// profile area, writing needs write:memory (permissions.js), and every write by an agent or a
// key goes in the activity log with what it takes to undo it.
//
//   GET    /api/memories                 search: q, kind, section, from, to, limit, history
//                                        (the person also: forgotten=1)
//   POST   /api/memories                 { text, kind, section, day, replaces }
//   DELETE /api/memories/:id             forget; the person may add ?permanently=1
//   POST   /api/memories/:id/restore     bring a forgotten memory back
import { FORGET_DAYS, MEMORY_MAX, TEXT_MAX, WRITES_PER_DAY, deleteMemory, forgetMemory, getMemory, measuredOn, remember, restoreMemory, searchMemories, shape, writeSummary, writerOf } from '../memory.js';
import { permissionsOf } from '../permissions.js';
import { validDay } from '../query.js';

const BODY = 64 * 1024;
const KIND = new Set(['fact', 'note']);

export async function handle(ctx) {
  const { req, res, url, path, method, send, need, identify, readJson, sameOrigin, HttpError, logWrite, settle } = ctx;
  const one = /^\/api\/memories\/(\d{1,12})(\/restore)?$/.exec(path);
  if (path !== '/api/memories' && !one) return false;

  if (method === 'GET' && path === '/api/memories') {
    const who = need(identify(req), 'read');
    const q = url.searchParams;
    const perm = permissionsOf(who);
    const kind = q.get('kind');
    if (kind != null && !KIND.has(kind)) throw new HttpError(400, 'kind must be fact or note.');
    for (const key of ['from', 'to']) if (q.get(key) != null && !validDay(q.get(key))) throw new HttpError(400, `${key} must be a date as YYYY-MM-DD.`);
    // What was forgotten is the person's to see and bring back, not an agent's.
    const forgotten = q.get('forgotten') === '1' && !who.token;
    const rows = searchMemories(who.db, {
      query: q.get('q') ?? q.get('query') ?? '',
      kind,
      section: q.get('section'),
      from: q.get('from'),
      to: q.get('to'),
      history: q.get('history') === '1' || q.get('history') === 'true',
      forgotten,
      limit: forgotten ? MEMORY_MAX : (q.get('limit') ?? 10),
    });
    const replaced = (id) => who.db.get('SELECT id FROM memories WHERE supersedes = ? AND forgotten_at IS NULL ORDER BY id DESC LIMIT 1', id)?.id ?? null;
    const memories = rows.map((row) => {
      const measured = row.kind === 'note' ? measuredOn(who.db, row.day, perm) : null;
      return { ...shape(row, { superseded: replaced(row.id) }), ...(measured ? { measured } : {}) };
    });
    return send(res, 200, { memories, limits: { text: TEXT_MAX, total: MEMORY_MAX, writes_per_day: WRITES_PER_DAY, forget_days: FORGET_DAYS } }), true;
  }

  if (method === 'GET') throw new HttpError(405, 'Read memories with GET /api/memories; one memory has no address of its own to read.');
  // Everything below writes.
  const who = need(identify(req), 'memory', null, { write: 'memory' });
  if (!who.token) sameOrigin(req);
  const by = writerOf(who);
  const fail = (err) => {
    if (err instanceof RangeError) throw new HttpError(err.status === 429 ? 429 : 400, err.message);
    throw err;
  };

  if (method === 'POST' && path === '/api/memories') {
    const body = await readJson(req, BODY);
    let made;
    try {
      made = remember(who.db, body, { by });
    } catch (err) {
      fail(err);
    }
    const { memory, duplicate, similar } = made;
    if (!duplicate) logWrite({ what: 'POST /api/memories', area: 'memory', summary: writeSummary('remember', memory), undo: { op: 'remember', memory: memory.id } });
    return send(res, duplicate ? 200 : 201, { ok: true, duplicate, memory: shape(memory), ...(similar ? { similar: shape(similar) } : {}) }), true;
  }

  if (!one) throw new HttpError(404, 'Not found.');
  const id = Number(one[1]);
  // Without a body to read these wait here for a send that is being stored (app.js settle).
  if (method === 'DELETE' || method === 'POST') await settle();
  if (method === 'DELETE' && !one[2]) {
    if (url.searchParams.get('permanently') === '1') {
      // At once and for good is the person's call only: an agent's forget can always be undone.
      if (who.token) throw new HttpError(403, 'Only the user can remove a memory for good. An agent forgets it, and the user can bring it back for 30 days.');
      if (!deleteMemory(who.db, id)) throw new HttpError(404, `There is no memory ${id}.`);
      return send(res, 200, { ok: true, removed: id }), true;
    }
    let done;
    try {
      done = forgetMemory(who.db, id, { by });
    } catch (err) {
      if (!getMemory(who.db, id)) throw new HttpError(404, err.message);
      fail(err);
    }
    logWrite({ what: `DELETE /api/memories/${id}`, area: 'memory', summary: writeSummary('forget', done.memory), undo: { op: 'forget', memory: id } });
    return send(res, 200, { ok: true, memory: shape(done.memory), ...(done.back ? { counts_again: shape(done.back) } : {}) }), true;
  }
  if (method === 'POST' && one[2]) {
    let done;
    try {
      done = restoreMemory(who.db, id, { by });
    } catch (err) {
      if (!getMemory(who.db, id)) throw new HttpError(404, err.message);
      fail(err);
    }
    logWrite({ what: `POST /api/memories/${id}/restore`, area: 'memory', summary: writeSummary('restore', done.memory), undo: { op: 'restore', memory: id } });
    return send(res, 200, { ok: true, memory: shape(done.memory) }), true;
  }
  throw new HttpError(405, 'Use GET or POST on /api/memories, DELETE on /api/memories/<id>, and POST on /api/memories/<id>/restore.');
}
