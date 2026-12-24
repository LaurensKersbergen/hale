import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { openDb } from '../src/db.js';
import { createAuth } from '../src/auth.js';
import { createApp } from '../src/app.js';
import { createSecrets } from '../src/secrets.js';
import { startScheduler } from '../src/scheduler.js';
import { API, DATA_TYPES, PROVIDER, completeConnect, consentUrl, disconnect, listConnections, newState, syncGoogleHealth, takeState } from '../src/providers/google-health.js';

const OWNER_KEY = 'test-owner-key-0123456789';
const ENV = { GOOGLE_CLIENT_ID: 'client-1', GOOGLE_CLIENT_SECRET: 'secret-1' };
const BASE_URL = 'https://hale.example';
// Friday 11 December 2026, 10:00 UTC.
const NOW = Date.UTC(2026, 11, 11, 10) / 1000;
const HOUR = 3600;

const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const charge = { platform: 'FITBIT', device: { displayName: 'Charge 6', manufacturer: 'Fitbit', formFactor: 'FITNESS_BAND' } };
const point = (type, id, body) => ({ name: `users/me/dataTypes/${type}/dataPoints/${id}`, dataSource: charge, ...body });
const at = (hoursAgo) => new Date((NOW - hoursAgo * HOUR) * 1000).toISOString();

// Google, as far as Hale talks to it: the token endpoint, the two "who is this" lookups and
// the list of data points per data type. Remembers every request.
function fakeGoogle({ points = {}, dataError = null, tokenAnswers = [] } = {}) {
  const calls = [];
  const answers = [...tokenAnswers];
  const fetch = async (url, init = {}) => {
    const u = new URL(url);
    const form = new URLSearchParams(typeof init.body === 'string' ? init.body : '');
    calls.push({ url: u, init, form });
    if (u.href === API.tokenUrl) return json(200, answers.shift() || { access_token: `access-${calls.length}`, refresh_token: 'refresh-default', expires_in: 3600, scope: 'openid email' });
    if (u.href === API.revokeUrl) return json(200, {});
    if (u.href === API.userinfoUrl) return json(200, { email: 'laura@example.com' });
    if (u.pathname === API.identityPath) return json(200, { healthUserId: 'health-1' });
    const type = /\/dataTypes\/([^/]+)\/dataPoints$/.exec(u.pathname)?.[1];
    if (!type) return json(404, {});
    if (dataError) return json(dataError.status, dataError.body);
    return json(200, { dataPoints: points[type] || [] });
  };
  const listed = (type) => calls.filter((c) => c.url.pathname === API.listPath(type));
  const tokenCalls = () => calls.filter((c) => c.url.href === API.tokenUrl);
  return { fetch, calls, listed, tokenCalls };
}

function setup() {
  const db = openDb(':memory:');
  const secrets = createSecrets({ current: 'm'.repeat(40) });
  return { db, secrets };
}

// A connection as the callback leaves it, with an access token that is good for an hour.
async function connected(google, now = NOW) {
  const s = setup();
  const state = new URL(consentUrl({ baseUrl: BASE_URL, env: ENV, now })).searchParams.get('state');
  await completeConnect({ ...s, fetch: google.fetch, baseUrl: BASE_URL, code: 'code-1', state, env: ENV, now });
  return s;
}

const connection = (db) => db.get('SELECT * FROM connections WHERE provider = ?', PROVIDER);
const sync = (s, google, extra = {}) => syncGoogleHealth({ ...s, fetch: google.fetch, now: NOW, cause: 'test', env: ENV, ...extra });

const firstDay = () => ({
  steps: [point('steps', 's1', { steps: { interval: { startTime: at(3), startUtcOffset: '3600s', endTime: at(2.75), endUtcOffset: '3600s' }, count: '412' } })],
  'heart-rate': [point('heart-rate', 'h1', { heartRate: { sampleTime: { physicalTime: at(2), utcOffset: '3600s' }, beatsPerMinute: '58' } })],
  'heart-rate-variability': [
    point('heart-rate-variability', 'v1', { heartRateVariability: { sampleTime: { physicalTime: at(6), utcOffset: '3600s' }, rootMeanSquareOfSuccessiveDifferencesMilliseconds: 41.5, standardDeviationMilliseconds: 0 } }),
  ],
  'daily-heart-rate-variability': [point('daily-heart-rate-variability', 'dv1', { dailyHeartRateVariability: { date: { year: 2026, month: 12, day: 11 }, averageHeartRateVariabilityMilliseconds: 39 } })],
  'daily-resting-heart-rate': [point('daily-resting-heart-rate', 'r1', { dailyRestingHeartRate: { date: { year: 2026, month: 12, day: 10 }, beatsPerMinute: 52 } })],
  'active-zone-minutes': [point('active-zone-minutes', 'z1', { activeZoneMinutes: { interval: { startTime: at(4), startUtcOffset: '3600s', endTime: at(3.98), endUtcOffset: '3600s' }, heartRateZone: 'CARDIO', activeZoneMinutes: '2' } })],
  weight: [point('weight', 'w1', { weight: { sampleTime: { physicalTime: at(5), utcOffset: '3600s' }, weightGrams: 81400 } })],
  sleep: [
    // Processed by Google: final.
    point('sleep', 'night-1', {
      sleep: {
        interval: { startTime: at(12), startUtcOffset: '3600s', endTime: at(4), endUtcOffset: '3600s' },
        type: 'STAGES',
        metadata: { processed: true, nap: false },
        summary: { minutesInSleepPeriod: '480', minutesAsleep: '430', minutesAwake: '50', stagesSummary: [{ type: 'DEEP', minutes: '80' }, { type: 'REM', minutes: '95' }] },
        stages: [
          { type: 'LIGHT', startTime: at(12), endTime: at(10) },
          { type: 'DEEP', startTime: at(10), endTime: at(8.5) },
          { type: 'REM', startTime: at(8.5), endTime: at(7) },
          { type: 'AWAKE', startTime: at(7), endTime: at(6.5) },
          { type: 'LIGHT', startTime: at(6.5), endTime: at(4) },
        ],
      },
    }),
    // Ended an hour ago and Google is still working on it: not final.
    point('sleep', 'nap-1', {
      sleep: {
        interval: { startTime: at(2), startUtcOffset: '3600s', endTime: at(1), endUtcOffset: '3600s' },
        type: 'STAGES',
        metadata: { processed: false, nap: true },
        stages: [{ type: 'LIGHT', startTime: at(2), endTime: at(1) }],
      },
    }),
  ],
  exercise: [
    point('exercise', 'e1', {
      exercise: {
        interval: { startTime: at(20), startUtcOffset: '3600s', endTime: at(19), endUtcOffset: '3600s' },
        exerciseType: 'STRENGTH_TRAINING',
        activeDuration: '3300s',
        metricsSummary: { caloriesKcal: 412, distanceMillimeters: '1200000', averageHeartRateBeatsPerMinute: '121' },
      },
    }),
  ],
});

async function boot() {
  const s = setup();
  const server = createServer(createApp({ db: s.db, auth: createAuth(s.db, OWNER_KEY), secrets: s.secrets, publicUrl: BASE_URL }));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = async (path, { method = 'GET', headers = {} } = {}) => {
    const res = await fetch(base + path, { method, headers });
    const text = await res.text();
    return { status: res.status, text, json: (res.headers.get('content-type') || '').startsWith('application/json') ? JSON.parse(text) : null };
  };
  const login = await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ key: OWNER_KEY }) });
  const cookie = login.headers.get('set-cookie').split(';')[0];
  return { ...s, call, owner: (path, opts = {}) => call(path, { ...opts, headers: { cookie } }), close: () => server.close() };
}

// The routes read the client id and secret from the environment of the server.
async function withEnv(values, fn) {
  const before = Object.fromEntries(Object.keys(ENV).map((k) => [k, process.env[k]]));
  for (const k of Object.keys(ENV)) {
    if (values[k] == null) delete process.env[k];
    else process.env[k] = values[k];
  }
  try {
    return await fn();
  } finally {
    for (const [k, v] of Object.entries(before)) {
      if (v == null) delete process.env[k];
      else process.env[k] = v;
    }
  }
}

test('the connect route is for the owner and returns the Google consent address', async () => {
  const s = await boot();
  try {
    await withEnv(ENV, async () => {
      assert.equal((await s.call(`/api/providers/${PROVIDER}/connect`, { method: 'POST' })).status, 401);
      const res = await s.owner(`/api/providers/${PROVIDER}/connect`, { method: 'POST' });
      assert.equal(res.status, 200);
      const url = new URL(res.json.url);
      assert.equal(url.origin + url.pathname, API.authUrl);
      assert.equal(url.searchParams.get('client_id'), 'client-1');
      assert.equal(url.searchParams.get('redirect_uri'), `${BASE_URL}/api/providers/google-health/callback`);
      assert.equal(url.searchParams.get('access_type'), 'offline');
      assert.equal(url.searchParams.get('response_type'), 'code');
      assert.ok(url.searchParams.get('state').length >= 32);
      for (const scope of API.scopes) assert.ok(url.searchParams.get('scope').split(' ').includes(scope), scope);
      assert.ok(!res.json.url.includes('secret-1'));
    });
  } finally {
    s.close();
  }
});

test('without the two variables the connect route says which ones to set', async () => {
  const s = await boot();
  try {
    await withEnv({ GOOGLE_CLIENT_ID: 'client-1' }, async () => {
      const res = await s.owner(`/api/providers/${PROVIDER}/connect`, { method: 'POST' });
      assert.equal(res.status, 400);
      assert.match(res.json.error, /GOOGLE_CLIENT_SECRET/);
      assert.doesNotMatch(res.json.error, /GOOGLE_CLIENT_ID/);
    });
  } finally {
    s.close();
  }
});

test('a callback with a wrong state stores nothing', async () => {
  const s = await boot();
  try {
    await withEnv(ENV, async () => {
      const res = await s.call(`/api/providers/${PROVIDER}/callback?code=abc&state=made-up`);
      assert.equal(res.status, 400);
      assert.match(res.text, /not valid any more/);
      assert.equal(connection(s.db), undefined);
      assert.deepEqual((await s.owner('/api/providers')).json.providers, []);
    });
  } finally {
    s.close();
  }
});

test('the page Google sends the browser back to looks like Olna and takes nothing as HTML', async () => {
  const s = await boot();
  const at = (query) => s.call(`/api/providers/${PROVIDER}/callback?${query}`);
  try {
    await withEnv(ENV, async () => {
      const denied = await at('error=access_denied');
      assert.equal(denied.status, 400);
      assert.match(denied.text, /<h1>Fitbit is not connected<\/h1>/);
      assert.doesNotMatch(denied.text, /access_denied/);
      // The brand and the tokens are files of their own: without them the page has no font and no colour.
      const index = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
      const sheets = (html) => [...html.matchAll(/rel="stylesheet" href="([^"]+)"/g)].map((m) => m[1]);
      assert.deepEqual(sheets(denied.text), sheets(index));
      assert.equal(sheets(denied.text).length, 3);
      assert.doesNotMatch(denied.text, /<script|<style|\sstyle=/);
      // One button, and it goes to where connecting starts.
      assert.deepEqual([...denied.text.matchAll(/<a [^>]*href="([^"]+)"/g)].map((m) => m[1]), ['/#/connections']);

      const hostile = await at(`error=${encodeURIComponent('<img src=x onerror=alert(1)>"')}`);
      assert.doesNotMatch(hostile.text, /<img src=x|onerror/);

      // Written for someone who is not technical, whatever went wrong.
      for (const query of ['error=access_denied', 'error=server_error', 'code=abc&state=made-up', 'code=abc']) {
        assert.doesNotMatch((await at(query)).text.replace(/<head>[\s\S]*<\/head>/, ''), /node hale|fetch|server|credential|\bkey\b|terminal|_/i, query);
      }

      // Loading the page again after connecting must not claim that nothing is connected.
      assert.doesNotMatch((await at('code=abc&state=made-up')).text, /Fitbit is not connected/);
    });
  } finally {
    s.close();
  }
});

test('a state works once and only for ten minutes', () => {
  const fresh = newState(NOW);
  assert.equal(takeState(fresh, NOW + 60), true);
  assert.equal(takeState(fresh, NOW + 61), false);
  assert.equal(takeState(newState(NOW), NOW + 601), false);
});

test('the callback exchanges the code and stores the tokens encrypted', async () => {
  const google = fakeGoogle({ tokenAnswers: [{ access_token: 'access-A', refresh_token: 'refresh-A', expires_in: 3600, scope: 'openid email' }] });
  const s = await connected(google);
  const exchange = google.tokenCalls()[0].form;
  assert.equal(exchange.get('grant_type'), 'authorization_code');
  assert.equal(exchange.get('code'), 'code-1');
  assert.equal(exchange.get('redirect_uri'), `${BASE_URL}/api/providers/google-health/callback`);

  const row = connection(s.db);
  assert.equal(row.account, 'laura@example.com');
  assert.equal(row.status, 'active');
  const stored = Buffer.from(row.secret).toString('latin1');
  assert.ok(!stored.includes('refresh-A') && !stored.includes('access-A'));
  assert.deepEqual(s.secrets.open(row.secret).value, { access_token: 'access-A', refresh_token: 'refresh-A', expires_at: NOW + 3600 });

  const [listed] = listConnections(s.db, NOW);
  assert.equal(listed.name, 'Fitbit');
  assert.equal(listed.quiet, true);
  assert.equal(listed.secret, undefined);
});

test('an expired access token is refreshed and a rotated refresh token is kept', async () => {
  const google = fakeGoogle({
    tokenAnswers: [
      { access_token: 'access-A', refresh_token: 'refresh-A', expires_in: 3600 },
      { access_token: 'access-B', refresh_token: 'refresh-B', expires_in: 3600 },
    ],
  });
  const s = await connected(google);
  const later = NOW + 2 * HOUR;
  const result = await sync(s, google, { now: later });
  assert.equal(result.ok, true);

  const refresh = google.tokenCalls()[1].form;
  assert.equal(refresh.get('grant_type'), 'refresh_token');
  assert.equal(refresh.get('refresh_token'), 'refresh-A');
  assert.equal(google.listed('steps')[0].init.headers.authorization, 'Bearer access-B');
  assert.deepEqual(s.secrets.open(connection(s.db).secret).value, { access_token: 'access-B', refresh_token: 'refresh-B', expires_at: later + 3600 });

  // Still good for an hour: the next fetch does not ask for another one.
  await sync(s, google, { now: later + 60 });
  assert.equal(google.tokenCalls().length, 2);
});

test('a first sync stores steps, heart rate, HRV as RMSSD and zone minutes under their own codes', async () => {
  const google = fakeGoogle({ points: firstDay(), tokenAnswers: [{ access_token: 'access-A', refresh_token: 'refresh-A', expires_in: 7200 }] });
  const s = await connected(google);
  const result = await sync(s, google);
  assert.equal(result.ok, true, result.error);
  assert.equal(result.kind, 'historical');

  const value = (metric) => s.db.all('SELECT value, external_id, source FROM samples WHERE metric = ?', metric);
  assert.deepEqual(value('steps').map((r) => r.value), [412]);
  assert.deepEqual(value('heart_rate').map((r) => r.value), [58]);
  assert.deepEqual(value('hrv_rmssd').map((r) => r.value), [41.5]);
  assert.deepEqual(value('active_zone_min').map((r) => r.value), [2]);
  assert.deepEqual(value('weight').map((r) => r.value), [81.4]);
  // Never under the codes that mean something else.
  assert.equal(value('hrv').length, 0);
  assert.equal(value('exercise_min').length, 0);

  // Every record says what it is at Google and which device measured it.
  assert.equal(value('steps')[0].external_id, 'users/me/dataTypes/steps/dataPoints/s1');
  assert.equal(value('steps')[0].source, 'Charge 6');
  const source = s.db.get("SELECT provider, device_type, device_model, manufacturer FROM sources WHERE name = 'Charge 6'");
  assert.deepEqual({ ...source }, { provider: 'Fitbit', device_type: 'band', device_model: 'Charge 6', manufacturer: 'Fitbit' });

  // What Fitbit computed per day stays apart from what Hale computes.
  const daily = Object.fromEntries(s.db.all('SELECT metric, day, value FROM provider_daily').map((r) => [r.metric, `${r.day} ${r.value}`]));
  assert.deepEqual(daily, { hrv_rmssd: '2026-12-11 39', resting_hr: '2026-12-10 52' });

  const workout = s.db.get('SELECT type, strength, minutes, external_id, details FROM workouts');
  assert.equal(workout.type, 'Strength Training');
  assert.equal(workout.strength, 1);
  assert.equal(workout.external_id, 'users/me/dataTypes/exercise/dataPoints/e1');
  assert.deepEqual(JSON.parse(workout.details), { active_min: 55, energy_kcal: 412, distance_m: 1200, avg_hr: 121 });

  const run = s.db.get("SELECT provider, kind, cause, status FROM sync_runs WHERE status = 'ok'");
  assert.deepEqual({ ...run }, { provider: 'Fitbit', kind: 'historical', cause: 'test', status: 'ok' });
  const after = connection(s.db);
  assert.equal(after.last_synced, NOW);
  assert.equal(after.last_error, null);
  assert.equal(listConnections(s.db, NOW)[0].quiet, false);
  assert.equal(listConnections(s.db, NOW)[0].problem, null);
});

test('the stages of a night arrive only when the night is final', async () => {
  const google = fakeGoogle({ points: firstDay() });
  const s = await connected(google);
  await sync(s, google);

  const nights = s.db.all("SELECT type, final, external_id, details FROM events WHERE category = 'sleep' ORDER BY start");
  assert.deepEqual(nights.map((n) => [n.type, n.final]), [['main', 1], ['nap', 0]]);
  assert.equal(nights[0].external_id, 'users/me/dataTypes/sleep/dataPoints/night-1');
  const details = JSON.parse(nights[0].details);
  assert.equal(details.minutes_asleep, 430);
  assert.equal(details.deep_min, 80);

  // Five stages of the final night; the nap that Google is still working on sent none.
  const stages = s.db.all("SELECT value, start, end FROM samples WHERE metric = 'sleep' ORDER BY start");
  assert.deepEqual(stages.map((r) => r.value), [3, 4, 5, 2, 3]);
  assert.ok(stages.every((r) => r.end <= NOW - 4 * HOUR));

  // The open nap holds the cursor back, so the next fetch reads it again.
  assert.equal(JSON.parse(connection(s.db).cursor).sleep.until, NOW - HOUR);
});

test('a night that Google never marks processed is final a day after it ended', async () => {
  const night = point('sleep', 'old', {
    sleep: { interval: { startTime: at(33), endTime: at(25) }, metadata: { processed: false }, stages: [{ type: 'DEEP', startTime: at(33), endTime: at(32) }] },
  });
  const google = fakeGoogle({ points: { sleep: [night] } });
  const s = await connected(google);
  await sync(s, google);
  assert.equal(s.db.get("SELECT final FROM events WHERE category = 'sleep'").final, 1);
  assert.equal(s.db.get("SELECT COUNT(*) AS n FROM samples WHERE metric = 'sleep'").n, 1);
});

test('a first sync reaches back as far as each data type allows and a second starts from the cursor', async () => {
  const google = fakeGoogle({ points: firstDay() });
  const s = await connected(google);
  await sync(s, google);
  const filter = (type, n) => google.listed(type)[n].url.searchParams.get('filter');

  assert.equal(google.listed('steps').length, 1);
  assert.equal(filter('steps', 0), 'steps.interval.start_time >= "2026-09-12T10:00:00Z" AND steps.interval.start_time < "2026-12-11T10:00:00Z"');
  assert.match(filter('weight', 0), /^weight\.sample_time\.physical_time >= "2009-01-01T00:00:00Z"/);
  assert.match(filter('daily-resting-heart-rate', 0), /^daily_resting_heart_rate\.date >= "2008-12-31"/);
  assert.equal(google.listed('sleep')[0].url.searchParams.get('pageSize'), '25');
  assert.equal(DATA_TYPES.every((t) => google.listed(t.type).length === 1), true);

  const cursor = JSON.parse(connection(s.db).cursor);
  // The newest step interval ended 2.75 hours ago; that is where the data reaches.
  assert.equal(cursor.steps.until, NOW - 2.75 * HOUR);
  assert.equal(cursor['heart-rate'].until, NOW - 2 * HOUR);

  const next = NOW + HOUR;
  const second = await sync(s, google, { now: next });
  assert.equal(second.kind, 'fetch');
  // Every data type is read again from two days before its cursor.
  assert.equal(filter('steps', 1), 'steps.interval.start_time >= "2026-12-09T07:15:00Z" AND steps.interval.start_time < "2026-12-11T11:00:00Z"');
  assert.match(filter('heart-rate', 1), /^heart_rate\.sample_time\.physical_time >= "2026-12-09T08:00:00Z"/);
  assert.match(filter('sleep', 1), /^sleep\.interval\.end_time >= "2026-12-09T09:00:00Z"/);
  // The same records again are the same rows.
  assert.equal(s.db.get("SELECT COUNT(*) AS n FROM samples WHERE metric = 'steps'").n, 1);
  assert.equal(s.db.get("SELECT kind FROM sync_runs WHERE status = 'ok' ORDER BY id DESC").kind, 'fetch');
});

test('readings a watch uploads late, from before the cursor, are still fetched', async () => {
  const google = fakeGoogle({ points: firstDay() });
  const s = await connected(google);
  await sync(s, google);
  assert.equal(JSON.parse(connection(s.db).cursor)['heart-rate'].until, NOW - 2 * HOUR);

  // Measured a day and a half ago, but only at Google now. Google answers what the filter asks for.
  const late = point('heart-rate', 'h0', { heartRate: { sampleTime: { physicalTime: at(36), utcOffset: '3600s' }, beatsPerMinute: 71 } });
  const all = [...firstDay()['heart-rate'], late];
  const fetch = async (url, init) => {
    const u = new URL(url);
    if (u.pathname !== API.listPath('heart-rate')) return google.fetch(url, init);
    const from = Date.parse(/>= "([^"]+)"/.exec(u.searchParams.get('filter'))[1]);
    return json(200, { dataPoints: all.filter((p) => Date.parse(p.heartRate.sampleTime.physicalTime) >= from) });
  };
  await syncGoogleHealth({ ...s, fetch, now: NOW + HOUR, env: ENV });
  assert.deepEqual(s.db.all("SELECT value FROM samples WHERE metric = 'heart_rate' ORDER BY start").map((r) => r.value), [71, 58]);
  // The cursor does not move back for it.
  assert.equal(JSON.parse(connection(s.db).cursor)['heart-rate'].until, NOW - 2 * HOUR);
});

test('a fetch that Google cuts short keeps what it had and goes on from there next time', async () => {
  const google = fakeGoogle({ points: firstDay() });
  const s = await connected(google);
  const limited = async (url, init) => (new URL(url).pathname === API.listPath('heart-rate') ? json(429, { error: { message: 'quota exceeded', status: 'RESOURCE_EXHAUSTED' } }) : google.fetch(url, init));
  const first = await syncGoogleHealth({ ...s, fetch: limited, now: NOW, env: ENV });
  assert.equal(first.ok, false);
  assert.match(first.error, /429/);

  // Steps and zone minutes came before heart rate: stored, and their cursors moved.
  assert.equal(s.db.get("SELECT COUNT(*) AS n FROM samples WHERE metric = 'steps'").n, 1);
  assert.equal(s.db.get("SELECT COUNT(*) AS n FROM samples WHERE metric = 'active_zone_min'").n, 1);
  const cursor = JSON.parse(connection(s.db).cursor);
  assert.deepEqual(Object.keys(cursor), ['steps', 'active-zone-minutes']);
  // Nothing after the refusal was asked for.
  assert.equal(google.listed('weight').length, 0);
  assert.deepEqual(s.db.all('SELECT status FROM sync_runs ORDER BY id').map((r) => r.status), ['ok', 'error']);
  assert.match(connection(s.db).last_error, /429/);

  // The next run does not start from nothing: steps from their cursor, heart rate from its backfill.
  const second = await sync(s, google, { now: NOW + HOUR });
  assert.equal(second.ok, true);
  assert.match(google.listed('steps').at(-1).url.searchParams.get('filter'), />= "2026-12-09T07:15:00Z"/);
  assert.match(google.listed('heart-rate').at(-1).url.searchParams.get('filter'), />= "2026-12-04T11:00:00Z"/);
  assert.equal(s.db.get("SELECT COUNT(*) AS n FROM samples WHERE metric = 'heart_rate'").n, 1);
});

test('a list that comes in pages is read to the end', async () => {
  const pages = { '': { dataPoints: firstDay().steps, nextPageToken: 'p2' }, p2: { dataPoints: firstDay()['heart-rate'].map((p) => ({ ...p, steps: { interval: { startTime: at(1.5), endTime: at(1.25) }, count: 30 } })) } };
  const inner = fakeGoogle();
  const fetch = async (url, init) => {
    const u = new URL(url);
    if (u.pathname === API.listPath('steps')) return json(200, pages[u.searchParams.get('pageToken') || '']);
    return inner.fetch(url, init);
  };
  const s = await connected(inner);
  await syncGoogleHealth({ ...s, fetch, now: NOW, env: ENV });
  assert.deepEqual(s.db.all("SELECT value FROM samples WHERE metric = 'steps' ORDER BY start").map((r) => r.value), [412, 30]);
});

test('an error from the API is logged as a failed run and leaves the cursor where it was', async () => {
  const good = fakeGoogle({ points: firstDay() });
  const s = await connected(good);
  await sync(s, good);
  const before = connection(s.db);

  const broken = fakeGoogle({ dataError: { status: 500, body: { error: { code: 500, message: 'backend error', status: 'INTERNAL' } } } });
  const result = await sync(s, broken, { now: NOW + HOUR });
  assert.equal(result.ok, false);
  assert.match(result.error, /500/);

  const after = connection(s.db);
  assert.equal(after.cursor, before.cursor);
  assert.equal(after.last_synced, before.last_synced);
  assert.match(after.last_error, /steps: Google Health answered 500: backend error/);
  const run = s.db.get('SELECT provider, kind, status, error FROM sync_runs ORDER BY id DESC');
  assert.equal(run.provider, 'Fitbit');
  assert.equal(run.status, 'error');
  assert.match(run.error, /500/);

  // The next good fetch clears the error.
  assert.equal((await sync(s, good, { now: NOW + 2 * HOUR })).ok, true);
  assert.equal(connection(s.db).last_error, null);
});

test('one data type failing does not hold back the others, and keeps its own cursor', async () => {
  const google = fakeGoogle({ points: firstDay() });
  const fetch = async (url, init) => (new URL(url).pathname === API.listPath('heart-rate') ? json(403, { error: { message: 'insufficient scope', status: 'PERMISSION_DENIED' } }) : google.fetch(url, init));
  const s = await connected(google);
  const result = await syncGoogleHealth({ ...s, fetch, now: NOW, env: ENV });
  assert.equal(result.ok, false);
  assert.deepEqual(result.failed, ['heart-rate: Google Health answered 403: insufficient scope']);
  assert.equal(s.db.get("SELECT COUNT(*) AS n FROM samples WHERE metric = 'steps'").n, 1);
  const cursor = JSON.parse(connection(s.db).cursor);
  assert.equal(cursor['heart-rate'], undefined);
  assert.equal(cursor.steps.until, NOW - 2.75 * HOUR);
  assert.match(connection(s.db).last_error, /1 of \d+ data types failed/);
  assert.equal(listConnections(s.db, NOW)[0].problem, 'failed');
});

test('an account that is not linked to Google Health gets told to open the app and sign in', async () => {
  const body = { error: { code: 400, status: 'FAILED_PRECONDITION', details: [{ reason: 'ACCOUNT_NOT_LINKED', domain: 'health.googleapis.com' }] } };
  const google = fakeGoogle({ dataError: { status: 400, body } });
  const s = await connected(google);
  const result = await sync(s, google);
  assert.equal(result.ok, false);
  assert.match(result.error, /Open the Google Health app on your phone, sign in/);
  // It is the same for every data type, so Hale stops after the first.
  assert.equal(google.calls.filter((c) => c.url.pathname.includes('/dataTypes/')).length, 1);
  assert.match(connection(s.db).last_error, /Google Health app/);
  assert.equal(listConnections(s.db, NOW)[0].problem, 'not_linked');
});

test('a refresh token Google no longer accepts asks for a new sign-in and stops the hourly fetch', async () => {
  const google = fakeGoogle();
  const s = await connected(google);
  const fetch = async (url, init) => (String(url) === API.tokenUrl ? json(400, { error: 'invalid_grant' }) : google.fetch(url, init));
  const result = await syncGoogleHealth({ ...s, fetch, now: NOW + 2 * HOUR, env: ENV });
  assert.match(result.error, /node hale connect fitbit/);
  assert.equal(connection(s.db).status, 'reconnect');

  let runs = 0;
  const scheduler = startScheduler({ ...s, sync: async () => ({ ok: true, n: runs++ }), log: () => {} });
  assert.equal(await scheduler.tick(), 'idle');
  scheduler.stop();
  assert.equal(runs, 0);
});

test('disconnecting revokes at Google and removes the connection, also when Google does not answer', async () => {
  const google = fakeGoogle({ tokenAnswers: [{ access_token: 'access-A', refresh_token: 'refresh-A', expires_in: 3600 }] });
  const s = await connected(google);
  assert.deepEqual(await disconnect({ ...s, fetch: google.fetch }), { ok: true, revoked: true });
  assert.equal(google.calls.at(-1).form.get('token'), 'refresh-A');
  assert.equal(connection(s.db), undefined);

  const again = await connected(google);
  const down = async () => {
    throw new Error('offline');
  };
  assert.deepEqual(await disconnect({ ...again, fetch: down }), { ok: true, revoked: false });
  assert.equal(connection(again.db), undefined);
});

test('the scheduler does nothing without a connection and never runs two fetches at once', async () => {
  const empty = setup();
  let runs = 0;
  const idle = startScheduler({ ...empty, sync: async () => ({ ok: true, n: runs++ }), log: () => {} });
  assert.equal(await idle.tick(), 'idle');
  idle.stop();
  assert.equal(runs, 0);

  const s = await connected(fakeGoogle());
  let release;
  let active = 0;
  let most = 0;
  const slow = async () => {
    most = Math.max(most, ++active);
    await new Promise((r) => (release = r));
    active--;
    return { ok: true };
  };
  const scheduler = startScheduler({ ...s, sync: slow, log: () => {} });
  const first = scheduler.tick();
  await new Promise((r) => setImmediate(r));
  assert.equal(await scheduler.tick(), 'busy');
  release();
  assert.equal(await first, 'ran');
  assert.equal(most, 1);
  scheduler.stop();
});

test('the scheduler fetches on its timer, survives a fetch that throws, and stops when told', async () => {
  const s = await connected(fakeGoogle());
  const logged = [];
  let runs = 0;
  const scheduler = startScheduler({
    ...s,
    every: 5,
    jitter: 0,
    log: (line) => logged.push(line),
    sync: async () => {
      runs++;
      throw new Error('boom');
    },
  });
  await new Promise((r) => setTimeout(r, 60));
  scheduler.stop();
  assert.ok(runs >= 2, `ran ${runs} times`);
  assert.match(logged[0], /Fitbit fetch failed: boom/);
  const stoppedAt = runs;
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(runs, stoppedAt);
});

test('two fetches of the same database at the same time are one fetch', async () => {
  const google = fakeGoogle({ points: firstDay() });
  const s = await connected(google);
  const [a, b] = await Promise.all([sync(s, google), sync(s, google)]);
  assert.deepEqual([a.ok, b.skipped], [true, 'already running']);
});
