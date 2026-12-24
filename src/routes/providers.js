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
import { linkPage } from '../link-page.js';
import * as logger from '../log.js';
import { PROVIDER, ProviderError, completeConnect, consentUrl, disconnect, dropState, listConnections, stateInfo, syncGoogleHealth } from '../providers/google-health.js';

const BASE = `/api/providers/${PROVIDER}`;

// The pages the browser lands on (src/link-page.js). Connecting starts under Connections, where
// people read first what Hale does with their data, so that is where a new try begins too.
// Whoever reads these is not a technical person: no commands, codes or messages of the server.
// What went wrong in detail goes to the log.
const CONNECTIONS = '/#/connections';
const notConnected = (lead, { title = 'Fitbit is not connected', state = 'bad', label = 'Try again' } = {}) =>
  linkPage({ title, state, lead, action: { href: CONNECTIONS, label } });
const notSetUp = () => notConnected('Fitbit is not set up on this Olna yet. Ask the person who looks after it to do that first.', { label: 'Open Olna' });
const needsConsent = () => notConnected('Olna first needs your permission to keep your health data. Open Olna to give it, then connect Fitbit again.', { state: 'todo', label: 'Open Olna' });
// Also what someone sees who loads the page again after connecting, so it does not say that
// Fitbit is not connected.
const usedUp = () => notConnected('Each link works once, for ten minutes. Open Olna to see if Fitbit is connected, or to start again.', { title: 'This link is not valid any more', state: 'todo', label: 'Open Olna' });
const failed = (err) => {
  logger.warn(`Connecting Fitbit failed: ${err.message}`);
  return notConnected(err.plain || 'Something went wrong at Google, so nothing was saved. Wait a few minutes and try again.');
};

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
    if (!identify(req).owner) return send(res, 401, linkPage({ title: 'Sign in to Olna first', state: 'todo', lead: 'Sign in to Olna in this browser, then open this link again.', action: { href: '/', label: 'Sign in' } }), HTML), true;
    if (!secrets) return send(res, 503, notSetUp(), HTML), true;
    // Nothing is fetched for someone who has not agreed to the storing of their health data.
    if (ctx.consentNeeded()) return send(res, 403, needsConsent(), HTML), true;
    try {
      const started = begin();
      return send(res, 302, null, { Location: started.url, 'Set-Cookie': started.cookie }), true;
    } catch (err) {
      if (!(err instanceof ProviderError)) throw err;
      return send(res, 400, failed(err), HTML), true;
    }
  }

  // Google sends the browser back here. Three things must fit before anything is stored: the
  // single-use state, the cookie of the browser that started the consent, and the session of
  // the person who started it. A link that was started by one person and finished by another
  // connects nothing.
  if (method === 'GET' && path === `${BASE}/callback`) {
    if (!secrets) return send(res, 503, notSetUp(), HTML), true;
    const denied = url.searchParams.get('error');
    if (denied) return send(res, 400, notConnected(denied === 'access_denied' ? 'You did not give Olna access at Google. Nothing was saved.' : 'Something went wrong at Google, so nothing was saved. Wait a few minutes and try again.'), HTML), true;
    const state = url.searchParams.get('state');
    const info = stateInfo(state);
    if (!info) return send(res, 400, usedUp(), HTML), true;
    const refuse = (html) => {
      dropState(state);
      send(res, 403, html, { ...HTML, 'Set-Cookie': bindCookie('', 0, secure()) });
      return true;
    };
    const bind = readCookie(req, BIND_COOKIE);
    if (!info.bind || !bind || !safeEqual(sha256(bind), info.bind)) {
      return refuse(notConnected('You started in another browser, or someone else sent you this link. Nothing was connected. Try again in the browser where you use Olna.'));
    }
    const who = identify(req);
    if (!who.owner || (ctx.multi && who.user?.id !== info.owner)) {
      // The session cookie does not travel with a browser that comes from another site. One
      // step inside this site and it does: the same address once more, marked so it happens once.
      if (!url.searchParams.has('again')) {
        const next = new URL(url.pathname + url.search, 'http://local');
        next.searchParams.set('again', '1');
        const href = next.pathname + next.search;
        return send(res, 200, linkPage({ title: 'One more step', state: 'wait', lead: 'Olna is checking that you are signed in.', action: { href, label: 'Continue' }, next: href }), HTML), true;
      }
      return refuse(notConnected('You are signed out of Olna, or signed in as someone else. Nothing was connected. Sign in as yourself and try again.'));
    }
    if (ctx.consentNeeded()) return refuse(needsConsent());
    const held = ctx.multi ? ctx.acquireById(info.owner) : { db: ctx.db, release() {} };
    if (!held) return send(res, 400, usedUp(), HTML), true;
    const { db } = held;
    let fetching = false;
    try {
      const result = await completeConnect({ db, secrets, baseUrl: baseUrl(req), code: url.searchParams.get('code'), state });
      // The first fetch covers years and takes a while, so it runs after the page is sent.
      if (result.linked) {
        fetching = true;
        syncGoogleHealth({ db, secrets, cause: 'connect', store: ctx.storeIn(db) }).catch(() => {}).finally(held.release);
      }
      // Without an e-mail address the account is an id at Google, which says nothing to a person.
      const account = result.account?.includes('@') ? [['Account', result.account]] : [];
      const landed = result.linked
        ? linkPage({
          title: 'Fitbit is connected', state: 'ok', lead: 'Your health history is on its way to Olna. The first time can take a while.',
          facts: [...account, ['New data', 'Every hour']],
          action: { href: CONNECTIONS, label: 'Open Olna' }, note: 'You can also close this page.',
        })
        // The sign-in is kept, and the scheduler asks again every hour, so nothing has to be
        // done here once the phone is.
        : linkPage({
          title: 'Finish on your phone', state: 'todo', lead: 'Open the Google Health app on your phone, sign in with the same Google account and follow the steps. If you already use Fitbit, move your Fitbit account to Google there.',
          facts: account,
          action: { href: CONNECTIONS, label: 'Open Olna' }, note: 'After that, your data comes in by itself, usually within the hour.',
        });
      send(res, 200, landed, { ...HTML, 'Set-Cookie': bindCookie('', 0, secure()) });
    } catch (err) {
      if (!(err instanceof ProviderError)) throw err;
      send(res, err.status >= 400 && err.status < 500 ? 400 : 502, failed(err), HTML);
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
