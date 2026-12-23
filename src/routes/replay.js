// Routes of this part of Hale. Called for every request that the core routes did not answer.
// Return true after sending a response, false to let the next handler look at the request.
//
// ctx: { req, res, url, path, method, db, auth, secrets, send, need, identify, readJson,
//        sameOrigin, baseUrl, HttpError, hold, startJob, listJobs, owner }
//   db and auth are those of the person the request comes from.
//   need(identify(req), 'read' | 'write' | 'owner') throws 401/403 unless the caller has that access.
//   send(res, status, body, headers) answers with JSON (or a string as given).
import { replay, rawSummary, dayStart } from '../replay.js';

export async function handle(ctx) {
  const { path, method, db, send, need, identify, readJson, sameOrigin, req, res, HttpError } = ctx;

  // What is stored. Owner only: the payloads are everything a source ever sent.
  if (method === 'GET' && path === '/api/raw') {
    need(identify(req), 'owner');
    send(res, 200, rawSummary(db));
    return true;
  }

  if (method === 'POST' && path === '/api/replay') {
    need(identify(req), 'owner');
    sameOrigin(req);
    const body = await readJson(req);
    for (const key of ['since', 'until']) {
      if (body[key] != null && dayStart(body[key]) == null) throw new HttpError(400, `${key} must be a date like 2026-12-04.`);
    }
    if (body.provider != null && typeof body.provider !== 'string') throw new HttpError(400, 'provider must be a name.');
    send(res, 200, { ok: true, ...(await ctx.hold(replay(db, { provider: body.provider, since: body.since, until: body.until, store: ctx.storeIn(db) }))) });
    return true;
  }

  return false;
}
