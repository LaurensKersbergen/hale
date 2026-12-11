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

// These tests drive the real page in a real browser. A machine without Playwright or Chrome
// skips them, so `npm test` still passes there; the reason is printed.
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

async function boot() {
  const db = openDb(':memory:');
  const auth = createAuth(db, KEY);
  const now = Date.now() / 1000;
  ingest(db, demoPayload({ now: now * 1000 }), { now });
  // Heart rate from two providers, one of which stopped five days ago: that is what raises the banner.
  const hr = (source, base, type) => Array.from({ length: 24 * 40 }, (_, h) => ({ metric: 'heart_rate', start: Math.floor(now) - h * 3600, end: Math.floor(now) - h * 3600, value: base + (h % 17), source, device: { type } }));
  ingest(db, { samples: hr('Fitbit Charge', 62, 'band') }, { now: now - 5 * 86400, provider: 'fitbit' });
  ingest(db, { samples: hr('Forerunner', 70, 'watch') }, { now, provider: 'garmin' });
  const server = createServer(createApp({ db, auth, secrets: createSecrets({ current: newKey() }) }));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return { base: `http://127.0.0.1:${server.address().port}`, close: () => server.close() };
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

  await t.test('the attention bar names the provider that went quiet, on every page', async () => {
    assert.match(await page.locator('.alert').innerText(), /Nothing has arrived from fitbit/);
    await go('settings');
    assert.equal(await page.locator('.alert').count(), 1);
  });

  await t.test('sources and deliveries', async () => {
    await go('sources');
    await page.waitForSelector('.devices');
    const text = await page.locator('main').innerText();
    for (const name of ['direct', 'fitbit', 'garmin', 'Apple Watch', 'Forerunner']) assert.ok(text.includes(name), name);
    assert.match(await page.locator('.badge.is-warn').first().innerText(), /Quiet/);
    await page.waitForSelector('.run');
    assert.ok((await page.locator('.run').count()) >= 3);
    assert.equal(await page.getByRole('button', { name: 'Show more' }).count(), 0, 'few deliveries: nothing more to show');
  });

  await t.test('data: a chart with its table, one line per source', async () => {
    await go('data');
    await page.waitForSelector('svg.chart');
    assert.equal(await page.locator('svg.chart path.line').count(), 1);
    await page.selectOption('select[name=source]', 'all');
    await page.waitForFunction(() => document.querySelectorAll('svg.chart path.line').length === 2);
    assert.match((await page.locator('svg.chart').getAttribute('aria-label')) || '', /Heart rate, last 30 days.*Lowest/);
    await page.getByText('Show the values as a table').click();
    assert.deepEqual(await page.locator('table.values thead th').allInnerTexts(), ['Day', 'fitbit', 'garmin']);
    assert.ok((await page.locator('table.values tbody tr').count()) >= 25);
    assert.equal(await page.locator('.table-wrap').getAttribute('tabindex'), '0', 'a keyboard user can scroll the table');
    await page.getByRole('button', { name: '7 days' }).click();
    await page.waitForFunction(() => /hour/.test(document.querySelector('svg.chart')?.getAttribute('aria-label') || ''));
    await page.getByRole('button', { name: 'Show Steps' }).click();
    await page.waitForFunction(() => /^Steps/.test(document.querySelector('svg.chart')?.getAttribute('aria-label') || ''));
  });

  await t.test('data: a kind without readings in the range says so', async () => {
    await go('data');
    await page.selectOption('select[name=kind]', 'body_fat');
    await page.getByRole('button', { name: '7 days' }).click();
    // Body fat is weighed rarely: either a line or the empty message, never a blank area.
    await page.waitForFunction(() => document.querySelector('svg.chart') || document.querySelector('.chart-area .empty'));
  });

  await t.test('which source counts: set a priority, then reset it', async () => {
    await go('sources');
    await page.waitForSelector('select[name=provider]');
    await page.selectOption('select[name=kind]', 'heart_rate');
    await page.selectOption('select[name=provider]', 'fitbit');
    await page.getByRole('button', { name: 'Count first' }).click();
    await page.getByText('fitbit now counts first for heart rate').waitFor();
    let { priorities } = await (await page.request.get(app.base + '/api/priorities')).json();
    assert.deepEqual(priorities.map((p) => [p.metric, p.provider, p.rank]), [['heart_rate', 'fitbit', 1]]);
    await page.getByRole('button', { name: 'Reset Heart rate' }).click();
    await page.getByText('No choices yet').waitFor();
    ({ priorities } = await (await page.request.get(app.base + '/api/priorities')).json());
    assert.deepEqual(priorities, []);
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

  await t.test('keeping and leaving, and the server', async () => {
    await go('settings');
    await page.waitForSelector('select[name=retention]');
    assert.match(await page.locator('main').innerText(), /Older readings are removed once a day/);
    await page.selectOption('select[name=retention]', 'days');
    await page.fill('input[name=retention_days]', '400');
    // Saving a number of days asks first, and says what will be removed.
    let asked = '';
    page.once('dialog', (d) => { asked = d.message(); d.accept(); });
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await page.getByText('Saved', { exact: true }).first().waitFor();
    assert.match(asked, /400 days.*removed for good/s);
    const kept = await (await page.request.get(app.base + '/api/status')).json();
    assert.equal(kept.retention_days, 400);
    assert.equal(kept.retention_confirmed, true);
    assert.equal(await page.locator('a[href="/api/export"]').count(), 1);
    assert.equal(await page.locator('a[href="/api/backup"]').count(), 1);
    await page.getByRole('button', { name: 'Turn off' }).click();
    await page.getByText('New payloads are not kept').waitFor();
    assert.equal((await (await page.request.get(app.base + '/api/status')).json()).raw_storage, 'off');
    assert.match(await page.locator('main').innerText(), /Version\s*\n?\s*\d+\.\d+\.\d+/);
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
    assert.match(text, /read-only: activity and fitness, health metrics and measurements, and sleep/);
    assert.match(text, /e-mail address of your Google account/);
    assert.match(text, /your own database file on this server/);
    assert.match(text, /How to stop: choose Disconnect/);
    assert.match(text, /How to delete: .*Forget under Sources.*Delete all health data under Settings/);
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

  await t.test('phone width: no sideways scrolling anywhere', async () => {
    await page.setViewportSize({ width: 375, height: 800 });
    for (const route of ['', 'data', 'sources', 'connections', 'settings']) {
      await go(route);
      await page.waitForTimeout(600);
      const width = await page.evaluate(() => document.documentElement.scrollWidth);
      assert.ok(width <= 375, `${route || 'today'} is ${width}px wide`);
    }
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
    const lead = await admin.locator('.onboarding .lead').innerText();
    assert.match(lead, /every kind of measurement you allow on the Health permission screen/);
    assert.doesNotMatch(lead, /the few|Nothing else leaves/);
    await admin.getByRole('button', { name: 'Skip setup' }).click();
    await admin.goto(`${base}/#/settings`);
    await admin.getByRole('heading', { name: 'People' }).waitFor();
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
    // The screen says what is stored, links to the papers, and says how consent is taken back.
    const told = await member.locator('main').innerText();
    assert.match(told, /What Hale stores for you on this server/);
    assert.match(told, /every kind you allow in Apple Health/);
    assert.match(told, /take your consent back at any time by removing your account under Settings/);
    assert.deepEqual(await member.locator('.consent-data a').evaluateAll((links) => links.map((a) => a.getAttribute('href'))), ['/privacy', '/terms']);
    assert.ok((await member.evaluate(() => document.documentElement.scrollWidth)) <= 375);
    // The box is not ticked for them, and without it nobody joins.
    assert.equal(await member.isChecked('#join-consent'), false);
    await member.fill('#join-name', 'Mila');
    await member.getByRole('button', { name: 'Join' }).click();
    await member.getByText('Hale stores health data only with your consent. Tick the box to agree.').waitFor();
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
    await member.waitForSelector('.shell');
    // Signing out and in again with the key works too.
    await memberContext.clearCookies();
    await member.goto(base + '/');
    await member.fill('#owner-key', key);
    await member.click('button[type=submit]');
    await member.waitForSelector('.shell');
    // They agreed when they joined, so they are not asked again.
    assert.equal(await member.locator('#data-consent').count(), 0);
    const me = await (await member.request.get(`${base}/api/me`)).json();
    assert.equal(me.consent.needed, false);
    assert.equal(typeof me.consent.given_at, 'number');
  });

  await t.test('a member has no People part, and can remove their own account', async () => {
    await member.getByRole('button', { name: 'Skip setup' }).click();
    await member.goto(`${base}/#/settings`);
    await member.getByText('Signed in as Mila').waitFor();
    assert.equal(await member.getByRole('heading', { name: 'People' }).count(), 0);
    assert.equal(await member.locator('#remove-account').count(), 1);
    assert.ok((await member.evaluate(() => document.documentElement.scrollWidth)) <= 375);
  });

  await t.test('the admin, no longer alone, is asked for consent once', async () => {
    await admin.reload();
    await admin.waitForSelector('#data-consent');
    assert.equal(await admin.locator('.shell').count(), 0, 'nothing else is shown until they answer');
    assert.equal(await admin.isChecked('#data-consent'), false);
    await admin.locator('#consent-continue').click();
    await admin.getByText('Hale stores health data only with your consent. Tick the box to agree.').waitFor();
    assert.equal((await (await admin.request.get(`${base}/api/me`)).json()).consent.needed, true);
    await admin.check('#data-consent');
    await admin.locator('#consent-continue').click();
    await admin.waitForSelector('.shell');
    assert.equal((await (await admin.request.get(`${base}/api/me`)).json()).consent.needed, false);
    await admin.reload();
    await admin.waitForSelector('.shell');
    assert.equal(await admin.locator('#data-consent').count(), 0, 'asked once');
    // The record can be read back where the person manages their account.
    await admin.goto(`${base}/#/settings`);
    assert.match(await admin.locator('#consent-record').innerText(), /^You agreed to the storing of your health data on \w+ \d+, \d{4}, with version \S+ of the privacy statement\.$/);
  });

  await t.test('a lost key: the admin makes a reset code, the member trades it for a new key and sees that it was replaced', async () => {
    await admin.reload();
    await admin.getByText('Mila').waitFor();
    let asked = '';
    admin.once('dialog', (d) => {
      asked = d.message();
      d.accept();
    });
    await admin.getByRole('button', { name: 'Reset code for Mila' }).click();
    await admin.getByText('It works once, for 24 hours, and is shown only now.').waitFor();
    assert.match(asked, /Nothing changes for them until the code is redeemed\. Whoever redeems it gets their new key/);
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
    await member.locator('#show-reset').click();
    await member.getByRole('heading', { name: 'I lost my key' }).waitFor();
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
    await member.goto(`${base}/#/settings`);
    await member.locator('#key-replaced').getByText(/^Your key was replaced on .*\d{4} \(with a reset code from the admin\)\. If that was not you/).waitFor();
    // The notice says what to do and what to check.
    await member.locator('#key-replaced').getByText(/Change your key now and tick "Also end every agent key, send key and connected agent".*Then look at the keys and connected agents on this page/).waitFor();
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
    await admin.goto(`${base}/#/settings`);
    await admin.getByText('Mila').waitFor();
    assert.equal(await admin.getByText('Invitation, not used yet').count(), 0);
    admin.once('dialog', (d) => d.accept());
    await admin.getByRole('button', { name: 'Remove Mila' }).click();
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
    assert.equal(await page.title(), 'Hale');
    assert.equal(await page.locator('#consent-host').innerText(), new URL(app.base).host);
    const text = await page.locator('main').innerText();
    assert.match(text, /It cannot: change, add or delete anything/);
    assert.match(text, /runs on the computer your browser is on/);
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
    await page.getByRole('heading', { name: 'Connected agents' }).waitFor();
    const row = page.locator('#connected-agents .conn');
    assert.equal(await row.locator('.conn-name').innerText(), NAME);
    assert.match(await row.locator('.conn-meta').innerText(), /Can only read · connected \w+ \d+, \d{4} · last used just now/);
    assert.ok((await page.evaluate(() => document.documentElement.scrollWidth)) <= 375);
    page.once('dialog', (d) => d.accept());
    await row.getByRole('button', { name: /^Revoke/ }).click();
    await page.getByText('No agent has signed in yet.').waitFor();
    assert.equal((await read()).status, 401);
  });

  await t.test('the plain address comes first, the link with a key is the older way, and it can be turned off', async () => {
    await page.getByRole('button', { name: 'Connect agent' }).click();
    const dialog = page.locator('dialog');
    assert.equal(await dialog.locator('.field-box code').first().innerText(), `${app.base}/mcp`);
    assert.equal(await dialog.locator('#key-link').getAttribute('open'), null, 'the older way is folded away');
    await dialog.getByText('Older way: a link with a key in it').click();
    assert.match(await dialog.locator('#key-link').innerText(), /shows up in the request logs of whoever hosts this server/);
    await dialog.getByRole('button', { name: 'Create agent link' }).click();
    await dialog.getByText('Agent link', { exact: true }).waitFor();
    const link = await dialog.locator('.field-box code').first().innerText();
    assert.match(link, /\/mcp\/hale_r_/);
    await dialog.getByRole('button', { name: 'Close' }).click();
    assert.equal((await fetch(link)).status, 200);

    await page.getByRole('heading', { name: 'Agent keys' }).waitFor();
    await page.uncheck('#key-in-link');
    await page.getByText('Saved', { exact: true }).waitFor();
    assert.equal((await fetch(link)).status, 403);
    await page.getByRole('button', { name: 'Connect agent' }).click();
    await page.locator('dialog').getByText('Older way: a link with a key in it').click();
    assert.match(await page.locator('dialog #key-link').innerText(), /Links with a key in them are turned off/);
    await page.locator('dialog').getByRole('button', { name: 'Create agent link' }).click();
    await page.locator('dialog').getByText('Authorization header', { exact: true }).waitFor();
    assert.equal(await page.locator('dialog').getByText('Agent link', { exact: true }).count(), 0);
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

test.after(() => browser?.close());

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
