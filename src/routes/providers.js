// Routes of this part of Hale. Called for every request that the core routes did not answer.
// Return true after sending a response, false to let the next handler look at the request.
//
// ctx: { req, res, url, path, method, db, auth, secrets, send, need, identify, readJson,
//        sameOrigin, baseUrl, HttpError, hold, startJob, listJobs, owner }
//   db and auth are those of the person the request comes from.
//   need(identify(req), 'read' | 'write' | 'owner') throws 401/403 unless the caller has that access.
//   send(res, status, body, headers) answers with JSON (or a string as given).
//
// Here: the accounts Hale fetches from itself. Today that is one, Fitbit through the Google
// Health API (src/providers/google-health.js).
//   GET    /api/providers                         owner   the connections and how they are doing
//   POST   /api/providers/google-health/connect   owner   the address at Google to open
//   GET    /api/providers/google-health/callback  anyone  where Google sends the browser back
//   POST   /api/providers/google-health/sync      owner   fetch now
//   DELETE /api/providers/google-health           owner   revoke and forget
import { PROVIDER, ProviderError, completeConnect, consentUrl, disconnect, listConnections, stateOwner, syncGoogleHealth } from '../providers/google-health.js';

const BASE = `/api/providers/${PROVIDER}`;

const escapeHtml = (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

// A page without styles or scripts: the content security policy allows neither inline.
const page = (title, text) =>
  `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${escapeHtml(title)}</title></head><body><h1>${escapeHtml(title)}</h1><p>${escapeHtml(text)}</p></body></html>`;

const HTML = { 'Content-Type': 'text/html; charset=utf-8' };

export async function handle(ctx) {
  const { req, res, url, path, method, secrets, send, need, identify, sameOrigin, baseUrl, HttpError } = ctx;
  if (path !== '/api/providers' && !path.startsWith(BASE)) return false;

  // Google sends the browser here without Hale's credentials; the single-use state is what
  // proves the request belongs to a consent the owner started. On a server with several
  // people the state also says who started it, and the sign-in is stored for that person.
  if (method === 'GET' && path === `${BASE}/callback`) {
    if (!secrets) return send(res, 503, page('Fitbit is not connected', 'This server has no master key to store credentials with.'), HTML), true;
    const denied = url.searchParams.get('error');
    if (denied) return send(res, 400, page('Fitbit is not connected', `Google answered "${denied}". Nothing was stored. Run "node hale connect fitbit" to try again.`), HTML), true;
    const state = url.searchParams.get('state');
    const held = ctx.multi ? ctx.acquireById(stateOwner(state)) : { db: ctx.db, release() {} };
    if (!held) return send(res, 400, page('Fitbit is not connected', 'This sign-in link is not valid any more (it works once, for ten minutes). Run "node hale connect fitbit" again.'), HTML), true;
    const { db } = held;
    let fetching = false;
    try {
      const result = await completeConnect({ db, secrets, baseUrl: baseUrl(req), code: url.searchParams.get('code'), state });
      // The first fetch covers years and takes a while, so it runs after the page is sent.
      if (result.linked) {
        fetching = true;
        syncGoogleHealth({ db, secrets, cause: 'connect' }).catch(() => {}).finally(held.release);
      }
      const text = result.linked
        ? `Hale now fetches from ${result.account || 'your Google account'} every hour. The first fetch has started and brings in your history. You can close this page.`
        : 'Hale stored the sign-in, but this Google account is not linked to Google Health yet. Open the Google Health app on your phone, sign in and finish the setup, then run "node hale fetch fitbit".';
      send(res, 200, page('Fitbit is connected', text), HTML);
    } catch (err) {
      if (!(err instanceof ProviderError)) throw err;
      send(res, err.status >= 400 && err.status < 500 ? 400 : 502, page('Fitbit is not connected', err.message), HTML);
    } finally {
      if (!fetching) held.release();
    }
    return true;
  }

  const { db } = need(identify(req), 'owner');
  if (method !== 'GET') sameOrigin(req);
  if (!secrets) throw new HttpError(503, 'This server has no master key, so it cannot store credentials for a provider.');

  if (method === 'GET' && path === '/api/providers') {
    return send(res, 200, { providers: listConnections(db) }), true;
  }

  if (method === 'POST' && path === `${BASE}/connect`) {
    try {
      const base = baseUrl(req);
      return send(res, 200, { ok: true, url: consentUrl({ baseUrl: base, owner: ctx.owner }), redirect_uri: `${base}${BASE}/callback`, expires_in: 600 }), true;
    } catch (err) {
      if (err instanceof ProviderError) throw new HttpError(400, err.message);
      throw err;
    }
  }

  if (method === 'POST' && path === `${BASE}/sync`) {
    const result = await ctx.hold(syncGoogleHealth({ db, secrets, cause: 'manual' }));
    if (result.skipped === 'not connected') throw new HttpError(404, 'Fitbit is not connected. Run: node hale connect fitbit');
    if (result.skipped) throw new HttpError(409, 'A fetch is already running. Its result shows up in: node hale providers');
    // A failed fetch is an answer, not a broken server: the caller gets the reason.
    return send(res, result.ok ? 200 : 502, result), true;
  }

  if (method === 'DELETE' && path === BASE) {
    const result = await disconnect({ db, secrets });
    if (!result.ok) throw new HttpError(404, 'Fitbit is not connected.');
    return send(res, 200, result), true;
  }

  return false;
}
