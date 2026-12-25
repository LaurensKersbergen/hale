// Routes of this part of Hale. Called for every request that the core routes did not answer.
// Return true after sending a response, false to let the next handler look at the request.
//
// ctx: { req, res, url, path, method, db, auth, secrets, send, need, identify, readJson,
//        sameOrigin, baseUrl, HttpError, hold, startJob, listJobs, owner }
//   db and auth are those of the person the request comes from.
//   startJob and listJobs are the ones from jobs.js, for that person's jobs only.
//   need(identify(req), 'read' | 'write' | 'owner') throws 401/403 unless the caller has that access.
//     A read key limited to a few kinds of data is refused unless a third argument says what
//     the request reads ({ sleep }, { workouts } or { metrics }) and its list allows that.
//     An agent or agent key is refused unless it may read the area of the address
//     (ROUTE_AREAS in permissions.js). An address that reads needs an area there: without
//     one it is refused to every agent and key. Each such request goes in the activity log.
//   send(res, status, body, headers) answers with JSON (or a string as given).
import { events, metricTypes, readings, sleepNights, sourcesReport } from '../read.js';
import { callTool } from '../mcp.js';
import { workoutDetail, workoutStats, workoutStatsText } from '../workouts.js';
import { forgetSource, retentionDays, retentionStatus, retentionSteps, unconfirmedNote } from '../retention.js';
import { listPriorities, replacePriorities } from '../priorities.js';
import { listSwitches, newSwitch, setSwitches } from '../switches.js';
import { today } from '../query.js';
import { recomputeFor } from '../aggregate.js';
import { getProfile, maxHeartRate, setProfile } from '../intensity.js';
import * as written from '../profile.js';
import { updateSection, writeSummary, writerOf } from '../memory.js';

// A profile of 8,000 characters fits many times over, also when every one is escaped.
const PROFILE_BODY = 256 * 1024;

// The query string as arguments for the same functions the MCP tools call.
function args(url) {
  const a = Object.fromEntries(url.searchParams);
  if (a.metrics != null) a.metrics = a.metrics.split(',').map((s) => s.trim()).filter(Boolean);
  return a;
}

// What these routes answer with format=text, as { text }: the words of the matching MCP tool, for
// the same query as the JSON answer. group is an old name for bucket here; get_metrics takes it
// for averages, so it is passed on as what this route means by it.
const TEXT = {
  '/api/readings': (db, a) => callTool(db, 'get_metrics', { ...a, bucket: a.bucket ?? a.group }),
  '/api/sleep': (db, a) => callTool(db, 'get_sleep', a),
  '/api/events': (db, a) => callTool(db, 'get_events', a),
  '/api/workouts/stats': workoutStatsText,
};

export async function handle(ctx) {
  const { req, res, url, path, method, db, send, need, identify, readJson, sameOrigin, HttpError, startJob, listJobs } = ctx;

  if (method === 'GET' && ['/api/metric-types', '/api/readings', '/api/sleep', '/api/sources', '/api/events', '/api/workouts/stats', '/api/workouts/detail'].includes(path)) {
    // A read key limited to a few kinds of data reads nights here, and nothing else.
    need(identify(req), 'read', path === '/api/sleep' ? { sleep: true } : null);
    if (url.searchParams.get('format') === 'text' && Object.hasOwn(TEXT, path)) return send(res, 200, { text: TEXT[path](db, args(url)) }), true;
    if (path === '/api/events') return send(res, 200, events(db, args(url))), true;
    if (path === '/api/workouts/stats') return send(res, 200, workoutStats(db, args(url))), true;
    if (path === '/api/workouts/detail') {
      const found = workoutDetail(db, { start: url.searchParams.get('start'), type: url.searchParams.get('type') });
      if (!found) throw new HttpError(404, 'There is no such workout. /api/workouts lists the ones that exist.');
      return send(res, 200, found), true;
    }
    if (path === '/api/metric-types') return send(res, 200, { metrics: metricTypes(db) }), true;
    if (path === '/api/readings') return send(res, 200, readings(db, args(url))), true;
    if (path === '/api/sleep') return send(res, 200, sleepNights(db, args(url))), true;
    return send(res, 200, sourcesReport(db, args(url))), true;
  }

  if (path === '/api/priorities' && (method === 'GET' || method === 'PUT')) {
    need(identify(req), 'owner');
    if (method === 'GET') return send(res, 200, { priorities: listPriorities(db) }), true;
    sameOrigin(req);
    const body = await readJson(req);
    // The whole list replaces the old one. Day values that more than one source reported are
    // worked out again, because the source that counts may have changed.
    const metrics = replacePriorities(db, Array.isArray(body) ? body : body?.priorities);
    const recomputed = recomputeFor(db, metrics);
    return send(res, 200, { ok: true, priorities: listPriorities(db), recomputed_days: recomputed }), true;
  }
  // Switching device (switches.js). POST is the whole action: the device counts first, what was
  // usual starts again from that day, and the answer holds how it was, so it can be put back.
  // PUT replaces the list, which is how a switch is removed or undone.
  if (path === '/api/switches' && ['GET', 'POST', 'PUT'].includes(method)) {
    need(identify(req), 'owner');
    if (method === 'GET') return send(res, 200, { switches: listSwitches(db) }), true;
    sameOrigin(req);
    const body = await readJson(req);
    try {
      if (method === 'PUT') return send(res, 200, { ok: true, switches: setSwitches(db, body?.switches, { today: today(db) }) }), true;
      const before = { switches: listSwitches(db), priorities: listPriorities(db) };
      const next = newSwitch(db, body ?? {}, { today: today(db) });
      setSwitches(db, next.switches, { today: today(db) });
      const recomputed = recomputeFor(db, replacePriorities(db, next.priorities));
      return send(res, 200, { ok: true, switched: next.made, switches: listSwitches(db), priorities: listPriorities(db), recomputed_days: recomputed, before }), true;
    } catch (err) {
      if (err instanceof RangeError) throw new HttpError(400, err.message);
      throw err;
    }
  }
  // The profile: what the person wrote about themselves for every agent (sections, see
  // profile.js), and what a calculation needs to know about them: a birth year or a maximum
  // heart rate for the heart rate zones, and where exercise minutes are counted from.
  // Every agent with read access reads it. A key limited to a few kinds of data does not:
  // need refuses it, as on every route that does not say what it reads. Only the person writes.
  if (path === '/api/profile' && (method === 'GET' || method === 'PUT')) {
    const caller = identify(req);
    // An agent or a key allowed to remember may change the text of the sections too, each
    // change logged with what it takes to undo it. The numbers stay the person's.
    if (method === 'PUT' && caller.token) {
      need(caller, 'memory', null, { write: 'memory' });
      const body = await readJson(req, PROFILE_BODY);
      if (body == null || typeof body !== 'object' || Array.isArray(body)) throw new HttpError(400, 'Send an object: { "sections": { "goals": "..." } }.');
      const { sections, ...numbers } = body;
      if (Object.keys(numbers).length) throw new HttpError(403, 'An agent changes the text of the profile (sections) only. Birth year, maximum heart rate and where exercise minutes come from are for the user to set.');
      const by = writerOf(caller);
      // Everything is checked before anything is saved.
      const changes = written.checkProfile(db, sections);
      for (const [section, text] of Object.entries(changes)) {
        const done = updateSection(db, section, text, { by });
        if (!done.unchanged) ctx.logWrite({ what: 'PUT /api/profile', area: 'memory', summary: writeSummary('profile', { section }), undo: { op: 'profile', section, before: done.before } });
      }
      return send(res, 200, written.getProfile(db)), true;
    }
    need(caller, method === 'GET' ? 'read' : 'owner');
    // Counting years of heart rate again takes a while, so it runs after the answer.
    let recount = null;
    if (method === 'PUT') {
      sameOrigin(req);
      const body = await readJson(req, PROFILE_BODY);
      if (body == null || typeof body !== 'object' || Array.isArray(body)) throw new HttpError(400, 'Send an object: { "sections": { "goals": "..." } }, or birth_year, max_hr and exercise_minutes_from.');
      const { sections, ...numbers } = body;
      // Everything is checked before anything is saved, so a refused request changes nothing.
      if (sections !== undefined) written.checkProfile(db, sections);
      if (Object.keys(numbers).length) setProfile(db, numbers, { later: (steps) => (recount = startJob('count active minutes again', steps)) });
      if (sections !== undefined) written.setProfile(db, sections);
    }
    const numbers = getProfile(db);
    return send(res, 200, { ...numbers, max_hr_used: maxHeartRate(numbers, new Date().toISOString().slice(0, 10)), ...written.getProfile(db), ...(recount ? { recounting: true } : {}) }), true;
  }
  // Acts on retention_days now instead of waiting for the daily run. It works in slices, so
  // other requests are answered in between; this one answers when it is done.
  if (method === 'POST' && path === '/api/retention/apply') {
    need(identify(req), 'owner');
    sameOrigin(req);
    if (retentionDays(db) == null) return send(res, 200, { ok: true, applied: false, message: unconfirmedNote(db) ?? 'Everything is kept: no retention is set, so nothing was removed.', retention: retentionStatus(db) }), true;
    const job = await startJob('apply retention', retentionSteps(db)).finished;
    if (job.status !== 'done') throw new HttpError(500, `Retention stopped halfway: ${job.error}`);
    return send(res, 200, { ok: true, applied: true, retention: retentionStatus(db) }), true;
  }
  // Removes everything one provider delivered, or one device of it. The body goes with a
  // DELETE because the provider's name is not something to put in a URL that gets logged.
  if (method === 'DELETE' && path === '/api/sources/data') {
    need(identify(req), 'owner');
    sameOrigin(req);
    const body = await readJson(req);
    return send(res, 200, forgetSource(db, { provider: body?.provider, source_id: body?.source_id ?? null })), true;
  }
  if (method === 'GET' && path === '/api/jobs') {
    need(identify(req), 'owner');
    return send(res, 200, { jobs: listJobs() }), true;
  }
  return false;
}
