import test from 'node:test';
import assert from 'node:assert/strict';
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
    browser = await chromium.launch({ ...(chrome ? { executablePath: chrome } : {}), args: ['--no-sandbox'] });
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
    await page.fill('#owner-key', KEY);
    await page.click('button[type=submit]');
    await page.waitForSelector('.pillar');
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
    await member.fill('#join-name', 'Mila');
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
  });

  await t.test('a member has no People part, and can remove their own account', async () => {
    await member.getByRole('button', { name: 'Skip setup' }).click();
    await member.goto(`${base}/#/settings`);
    await member.getByText('Signed in as Mila').waitFor();
    assert.equal(await member.getByRole('heading', { name: 'People' }).count(), 0);
    assert.equal(await member.locator('#remove-account').count(), 1);
    assert.ok((await member.evaluate(() => document.documentElement.scrollWidth)) <= 375);
  });

  await t.test('the admin sees the new person and removes them after a confirmation', async () => {
    await admin.reload();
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

test.after(() => browser?.close());
