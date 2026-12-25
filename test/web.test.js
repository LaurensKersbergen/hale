import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDb } from '../src/db.js';
import { createAuth } from '../src/auth.js';
import { createApp } from '../src/app.js';
import { openAccounts } from '../src/accounts.js';
import { ingest } from '../src/ingest.js';
import { createSecrets, newKey } from '../src/secrets.js';
import { demoPayload } from '../scripts/demo.js';
import { getMemory, remember } from '../src/memory.js';

// These tests drive the real page in a real browser. A machine without Playwright or Chrome
// skips them, so `npm test` still passes there; the reason is printed. With BROWSER_REQUIRED set,
// as in CI, a missing browser is a failure: otherwise nobody would notice that nothing ran.
const KEY = 'web-test-owner-key-0123456789';
let skip = null;
let chromium = null;
try {
  ({ chromium } = await import('playwright'));
} catch {
  skip = 'Playwright is not installed (npm install playwright, or set up a global copy).';
}
const chrome = process.env.CHROME_PATH || ['/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser'].find(existsSync);
let browser = null;
if (!skip) {
  try {
    // The tests do not call the internet, and neither does the browser they drive. Left to
    // itself Chrome asks accounts.google.com about a signed-in account when it starts. With
    // these two flags it goes through no proxy and can find no host but this computer.
    browser = await chromium.launch({ ...(chrome ? { executablePath: chrome } : {}), args: ['--no-sandbox', '--no-proxy-server', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost'] });
  } catch (err) {
    skip = `No browser could be started: ${String(err.message).split('\n')[0]}`;
  }
}
if (skip && process.env.BROWSER_REQUIRED) throw new Error(skip);

async function boot() {
  const db = openDb(':memory:');
  const auth = createAuth(db, KEY);
  const now = Date.now() / 1000;
  const demo = demoPayload({ now: now * 1000 });
  ingest(db, { ...demo, samples: demo.samples.filter((s) => s.metric !== 'heart_rate') }, { now });
  // Heart rate from two providers, one of which stopped five days ago: that is what raises the banner.
  const hr = (source, base, type) => Array.from({ length: 24 * 40 }, (_, h) => ({ metric: 'heart_rate', start: Math.floor(now) - h * 3600, end: Math.floor(now) - h * 3600, value: base + (h % 17), source, device: { type } }));
  ingest(db, { samples: hr('Fitbit Charge', 62, 'band') }, { now: now - 5 * 86400, provider: 'fitbit' });
  ingest(db, { samples: hr('Forerunner', 70, 'watch') }, { now, provider: 'garmin' });
  const server = createServer(createApp({ db, auth, secrets: createSecrets({ current: newKey() }) }));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return { base: `http://127.0.0.1:${server.address().port}`, close: () => server.close(), db };
}

test('the page shows what the server can do', { skip: skip || false }, async (t) => {
  const app = await boot();
  const context = await browser.newContext({ viewport: { width: 1100, height: 900 } });
  const page = await context.newPage();
  t.after(async () => {
    await context.close();
    app.close();
  });

  await t.test('sign in', async () => {
    await page.goto(app.base + '/');
    // The papers can be found before signing in.
    await page.waitForSelector('#owner-key');
    assert.deepEqual(await page.locator('main .legal a').evaluateAll((links) => links.map((a) => a.getAttribute('href'))), ['/privacy', '/terms', '/security']);
    await page.fill('#owner-key', KEY);
    await page.click('button[type=submit]');
    await page.waitForSelector('.pillar');
    assert.equal(await page.locator('.sidebar .brand').innerText(), 'Olna');
    // Alone on a server of their own: nobody is asked for consent.
    assert.equal(await page.locator('#data-consent').count(), 0);
  });

  // From here on nothing may reach the console: that includes every content security policy violation.
  const problems = [];
  page.on('console', (m) => ['error', 'warning'].includes(m.type()) && problems.push(m.text()));
  page.on('pageerror', (e) => problems.push(String(e)));
  const go = async (route) => {
    await page.goto(`${app.base}/#/${route}`);
    await page.waitForSelector('main h1');
  };

  await t.test('what needs attention is on Today with the provider named; elsewhere a dot on the Today link', async () => {
    assert.match(await page.locator('.alert').innerText(), /Nothing has arrived from Fitbit/);
    assert.equal(await page.locator('.side-link .nav-dot').count(), 0, 'no dot while Today itself is open');
    await go('settings');
    assert.equal(await page.locator('.alert').count(), 0);
    assert.equal(await page.locator('.side-link .nav-dot').count(), 1);
    assert.match(await page.locator('.side-link[href="#/"]').innerText(), /needs attention/);
  });

  await t.test('sources and deliveries', async () => {
    await go('sources');
    await page.waitForSelector('.source');
    // Providers are shown by the name people know; the server keeps its own codes.
    const text = await page.locator('main').innerText();
    for (const name of ['iPhone', 'Fitbit', 'Garmin', 'Apple Watch', 'Forerunner']) assert.ok(text.includes(name), name);
    assert.match(await page.locator('.badge.is-warn').first().innerText(), /Quiet/);
    // The devices of a source open from its row.
    await page.getByRole('button', { name: /^Garmin/ }).click();
    assert.match(await page.locator('dialog .devices').innerText(), /Forerunner/);
    assert.equal(await page.locator('dialog').getByRole('button', { name: 'Delete data from Garmin' }).count(), 1);
    await page.getByRole('button', { name: 'Close' }).click();
    await page.locator('dialog').waitFor({ state: 'detached' });
    await go('sources/deliveries');
    await page.waitForSelector('.run');
    assert.ok((await page.locator('.run').count()) >= 3);
    assert.equal(await page.getByRole('button', { name: 'Show more' }).count(), 0, 'few deliveries: nothing more to show');
  });

  await t.test('data: one picker, a chart with its table, one line per source on request', async () => {
    await go('data');
    await page.waitForSelector('svg.chart');
    assert.equal(await page.locator('svg.chart path.line').count(), 1);
    await page.getByRole('button', { name: 'Compare sources' }).click();
    await page.waitForFunction(() => document.querySelectorAll('svg.chart path.line').length === 2);
    assert.match((await page.locator('svg.chart').getAttribute('aria-label')) || '', /Heart rate, last 30 days.*Lowest/);
    assert.deepEqual(await page.locator('table.values thead th').allInnerTexts(), ['Day', 'Fitbit', 'Garmin']);
    assert.ok((await page.locator('table.values tbody tr').count()) >= 25);
    await page.getByRole('button', { name: '7 days' }).click();
    await page.waitForFunction(() => /hour/.test(document.querySelector('svg.chart')?.getAttribute('aria-label') || ''));
    await page.selectOption('select[name=kind]', 'steps');
    await page.waitForFunction(() => /^Steps/.test(document.querySelector('svg.chart')?.getAttribute('aria-label') || ''));
    // Steps come from one source, so there is nothing to compare.
    assert.equal(await page.getByRole('button', { name: 'Compare sources' }).count(), 0);
  });

  await t.test('recovery shows what moved: resting heart rate when that is off and HRV is not', async () => {
    const night = new Date().toISOString().slice(0, 10);
    const facts = { hrv_last_night_ms: 60, hrv_last_night_date: night, resting_hr_last_night: 61, resting_hr_last_night_date: night, led_by: 'resting_hr' };
    const show = async (change) => {
      await page.route('**/api/briefing', async (route) => {
        const response = await route.fetch();
        const json = await response.json();
        const recovery = json.pillars.find((p) => p.id === 'recovery');
        Object.assign(recovery, { status: 'off_track', facts: { ...facts, ...change } });
        await route.fulfill({ response, json });
      });
      await page.goto('about:blank');
      await go('');
      const tile = page.locator('.pillar.is-recovery');
      await tile.waitFor();
      const seen = [(await tile.locator('.pillar-value').innerText()).replace(/\s+/g, ' '), await tile.locator('a').getAttribute('href')];
      await page.unroute('**/api/briefing');
      return seen;
    };
    assert.deepEqual(await show({}), ['61 bpm resting heart rate', '#/data/resting_hr']);
    assert.deepEqual(await show({ led_by: 'hrv' }), ['60 ms HRV', '#/data/hrv']);
    // A watch that is off at night: the average of the week, under the heading of the week.
    assert.deepEqual(await show({ hrv_last_night_ms: null, hrv_7d_ms: 58, led_by: 'hrv' }), ['58 ms HRV', '#/data/hrv']);
    assert.deepEqual(await show({ led_by: 'hrv_rmssd', hrv_kind: 'rmssd' }), ['60 ms HRV (RMSSD)', '#/data/hrv_rmssd']);
    await page.goto('about:blank');
  });

  await t.test('Today asks for a birth year when strain waits for it, and shows strain and the sleep needed tonight', async () => {
    const today = async (change) => {
      await page.route('**/api/briefing', async (route) => {
        const response = await route.fetch();
        const json = await response.json();
        const facts = (id) => json.pillars.find((p) => p.id === id).facts;
        change(facts('cardio'), facts('sleep'), json);
        await route.fulfill({ response, json });
      });
      await page.goto('about:blank');
      await go('');
      await page.locator('.pillar-block').first().waitFor();
      const block = page.locator('.pillar-block', { has: page.locator('h2', { hasText: /^Today$/ }) });
      const seen = await block.locator('.pillar').evaluateAll((list) => list.map((li) => [li.querySelector('.pillar-name').innerText.trim(), li.querySelector('.pillar-value').innerText.replace(/\s+/g, ' '), li.querySelector('a').getAttribute('href')]));
      await page.unroute('**/api/briefing');
      return seen;
    };
    const none = (cardio, sleep) => {
      for (const key of Object.keys(cardio)) if (key.startsWith('strain')) delete cardio[key];
      delete sleep.need_tonight_min;
    };
    const tonight = ['Sleep tonight', '8h10 lights out 21:30', '#/data/sleep'];
    const slept = (sleep) => Object.assign(sleep, { need_tonight_min: 490, lights_out: '21:30' });
    assert.deepEqual(await today((c, s) => (none(c, s), slept(s), (c.strain_needs = 'birth_year'))), [['Strain', '– Add your birth year', '#/settings/general'], tonight]);
    const strain = (c, day) => Object.assign(c, { strain_pct: 112, strain_day: day, strain_target_low: 40, strain_target_high: 60 });
    assert.deepEqual(await today((c, s, b) => (none(c, s), slept(s), strain(c, b.date))), [['Strain', '112% (target 40–60%)', '#/data/strain'], tonight]);
    // Yesterday's strain is not today's, and without either there is no heading.
    assert.deepEqual(await today((c, s) => (none(c, s), strain(c, '2026-01-01'))), []);
  });

  await t.test('a tile and the chart behind it give the same number, in every range', async () => {
    await page.goto('about:blank');
    await go('');
    await page.locator('.pillar').first().waitFor();
    const tiles = await page.locator('.pillar-block', { hasNot: page.locator('h2', { hasText: /^Today$/ }) }).locator('.pillar:has(a)').evaluateAll((list) => list.map((li) => [li.querySelector('a').getAttribute('href'), li.querySelector('.pillar-value strong').innerText]));
    assert.ok(tiles.length >= 3);
    for (const [href, number] of tiles) {
      await go(href.slice(2));
      for (const range of ['7 days', '30 days', '90 days', 'A year']) {
        await page.getByRole('button', { name: range, exact: true }).click();
        await page.waitForFunction((r) => document.querySelector('svg.chart') && !document.querySelector('.chart-area.is-loading') && (document.querySelector('svg.chart').getAttribute('aria-label') || '').includes(`last ${r.toLowerCase().replace(/^a /, '')},`), range);
        assert.equal(await page.locator('.chart-value strong').innerText(), number, `${href}, ${range}`);
        assert.match(await page.locator('.chart-when').first().innerText(), /^(Last night|Night of .+|7-day average|Last 7 days)$/);
      }
    }
    await page.getByRole('button', { name: '30 days' }).click();
  });

  await t.test('data: a kind without readings in the range says so', async () => {
    await go('data');
    await page.selectOption('select[name=kind]', 'body_fat');
    await page.getByRole('button', { name: '7 days' }).click();
    // Body fat is weighed rarely: either a line or the empty message, never a blank area.
    await page.waitForFunction(() => document.querySelector('svg.chart') || document.querySelector('.chart-area .empty'));
  });

  const prioritiesNow = async () => (await (await page.request.get(app.base + '/api/priorities')).json()).priorities;
  await t.test('which source counts: set a priority, take it back with Undo, set it again, reset it', async () => {
    await go('sources/priority');
    await page.waitForSelector('select[name=provider]');
    await page.selectOption('select[name=kind]', 'heart_rate');
    await page.selectOption('select[name=provider]', 'fitbit');
    await page.getByRole('button', { name: 'Count first' }).click();
    await page.locator('.toast').getByText('Fitbit now counts first for heart rate').waitFor();
    assert.deepEqual((await prioritiesNow()).map((p) => [p.metric, p.provider, p.rank]), [['heart_rate', 'fitbit', 1]]);
    await page.locator('.toast').getByRole('button', { name: 'Undo' }).last().click();
    await page.getByText('No choices yet').waitFor();
    assert.deepEqual(await prioritiesNow(), []);
    await page.selectOption('select[name=kind]', 'heart_rate');
    await page.selectOption('select[name=provider]', 'fitbit');
    await page.getByRole('button', { name: 'Count first' }).click();
    await page.getByRole('button', { name: 'Reset Heart rate' }).click();
    await page.getByText('No choices yet').waitFor();
    assert.deepEqual(await prioritiesNow(), []);
  });

  await t.test('profile is saved', async () => {
    await go('settings');
    await page.waitForSelector('input[name=birth_year]');
    await page.fill('input[name=birth_year]', '1985');
    await page.press('input[name=birth_year]', 'Tab');
    await page.getByText(/^Saved/).first().waitFor();
    const profile = await (await page.request.get(app.base + '/api/profile')).json();
    assert.equal(profile.birth_year, 1985);
    await page.waitForFunction(() => /Heart rate zones count from/.test(document.body.innerText));
  });

  await t.test('the written profile is saved as the person leaves a field, and shown as text only', async () => {
    await go('settings/profile');
    await page.waitForSelector('textarea[name=goals]');
    assert.match(await page.locator('main').innerText(), /Every agent you connect reads this/);
    assert.deepEqual(await page.locator('textarea').evaluateAll((fields) => fields.map((f) => f.name)), ['about', 'goals', 'health', 'preferences', 'other']);
    const markup = '<img src=x onerror="window.injected = 1">Run 10 km\nunder 50 minutes';
    await page.fill('textarea[name=goals]', markup);
    await page.press('textarea[name=goals]', 'Tab');
    await page.getByText('Saved', { exact: true }).first().waitFor();
    assert.equal((await (await page.request.get(app.base + '/api/profile')).json()).sections.goals.text, markup);
    // Opened again, it is the same text, and none of it became part of the page.
    await go('settings/profile');
    await page.waitForSelector('textarea[name=goals]');
    assert.equal(await page.inputValue('textarea[name=goals]'), markup);
    assert.match(await page.locator('main').innerText(), /Last changed on/);
    assert.deepEqual([await page.evaluate(() => window.injected), await page.locator('main img').count()], [undefined, 0]);
    // Emptying a field removes the section.
    await page.fill('textarea[name=goals]', '');
    await page.press('textarea[name=goals]', 'Tab');
    await page.getByText('Removed', { exact: true }).first().waitFor();
    assert.equal((await (await page.request.get(app.base + '/api/profile')).json()).sections.goals.text, '');
  });

  await t.test('what agents saved is listed with who saved it, as text, and can be forgotten and brought back', async () => {
    const coach = { kind: 'agent', ref: 7, name: 'Coach <img src=x onerror="window.injected = 2">' };
    const fact = remember(app.db, { kind: 'fact', section: 'health', text: 'Knee <b>surgery</b> in 2019' }, { by: coach }).memory;
    remember(app.db, { kind: 'note', text: 'Felt rested after the long weekend' }, { by: coach });
    await go('settings/profile');
    const list = page.locator('#memories');
    await list.waitFor();
    assert.equal(await list.locator('li').count(), 2);
    const first = list.locator('li', { hasText: 'Knee' });
    assert.equal(await first.locator('.row-name').innerText(), 'Knee <b>surgery</b> in 2019');
    assert.match(await first.locator('.row-sub').innerText(), /^Fact · Conditions and medication · saved by Coach <img src=x onerror="window.injected = 2">/);
    assert.deepEqual([await page.evaluate(() => window.injected), await page.locator('main img, main b').count()], [undefined, 0]);
    await first.getByRole('button', { name: /^Forget/ }).click();
    await page.locator('#memories-forgotten').waitFor({ state: 'attached' });
    assert.equal(getMemory(app.db, fact.id).forgotten_at != null, true);
    await page.getByText(/^Forgotten \(1\)/).click();
    await page.locator('#memories-forgotten li').getByRole('button', { name: /^Restore/ }).click();
    await page.locator('#memories-forgotten').waitFor({ state: 'detached' });
    assert.equal(getMemory(app.db, fact.id).forgotten_at, null);
    assert.equal(await page.locator('#memories li').count(), 2);
  });

  await t.test('keeping and leaving, and the server', async () => {
    await go('settings/data');
    // What a good default covers is behind Advanced, closed until asked for.
    assert.equal(await page.locator('select[name=retention]').isVisible(), false);
    await page.getByText('Advanced', { exact: true }).click();
    await page.waitForSelector('select[name=retention]');
    assert.match(await page.locator('main').innerText(), /Older readings are removed once a day/);
    await page.selectOption('select[name=retention]', 'days');
    await page.fill('input[name=retention_days]', '400');
    // Saving a number of days asks first, in the page's own dialog, and says what will be removed.
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    const asked = page.locator('dialog.is-alert');
    assert.match(await asked.innerText(), /400 days.*removed for good/s);
    // Cancel changes nothing, and so does Escape.
    await asked.getByRole('button', { name: 'Cancel' }).click();
    await asked.waitFor({ state: 'detached' });
    assert.equal((await (await page.request.get(app.base + '/api/status')).json()).retention_days, null);
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await asked.waitFor();
    // The question starts on its title, so Enter alone removes nothing.
    assert.equal(await page.evaluate(() => document.activeElement.tagName), 'H2');
    await page.keyboard.press('Escape');
    await asked.waitFor({ state: 'detached' });
    assert.equal((await (await page.request.get(app.base + '/api/status')).json()).retention_days, null);
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await asked.getByRole('button', { name: 'Remove older readings' }).click();
    await page.getByText('Saved', { exact: true }).first().waitFor();
    const kept = await (await page.request.get(app.base + '/api/status')).json();
    assert.equal(kept.retention_days, 400);
    assert.equal(kept.retention_confirmed, true);
    assert.equal(await page.locator('a[href="/api/export"]').count(), 1);
    assert.equal(await page.locator('a[href="/api/backup"]').count(), 1);
    // Payloads are stored, so turning this off asks what to do with them. Cancel leaves it on.
    await page.getByRole('button', { name: 'Turn off' }).click();
    await asked.getByRole('button', { name: 'Cancel' }).click();
    await asked.waitFor({ state: 'detached' });
    assert.equal((await (await page.request.get(app.base + '/api/status')).json()).raw_storage, 'on');
    await page.getByRole('button', { name: 'Turn off' }).click();
    await asked.getByRole('button', { name: 'Stop and keep them' }).click();
    await page.getByText('New payloads are not kept').waitFor();
    assert.equal((await (await page.request.get(app.base + '/api/status')).json()).raw_storage, 'off');
    await go('settings/server');
    assert.match(await page.locator('main').innerText(), /Version\s*\n?\s*\d+\.\d+\.\d+/);
  });

  await t.test('deleting all health data asks first and says what stays', async () => {
    await go('settings/data');
    await page.locator('#wipe').click();
    const asked = page.locator('dialog.is-alert');
    assert.match(await asked.innerText(), /Delete all health data\?[\s\S]*the record of your consent stay/);
    await asked.getByRole('button', { name: 'Cancel' }).click();
    await asked.waitFor({ state: 'detached' });
    assert.ok((await (await page.request.get(app.base + '/api/status')).json()).coverage.length > 0, 'nothing was deleted');
  });

  await t.test('fitbit offers to connect', async () => {
    await go('connections');
    await page.getByText('Not connected').waitFor();
    assert.equal(await page.getByRole('button', { name: 'Connect Fitbit' }).count(), 1);
  });

  await t.test('before Google: what Hale reads and how to stop, and nothing is asked until Continue', async () => {
    let asked = 0;
    await page.route('**/api/providers/google-health/connect', (route) => {
      asked++;
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true, url: `${app.base}/healthz`, start: `${app.base}/healthz`, redirect_uri: `${app.base}/api/providers/google-health/callback`, expires_in: 600 }) });
    });
    await page.getByRole('button', { name: 'Connect Fitbit' }).click();
    const text = await page.locator('#fitbit-disclosure').innerText();
    // The three groups are the three read-only scopes the server asks Google for.
    assert.match(text, /your activity and fitness, your health measurements and your sleep/);
    assert.match(text, /email address of your Google account/);
    assert.match(text, /cannot do: change or delete anything at Google or Fitbit/);
    assert.match(text, /the computer this Olna runs on, kept apart from everyone else/);
    assert.match(text, /How to stop: choose Disconnect/);
    assert.match(text, /How to delete: .*Delete data under Sources.*Delete all health data under Settings/);
    assert.equal(asked, 0, 'reading the screen sends nobody to Google');
    await page.locator('dialog').getByRole('button', { name: 'Cancel' }).click();
    await page.locator('dialog').waitFor({ state: 'detached' });
    assert.equal(asked, 0, 'neither does closing it');
    await page.getByRole('button', { name: 'Connect Fitbit' }).click();
    const popup = page.waitForEvent('popup');
    await page.locator('#fitbit-continue').click();
    await (await popup).close();
    await page.getByRole('link', { name: 'Open the Google sign-in' }).waitFor();
    assert.equal(asked, 1);
    await page.unroute('**/api/providers/google-health/connect');
  });

  await t.test('a connected Fitbit says how it stands in words anyone knows', async () => {
    const now = Math.floor(Date.now() / 1000);
    const put = (status, synced, error) => app.db.run("INSERT OR REPLACE INTO connections (provider, account, status, secret, scopes, cursor, connected, last_synced, last_error) VALUES ('google-health', 'sam@example.com', ?, x'00', '', '{}', ?, ?, ?)", status, now - 60, synced, error);
    const row = page.locator('.row.conn', { hasText: 'Fitbit' });
    const look = async (...state) => {
      put(...state);
      await go('settings');
      await go('connections');
      await row.getByRole('button', { name: 'Manage Fitbit' }).click();
      const text = `${await row.innerText()}\n${await page.locator('dialog').innerText()}`;
      await page.getByRole('button', { name: 'Close' }).click();
      await page.locator('dialog').waitFor({ state: 'detached' });
      assert.doesNotMatch(text, /fetch|error|payload|node hale|token/i);
      return text;
    };
    // Just connected is not a problem, though nothing has come in yet.
    const first = await look('active', null, null);
    assert.match(first, /your history is on its way/);
    assert.match(first, /Connected/);
    assert.doesNotMatch(first, /Quiet/);
    assert.match(await look('active', now - 180, null), /updated 3 min ago[\s\S]*Update now/);
    assert.match(await look('active', now - 180, '1 of 17 data types failed. steps: Google Health answered 500'), /The last update did not work completely/);
    assert.match(await look('reconnect', now - 180, 'invalid_grant: run node hale connect fitbit'), /Google asks you to sign in again[\s\S]*Connect again/);
    app.db.run('DELETE FROM connections');
  });

  await t.test('the papers are pages of the server, linked from the foot of every page', async () => {
    await go('settings');
    assert.deepEqual(await page.locator('footer.foot a').evaluateAll((links) => links.map((a) => a.getAttribute('href'))), ['/privacy', '/terms', '/security']);
    for (const [path, title] of [['/privacy', 'Privacy statement'], ['/terms', 'Terms of use'], ['/security', 'Security']]) {
      const res = await page.goto(app.base + path);
      assert.equal(res.status(), 200);
      assert.equal(await page.locator('main.doc h1').innerText(), title);
      // The stylesheet of the page applies: the strict policy did not block it.
      assert.equal(await page.locator('main.doc').evaluate((el) => getComputedStyle(el).maxWidth), '720px');
      // While the owner still has decisions to make, the page says it is a draft.
      const open = (await res.text()).includes('[DECISION');
      assert.equal(await page.getByText('Draft: not final').count(), open ? 1 : 0, path);
      assert.equal(await page.locator('main.doc script').count(), 0);
    }
    await page.setViewportSize({ width: 375, height: 800 });
    await page.goto(app.base + '/privacy');
    assert.ok((await page.evaluate(() => document.documentElement.scrollWidth)) <= 375, 'the privacy statement fits a phone');
    await page.setViewportSize({ width: 1100, height: 900 });
    await go('');
  });

  await t.test('the command menu goes to any page and runs the main actions', async () => {
    await go('');
    await page.keyboard.press('Control+k');
    const menu = page.locator('dialog.is-command');
    await menu.getByRole('combobox').waitFor();
    assert.ok((await menu.getByRole('option').count()) >= 10);
    await page.keyboard.type('conn');
    assert.deepEqual(await menu.getByRole('option').allInnerTexts().then((all) => all.map((x) => x.split('\n')[0])), ['Connections', 'Connect an agent']);
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => location.hash === '#/connections');
    await menu.waitFor({ state: 'detached' });
    // The same menu opens from the button in the sidebar, for whoever does not use the keys.
    await page.locator('#open-menu').click();
    await page.keyboard.type('pair');
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('ArrowUp');
    await page.keyboard.press('Enter');
    await page.getByRole('dialog', { name: 'Pair iPhone' }).waitFor();
    await page.keyboard.press('Escape');
    await page.locator('dialog').waitFor({ state: 'detached' });
    await page.keyboard.press('Control+k');
    await page.keyboard.type('zzzz');
    await menu.getByText('No results').waitFor();
    await page.keyboard.press('Escape');
    await menu.waitFor({ state: 'detached' });
  });

  await t.test('keyboard shortcuts: G then a letter goes to a page, ? lists them, and they can be turned off', async () => {
    await go('');
    await page.keyboard.press('g');
    await page.keyboard.press('d');
    await page.waitForFunction(() => location.hash === '#/data');
    // Typing in a field is typing: no shortcut fires there.
    await go('settings');
    await page.locator('input[name=sleep_hours]').focus();
    await page.keyboard.press('g');
    await page.keyboard.press('t');
    assert.equal(await page.evaluate(() => location.hash), '#/settings');
    await page.locator('main').focus();
    await page.keyboard.press('?');
    const list = page.getByRole('dialog', { name: 'Keyboard shortcuts' });
    assert.match(await list.innerText(), /Go to Today[\s\S]*Go to Settings/);
    await list.locator('#single-keys').uncheck();
    await page.keyboard.press('Escape');
    await list.waitFor({ state: 'detached' });
    await page.keyboard.press('g');
    await page.keyboard.press('d');
    await page.waitForTimeout(200);
    assert.equal(await page.evaluate(() => location.hash), '#/settings', 'turned off: the keys do nothing');
    // The list is still reachable without a key, and turns them on again.
    await page.getByRole('button', { name: /Shortcuts/ }).click();
    await list.locator('#single-keys').check();
    await page.keyboard.press('Escape');
    await list.waitFor({ state: 'detached' });
    await page.keyboard.press('g');
    await page.keyboard.press('t');
    await page.waitForFunction(() => location.hash === '#/');
  });

  await t.test('copying a value says so in place', async () => {
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);
    await go('connections');
    await page.getByRole('button', { name: 'Connect agent' }).click();
    await page.locator('#connect-more').click();
    await page.locator('#app-other').click();
    const copy = page.locator('dialog .copy').first();
    await copy.click();
    await page.locator('dialog .copy.is-done').waitFor();
    // The two words share one place: "Copied" is the one that shows, and the one that is read out.
    assert.equal(await copy.getByRole('status').innerText(), 'Copied');
    await page.waitForFunction(() => {
      const shows = (part) => getComputedStyle(document.querySelector(`dialog .copy-word .swap-${part}`)).opacity;
      return shows('to') === '1' && shows('from') === '0';
    });
    assert.equal(await page.evaluate(() => navigator.clipboard.readText()), `${app.base}/mcp`);
    await page.keyboard.press('Escape');
    await page.locator('dialog').waitFor({ state: 'detached' });
  });

  await t.test('connecting an agent: choose the app, then the steps for that app alone', async () => {
    await go('connections');
    await page.getByRole('button', { name: 'Connect agent' }).click();
    const dialog = page.locator('dialog.is-sheet');
    // One thing on the first page: which app. Each has its own mark and says how much work it is.
    await dialog.locator('#connect-apps').waitFor();
    assert.equal(await dialog.locator('select').count(), 0);
    assert.equal(await dialog.locator('#connect-apps .row-press').count(), 6);
    assert.equal(await dialog.locator('#connect-apps .agent-mark').count(), 6);
    // This server is on 127.0.0.1: apps on the computer come first, and apps in the cloud say why not.
    assert.match(await dialog.locator('#app-cursor').innerText(), /Cursor\s+One click/);
    await dialog.locator('#connect-more').click();
    assert.match(await dialog.locator('#app-claude').innerText(), /Claude\s+Needs a public address/);
    await dialog.locator('#app-claude').click();
    await dialog.getByText("Claude connects from Anthropic's servers").waitFor();
    assert.equal(await dialog.getByRole('link', { name: 'Make it reachable' }).count(), 1);
    await dialog.getByRole('button', { name: 'Back' }).click();
    await dialog.locator('#app-claude-code').click();
    await dialog.getByText(`claude mcp add --transport http olna --scope user ${app.base}/mcp`).waitFor();
    await dialog.getByText('Good to know').click();
    await dialog.getByText('Tried with Olna.').waitFor();
    await dialog.getByRole('button', { name: 'Back' }).click();
    await dialog.locator('#app-cursor').click();
    await dialog.getByText('Waiting for Cursor', { exact: true }).waitFor();
    const href = await dialog.getByRole('link', { name: 'Add to Cursor' }).getAttribute('href');
    assert.ok(href.startsWith('cursor://anysphere.cursor-deeplink/mcp/install?name=olna&config='));
    assert.deepEqual(JSON.parse(Buffer.from(new URLSearchParams(href.split('?')[1]).get('config'), 'base64').toString()), { url: `${app.base}/mcp` });
    // The other way is there, folded.
    await dialog.getByText('Do it by hand, and good to know').click();
    await dialog.getByText('"mcpServers"').waitFor();
    assert.ok((await page.evaluate(() => document.querySelector('dialog .dialog-body').scrollWidth <= document.querySelector('dialog .dialog-body').clientWidth)), 'no sideways scrolling');
    await page.keyboard.press('Escape');
    await page.locator('dialog').waitFor({ state: 'detached' });
  });

  await t.test('phone width: a tab bar with five places, and no sideways scrolling anywhere', async () => {
    await page.setViewportSize({ width: 375, height: 800 });
    await go('');
    assert.equal(await page.locator('.sidebar').isVisible(), false);
    assert.deepEqual(await page.locator('.tabbar a').allInnerTexts().then((all) => all.map((x) => x.trim().split('\n')[0])), ['Today', 'Data', 'Sources', 'Connections', 'Settings']);
    await page.locator('.tabbar').getByRole('link', { name: 'Data' }).click();
    await page.waitForFunction(() => location.hash === '#/data');
    await page.locator('.tabbar a[aria-current=page]', { hasText: 'Data' }).waitFor();
    // Settings is a list of parts on a phone; a part opens from it and leads back.
    await page.locator('.tabbar').getByRole('link', { name: 'Settings' }).click();
    await page.locator('.subnav').getByRole('link', { name: 'Data' }).click();
    await page.locator('#wipe').waitFor();
    assert.equal(await page.locator('.subnav').isVisible(), false);
    await page.locator('.crumb').click();
    await page.waitForFunction(() => location.hash === '#/settings');
    // The URL changes before the settings view finishes rendering.
    await page.locator('.subnav').waitFor({ state: 'visible', timeout: 5000 });
    for (const route of ['', 'data', 'sources', 'sources/deliveries', 'sources/priority', 'connections', 'settings', 'settings/general', 'settings/profile', 'settings/data', 'settings/account', 'settings/server']) {
      await go(route);
      await page.waitForTimeout(600);
      const width = await page.evaluate(() => document.documentElement.scrollWidth);
      assert.ok(width <= 375, `${route || 'today'} is ${width}px wide`);
    }
    await page.setViewportSize({ width: 320, height: 700 });
    for (const route of ['', 'data', 'connections', 'settings/data', 'settings/profile']) {
      await go(route);
      await page.waitForTimeout(400);
      const width = await page.evaluate(() => document.documentElement.scrollWidth);
      assert.ok(width <= 320, `${route || 'today'} is ${width}px wide at 320`);
    }
    await page.setViewportSize({ width: 1100, height: 900 });
  });

  await t.test('the console stayed clean', () => assert.deepEqual(problems, []));
});

test('several people: the admin invites, a member joins and sees only their own place', { skip: skip || false }, async (t) => {
  const dataDir = mkdtempSync(join(tmpdir(), 'hale-web-'));
  const accounts = openAccounts({ dataDir, ownerKey: KEY });
  const server = createServer(createApp({ accounts, dataDir, secrets: createSecrets({ current: newKey() }), trustProxy: false }));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const adminContext = await browser.newContext({ viewport: { width: 1100, height: 900 } });
  const memberContext = await browser.newContext({ viewport: { width: 375, height: 800 } });
  t.after(async () => {
    await adminContext.close();
    await memberContext.close();
    await new Promise((r) => server.close(r));
    accounts.close();
    rmSync(dataDir, { recursive: true, force: true });
  });
  const problems = [];
  const watch = (page) => {
    page.on('console', (m) => ['error', 'warning'].includes(m.type()) && problems.push(m.text()));
    page.on('pageerror', (e) => problems.push(String(e)));
  };

  const admin = await adminContext.newPage();
  watch(admin);
  let link = null;
  await t.test('the admin sees People in Settings and makes an invitation', async () => {
    await admin.goto(`${base}/#key=${KEY}`);
    // The first step says what the app sends: every kind the person allows, not "a few".
    await admin.getByText('What is sent').click();
    const lead = await admin.locator('.onboarding .lead').innerText();
    assert.match(lead, /every kind of measurement you allow on the Health permission screen/);
    assert.doesNotMatch(lead, /the few|Nothing else leaves/);
    await admin.getByRole('button', { name: 'Skip setup' }).click();
    await admin.goto(`${base}/#/settings/people`);
    await admin.getByRole('heading', { name: 'People', exact: true }).waitFor();
    await admin.locator('#invite').click();
    await admin.getByText('It works once, for 7 days').waitFor();
    const fields = await admin.locator('dialog .field-box code').allInnerTexts();
    assert.match(fields[0], /^[A-Z0-9]{5}(-[A-Z0-9]{5}){3}$/);
    assert.equal(fields[1], `${base}/#join=${fields[0]}`);
    link = fields[1];
    await admin.getByRole('button', { name: 'Close' }).click();
    await admin.getByText('Invitation, not used yet').waitFor();
  });

  const member = await memberContext.newPage();
  await t.test('the invited person joins, is told to save the key, and signs in with it', async () => {
    await member.goto(link);
    await member.waitForSelector('#join-name');
    assert.equal(await member.inputValue('#join-code'), link.split('#join=')[1]);
    assert.equal(new URL(member.url()).hash, '', 'the code is taken out of the address bar');
    watch(member);
    // One step per screen: who they are first. The way on opens when both fields are filled.
    assert.equal(await member.getByRole('button', { name: 'Continue' }).isDisabled(), true);
    await member.fill('#join-name', 'Mila');
    await member.getByRole('button', { name: 'Continue' }).click();
    await member.waitForSelector('#join-consent');
    // The next screen says what is stored, links to the papers, and says how consent is taken back.
    const told = await member.locator('main').innerText();
    assert.match(told, /What Olna stores for you on this server/);
    assert.match(told, /every kind you allow in Apple Health/);
    assert.match(told, /take your consent back at any time by removing your account under Settings/);
    assert.deepEqual(await member.locator('.consent-data a').evaluateAll((links) => links.map((a) => a.getAttribute('href'))), ['/privacy', '/terms']);
    assert.ok((await member.evaluate(() => document.documentElement.scrollWidth)) <= 375);
    // The box is not ticked for them, and without it nobody joins.
    assert.equal(await member.isChecked('#join-consent'), false);
    await member.getByRole('button', { name: 'Join' }).click();
    await member.getByText('Olna stores health data only with your consent. Tick the box to agree.').waitFor();
    assert.equal(await member.getByText('Save this key now.').count(), 0);
    assert.equal((await (await admin.request.get(`${base}/api/admin/users`)).json()).users.length, 1);
    await member.check('#join-consent');
    await member.getByRole('button', { name: 'Join' }).click();
    await member.getByText('Save this key now.').waitFor();
    const key = await member.locator('.field-box code').innerText();
    assert.match(key, /^hale_u_[A-Za-z0-9_-]{43}$/);
    assert.equal(await member.locator('#key-continue').isDisabled(), true, 'no way on before the key is saved');
    assert.ok((await member.evaluate(() => document.documentElement.scrollWidth)) <= 375);
    await member.check('#key-saved');
    await member.locator('#key-continue').click();
    // Nothing is connected yet, so the two steps of setting up come first.
    await member.waitForSelector('.onboarding');
    // Signing out and in again with the key works too.
    await memberContext.clearCookies();
    await member.goto(base + '/');
    await member.fill('#owner-key', key);
    await member.click('button[type=submit]');
    await member.waitForSelector('.onboarding');
    // They agreed when they joined, so they are not asked again.
    assert.equal(await member.locator('#data-consent').count(), 0);
    const me = await (await member.request.get(`${base}/api/me`)).json();
    assert.equal(me.consent.needed, false);
    assert.equal(typeof me.consent.given_at, 'number');
  });

  await t.test('a member has no People part, and can remove their own account', async () => {
    await member.getByRole('button', { name: 'Skip setup' }).click();
    await member.goto(`${base}/#/settings/account`);
    await member.getByText('Signed in as Mila').waitFor();
    assert.equal(await member.locator('.subnav a', { hasText: 'People' }).count(), 0);
    await member.goto(`${base}/#/settings/people`);
    await member.waitForSelector('main h1');
    assert.equal(await member.getByRole('heading', { name: 'People', exact: true }).count(), 0, 'asking for the part by its address shows nothing either');
    await member.goto(`${base}/#/settings/account`);
    await member.getByText('Signed in as Mila').waitFor();
    assert.equal(await member.locator('#remove-account').count(), 1);
    assert.ok((await member.evaluate(() => document.documentElement.scrollWidth)) <= 375);
  });

  await t.test('the admin, no longer alone, is asked for consent once', async () => {
    await admin.reload();
    await admin.waitForSelector('#data-consent');
    assert.equal(await admin.locator('.shell').count(), 0, 'nothing else is shown until they answer');
    assert.equal(await admin.isChecked('#data-consent'), false);
    await admin.locator('#consent-continue').click();
    await admin.getByText('Olna stores health data only with your consent. Tick the box to agree.').waitFor();
    assert.equal((await (await admin.request.get(`${base}/api/me`)).json()).consent.needed, true);
    await admin.check('#data-consent');
    await admin.locator('#consent-continue').click();
    await admin.waitForSelector('.shell');
    assert.equal((await (await admin.request.get(`${base}/api/me`)).json()).consent.needed, false);
    await admin.reload();
    await admin.waitForSelector('.shell');
    assert.equal(await admin.locator('#data-consent').count(), 0, 'asked once');
    // The record can be read back where the person manages their account.
    await admin.goto(`${base}/#/settings/account`);
    assert.match(await admin.locator('#consent-record').innerText(), /^You agreed to the storing of your health data on \w+ \d+, \d{4}, with version \S+ of the privacy statement\.$/);
  });

  await t.test('a lost key: the admin makes a reset code, the member trades it for a new key and sees that it was replaced', async () => {
    await admin.goto(`${base}/#/settings/people`);
    await admin.getByRole('button', { name: 'Reset code for Mila' }).click();
    const asked = admin.locator('dialog.is-alert');
    assert.match(await asked.innerText(), /Nothing changes for them until the code is redeemed\. Whoever redeems it gets their new key/);
    // Cancel makes no code.
    await asked.getByRole('button', { name: 'Cancel' }).click();
    await asked.waitFor({ state: 'detached' });
    assert.notEqual((await (await admin.request.get(`${base}/api/admin/users`)).json()).users.find((u) => u.name === 'Mila').reset?.state, 'open');
    await admin.getByRole('button', { name: 'Reset code for Mila' }).click();
    await asked.getByRole('button', { name: 'Make code' }).click();
    await admin.getByText('It works once, for 24 hours, and is shown only now.').waitFor();
    // The admin is told what the code can do in the wrong hands, their own included.
    await admin.getByText('If you redeemed it yourself, you would be signed in as Mila. They would notice').waitFor();
    const code = await admin.locator('dialog .field-box code').innerText();
    assert.match(code, /^[A-Z0-9]{5}(-[A-Z0-9]{5}){3}$/);
    assert.equal(await admin.locator('dialog').getByText('hale_u_').count(), 0, 'the admin gets a code, never a key');
    await admin.getByRole('button', { name: 'Close' }).click();
    await admin.getByText('reset code open').waitFor();

    // The member is still signed in: nothing changed yet. They sign out and use the code.
    await member.reload();
    await member.getByText('Signed in as Mila').waitFor();
    await member.getByText('Replace the key you sign in with.').waitFor();
    await memberContext.clearCookies();
    await member.goto(base + '/');
    await member.locator('#show-help').click();
    await member.locator('#show-reset').click();
    await member.getByRole('heading', { name: 'I lost my key' }).waitFor();
    // The page takes typing once the sheet is gone, and the field has the focus then.
    await member.locator('dialog').waitFor({ state: 'detached' });
    assert.equal(await member.evaluate(() => document.activeElement.id), 'reset-code');
    assert.ok((await member.evaluate(() => document.documentElement.scrollWidth)) <= 375);
    await member.fill('#reset-code', 'AAAAA-AAAAA-AAAAA-AAAAA');
    await member.getByRole('button', { name: 'Get a new key' }).click();
    await member.getByText('That code is not right, was used already or has expired.').waitFor();
    await member.fill('#reset-code', code);
    // Ending every agent key, send key and connected agent is offered, and on unless turned off.
    await member.getByLabel('Also end every agent key, send key and connected agent').waitFor();
    assert.equal(await member.isChecked('#reset-end-agents'), true);
    await member.getByRole('button', { name: 'Get a new key' }).click();
    await member.getByRole('heading', { name: 'A new key for Mila' }).waitFor();
    await member.getByText('Save this key now.').waitFor();
    await member.getByText(/\d+ keys? and \d+ connected agents? were ended\./).waitFor();
    const fresh = await member.locator('.field-box code').innerText();
    assert.match(fresh, /^hale_u_[A-Za-z0-9_-]{43}$/);
    await member.check('#key-saved');
    await member.locator('#key-continue').click();
    await member.waitForSelector('.shell');
    await member.goto(`${base}/#/settings/account`);
    await member.locator('#key-replaced').getByText(/^Your key was replaced on .*\d{4} \(with a reset code from the admin\)\. If that was not you/).waitFor();
    // The notice says what to do and what to check.
    await member.locator('#key-replaced').getByText(/Change your key now and tick "Also end every agent key, send key and connected agent".*Then look at the keys and connected agents under Connections/).waitFor();
    assert.ok((await member.evaluate(() => document.documentElement.scrollWidth)) <= 375);

    // The member changes the key themselves, with the one they have.
    await member.locator('#change-key').click();
    // Here the same box is a choice, off until ticked.
    assert.equal(await member.isChecked('#key-end-agents'), false);
    await member.locator('dialog input[type=password]').fill('not my key');
    await member.getByRole('button', { name: 'Make a new key' }).click();
    await member.getByText('That is not your key. Nothing was changed.').waitFor();
    await member.locator('dialog input[type=password]').fill(fresh);
    await member.getByRole('button', { name: 'Make a new key' }).click();
    await member.locator('dialog').getByText('Save this key now.').waitFor();
    const own = await member.locator('dialog .field-box code').innerText();
    assert.match(own, /^hale_u_[A-Za-z0-9_-]{43}$/);
    assert.notEqual(own, fresh);
    await member.getByRole('button', { name: 'Close' }).click();
    // Still signed in here, and the page lists both replacements.
    await member.reload();
    await member.locator('#key-replaced').getByText(/\(by you, while signed in\)\. Before that on .*\(with a reset code from the admin\)/).waitFor();

    await admin.reload();
    await admin.getByText(/reset code used/).waitFor();
  });

  await t.test('the admin sees the new person and removes them after a confirmation', async () => {
    await admin.goto(`${base}/#/settings/people`);
    await admin.getByRole('button', { name: 'Remove Mila' }).waitFor();
    assert.equal(await admin.getByText('Invitation, not used yet').count(), 0);
    // Removing asks first, and Cancel removes nobody.
    await admin.getByRole('button', { name: 'Remove Mila' }).click();
    const asked = admin.locator('dialog.is-alert');
    assert.match(await asked.innerText(), /Remove Mila\?[\s\S]*everything stored for them is deleted\. This cannot be undone\./);
    await asked.getByRole('button', { name: 'Cancel' }).click();
    await asked.waitFor({ state: 'detached' });
    assert.equal((await (await admin.request.get(`${base}/api/admin/users`)).json()).users.length, 2);
    await admin.getByRole('button', { name: 'Remove Mila' }).click();
    await asked.getByRole('button', { name: 'Remove', exact: true }).click();
    await admin.getByText('Mila was removed.').waitFor();
    await member.reload();
    await member.waitForSelector('#owner-key');
  });

  await t.test('the console stayed clean', () => assert.deepEqual(problems.filter((p) => !/401/.test(p)), []));
});

test('an agent signs in: the person signs in, sees who asks, approves, and can revoke', { skip: skip || false }, async (t) => {
  const app = await boot();
  const context = await browser.newContext({ viewport: { width: 375, height: 800 } });
  const page = await context.newPage();
  t.after(async () => {
    await context.close();
    app.close();
  });
  const problems = [];
  page.on('console', (m) => ['error', 'warning'].includes(m.type()) && problems.push(m.text()));
  page.on('pageerror', (e) => problems.push(String(e)));

  // The app returns to this same computer; the health check stands in for its callback page.
  const redirect = `${app.base}/healthz`;
  const NAME = '<b>Bold</b> <img src=x onerror="document.title=1"> Agent';
  const registered = await (await fetch(`${app.base}/oauth/register`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ client_name: NAME, redirect_uris: [redirect] }) })).json();
  const verifier = randomBytes(32).toString('base64url');
  const query = (state) => new URLSearchParams({ response_type: 'code', client_id: registered.client_id, redirect_uri: redirect, state, code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256', resource: `${app.base}/mcp` });

  await t.test('not signed in: sign in first, then the request is shown', async () => {
    await page.goto(`${app.base}/oauth/authorize?${query('state-1')}`);
    await page.waitForSelector('#owner-key');
    assert.match(await page.locator('main').innerText(), /An app wants to connect to your data/);
    await page.fill('#owner-key', KEY);
    await page.click('button[type=submit]');
    await page.waitForSelector('#consent-approve');
  });

  await t.test('the name and the address are shown as text, never as HTML', async () => {
    assert.equal(await page.locator('#consent-client').innerText(), NAME);
    assert.equal(await page.locator('#consent-client *').count(), 0);
    assert.equal(await page.locator('main img[src=x]').count(), 0);
    assert.equal(await page.title(), 'Olna');
    assert.equal(await page.locator('#consent-host').innerText(), new URL(app.base).host);
    const text = await page.locator('main').innerText();
    assert.match(text, /It cannot change or delete your health data, or connect anything/);
    // Remembering is a box of its own, ticked for a new agent; the person can untick it.
    assert.match(text, /It may also\s+Remember for you/);
    assert.equal(await page.locator('.flow-top .link-mark').count(), 0, 'nothing says connected yet');
    assert.equal(await page.locator('#consent-area-write-memory').isChecked(), true);
    // A box for each area. Meals, the cycle and pregnancy are for the person to tick.
    assert.match(text, /Meals, the menstrual cycle and pregnancy/);
    assert.equal(await page.locator('#consent-area-events').isChecked(), false);
    for (const area of ['briefing', 'sleep', 'workouts', 'readings', 'sources']) assert.equal(await page.locator(`#consent-area-${area}`).isChecked(), true, area);
    assert.match(text, /Approve only if you just started this yourself\. You go back to an app on this computer .*Olna cannot check its name\./);
    assert.ok((await page.evaluate(() => document.documentElement.scrollWidth)) <= 375);
  });

  await t.test('refusing tells the app so', async () => {
    await page.click('#consent-refuse');
    await page.waitForURL(/\/healthz\?error=access_denied/);
    assert.equal(new URL(page.url()).searchParams.get('state'), 'state-1');
  });

  await t.test('approving hands the app a code, and the agent is listed and can be revoked', async () => {
    await page.goto(`${app.base}/oauth/authorize?${query('state-2')}`);
    await page.click('#consent-approve');
    await page.waitForURL(/\/healthz\?code=/);
    const back = new URL(page.url());
    assert.deepEqual([...back.searchParams.keys()].sort(), ['code', 'iss', 'state']);
    assert.equal(back.searchParams.get('state'), 'state-2');
    const tokens = await (await fetch(`${app.base}/oauth/token`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ grant_type: 'authorization_code', code: back.searchParams.get('code'), code_verifier: verifier, client_id: registered.client_id, redirect_uri: redirect }) })).json();
    const read = () => fetch(`${app.base}/mcp`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${tokens.access_token}` }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }) });
    assert.equal((await read()).status, 200);

    await page.goto(`${app.base}/#/connections`);
    await page.getByRole('button', { name: 'Manage agents' }).click();
    // The list has one line per agent; the rest is on pages of the same sheet.
    const sheet = page.locator('dialog.is-sheet');
    const agent = page.locator('#connected-agents .row-press');
    assert.equal(await agent.locator('.conn-name').innerText(), NAME);
    assert.equal(await agent.locator('.conn-meta').innerText(), 'Last used just now');
    assert.ok((await page.evaluate(() => document.documentElement.scrollWidth)) <= 375);
    await agent.click();
    assert.equal(await sheet.locator('h2').innerText(), NAME);
    assert.equal(await sheet.locator('h2 *').count(), 0);
    assert.match(await sheet.innerText(), /Connected \w+ \d+, \d{4}/);
    const reads = page.locator('#agent-access .conn-meta');
    assert.equal(await reads.innerText(), 'Briefing, profile, sleep, workouts, readings and sources · may remember');
    await page.click('#agent-activity');
    await sheet.getByText('It has not read anything yet.').waitFor();
    // The arrow goes back one page, to the row the person came from.
    await sheet.getByRole('button', { name: 'Back' }).click();
    assert.equal(await page.evaluate(() => document.activeElement.id), 'agent-activity');
    // What it may read is changed in place, and counts for the token it holds.
    await page.click('#agent-access');
    assert.equal(await sheet.locator('input[name=events]').isChecked(), false);
    await sheet.locator('input[name=sleep]').uncheck();
    // Remembering was ticked when it was approved; taking it away is one box too.
    assert.equal(await sheet.locator('input[name="write:memory"]').isChecked(), true);
    await sheet.locator('input[name="write:memory"]').uncheck();
    assert.ok((await page.evaluate(() => document.documentElement.scrollWidth)) <= 375);
    await sheet.getByRole('button', { name: 'Save' }).click();
    await page.locator('.toast').getByText('Saved').waitFor();
    const tools = async () => (await (await read()).json()).result.tools.map((t) => t.name);
    assert.equal((await tools()).includes('get_sleep'), false);
    assert.equal((await tools()).includes('remember'), false);
    assert.equal(await reads.innerText(), 'Briefing, profile, workouts, readings and sources');
    assert.equal(await page.locator('dialog').count(), 1, 'no sheet on top of a sheet');
    // Revoking asks first. Cancel leaves the agent working.
    const asked = page.locator('dialog.is-alert');
    await sheet.getByRole('button', { name: /^Revoke/ }).click();
    assert.match(await asked.innerText(), /It stops working immediately\./);
    await asked.getByRole('button', { name: 'Cancel' }).click();
    await asked.waitFor({ state: 'detached' });
    assert.equal((await read()).status, 200);
    await sheet.getByRole('button', { name: /^Revoke/ }).click();
    await asked.getByRole('button', { name: 'Revoke' }).click();
    await page.getByText('No agent has signed in yet.').waitFor();
    assert.equal((await read()).status, 401);
    await page.getByRole('button', { name: 'Close' }).click();
    await page.locator('dialog').waitFor({ state: 'detached' });
  });

  await t.test('the plain address is the way to connect; a link with a key is under Advanced, and can be turned off', async () => {
    await page.getByRole('button', { name: 'Connect agent' }).click();
    const dialog = page.locator('dialog.is-sheet');
    await dialog.locator('#connect-more').click();
    await dialog.locator('#app-other').click();
    assert.equal(await dialog.locator('.field-box code').first().innerText(), `${app.base}/mcp`);
    assert.equal(await dialog.getByRole('button', { name: 'Create agent link' }).count(), 0, 'no key is made here');
    await dialog.getByRole('button', { name: 'Close' }).click();
    await dialog.waitFor({ state: 'detached' });
    assert.equal(await page.locator('#advanced').getAttribute('open'), null, 'keys are folded away');
    await page.locator('#advanced > summary').click();
    await page.getByRole('button', { name: 'Agent keys' }).click();
    assert.match(await dialog.locator('#key-link').innerText(), /shows up in the request logs of whoever hosts this server/);
    await dialog.getByRole('button', { name: 'Create agent link' }).click();
    await dialog.getByText('Agent link', { exact: true }).waitFor();
    const link = await dialog.locator('.field-box code').first().innerText();
    assert.match(link, /\/mcp\/hale_r_/);
    await dialog.getByRole('button', { name: 'Close' }).click();
    await dialog.waitFor({ state: 'detached' });
    assert.equal((await fetch(link)).status, 200);

    // Turning links with a key off breaks links already given out, so it asks first.
    const asked = page.locator('dialog.is-alert');
    await page.locator('#key-in-link').waitFor();
    await page.uncheck('#key-in-link');
    assert.match(await asked.innerText(), /links you gave out before stop working/);
    await asked.getByRole('button', { name: 'Cancel' }).click();
    await asked.waitFor({ state: 'detached' });
    assert.equal(await page.isChecked('#key-in-link'), true);
    assert.equal((await fetch(link)).status, 200);
    await page.uncheck('#key-in-link');
    await asked.getByRole('button', { name: 'Turn off' }).click();
    await page.getByText('Saved', { exact: true }).waitFor();
    assert.equal((await fetch(link)).status, 403);
    await page.getByRole('button', { name: 'Agent keys' }).click();
    assert.match(await dialog.locator('#key-link').innerText(), /Links with a key in them are turned off/);
    await dialog.getByRole('button', { name: 'Create agent link' }).click();
    await dialog.getByText('Authorization header', { exact: true }).waitFor();
    assert.equal(await dialog.getByText('Agent link', { exact: true }).count(), 0);
  });

  await t.test('a request that cannot be shown says so and connects nothing', async () => {
    const bad = query('state-3');
    bad.set('redirect_uri', 'https://evil.example/cb');
    const res = await page.goto(`${app.base}/oauth/authorize?${bad}`);
    assert.equal(res.status(), 400);
    assert.match(await page.locator('body').innerText(), /not one the app registered/);
  });

  // The stand-in callback and the plain-text refusal are pages without an icon, so the browser
  // asks for /favicon.ico there and reports the 404. The 401 is the page finding out nobody is
  // signed in, the 400 the refused request.
  await t.test('the console stayed clean', () => assert.deepEqual(problems.filter((p) => !/status of (401|400|404)/.test(p)), []));
});

test('swapping without setting up again: a device in one action, a second agent like the first, always on as a switch', { skip: skip || false }, async (t) => {
  const app = await boot();
  const context = await browser.newContext({ viewport: { width: 375, height: 800 } });
  const page = await context.newPage();
  t.after(async () => {
    await context.close();
    app.close();
  });
  const problems = [];
  page.on('console', (m) => ['error', 'warning'].includes(m.type()) && problems.push(m.text()));
  page.on('pageerror', (e) => problems.push(String(e)));
  const fits = async () => assert.ok((await page.evaluate(() => document.documentElement.scrollWidth)) <= 375);
  const status = async () => (await page.request.get(`${app.base}/api/status`)).json();

  await page.goto(app.base + '/');
  await page.fill('#owner-key', KEY);
  await page.click('button[type=submit]');
  await page.waitForSelector('.pillar');

  await t.test('switch device: pick it, confirm, and it is done; Undo and Remove take it back', async () => {
    await page.goto(`${app.base}/#/sources`);
    await page.click('#switch-device');
    const sheet = page.locator('dialog.is-sheet');
    assert.match(await sheet.innerText(), /Which device do you use now\?/);
    const name = await sheet.locator('#switch-devices .row-name').first().innerText();
    await sheet.locator('#switch-devices button').first().click();
    await page.getByText(`Switch to ${name}?`).waitFor();
    const text = await sheet.innerText();
    assert.match(text, new RegExp(`${name} counts first for everything it measures\\.`));
    assert.match(text, /Your usual ranges for heart rate, HRV and breathing start again from that day/);
    assert.match(text, /Nothing is deleted\./);
    assert.ok(await page.inputValue('#switch-day'), 'a day is filled in already');
    await fits();
    await page.click('#switch-go');
    await page.locator('.toast').getByText(new RegExp(`^Switched to ${name}, since `)).waitFor();
    await page.locator('#switches').getByText(name).waitFor();
    let now = await status();
    assert.equal(now.switches.length, 1);
    assert.equal(now.switches[0].name, name);
    const first = (await (await page.request.get(`${app.base}/api/priorities`)).json()).priorities[0];
    assert.deepEqual([first.metric, first.provider, first.rank], ['*', now.switches[0].provider, 1]);

    // The day is on the charts of what a device measures.
    await page.goto(`${app.base}/#/data/resting_hr`);
    await page.locator('.chart .event text').first().waitFor();
    await fits();

    // Undo puts everything back as it was.
    await page.goto(`${app.base}/#/sources`);
    await page.click('#switch-device');
    await sheet.locator('#switch-devices button').first().click();
    await page.click('#switch-go');
    await page.locator('.toast').getByRole('button', { name: 'Undo' }).last().click();
    await page.waitForFunction(async () => (await (await fetch('/api/priorities')).json()).priorities.length === 1);
    // One switch a day: the second one replaced the first, and Undo brought the first back.
    assert.equal((await status()).switches.length, 1);

    // Remove asks first.
    await page.reload();
    await page.getByRole('button', { name: `Remove the switch to ${name}` }).click();
    const asked = page.locator('dialog.is-alert');
    assert.match(await asked.innerText(), /your usual ranges look back past it again/);
    await asked.getByRole('button', { name: 'Remove', exact: true }).click();
    await page.locator('.toast').getByText(`Switch to ${name} removed`).waitFor();
    await page.locator('#switches').waitFor({ state: 'detached' });
    assert.deepEqual((await status()).switches, []);
  });

  // Two apps that return to this same computer; the health check stands in for their callback page.
  const redirect = `${app.base}/healthz`;
  const agent = async (client_name) => {
    const { client_id } = await (await fetch(`${app.base}/oauth/register`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ client_name, redirect_uris: [redirect] }) })).json();
    const verifier = randomBytes(32).toString('base64url');
    const url = `${app.base}/oauth/authorize?${new URLSearchParams({ response_type: 'code', client_id, redirect_uri: redirect, state: client_name, code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256', resource: `${app.base}/mcp` })}`;
    const finish = async () => {
      await page.waitForURL((u) => u.pathname === '/healthz' && u.searchParams.get('state') === client_name);
      const res = await fetch(`${app.base}/oauth/token`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ grant_type: 'authorization_code', code: new URL(page.url()).searchParams.get('code'), code_verifier: verifier, client_id, redirect_uri: redirect }) });
      assert.equal(res.status, 200);
      return (await res.json()).access_token;
    };
    return { url, finish, verifier };
  };

  // What each app holds after signing in: with it the app calls Olna's tools, as itself.
  const tokens = {};
  await t.test('the second agent: one line says it gets the same as the first, and the boxes are one press away', async () => {
    const first = await agent('ChatGPT');
    await page.goto(first.url);
    await page.waitForSelector('#consent-approve');
    assert.equal(await page.locator('#consent-change').count(), 0, 'nothing to be the same as yet');
    await page.locator('#consent-area-sources').uncheck();
    await page.locator('#consent-area-events').check();
    await page.click('#consent-approve');
    tokens.ChatGPT = await first.finish();

    const second = await agent('Claude Code');
    await page.goto(second.url);
    await page.waitForSelector('#consent-approve');
    assert.equal(await page.locator('#consent-same').innerText(), 'The same as ChatGPT');
    assert.equal(await page.locator('#consent-choices').isVisible(), false);
    const said = await page.locator('#consent-summary').innerText();
    assert.match(said, /sleep/);
    assert.doesNotMatch(said, /sources|meals/i);
    // What is sensitive is named and left for the person to tick.
    assert.match(await page.locator('#consent-more').innerText(), /^ChatGPT may also read .*meals.*\. To allow that here too, choose Change\.$/i);
    await fits();
    await page.click('#consent-change');
    assert.equal(await page.locator('#consent-change').innerText(), 'Done');
    assert.equal(await page.locator('#consent-area-sources').isChecked(), false);
    assert.equal(await page.locator('#consent-area-events').isChecked(), false);
    assert.equal(await page.locator('#consent-area-sleep').isChecked(), true);
    // The line follows the boxes.
    await page.locator('#consent-area-sleep').uncheck();
    assert.doesNotMatch(await page.locator('#consent-summary').innerText(), /sleep/);
    await page.locator('#consent-area-sleep').check();
    await page.click('#consent-change');
    assert.equal(await page.locator('#consent-choices').isVisible(), false);
    await page.click('#consent-approve');
    await second.finish();
    const held = (await status()).agents.find((a) => a.name === 'Claude Code');
    assert.deepEqual(held.areas, ['briefing', 'profile', 'sleep', 'workouts', 'readings']);
  });

  await t.test('always on: a chat app sets itself up from one message, an app with a hook gets a key of its own, one step at a time', async () => {
    await page.goto(`${app.base}/#/connections`);
    await page.getByRole('button', { name: 'Manage agents' }).click();
    const sheet = page.locator('dialog.is-sheet');
    const open = (name) => page.locator('#connected-agents .row-press').filter({ has: page.getByText(name, { exact: true }) }).click();
    const always = page.locator('#agent-always-on');
    const onServer = (name) => status().then((s) => s.agents.find((a) => a.name === name).always_on);
    // What copying does in this browser: it works, or the browser refuses.
    const clipboard = (works) => page.evaluate((ok) => {
      window.copied = null;
      Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async (text) => (ok ? (window.copied = text) : Promise.reject(new Error('no'))) } });
    }, works);

    await open('ChatGPT');
    assert.match(await always.innerText(), /Off/);
    await always.click();
    // One button: it copies one message for the agent, which then sets itself up.
    await sheet.getByText('Send it one message and it sets itself up with you.').waitFor();
    assert.equal(await sheet.locator('#always-on-line').count(), 0);
    // The browser refuses to copy: the message is shown and selected, and the way on stays open.
    await clipboard(false);
    await sheet.locator('#always-on-go').click();
    await sheet.getByText('Your browser blocked copying.').waitFor();
    assert.equal(await page.evaluate(() => String(getSelection())), "Set up Olna for me: call Olna's get_setup_guide tool and follow it.");
    await sheet.locator('#always-on-copied').click();
    await sheet.getByRole('heading', { name: 'Send it to ChatGPT' }).waitFor();
    // It copies: the next page waits for the agent, and nothing is on until the agent said so.
    await sheet.getByRole('button', { name: 'Back' }).click();
    await clipboard(true);
    await sheet.locator('#always-on-go').click();
    await sheet.getByText('Waiting for ChatGPT', { exact: true }).waitFor();
    assert.match(await page.evaluate(() => window.copied), /^Set up Olna for me: call Olna's get_setup_guide tool/);
    await fits();
    assert.ok(!(await onServer('ChatGPT')));
    // The agent follows the guide and says it is done, as itself. The page sees it.
    const asChatGPT = (name, args) => fetch(`${app.base}/mcp`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${tokens.ChatGPT}` }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }) }).then((r) => r.json());
    assert.match((await asChatGPT('get_setup_guide', {})).result.content[0].text, /^# Set up Olna for your agent/);
    assert.ok(!(await onServer('ChatGPT')), 'reading the guide turns nothing on');
    assert.equal((await asChatGPT('complete_setup', { instructions_version: '1.0', where: 'custom instructions' })).result.isError, false);
    await sheet.getByRole('heading', { name: 'ChatGPT is always on' }).waitFor();
    assert.match(await sheet.innerText(), /It set itself up\. Start a new chat and ask: What does Olna say about last night\?/);
    assert.equal(await onServer('ChatGPT'), 'line');
    await sheet.locator('#always-on-done').click();
    assert.match(await always.innerText(), /On$/m);
    // Turning it off says what Olna cannot do itself: the agent has to forget, and is told with one message.
    await always.click();
    await sheet.getByText(/It set itself up on \w+ \d+, \d{4}\./).waitFor();
    await sheet.locator('#always-on-off').click();
    await sheet.getByRole('heading', { name: 'Now tell it to stop' }).waitFor();
    assert.match(await sheet.locator('#always-on-stop').innerText(), /^Stop reading Olna at the start of our chats/);
    assert.ok(!(await onServer('ChatGPT')));
    await sheet.locator('#always-on-done').click();
    assert.match(await always.innerText(), /Off/);

    // By hand, for an app that cannot set itself up: the text, where it goes, and the person's word.
    await always.click();
    await sheet.locator('#always-on-text').click();
    const text = await sheet.locator('#always-on-line').innerText();
    assert.match(text, /Olna instructions v1\.0, \d{4}-\d\d-\d\d\./);
    assert.match(text, /get_longevity_briefing and get_profile/);
    assert.ok(text.length <= 1500);
    await fits();
    await clipboard(false);
    await sheet.locator('#always-on-copy-text').click();
    await sheet.getByText('Your browser blocked copying. The text is selected').waitFor();
    assert.match(await page.evaluate(() => String(getSelection())), /get_longevity_briefing and get_profile/);
    await sheet.locator('#always-on-text-copied').click();
    await sheet.getByRole('heading', { name: 'Paste it in ChatGPT' }).waitFor();
    assert.deepEqual(await sheet.locator('.path-picture li').allInnerTexts(), ['Settings', 'Personalization', 'Custom instructions']);
    await fits();
    assert.ok(!(await onServer('ChatGPT')));
    await sheet.locator('#always-on-pasted').click();
    await sheet.getByRole('heading', { name: 'ChatGPT is always on' }).waitFor();
    assert.equal(await onServer('ChatGPT'), 'line');
    await sheet.locator('#always-on-done').click();
    assert.match(await always.innerText(), /On$/m);
    // Pasted by hand, it is taken out by hand, and the page says where.
    await always.click();
    await sheet.locator('#always-on-off').click();
    await sheet.getByText('ChatGPT keeps reading Olna first until you take the text out here.').waitFor();
    assert.equal(await sheet.locator('.path-picture li').last().innerText(), 'Custom instructions');
    assert.ok(!(await onServer('ChatGPT')));
    await sheet.locator('#always-on-done').click();
    assert.match(await always.innerText(), /Off/);
    await sheet.getByRole('button', { name: 'Back' }).click();

    await open('Claude Code');
    await always.click();
    await sheet.locator('#always-on-go').click();
    await sheet.getByRole('heading', { name: 'Run this in Claude Code' }).waitFor();
    assert.match(await sheet.innerText(), /\/plugin install olna@olna/);
    await fits();
    await sheet.locator('#always-on-next').click();
    await sheet.getByText('The key is shown only once.').waitFor();
    await sheet.getByText('The key reads your briefing and profile, and nothing else.').waitFor();
    // Back to the commands and on again: the key is still there.
    await sheet.getByRole('button', { name: 'Back' }).click();
    await sheet.locator('#always-on-next').click();
    const key = (await sheet.locator('.field-box code').allInnerTexts()).map((x) => x.replace(/\s/g, '')).find((x) => /^hale_r_/.test(x));
    assert.ok(key, 'the key is on the screen');
    const read = (path) => fetch(app.base + path, { headers: { authorization: `Bearer ${key}` } });
    assert.equal((await read('/api/context')).status, 200);
    assert.equal((await read('/api/sleep')).status, 403);
    await fits();
    await sheet.locator('#always-on-pasted').click();
    await sheet.getByRole('heading', { name: 'Claude Code is always on' }).waitFor();
    await sheet.locator('#always-on-done').click();
    assert.match(await always.innerText(), /On$/m);
    // The list says it too, and the key is not shown again.
    await sheet.getByRole('button', { name: 'Back' }).click();
    await page.locator('#connected-agents').getByText(/^Always on · /).waitFor();
    await open('Claude Code');
    await always.click();
    assert.doesNotMatch(await sheet.innerText(), /hale_r_/);
    await sheet.locator('#always-on-off').click();
    await page.locator('.toast').getByText('Always on is off for Claude Code. Its key no longer works.').waitFor();
    assert.equal((await read('/api/context')).status, 401);
    await always.click();
    assert.equal(await sheet.locator('#always-on-go').innerText(), 'Turn on');
    assert.equal(await page.locator('dialog').count(), 1, 'no sheet on top of a sheet');
  });

  await t.test('connecting an agent: the page with the steps moves on by itself when the app signs in', async () => {
    // A page of its own, so nothing of the test before is still open.
    await page.goto(`${app.base}/healthz`);
    await page.goto(`${app.base}/#/connections`);
    await page.getByRole('button', { name: 'Manage agents' }).click();
    await page.getByRole('button', { name: 'Connect another agent' }).click();
    const dialog = page.locator('dialog.is-sheet');
    await dialog.locator('#app-cursor').click();
    await dialog.getByText('Waiting for Cursor', { exact: true }).waitFor();
    // The app signs in and is approved in another tab.
    const cursor = await agent('Cursor');
    const tab = await page.context().newPage();
    await tab.goto(cursor.url);
    await tab.click('#consent-approve');
    await tab.waitForURL((u) => u.pathname === '/healthz');
    const res = await fetch(`${app.base}/oauth/token`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ grant_type: 'authorization_code', code: new URL(tab.url()).searchParams.get('code'), redirect_uri: redirect, client_id: new URL(cursor.url).searchParams.get('client_id'), code_verifier: cursor.verifier }) });
    assert.equal(res.status, 200);
    await tab.close();
    await dialog.getByRole('heading', { name: 'Cursor is connected' }).waitFor({ timeout: 10000 });
    // What is left is one message to the agent, which then sets itself up.
    assert.equal(await dialog.locator('#set-up-next').innerText(), "Set up Olna for me: call Olna's get_setup_guide tool and follow it.");
    assert.equal(await dialog.locator('.link-line.is-ok .agent-mark').count(), 1);
    await dialog.locator('#connect-done').click();
    await page.locator('dialog').waitFor({ state: 'detached' });
  });

  await t.test('waiting for an app: help after half a minute, an end after five, and it can be asked again', async () => {
    const tab = await page.context().newPage();
    await tab.clock.install();
    await tab.goto(`${app.base}/#/connections`);
    await tab.getByRole('button', { name: 'Manage agents' }).click();
    await tab.getByRole('button', { name: 'Connect another agent' }).click();
    const dialog = tab.locator('dialog.is-sheet');
    const help = dialog.locator('#connect-help');
    const checks = dialog.locator('#connect-trouble');
    const listening = dialog.locator('.link-line.is-listening');
    // Where the tile stands, once the sheet has slid in.
    const box = async () => {
      await tab.evaluate(() => Promise.all(document.getAnimations().filter((a) => a.effect.getComputedTiming().endTime !== Infinity).map((a) => a.finished.catch(() => {}))));
      return dialog.locator('#connect-waiting').boundingBox();
    };
    await dialog.locator('#app-vscode').click();
    await dialog.getByText('Waiting for VS Code', { exact: true }).waitFor();
    assert.equal(await help.isVisible(), false, 'nothing is wrong yet');
    assert.equal(await listening.count(), 1);
    const before = await box();
    await tab.clock.runFor(33_000);
    await help.waitFor();
    assert.deepEqual(await box(), before, 'the offer moves nothing');
    assert.equal(await checks.isVisible(), false);
    await help.click();
    assert.equal(await help.getAttribute('aria-expanded'), 'true');
    await checks.getByText('VS Code did not open', { exact: true }).waitFor();
    // The other way is one press away: it opens the part that holds it.
    await checks.getByRole('button', { name: 'By hand' }).click();
    assert.equal(await dialog.locator('details').evaluate((d) => d.open && d.contains(document.activeElement)), true);
    await help.click();
    await checks.waitFor({ state: 'hidden' });
    // An app that is in already may never sign in again: that is said first.
    await dialog.getByRole('button', { name: 'Back' }).click();
    await dialog.locator('#app-cursor').click();
    await tab.clock.runFor(33_000);
    await help.click();
    await checks.getByText('Cursor is connected already', { exact: true }).waitFor();
    assert.match(await checks.innerText(), /^Cursor is connected already/);
    await dialog.getByRole('button', { name: 'Back' }).click();
    // After five minutes it stops asking the server, and says so.
    await dialog.locator('#app-vscode').click();
    await tab.clock.runFor(303_000);
    await dialog.getByText('Nothing yet', { exact: true }).waitFor();
    assert.equal(await dialog.locator('.spinner').count(), 0);
    assert.equal(await listening.count(), 0);
    let asked = 0;
    tab.on('request', (r) => r.url().endsWith('/api/status') && asked++);
    await tab.clock.runFor(30_000);
    assert.equal(asked, 0);
    // Asking again waits anew, and the focus stays in the tile when its button goes.
    await dialog.locator('#connect-again').click();
    await dialog.getByText('Waiting for VS Code', { exact: true }).waitFor();
    assert.equal(await tab.evaluate(() => document.activeElement.id), 'connect-help');
    await tab.clock.runFor(303_000);
    // The app signs in after all: asking again finds it.
    const late = await agent('Visual Studio Code');
    await page.goto(late.url);
    await page.click('#consent-approve');
    await late.finish();
    await dialog.locator('#connect-again').click();
    await dialog.getByRole('heading', { name: 'Visual Studio Code is connected' }).waitFor();
    await tab.close();
  });

  await t.test('the console stayed clean', () => assert.deepEqual(problems.filter((p) => !/status of (401|400|404)/.test(p)), []));
});

test('a passkey: joining with an e-mail address, and signing in with no key to save', { skip: skip || false }, async (t) => {
  const dataDir = mkdtempSync(join(tmpdir(), 'hale-web-'));
  const accounts = openAccounts({ dataDir, ownerKey: KEY });
  const server = createServer(createApp({ accounts, dataDir, secrets: createSecrets({ current: newKey() }), trustProxy: false }));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  // A passkey belongs to a name, so this test visits the server as localhost.
  const base = `http://localhost:${server.address().port}`;
  const adminContext = await browser.newContext({ viewport: { width: 1100, height: 900 } });
  const context = await browser.newContext({ viewport: { width: 375, height: 800 } });
  t.after(async () => {
    await adminContext.close();
    await context.close();
    await new Promise((r) => server.close(r));
    accounts.close();
    rmSync(dataDir, { recursive: true, force: true });
  });
  const problems = [];
  const admin = await adminContext.newPage();
  await admin.goto(`${base}/#key=${KEY}`);
  await admin.getByRole('button', { name: 'Skip setup' }).click();
  const { link } = await (await admin.request.post(`${base}/api/admin/invitations`, { data: {}, headers: { origin: base } })).json();

  const page = await context.newPage();
  // A page that is opened signed out asks and is refused, and a wrong address is refused too:
  // the browser notes both, and neither is a problem.
  const refused = /^Failed to load resource: the server responded with a status of 40[01] /;
  page.on('console', (m) => ['error', 'warning'].includes(m.type()) && !refused.test(m.text()) && problems.push(m.text()));
  page.on('pageerror', (e) => problems.push(String(e)));
  // The device: Chrome's own stand-in for a phone with a screen lock, which says yes by itself.
  const device = await context.newCDPSession(page);
  await device.send('WebAuthn.enable');
  const { authenticatorId } = await device.send('WebAuthn.addVirtualAuthenticator', {
    options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true },
  });

  await t.test('joining asks for a name and an e-mail address, and offers a passkey in place of a key', async () => {
    await page.goto(link);
    await page.waitForSelector('#join-name');
    assert.match(await page.locator('label[for=join-email]').innerText(), /^E-mail \(optional\)$/);
    assert.equal(await page.locator('#join-email-why').innerText(), 'Only to reach you about your account.');
    await page.fill('#join-name', 'Mila');
    // An address that is not one is said at once, on this step, in the page's own words.
    await page.fill('#join-email', 'mila@example');
    await page.getByRole('button', { name: 'Continue' }).click();
    await page.getByText('That is not an e-mail address yet. It looks like name@example.com.').waitFor();
    assert.equal(await page.locator('#join-consent').count(), 0);
    await page.fill('#join-email', 'mila@example.com');
    await page.getByRole('button', { name: 'Continue' }).click();
    await page.check('#join-consent');
    await page.getByRole('button', { name: 'Join' }).click();
    await page.getByRole('heading', { name: 'Welcome, Mila' }).waitFor();
    assert.equal(await page.getByText('Save this key now.').count(), 0, 'no key to save where a passkey will do');
    assert.ok((await page.evaluate(() => document.documentElement.scrollWidth)) <= 375);
    assert.match(await page.locator('.flow-lead').innerText(), /^A passkey lets you sign in with .+\. No password to remember, nothing to save\.$/);
    await page.locator('#passkey-create').click();
    await page.getByText('Passkey saved').waitFor();
    await page.waitForSelector('.onboarding');
    assert.equal((await device.send('WebAuthn.getCredentials', { authenticatorId })).credentials.length, 1);
  });

  await t.test('Settings shows the address and the passkey, and the admin sees how to reach them', async () => {
    await page.getByRole('button', { name: 'Skip setup' }).click();
    await page.goto(`${base}/#/settings/account`);
    assert.equal(await page.locator('#email-now').innerText(), 'mila@example.com');
    await page.locator('#passkeys .row').nth(1).waitFor();
    assert.equal(await page.locator('#passkeys .row').count(), 2, 'the lead row and one passkey');
    assert.match(await page.locator('#passkeys').innerText(), /Added \w+ \d+, \d{4}/);
    // The address can be changed, and a wrong one is refused in plain words.
    await page.locator('#change-email').click();
    await page.fill('#account-email', 'not an address');
    await page.getByRole('button', { name: 'Save' }).click();
    await page.locator('dialog .error').getByText(/name@example\.com/).waitFor();
    await page.fill('#account-email', 'mila@olna.example');
    await page.getByRole('button', { name: 'Save' }).click();
    await page.locator('dialog').waitFor({ state: 'detached' });
    assert.equal(await page.locator('#email-now').innerText(), 'mila@olna.example');

    await admin.goto(`${base}/#/settings/people`);
    await admin.getByRole('link', { name: 'mila@olna.example' }).waitFor();
    assert.equal(await admin.getByRole('link', { name: 'mila@olna.example' }).getAttribute('href'), 'mailto:mila@olna.example');
    assert.match(await admin.locator('#copy-emails').innerText(), /Copy the e-mail address/);
  });

  await t.test('signed out, one press on the sign-in page signs in again', async () => {
    await context.clearCookies();
    await page.goto(base + '/');
    await page.locator('#passkey-signin').waitFor();
    // This browser made a passkey, so the page is that one button; the key is a press away.
    assert.equal(await page.locator('#owner-key').count(), 0);
    assert.equal(await page.locator('#use-key').innerText(), 'Use a key instead');
    await page.locator('#passkey-signin').click();
    await page.waitForSelector('.shell');
    assert.equal((await (await page.request.get(`${base}/api/me`)).json()).name, 'Mila');
    await page.goto(`${base}/#/settings/account`);
    await page.locator('#passkeys').getByText(/Last used/).waitFor();
  });

  await t.test('a device that knows no passkey is told so, and the key still works', async () => {
    await context.clearCookies();
    await device.send('WebAuthn.clearCredentials', { authenticatorId });
    await page.goto(base + '/');
    await page.locator('#passkey-signin').click();
    await page.locator('.error').getByText(/Sign in with your key instead\./).waitFor();
    await page.locator('#use-key').click();
    await page.locator('#owner-key').waitFor();
    assert.equal(await page.evaluate(() => document.activeElement.id), 'owner-key');
    assert.equal(await page.locator('#passkey-signin').count(), 0);
  });

  await t.test('a browser that never used a passkey opens with the key, and a quiet line offers the passkey', async () => {
    const fresh = await browser.newContext({ viewport: { width: 375, height: 800 } });
    try {
      const other = await fresh.newPage();
      await other.goto(base + '/');
      await other.locator('#passkey-signin').waitFor();
      assert.equal(await other.evaluate(() => document.activeElement.id), 'owner-key');
      assert.equal(await other.locator('#passkey-signin').evaluate((el) => el.className), 'link');
    } finally {
      await fresh.close();
    }
  });

  await t.test('the console stayed clean', () => assert.deepEqual(problems, []));
});

test.after(() => browser?.close());

test('an agent asks for more: the screen shows only what is new, and an approval link is one click', { skip: skip || false }, async (t) => {
  const app = await boot();
  const context = await browser.newContext({ viewport: { width: 375, height: 800 } });
  const page = await context.newPage();
  t.after(async () => {
    await context.close();
    app.close();
  });
  const problems = [];
  page.on('console', (m) => ['error', 'warning'].includes(m.type()) && problems.push(m.text()));
  page.on('pageerror', (e) => problems.push(String(e)));

  const redirect = `${app.base}/healthz`;
  const json = { 'content-type': 'application/json' };
  const login = await fetch(`${app.base}/api/login`, { method: 'POST', headers: json, body: JSON.stringify({ key: KEY }) });
  const cookie = login.headers.get('set-cookie').split(';')[0];
  const owner = async (path, body) => (await fetch(`${app.base}${path}`, { method: 'POST', headers: { ...json, cookie }, body: JSON.stringify(body) })).json();
  const { client_id } = await (await fetch(`${app.base}/oauth/register`, { method: 'POST', headers: json, body: JSON.stringify({ client_name: 'Sleep coach', redirect_uris: [redirect] }) })).json();
  const query = (scope, state) => new URLSearchParams({ response_type: 'code', client_id, redirect_uri: redirect, state, scope, code_challenge: createHash('sha256').update('v'.repeat(43)).digest('base64url'), code_challenge_method: 'S256', resource: `${app.base}/mcp` });
  // Connected before, for sleep only.
  const first = await owner('/api/oauth/consent', { query: `?${query('read:sleep', 'a')}` });
  const { redirect: to } = await owner('/api/oauth/decision', { query: `?${query('read:sleep', 'a')}`, ticket: first.ticket, approve: true });
  const trade = (code) => fetch(`${app.base}/oauth/token`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ grant_type: 'authorization_code', code, code_verifier: 'v'.repeat(43), client_id, redirect_uri: redirect }) });
  await trade(new URL(to).searchParams.get('code'));

  await t.test('signing in again for more shows that one box, and what it has already', async () => {
    await page.goto(`${app.base}/#key=${encodeURIComponent(KEY)}`);
    await page.locator('.shell').waitFor();
    await page.goto(`${app.base}/oauth/authorize?${query('read:sleep write:settings', 'b')}`);
    await page.waitForSelector('#consent-approve');
    assert.equal(await page.locator('h1').innerText(), 'Allow more?');
    const text = await page.locator('main').innerText();
    assert.match(text, /Sleep coach is already connected and asks for more access\./);
    assert.match(text, /It may already read sleep\. That stays as it is\./);
    assert.deepEqual(await page.locator('main input[type=checkbox]').evaluateAll((boxes) => boxes.map((b) => [b.name, b.checked])), [['write:settings', true]]);
    assert.ok((await page.evaluate(() => document.documentElement.scrollWidth)) <= 375);
    await page.click('#consent-approve');
    await page.waitForURL(/\/healthz\?code=/);
    // The agent holds more once its client trades the code.
    await trade(new URL(page.url()).searchParams.get('code'));
    const status = await (await fetch(`${app.base}/api/status`, { headers: { cookie } })).json();
    assert.deepEqual(status.agents.map((a) => [a.name, a.scope]), [['Sleep coach', 'read:sleep write:settings']]);
  });

  await t.test('a link an agent hands over: what it asks, and one click to allow it', async () => {
    const key = await owner('/api/tokens', { scope: 'read', name: 'Script', areas: ['profile'] });
    const asked = await (await fetch(`${app.base}/mcp`, { method: 'POST', headers: { ...json, authorization: `Bearer ${key.token}` }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'set_targets', arguments: { steps: 9000 } } }) })).json();
    const link = /http\S+\/approve\?r=[\w-]+/.exec(asked.result.content[0].text)[0];

    // Someone who is not signed in signs in first.
    const other = await browser.newContext({ viewport: { width: 375, height: 800 } });
    t.after(() => other.close());
    const stranger = await other.newPage();
    await stranger.goto(link);
    await stranger.waitForSelector('#owner-key');
    await stranger.fill('#owner-key', KEY);
    await stranger.click('button[type=submit]');
    await stranger.waitForSelector('#approval-approve');
    assert.match(await stranger.locator('main').innerText(), /Script \(a key\) asks for more access:\s+Change your settings/);
    await stranger.click('#approval-approve');
    await stranger.locator('.shell').waitFor();
    assert.equal(new URL(stranger.url()).pathname, '/');
    const keys = (await (await fetch(`${app.base}/api/status`, { headers: { cookie } })).json()).tokens;
    assert.deepEqual(keys.find((k) => k.name === 'Script').writes, ['settings']);

    // The same link a second time has nothing to approve.
    await page.goto(link);
    await page.getByText('Nothing to approve').waitFor();
  });

  // The 404 is the used link; the 401 the page finding out nobody is signed in.
  await t.test('the console stayed clean', () => assert.deepEqual(problems.filter((p) => !/status of (401|404)/.test(p)), []));
});

test('consent for health data comes first: before the page, and before an agent is approved', { skip: skip || false }, async (t) => {
  // Run as a service: the one person here is asked too, and has not answered yet.
  const db = openDb(':memory:');
  const auth = createAuth(db, KEY);
  const send = auth.createToken('iPhone', 'write').token;
  const server = createServer(createApp({ db, auth, hosted: true }));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const context = await browser.newContext({ viewport: { width: 375, height: 800 } });
  const page = await context.newPage();
  t.after(async () => {
    await context.close();
    server.close();
  });
  const failed = [];
  page.on('response', (res) => res.status() >= 400 && res.status() !== 401 && failed.push(`${res.status()} ${new URL(res.url()).pathname}`));
  page.on('pageerror', (e) => failed.push(String(e)));

  const redirect = `${base}/healthz`;
  const registered = await (await fetch(`${base}/oauth/register`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ client_name: 'Reader', redirect_uris: [redirect] }) })).json();
  const query = new URLSearchParams({ response_type: 'code', client_id: registered.client_id, redirect_uri: redirect, state: 's', code_challenge: createHash('sha256').update(randomBytes(32).toString('base64url')).digest('base64url'), code_challenge_method: 'S256', resource: `${base}/mcp` });

  await t.test('an agent asks: the person signs in and is asked for consent, not for approval', async () => {
    await page.goto(`${base}/oauth/authorize?${query}`);
    await page.fill('#owner-key', KEY);
    await page.click('button[type=submit]');
    await page.waitForSelector('#data-consent');
    assert.equal(await page.locator('#consent-approve').count(), 0, 'no agent is approved before consent');
    assert.match(await page.locator('main').innerText(), /Deleting all health data under Settings removes the data, and keeps the record that you agreed/);
    // The server holds off meanwhile: a phone is refused and nothing is stored.
    const refused = await fetch(`${base}/ingest`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${send}` }, body: JSON.stringify({ samples: [{ metric: 'steps', start: new Date(Date.now() - 7200_000).toISOString(), end: new Date(Date.now() - 3600_000).toISOString(), value: 100 }] }) });
    assert.equal(refused.status, 403);
    assert.equal(db.get('SELECT COUNT(*) AS n FROM samples').n, 0);
  });

  await t.test('after agreeing, the approval screen for the agent follows', async () => {
    await page.check('#data-consent');
    await page.locator('#consent-continue').click();
    await page.waitForSelector('#consent-approve');
    assert.equal(await page.locator('#consent-client').innerText(), 'Reader');
    assert.equal((await (await page.request.get(`${base}/api/me`)).json()).consent.needed, false);
  });

  await t.test('without an agent waiting, the page itself follows the consent screen', async () => {
    db.run("DELETE FROM settings WHERE key = 'consent'");
    await page.goto(`${base}/`);
    await page.waitForSelector('#data-consent');
    assert.equal(await page.locator('.shell').count(), 0);
    await page.check('#data-consent');
    await page.locator('#consent-continue').click();
    await page.waitForSelector('.shell, .onboarding');
  });

  await t.test('the page asked the server for nothing it refuses', () => assert.deepEqual(failed, []));
});

test('an open page asks what changed, and loads again only when something did', { skip: skip || false }, async (t) => {
  const db = openDb(':memory:');
  const auth = createAuth(db, KEY);
  const steps = (value) => ingest(db, { samples: [{ metric: 'steps', start: Math.floor(Date.now() / 1000) - 60, end: Math.floor(Date.now() / 1000) - 30, value, source: 'Watch' }] });
  steps(100);
  const server = createServer(createApp({ db, auth }));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const context = await browser.newContext();
  const page = await context.newPage();
  t.after(async () => {
    await context.close();
    server.close();
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  // The page's own clock, so that twenty seconds pass at once.
  await page.clock.install();
  await page.goto(`${base}/#key=${KEY}`);
  await page.waitForSelector('.shell');
  let asked = [];
  page.on('requestfinished', (r) => asked.push(new URL(r.url()).pathname));
  // What the page asks for when this much time passes.
  const during = async (ms) => {
    asked = [];
    const answered = page.waitForResponse('**/api/changes');
    await page.clock.fastForward(ms);
    await answered;
    await page.waitForLoadState('networkidle');
    await page.waitForTimeout(150);
    return [...asked].sort();
  };
  // The readings twice: the values Olna works out, and the days only a provider has one for.
  const everything = ['/api/briefing', '/api/changes', '/api/health', '/api/me', '/api/readings', '/api/readings', '/api/status', '/api/workouts'];

  assert.deepEqual(await during(20_000), everything, 'the first look has nothing to compare with');
  assert.deepEqual(await during(20_000), ['/api/changes']);
  assert.deepEqual(await during(20_000), ['/api/changes']);
  steps(4321);
  assert.deepEqual(await during(20_000), everything);
  assert.deepEqual(await during(20_000), ['/api/changes']);
  // What only time changes is seen as well.
  assert.deepEqual(await during(5 * 60_000), everything);
  // No answer to the question is a reason to look.
  await page.route('**/api/changes', (route) => route.fulfill({ status: 500, json: {} }));
  assert.deepEqual(await during(20_000), everything);
  await page.unroute('**/api/changes');
  // Coming back to the page looks at once.
  asked = [];
  const answered = page.waitForResponse('**/api/changes');
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await answered;
});
