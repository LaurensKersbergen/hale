// Fitbit, through the Google Health API. Google switched the old Fitbit Web API off in
// November 2026; a Fitbit (or Pixel Watch) now delivers to a Google account, and this file
// reads that account: it connects with OAuth 2.0, fetches per data type from a cursor, and
// hands what it found to ingest().
//
// THE TABLE BELOW IS THE ONLY PLACE WHERE THE API IS NAMED. Every URL, path, scope, data type
// and field name the code uses is in API or DATA_TYPES, each with where it was verified:
//   [G-setup]  https://developers.google.com/health/setup
//   [G-mig]    https://developers.google.com/health/migration
//   [G-types]  https://developers.google.com/health/data-types
//   [G-end]    https://developers.google.com/health/endpoints
//   [G-scope]  https://developers.google.com/health/scopes
//   [G-ref]    https://developers.google.com/health/reference/rest/v4/users.dataTypes.dataPoints
//   [impl]     seen in use in a working integration of this API, not spelled out on Google's pages
// UNVERIFIED marks what neither source spells out. This code has never talked to the real
// API, so when a request fails, this table is the first place to look.

import { randomBytes, randomUUID } from 'node:crypto';
import { ingest } from '../ingest.js';
import { recordRun } from '../archive.js';
import { emptyPayload, mapPoints } from './google-health-map.js';

export const API = {
  // [G-setup] and
  authUrl: 'https://accounts.google.com/o/oauth2/v2/auth',
  tokenUrl: 'https://oauth2.googleapis.com/token',
  // UNVERIFIED: from Google's general OAuth 2.0 documentation, named on neither source.
  // Only used best effort when disconnecting.
  revokeUrl: 'https://oauth2.googleapis.com/revoke',
  // [impl] The e-mail address, shown as the account. Needs the "openid email" scopes.
  userinfoUrl: 'https://www.googleapis.com/oauth2/v3/userinfo',
  // [G-setup] [G-end]
  base: 'https://health.googleapis.com',
  // [G-setup] [G-mig] Returns { healthUserId, legacyUserId }. Google says to call it after
  // the token exchange to see whether the account is linked.
  // UNVERIFIED: which scope it needs. Hale treats a failure here as "no account id".
  identityPath: '/v4/users/me/identity',
  // [G-end] GET, answers { dataPoints, nextPageToken }.
  listPath: (dataType) => `/v4/users/me/dataTypes/${dataType}/dataPoints`,
  // [impl] Query parameters of list: pageSize, pageToken, filter.
  // [G-end] At most 10,000 points per page; 25 for sleep and exercise.
  pageSize: 10_000,
  sessionPageSize: 25,
  // [G-scope] Read-only, and only what the data types below need.
  scopes: [
    'openid',
    'email',
    'https://www.googleapis.com/auth/googlehealth.activity_and_fitness.readonly',
    'https://www.googleapis.com/auth/googlehealth.health_metrics_and_measurements.readonly',
    'https://www.googleapis.com/auth/googlehealth.sleep.readonly',
  ],
  // [G-mig] [G-setup] HTTP 400, status FAILED_PRECONDITION, reason ACCOUNT_NOT_LINKED: the
  // Google account has no Google Health profile yet.
  notLinked: 'ACCOUNT_NOT_LINKED',
  // UNVERIFIED on the two sources: the token endpoint's fields (access_token, refresh_token,
  // expires_in, scope, and error "invalid_grant" for a dead refresh token) are standard
  // OAuth 2.0 as Google documents it elsewhere.
};

// The member of a point that the filter compares, per shape. The filter names the data type
// in snake_case, the path in kebab-case [G-end].
//   interval  <type>.interval.start_time          [impl]
//   sample    <type>.sample_time.physical_time    [G-end]
//   daily     <type>.date                         [impl]
//   sleep     sleep.interval.end_time             [impl]
//   exercise  exercise.interval.civil_start_time  [G-end], a date, no offset
const FILTER_MEMBER = {
  interval: 'interval.start_time',
  sample: 'sample_time.physical_time',
  daily: 'date',
  sleep: 'interval.end_time',
  exercise: 'interval.civil_start_time',
};

// One line per data type Hale reads.
//   type   the data type in the path                 key    its member in a data point
//   shape  how it carries time (see FILTER_MEMBER)   field  the member that holds the value
//   scale  multiplied in, to reach the registry's unit
//   to     'samples' (a reading) or 'daily' (a value the provider computed for a day)
//   days   how far back the first sync reaches; absent means everything there is
// Google sets no limit on how far back a query may go [G-end], so the limit is Hale's own:
// readings taken every few seconds are fetched for a short while back, the rest in full.
export const DATA_TYPES = [
  // [G-ref] steps { interval, count }
  { type: 'steps', key: 'steps', shape: 'interval', field: 'count', to: 'samples', metric: 'steps', days: 90 },
  // [G-ref] activeZoneMinutes { interval, heartRateZone, activeZoneMinutes }; the number is a
  // string. UNVERIFIED: that list accepts the interval filter for it.
  { type: 'active-zone-minutes', key: 'activeZoneMinutes', shape: 'interval', field: 'activeZoneMinutes', to: 'samples', metric: 'active_zone_min', days: 90 },
  // [G-ref] heartRate { sampleTime, beatsPerMinute }. Stored per second.
  { type: 'heart-rate', key: 'heartRate', shape: 'sample', field: 'beatsPerMinute', to: 'samples', metric: 'heart_rate', days: 7 },
  // [G-ref] RMSSD. The point also has standardDeviationMilliseconds
  // (SDNN), which Hale leaves alone: Google sends 0 there for devices that do not measure it.
  { type: 'heart-rate-variability', key: 'heartRateVariability', shape: 'sample', field: 'rootMeanSquareOfSuccessiveDifferencesMilliseconds', to: 'samples', metric: 'hrv_rmssd', days: 90 },
  // [G-ref] oxygenSaturation { sampleTime, percentage }, 0-100
  { type: 'oxygen-saturation', key: 'oxygenSaturation', shape: 'sample', field: 'percentage', to: 'samples', metric: 'spo2', days: 90 },
  // [G-ref] weight { sampleTime, weightGrams }
  { type: 'weight', key: 'weight', shape: 'sample', field: 'weightGrams', scale: 0.001, to: 'samples', metric: 'weight' },
  // [G-ref] bodyFat { sampleTime, percentage }, 0-100
  { type: 'body-fat', key: 'bodyFat', shape: 'sample', field: 'percentage', to: 'samples', metric: 'body_fat' },
  // [G-ref] vo2Max { sampleTime, measurementMethod, vo2Max }
  { type: 'vo2-max', key: 'vo2Max', shape: 'sample', field: 'vo2Max', to: 'samples', metric: 'vo2max' },
  // [G-ref] runVo2Max { sampleTime, runVo2Max }, ml/kg/min
  { type: 'run-vo2-max', key: 'runVo2Max', shape: 'sample', field: 'runVo2Max', to: 'samples', metric: 'vo2max' },
  // [G-ref] dailyVo2Max { date, vo2Max, cardioFitnessLevel, ... }: Fitbit's cardio fitness.
  // Only on Google's reference page.
  { type: 'daily-vo2-max', key: 'dailyVo2Max', shape: 'daily', field: 'vo2Max', to: 'daily', metric: 'vo2max' },
  // [G-ref] dailyRestingHeartRate { date, beatsPerMinute }
  { type: 'daily-resting-heart-rate', key: 'dailyRestingHeartRate', shape: 'daily', field: 'beatsPerMinute', to: 'daily', metric: 'resting_hr' },
  // [G-ref] The day's average is an RMSSD.
  { type: 'daily-heart-rate-variability', key: 'dailyHeartRateVariability', shape: 'daily', field: 'averageHeartRateVariabilityMilliseconds', to: 'daily', metric: 'hrv_rmssd' },
  // [G-ref] dailyOxygenSaturation { date, averagePercentage, ... }
  { type: 'daily-oxygen-saturation', key: 'dailyOxygenSaturation', shape: 'daily', field: 'averagePercentage', to: 'daily', metric: 'spo2' },
  // [G-ref] dailyRespiratoryRate { date, breathsPerMinute }
  { type: 'daily-respiratory-rate', key: 'dailyRespiratoryRate', shape: 'daily', field: 'breathsPerMinute', to: 'daily', metric: 'respiratory_rate' },
  // [G-ref] sleep { interval, type, stages[{ startTime, endTime, type }],
  // metadata { processed, nap }, summary { minutesInSleepPeriod, minutesAsleep, minutesAwake,
  // stagesSummary[{ type, minutes }] } }. Stage types AWAKE, LIGHT, DEEP, REM, ASLEEP, RESTLESS
  // [impl].
  { type: 'sleep', key: 'sleep', shape: 'sleep' },
  // [G-ref] exercise { interval, exerciseType, displayName, activeDuration,
  // metricsSummary { caloriesKcal, distanceMillimeters, averageHeartRateBeatsPerMinute,
  // elevationGainMillimeters, steps, activeZoneMinutes } }.
  // UNVERIFIED: a highest heart rate. metricsSummary has none, so max_hr is not sent.
  { type: 'exercise', key: 'exercise', shape: 'exercise' },
  // Every point: name (its id) and dataSource { platform, device { displayName, manufacturer,
  // formFactor } } [G-ref]. Times: interval { startTime, startUtcOffset,
  // endTime, endUtcOffset }, sampleTime { physicalTime, utcOffset }, date { year, month, day }.
  //
  // NOT IN THE API: readiness, sleep score and stress. [G-types] lists no such data type, so
  // Hale sends no "scores" for Fitbit until Google adds them.
];

export const PROVIDER = 'google-health';
// The name the data is filed under in sources and sync_runs.
export const SOURCE_PROVIDER = 'Fitbit';

const DAY = 86400;
// Fitbit's first tracker shipped in 2009; nothing older can be in the account.
const HISTORY_START = Date.UTC(2009, 0, 1) / 1000;
// How far before the cursor every fetch starts again. A watch that was out of reach uploads
// its readings later, stamped with the time they were measured, which can be before a cursor
// that another device or a partial upload already moved. Reading two days again costs
// requests and nothing else: ingest stores the same record once.
const OVERLAP = 2 * DAY;
const STATE_TTL = 600;
const QUIET_AFTER = 48 * 3600;
const MAX_PAGES = 1000;
const CHUNK = 50_000;

export class ProviderError extends Error {
  constructor(message, { status = 0, fatal = false, reconnect = false, plain = null } = {}) {
    super(message);
    this.status = status;
    // fatal: no point in asking for the other data types.
    this.fatal = fatal;
    this.reconnect = reconnect;
    // What to tell a person who is not technical, where that is more than "try again".
    this.plain = plain;
  }
}

const NOT_LINKED_MESSAGE =
  'This Google account is not linked to Google Health yet. Open the Google Health app on your phone, sign in with this Google account and finish the setup (existing Fitbit users: move your Fitbit account to Google there). Then choose Manage › Update now next to Fitbit under Connections, or run: node hale fetch fitbit';
const RECONNECT_MESSAGE =
  'Google no longer accepts the stored sign-in. For an app with publishing status "Testing" that happens after 7 days. Connect Fitbit again under Connections, or run: node hale connect fitbit';

// --- connecting -----------------------------------------------------------------------

// The client id and secret, or an error that names exactly what is missing.
export function clientConfig(env = process.env) {
  const missing = ['GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET'].filter((name) => !env[name]);
  if (missing.length) {
    throw new ProviderError(`Set ${missing.join(' and ')} to connect Fitbit. Both come from the OAuth client in the Google Cloud console; docs/fitbit.md has the steps.`, { status: 400, plain: 'Fitbit is not set up on this Olna yet. Ask the person who looks after it to do that first.' });
  }
  return { clientId: env.GOOGLE_CLIENT_ID, clientSecret: env.GOOGLE_CLIENT_SECRET };
}

export const redirectUri = (baseUrl) => `${baseUrl.replace(/\/+$/, '')}/api/providers/${PROVIDER}/callback`;

// States handed out and not yet used. Kept in memory: a consent that was started before a
// restart simply has to be started again.
const states = new Map();

// owner says which person started the consent, on a server with several people. bind is the
// hash of a value that only the browser that started the consent holds, in a cookie.
export function newState(now = Date.now() / 1000, owner = null, bind = null) {
  for (const [key, entry] of states) if (entry.expires <= now) states.delete(key);
  const state = randomBytes(24).toString('base64url');
  states.set(state, { expires: now + STATE_TTL, owner, bind });
  return state;
}

// What is known about a state, without using it up: { owner, bind }. Undefined for a state
// that was never handed out or has run out.
export function stateInfo(state, now = Date.now() / 1000) {
  const entry = states.get(state);
  return entry && entry.expires > now ? { owner: entry.owner, bind: entry.bind } : undefined;
}

// Throws a state away, for a callback that was refused.
export const dropState = (state) => states.delete(state);

// True once, for a state that was handed out less than ten minutes ago.
export function takeState(state, now = Date.now() / 1000) {
  const entry = states.get(state);
  if (entry === undefined) return false;
  states.delete(state);
  return entry.expires > now;
}

// The page at Google where the user gives Hale access. access_type=offline asks for a
// refresh token, and prompt=consent makes Google send one every time, not only the first.
export function consentUrl({ baseUrl, env = process.env, now, owner = null, bind = null }) {
  const { clientId } = clientConfig(env);
  const params = new URLSearchParams({
    response_type: 'code',
    client_id: clientId,
    redirect_uri: redirectUri(baseUrl),
    scope: API.scopes.join(' '),
    state: newState(now, owner, bind),
    access_type: 'offline',
    include_granted_scopes: 'true',
    prompt: 'consent',
  });
  return `${API.authUrl}?${params}`;
}

async function readJson(res) {
  try {
    return await res.json();
  } catch {
    return {};
  }
}

async function tokenRequest(fetch, form) {
  let res;
  try {
    res = await fetch(API.tokenUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(form).toString(),
      signal: AbortSignal.timeout(30_000),
    });
  } catch (err) {
    throw new ProviderError(`Google's sign-in service could not be reached: ${err.message}`, { fatal: true });
  }
  const body = await readJson(res);
  if (!res.ok || !body.access_token) {
    const dead = body.error === 'invalid_grant';
    throw new ProviderError(dead ? RECONNECT_MESSAGE : `Google refused the sign-in (${res.status}${body.error ? ` ${body.error}` : ''}).`, { status: res.status, fatal: true, reconnect: dead });
  }
  return body;
}

const tokensFrom = (body, now, previous = {}) => ({
  access_token: body.access_token,
  // Google only sends a refresh token when it issues a new one; the old one stays valid otherwise.
  refresh_token: body.refresh_token || previous.refresh_token || null,
  expires_at: Math.round(now + (Number(body.expires_in) || 3600)),
});

async function getJson(fetch, url, accessToken) {
  const res = await fetch(url, { headers: { authorization: `Bearer ${accessToken}` }, signal: AbortSignal.timeout(60_000) });
  return { res, body: await readJson(res) };
}

const isNotLinked = (body) => JSON.stringify(body || {}).includes(API.notLinked);

// Who the tokens belong to, for the list of connections. Both lookups may fail without
// failing the connection: the name is only shown.
async function accountOf(fetch, accessToken) {
  const out = { account: '', notLinked: false };
  try {
    const { res, body } = await getJson(fetch, API.base + API.identityPath, accessToken);
    if (res.ok) out.account = String(body.healthUserId || '');
    else out.notLinked = isNotLinked(body);
  } catch {}
  try {
    const { res, body } = await getJson(fetch, API.userinfoUrl, accessToken);
    if (res.ok && body.email) out.account = String(body.email);
  } catch {}
  return out;
}

// The second half of connecting: Google sent the browser back with a code. Stores the tokens
// encrypted. The cursor of an earlier connection is kept, so signing in again after an
// expired token does not fetch years of history a second time.
export async function completeConnect({ db, secrets, fetch = globalThis.fetch, baseUrl, code, state, env = process.env, now = Date.now() / 1000 }) {
  if (!takeState(state, now)) throw new ProviderError('This sign-in link is not valid any more (it works once, for ten minutes). Open Olna and connect Fitbit again under Connections.', { status: 400 });
  if (!code) throw new ProviderError('Google sent no authorization code. Open Olna and connect Fitbit again under Connections.', { status: 400 });
  const { clientId, clientSecret } = clientConfig(env);
  const body = await tokenRequest(fetch, { grant_type: 'authorization_code', code, client_id: clientId, client_secret: clientSecret, redirect_uri: redirectUri(baseUrl) });
  const existing = db.get('SELECT secret FROM connections WHERE provider = ?', PROVIDER);
  const previous = existing?.secret ? secrets.open(existing.secret).value : {};
  const tokens = tokensFrom(body, now, previous);
  if (!tokens.refresh_token) throw new ProviderError('Google sent no refresh token, so Olna could not keep fetching. Remove Olna under "Third-party apps" in your Google account and connect again.', { status: 502, plain: 'Google still remembers an earlier connection. In your Google account, open "Third-party apps", remove Olna and try again.' });
  const who = await accountOf(fetch, tokens.access_token);
  db.run(
    `INSERT INTO connections (provider, account, status, secret, scopes, cursor, connected, last_error) VALUES (?, ?, 'active', ?, ?, '{}', ?, ?)
     ON CONFLICT(provider) DO UPDATE SET account = excluded.account, status = 'active', secret = excluded.secret, scopes = excluded.scopes,
       connected = excluded.connected, last_error = excluded.last_error`,
    PROVIDER, who.account, secrets.seal(tokens), String(body.scope || API.scopes.join(' ')), Math.round(now), who.notLinked ? NOT_LINKED_MESSAGE : null,
  );
  return { ok: true, account: who.account, linked: !who.notLinked };
}

export function listConnections(db, now = Date.now() / 1000) {
  return db.all('SELECT provider, account, status, scopes, connected, last_synced, last_error FROM connections ORDER BY provider').map((c) => ({
    ...c,
    name: c.provider === PROVIDER ? SOURCE_PROVIDER : c.provider,
    // Quiet: nothing was fetched successfully for two days, whatever the reason.
    quiet: c.last_synced == null || now - c.last_synced > QUIET_AFTER,
    // What is wrong, for a page that says it in words of its own; last_error is for whoever
    // runs the server.
    problem: c.status === 'reconnect' ? 'reconnect' : !c.last_error ? null : c.last_error.includes(NOT_LINKED_MESSAGE) ? 'not_linked' : 'failed',
  }));
}

// Forgets the connection. Telling Google is best effort: the row goes either way, and the
// user can always remove Hale in their Google account.
export async function disconnect({ db, secrets, fetch = globalThis.fetch }) {
  const row = db.get('SELECT secret FROM connections WHERE provider = ?', PROVIDER);
  if (!row) return { ok: false, revoked: false };
  let revoked = false;
  try {
    const tokens = secrets.open(row.secret).value;
    const res = await fetch(API.revokeUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ token: tokens.refresh_token || tokens.access_token }).toString(),
      signal: AbortSignal.timeout(15_000),
    });
    revoked = res.ok;
  } catch {}
  db.run('DELETE FROM connections WHERE provider = ?', PROVIDER);
  // The account name and the stored tokens must not stay behind in the write-ahead log.
  db.foldLog();
  return { ok: true, revoked };
}

// --- fetching -------------------------------------------------------------------------

const rfc3339 = (t) => new Date(t * 1000).toISOString().slice(0, 19) + 'Z';
const dayOf = (t) => new Date(t * 1000).toISOString().slice(0, 10);

// Bounds a list request to [from, to). Dates carry no offset, so those are widened by a day
// on both sides; reading a record twice is harmless.
export function filterFor(dataType, from, to) {
  const member = `${dataType.type.replaceAll('-', '_')}.${FILTER_MEMBER[dataType.shape]}`;
  const civil = dataType.shape === 'daily' || dataType.shape === 'exercise';
  const low = civil ? dayOf(from - DAY) : rfc3339(from);
  const high = civil ? dayOf(to + 2 * DAY) : rfc3339(to);
  return `${member} >= "${low}" AND ${member} < "${high}"`;
}

// Where the fetch of one data type starts: at its cursor, or at the start of the backfill.
export function startOf(dataType, cursor, now) {
  if (cursor && Number.isFinite(cursor.until)) return Math.min(cursor.until, now) - OVERLAP;
  return dataType.days ? now - dataType.days * DAY : HISTORY_START;
}

function apiError(res, body) {
  if (isNotLinked(body)) return new ProviderError(NOT_LINKED_MESSAGE, { status: res.status, fatal: true });
  const detail = String(body?.error?.message || body?.error?.status || '').slice(0, 200);
  // 401: the token is not accepted. 429: Google asks to slow down. Either way, stop here.
  return new ProviderError(`Google Health answered ${res.status}${detail ? `: ${detail}` : ''}`, { status: res.status, fatal: res.status === 401 || res.status === 429 });
}

// A session with Google for one sync: hands out the access token, refreshing it (and storing
// what came back) when it has expired or when Google rejects it once.
function createSession({ db, secrets, fetch, env, now }) {
  const row = db.get('SELECT secret FROM connections WHERE provider = ?', PROVIDER);
  let tokens = secrets.open(row.secret).value;

  async function refresh() {
    if (!tokens.refresh_token) throw new ProviderError(RECONNECT_MESSAGE, { fatal: true, reconnect: true });
    const { clientId, clientSecret } = clientConfig(env);
    const body = await tokenRequest(fetch, { grant_type: 'refresh_token', refresh_token: tokens.refresh_token, client_id: clientId, client_secret: clientSecret });
    tokens = tokensFrom(body, now, tokens);
    db.run('UPDATE connections SET secret = ? WHERE provider = ?', secrets.seal(tokens), PROVIDER);
  }

  return {
    async get(url) {
      if (!tokens.access_token || tokens.expires_at - 60 <= now) await refresh();
      let { res, body } = await getJson(fetch, url, tokens.access_token);
      if (res.status === 401) {
        await refresh();
        ({ res, body } = await getJson(fetch, url, tokens.access_token));
      }
      if (!res.ok) throw apiError(res, body);
      return body;
    },
  };
}

// Every point of one data type in [from, to), page after page.
async function listPoints(session, dataType, from, to) {
  const session25 = dataType.shape === 'sleep' || dataType.shape === 'exercise';
  const points = [];
  const seen = new Set();
  let pageToken = null;
  for (let page = 0; page < MAX_PAGES; page++) {
    const params = new URLSearchParams({ pageSize: String(session25 ? API.sessionPageSize : API.pageSize), filter: filterFor(dataType, from, to) });
    if (pageToken) params.set('pageToken', pageToken);
    const body = await session.get(`${API.base}${API.listPath(dataType.type)}?${params}`);
    // A page that is not a page must never read as "no more data".
    if (!body || typeof body !== 'object' || (body.dataPoints != null && !Array.isArray(body.dataPoints))) throw new ProviderError(`${dataType.type}: the answer was not a list of data points.`);
    points.push(...(body.dataPoints || []));
    pageToken = body.nextPageToken || null;
    if (!pageToken) return points;
    if (seen.has(pageToken)) throw new ProviderError(`${dataType.type}: Google repeated a page token.`);
    seen.add(pageToken);
  }
  throw new ProviderError(`${dataType.type}: more than ${MAX_PAGES} pages; stopped.`);
}

// Cuts one payload into pieces ingest accepts. Everything but the samples rides in the first.
function* chunks(payload) {
  const { samples, ...rest } = payload;
  yield { ...rest, samples: samples.slice(0, CHUNK) };
  for (let i = CHUNK; i < samples.length; i += CHUNK) yield { samples: samples.slice(i, i + CHUNK) };
}

const syncing = new WeakSet();

function readCursor(text) {
  try {
    const cursor = JSON.parse(text || '{}');
    return cursor && typeof cursor === 'object' && !Array.isArray(cursor) ? cursor : {};
  } catch {
    return {};
  }
}

// Fetches everything new and hands it to ingest. Never throws: the answer says what happened.
//   { ok: true, kind, received }                 all data types fetched
//   { ok: false, error, received?, failed? }     logged as a failed run
//   { ok: false, skipped: 'not connected' | 'already running' }
// store(body, options) is what stores a payload; the server hands it to another process.
export async function syncGoogleHealth({ db, secrets, fetch = globalThis.fetch, now = Date.now() / 1000, cause = 'manual', env = process.env, store = (body, options) => ingest(db, body, options) }) {
  const conn = db.get('SELECT cursor FROM connections WHERE provider = ?', PROVIDER);
  if (!conn) return { ok: false, skipped: 'not connected' };
  // The timer and "node hale fetch fitbit" may meet; two fetches would do the same work twice.
  if (syncing.has(db)) return { ok: false, skipped: 'already running' };
  syncing.add(db);

  const cursor = readCursor(conn.cursor);
  const kind = Object.keys(cursor).length === 0 ? 'historical' : 'fetch';
  const run = { provider: SOURCE_PROVIDER, kind, cause, session: randomUUID(), started: now };
  const fail = (err, extra = {}) => {
    const message = String(err.message || err).slice(0, 500);
    recordRun(db, { ...run, status: 'error', error: message });
    db.run(`UPDATE connections SET last_error = ?${err.reconnect ? ", status = 'reconnect'" : ''} WHERE provider = ?`, message, PROVIDER);
    return { ok: false, kind, error: message, ...extra };
  };

  try {
    const session = createSession({ db, secrets, fetch, env, now });
    const payload = emptyPayload();
    const next = { ...cursor };
    const failed = [];
    // What stopped the fetch before every data type had its turn (Google says slow down, the
    // sign-in died). What was fetched until then is still stored, so a backfill of years
    // gets further with every run and does not start from nothing each hour.
    let stopped = null;
    let completed = 0;
    for (const dataType of DATA_TYPES) {
      try {
        const from = startOf(dataType, cursor[dataType.type], now);
        const points = await listPoints(session, dataType, from, now);
        const newest = mapPoints(dataType, points, payload, now);
        next[dataType.type] = { until: newest ?? cursor[dataType.type]?.until ?? from };
        completed++;
      } catch (err) {
        if (err.fatal || !(err instanceof ProviderError)) {
          stopped = err;
          break;
        }
        // One data type failing (a scope that was not granted) must not hold back the rest.
        failed.push(`${dataType.type}: ${err.message}`);
      }
    }
    if (completed === 0) throw stopped || new ProviderError(failed[0]);

    const received = {};
    for (const part of chunks(payload)) {
      const result = await store(part, { provider: SOURCE_PROVIDER, kind, cause, session: run.session, now });
      for (const [key, n] of Object.entries(result.received)) received[key] = (received[key] || 0) + n;
    }
    // Only now: a cursor that moved before the data was stored would skip it for good.
    db.run("UPDATE connections SET cursor = ?, last_synced = ?, last_error = NULL, status = 'active' WHERE provider = ?", JSON.stringify(next), Math.round(now), PROVIDER);
    if (stopped) return fail(stopped, { received, completed });
    if (failed.length) return fail(new ProviderError(`${failed.length} of ${DATA_TYPES.length} data types failed. ${failed.join('; ')}`), { received, failed });
    return { ok: true, kind, received };
  } catch (err) {
    return fail(err);
  } finally {
    syncing.delete(db);
  }
}
