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
//   GET    /api/providers/google-health/start     owner   a link that opens Google from the browser
//                                                         the person is signed in with
//   GET    /api/providers/google-health/callback  the same person, in the same browser
//                                                         where Google sends the browser back
//   POST   /api/providers/google-health/sync      owner   fetch now
//   DELETE /api/providers/google-health           owner   revoke and forget
import { randomBytes } from 'node:crypto';
import { safeEqual, sha256 } from '../auth.js';
import { escape as escapeHtml } from '../markdown.js';
import { PROVIDER, ProviderError, completeConnect, consentUrl, disconnect, dropState, listConnections, stateInfo, syncGoogleHealth } from '../providers/google-health.js';

const BASE = `/api/providers/${PROVIDER}`;


// A page without scripts or inline styles: the content security policy allows neither. It
// uses the stylesheet of the web page, so it looks like the rest of Olna.
// head and more are HTML made here, never text from a request.
const page = (title, text, { head = '', more = '' } = {}) =>
  `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover"><meta name="color-scheme" content="light dark">${head}<title>${escapeHtml(title)} · Olna</title><link rel="icon" href="/icon.svg" type="image/svg+xml"><link rel="stylesheet" href="/style.css"></head><body><main class="doc"><p class="doc-nav"><a href="/">Olna</a></p><h1>${escapeHtml(title)}</h1><p>${escapeHtml(text)}</p>${more}</main></body></html>`;

const HTML = { 'Content-Type': 'text/html; charset=utf-8' };

// A consent belongs to the browser that started it. That browser gets a random value in a
// cookie, and the state remembers the hash of it. Lax, so the cookie comes along when Google
// sends the browser back; a page of someone else cannot read or set it.
const BIND_COOKIE = 'hale_connect';
const bindCookie = (value, maxAge, secure) => `${BIND_COOKIE}=${value}; HttpOnly; SameSite=Lax; Path=${BASE}; Max-Age=${maxAge}${secure ? '; Secure' : ''}`;
const readCookie = (req, name) => new RegExp(`(?:^|;\\s*)${name}=([^;]+)`).exec(req.headers.cookie || '')?.[1];

export async function handle(ctx) {
  const { req, res, url, path, method, secrets, send, need, identify, sameOrigin, baseUrl, HttpError } = ctx;
  if (path !== '/api/providers' && !path.startsWith(BASE)) return false;

  const secure = () => baseUrl(req).startsWith('https://');
  // Starts a consent for the caller: the address at Google, and the cookie that ties the
  // consent to this browser.
  const begin = () => {
    const bind = randomBytes(32).toString('base64url');
    const base = baseUrl(req);
    return { base, url: consentUrl({ baseUrl: base, owner: ctx.owner, bind: sha256(bind) }), cookie: bindCookie(bind, 600, secure()) };
  };

  // The link "node hale connect fitbit" prints. The terminal cannot hand a cookie to the
  // browser, so the consent starts here, in the browser where the person is signed in.
  if (method === 'GET' && path === `${BASE}/start`) {
    if (!identify(req).owner) return send(res, 401, page('Sign in to Olna first', 'Open Olna in this browser and sign in. Then open this link again.'), HTML), true;
    if (!secrets) return send(res, 503, page('Fitbit is not connected', 'This server has no master key to store credentials with.'), HTML), true;
    // Nothing is fetched for someone who has not agreed to the storing of their health data.
    if (ctx.consentNeeded()) return send(res, 403, page('Fitbit is not connected', ctx.consentFirst), HTML), true;
    try {
      const started = begin();
      return send(res, 302, null, { Location: started.url, 'Set-Cookie': started.cookie }), true;
    } catch (err) {
      if (!(err instanceof ProviderError)) throw err;
      return send(res, 400, page('Fitbit is not connected', err.message), HTML), true;
    }
  }

  // Google sends the browser back here. Three things must fit before anything is stored: the
  // single-use state, the cookie of the browser that started the consent, and the session of
  // the person who started it. A link that was started by one person and finished by another
  // connects nothing.
  if (method === 'GET' && path === `${BASE}/callback`) {
    if (!secrets) return send(res, 503, page('Fitbit is not connected', 'This server has no master key to store credentials with.'), HTML), true;
    const denied = url.searchParams.get('error');
    if (denied) return send(res, 400, page('Fitbit is not connected', `Google answered "${denied}". Nothing was stored. To try again, open Olna and connect Fitbit under Connections.`), HTML), true;
    const state = url.searchParams.get('state');
    const info = stateInfo(state);
    if (!info) return send(res, 400, page('Fitbit is not connected', 'This sign-in link is not valid any more (it works once, for ten minutes). Open Olna and connect Fitbit again under Connections.'), HTML), true;
    const refuse = (text) => {
      dropState(state);
      send(res, 403, page('Fitbit is not connected', text), { ...HTML, 'Set-Cookie': bindCookie('', 0, secure()) });
      return true;
    };
    const bind = readCookie(req, BIND_COOKIE);
    if (!info.bind || !bind || !safeEqual(sha256(bind), info.bind)) {
      return refuse('This sign-in was started in another browser, or by someone else. Nothing was connected. Start again from the browser where you are signed in to Olna.');
    }
    const who = identify(req);
    if (!who.owner || (ctx.multi && who.user?.id !== info.owner)) {
      // The session cookie does not travel with a browser that comes from another site. One
      // step inside this site and it does: the same address once more, marked so it happens once.
      if (!url.searchParams.has('again')) {
        const next = new URL(url.pathname + url.search, 'http://local');
        next.searchParams.set('again', '1');
        const href = escapeHtml(next.pathname + next.search);
        return send(res, 200, page('One more step', 'Olna is checking that you are signed in.', { head: `<meta http-equiv="refresh" content="0;url=${href}">`, more: `<p><a href="${href}">Continue</a></p>` }), HTML), true;
      }
      return refuse('You are not signed in to Olna in this browser as the person who started this. Nothing was connected. Sign in and start again.');
    }
    if (ctx.consentNeeded()) return refuse(ctx.consentFirst);
    const held = ctx.multi ? ctx.acquireById(info.owner) : { db: ctx.db, release() {} };
    if (!held) return send(res, 400, page('Fitbit is not connected', 'This sign-in link is not valid any more (it works once, for ten minutes). Open Olna and connect Fitbit again under Connections.'), HTML), true;
    const { db } = held;
    let fetching = false;
    try {
      const result = await completeConnect({ db, secrets, baseUrl: baseUrl(req), code: url.searchParams.get('code'), state });
      // The first fetch covers years and takes a while, so it runs after the page is sent.
      if (result.linked) {
        fetching = true;
        syncGoogleHealth({ db, secrets, cause: 'connect', store: ctx.storeIn(db) }).catch(() => {}).finally(held.release);
      }
      const text = result.linked
        ? `Olna now fetches from ${result.account || 'your Google account'} every hour. The first fetch has started and brings in your history. You can close this page.`
        : 'Olna stored the sign-in, but this Google account is not linked to Google Health yet. Open the Google Health app on your phone, sign in and finish the setup. Then open Olna and choose Manage › Fetch now next to Fitbit under Connections.';
      send(res, 200, page('Fitbit is connected', text), { ...HTML, 'Set-Cookie': bindCookie('', 0, secure()) });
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
      // url is for the browser that made this request: it holds the cookie. start is a link
      // for any browser where this person is signed in.
      const started = begin();
      return send(res, 200, { ok: true, url: started.url, start: `${started.base}${BASE}/start`, redirect_uri: `${started.base}${BASE}/callback`, expires_in: 600 }, { 'Set-Cookie': started.cookie }), true;
    } catch (err) {
      if (err instanceof ProviderError) throw new HttpError(400, err.message);
      throw err;
    }
  }

  if (method === 'POST' && path === `${BASE}/sync`) {
    const result = await ctx.hold(syncGoogleHealth({ db, secrets, cause: 'manual', store: ctx.storeIn(db) }));
    if (result.skipped === 'not connected') throw new HttpError(404, 'Fitbit is not connected. Connect it under Connections, or run: node hale connect fitbit');
    if (result.skipped) throw new HttpError(409, 'A fetch is already running. The result shows under Connections when it is done, and in: node hale providers');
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
