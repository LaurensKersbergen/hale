import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openDb } from '../src/db.js';
import { createAuth } from '../src/auth.js';
import { createApp } from '../src/app.js';
import { qrMatrix } from '../public/qr.js';
import { qrBlock } from '../src/terminal-qr.js';

const OWNER_KEY = 'test-owner-key-0123456789';
const CLI = fileURLToPath(new URL('../vitals.js', import.meta.url));

async function boot() {
  const db = openDb(':memory:');
  const server = createServer(createApp({ db, auth: createAuth(db, OWNER_KEY) }));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  // Runs the command the way a person or a script would: a separate process, no browser.
  const vitals = (args, env = {}) =>
    new Promise((resolve) => {
      execFile(process.execPath, ['--disable-warning=ExperimentalWarning', CLI, ...args], { env: { PATH: process.env.PATH, VITALS_URL: base, OWNER_KEY, ...env } }, (error, stdout, stderr) =>
        resolve({ code: error ? error.code : 0, out: stdout, err: stderr }),
      );
    });
  const json = async (args) => JSON.parse((await vitals([...args, '--json'])).out);
  const post = (path, body, token) =>
    fetch(base + path, { method: 'POST', headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify(body) });
  return { db, base, vitals, json, post, close: () => server.close() };
}

const isoAgo = (hours) => new Date(Date.now() - hours * 3600_000).toISOString().slice(0, 19) + '+00:00';

test('a phone is paired and an agent connected without opening the web page', async () => {
  const s = await boot();
  try {
    const empty = await s.vitals(['status']);
    assert.match(empty.out, /no health data yet/);
    assert.match(empty.out, /none: run "node vitals pair" for an iPhone/);

    // What the terminal shows a person, and what a script gets.
    const shown = await s.vitals(['pair']);
    assert.match(shown.out, /Code +[A-Z0-9]{4}-[A-Z0-9]{4}\n/);
    assert.match(shown.out, /Link +vitals:\/\/pair\?s=http/);
    const pairing = await s.json(['pair']);
    assert.match(pairing.link, /^vitals:\/\/pair\?s=.+&c=[A-Z0-9]{8}$/);

    // The phone trades the code for its own token and sends a measurement.
    const paired = await (await s.post('/api/pair', { code: pairing.code, name: 'iPhone' })).json();
    const sent = await s.post('/ingest', { samples: [{ metric: 'steps', start: isoAgo(2), end: isoAgo(1), value: 4321, source: 'Apple Health' }] }, paired.token);
    assert.equal(sent.status, 200);

    // Any other source gets a link of its own, and sends through it without a header.
    const source = await s.json(['source', 'Garmin', 'script']);
    assert.equal(source.name, 'Garmin script');
    assert.equal(source.link, `${s.base}/ingest/${source.token}`);
    const pushed = await fetch(source.link, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ samples: [{ metric: 'hrv', start: isoAgo(3), value: 58, source: 'Garmin' }] }) });
    assert.deepEqual((await pushed.json()).received, { hrv: 1 });
    assert.match((await s.vitals(['source'])).out, /^Send link for Source\. It can only send, and it is shown once\.\n\n  http:\/\/127\.0\.0\.1:\d+\/ingest\/vt_w_/);

    const key = await s.json(['agent', 'Claude']);
    assert.equal(key.name, 'Claude');
    assert.equal(key.link, `${s.base}/mcp/${key.token}`);
    assert.equal(key.authorization, `Bearer ${key.token}`);
    const printed = await s.vitals(['agent', 'My', 'bot']);
    assert.match(printed.out, /^Agent link for My bot\. It can only read, and it is shown once\.\n\n  http:\/\/127\.0\.0\.1:\d+\/mcp\/vt_r_/);

    // The agent reads what the sources sent, through the one link the command printed: as tools
    // over MCP, and as text when the link is simply opened.
    const opened = await (await fetch(key.link)).text();
    assert.match(opened, /^Longevity briefing for /);
    assert.match(opened, /\] Recovery: HRV 7-day average 58 ms/);
    const tools = await (await fetch(key.link, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'get_metrics', arguments: { metrics: ['steps'], days: 2 } } }) })).json();
    assert.match(tools.result.content[0].text, /4321/);

    const listed = await s.vitals(['links']);
    assert.match(listed.out, /source +iPhone/);
    assert.match(listed.out, /source +Garmin script +active/);
    assert.match(listed.out, /agent +Claude +active/);
    assert.match((await s.vitals(['status'])).out, /Sources +iPhone \(active/);
    assert.match((await s.vitals(['briefing'])).out, /^Longevity briefing for /);
    assert.equal((await s.json(['briefing'])).pillars.length, 4);

    // Taking access away again.
    const removed = await s.vitals(['revoke', String(key.id)]);
    assert.match(removed.out, /Removed Claude\./);
    assert.equal((await fetch(`${s.base}/api/briefing`, { headers: { authorization: `Bearer ${key.token}` } })).status, 401);
    const missing = await s.vitals(['revoke', '999']);
    assert.equal(missing.code, 1);
    assert.match(missing.err, /there is no 999/);
  } finally {
    s.close();
  }
});

test('targets, an export and erasing are handled from the terminal too', async () => {
  const s = await boot();
  try {
    assert.match((await s.vitals(['targets'])).out, /steps +8000/);
    assert.deepEqual(await s.json(['targets', 'steps=9000', 'sleep_hours=7.5']), { sleep_hours: 7.5, steps: 9000, aerobic_min_week: 150, strength_days_week: 2 });
    const unknown = await s.vitals(['targets', 'stepz=1']);
    assert.equal(unknown.code, 1);
    assert.match(unknown.err, /The names are: sleep_hours, steps/);
    const outOfRange = await s.vitals(['targets', 'steps=5']);
    assert.equal(outOfRange.code, 1);
    assert.match(outOfRange.err, /steps must be between 1000 and 40000/);

    const dir = mkdtempSync(join(tmpdir(), 'vitals-cli-'));
    const stamp = (hours) => new Date(Date.now() - hours * 3600_000).toISOString().slice(0, 19).replace('T', ' ') + ' +0000';
    const exportFile = join(dir, 'export.xml');
    writeFileSync(exportFile, `<?xml version="1.0" encoding="UTF-8"?>\n<HealthData locale="en_US">\n <Record type="HKQuantityTypeIdentifierStepCount" sourceName="Apple Watch" unit="count" startDate="${stamp(3)}" endDate="${stamp(2)}" value="1200"/>\n <Record type="HKQuantityTypeIdentifierHeartRate" sourceName="Apple Watch" unit="count/min" startDate="${stamp(3)}" endDate="${stamp(3)}" value="60"/>\n <Workout workoutActivityType="HKWorkoutActivityTypeTraditionalStrengthTraining" duration="40" durationUnit="min" sourceName="Apple Watch" startDate="${stamp(5)}" endDate="${stamp(4)}"/>\n</HealthData>\n`);
    const imported = await s.vitals(['import', exportFile]);
    assert.equal(imported.out, 'Imported 1 measurement and 1 workout.\n');
    assert.match((await s.vitals(['status'])).out, /History +\d+ days? since \d{4}-\d\d-\d\d, 1 workout/);

    const other = join(dir, 'notes.txt');
    writeFileSync(other, 'nothing to see here');
    const wrong = await s.vitals(['import', other]);
    assert.equal(wrong.code, 1);
    assert.match(wrong.err, /No relevant measurements found/);
    assert.equal((await s.vitals(['import', join(dir, 'missing.zip')])).code, 1);

    const refused = await s.vitals(['erase']);
    assert.equal(refused.code, 1);
    assert.match(refused.err, /node vitals erase --yes/);
    assert.equal(s.db.get('SELECT COUNT(*) AS n FROM samples').n, 1);
    assert.equal((await s.vitals(['erase', '--yes'])).code, 0);
    assert.equal(s.db.get('SELECT COUNT(*) AS n FROM samples').n, 0);
    // Targets survive, as on the web page.
    assert.equal((await s.json(['targets'])).steps, 9000);
  } finally {
    s.close();
  }
});

test('the command says what is wrong when it cannot reach or enter the server', async () => {
  const s = await boot();
  try {
    const wrongKey = await s.vitals(['status'], { OWNER_KEY: 'not-the-owner-key-000000' });
    assert.equal(wrongKey.code, 1);
    assert.match(wrongKey.err, /Wrong owner key\./);
    const nobody = await s.vitals(['status'], { VITALS_URL: 'http://127.0.0.1:9' });
    assert.equal(nobody.code, 1);
    assert.match(nobody.err, /No Vitals server answers at http:\/\/127\.0\.0\.1:9\. Start it with "npm start"/);
    const noKey = await s.vitals(['status'], { OWNER_KEY: '', DATA_DIR: join(tmpdir(), 'vitals-nothing-here') });
    assert.equal(noKey.code, 1);
    assert.match(noKey.err, /The owner key was not found at .*owner-key/);
    const typo = await s.vitals(['pear']);
    assert.equal(typo.code, 1);
    assert.match(typo.err, /There is no command "pear"\.\n\nUsage: node vitals <command>/);
    assert.match((await s.vitals([])).out, /^Usage: node vitals <command>/);
    // A script gets the failure as JSON on standard output.
    assert.deepEqual(JSON.parse((await s.vitals(['revoke', '5', '--json'])).out).ok, false);
  } finally {
    s.close();
  }
});

test('the pairing code drawn in a terminal is the same code, dark on white', () => {
  const matrix = qrMatrix('vitals://pair?s=http%3A%2F%2F192.168.1.20%3A4319&c=ABCD2345');
  const lines = qrBlock(matrix).split('\n');
  const size = matrix.length + 8;
  assert.equal(lines.length, Math.ceil(size / 2));
  const halves = { ' ': [false, false], '▀': [true, false], '▄': [false, true], '█': [true, true] };
  const drawn = [];
  for (const line of lines) {
    // Black on white, set explicitly, and reset at the end of the line.
    const cells = /^  \x1b\[38;5;16;48;5;231m(.+)\x1b\[0m$/.exec(line)?.[1];
    assert.equal(cells?.length, size);
    const pairs = [...cells].map((c) => halves[c]);
    drawn.push(pairs.map((p) => p[0]), pairs.map((p) => p[1]));
  }
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const inside = x >= 4 && y >= 4 && x < size - 4 && y < size - 4;
      // A quiet zone of four light modules on every side, as the specification asks.
      assert.equal(drawn[y][x], inside ? matrix[y - 4][x - 4] : false, `module ${x},${y}`);
    }
  }
});
