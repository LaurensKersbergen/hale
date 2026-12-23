import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { openDb } from '../src/db.js';
import { createAuth } from '../src/auth.js';
import { createApp } from '../src/app.js';
import { qrMatrix } from '../public/qr.js';
import { qrBlock } from '../src/terminal-qr.js';

const OWNER_KEY = 'test-owner-key-0123456789';
const CLI = fileURLToPath(new URL('../hale.js', import.meta.url));

async function boot() {
  const db = openDb(':memory:');
  const server = createServer(createApp({ db, auth: createAuth(db, OWNER_KEY) }));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  // Runs the command the way a person or a script would: a separate process, no browser.
  const hale = (args, env = {}) =>
    new Promise((resolve) => {
      execFile(process.execPath, ['--disable-warning=ExperimentalWarning', CLI, ...args], { env: { PATH: process.env.PATH, HALE_URL: base, OWNER_KEY, ...env } }, (error, stdout, stderr) =>
        resolve({ code: error ? error.code : 0, out: stdout, err: stderr }),
      );
    });
  // Starts a command that keeps running, with its output through a pipe, and hands out its
  // lines as they come.
  const follow = (args, env = {}) => {
    const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', CLI, ...args], { env: { PATH: process.env.PATH, HALE_URL: base, OWNER_KEY, ...env }, stdio: ['ignore', 'pipe', 'inherit'] });
    const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
    const code = new Promise((resolve) => child.on('close', resolve));
    const next = async () => (await lines.next()).value;
    const until = async (pattern) => {
      for (let line = await next(); line !== undefined; line = await next()) if (pattern.test(line)) return line;
      throw new Error(`The command ended without ${pattern}`);
    };
    return { next, until, code, stop: () => child.kill() };
  };
  const json = async (args) => JSON.parse((await hale([...args, '--json'])).out);
  const post = (path, body, token) =>
    fetch(base + path, { method: 'POST', headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify(body) });
  return { db, base, hale, follow, json, post, close: () => server.close() };
}

const isoAgo = (hours) => new Date(Date.now() - hours * 3600_000).toISOString().slice(0, 19) + '+00:00';

test('a phone is paired and an agent connected without opening the web page', async () => {
  const s = await boot();
  try {
    const empty = await s.hale(['status']);
    assert.match(empty.out, /no health data yet/);
    assert.match(empty.out, /none: run "node hale pair" for an iPhone/);

    // What the terminal shows a person, and what a script gets.
    const shown = await s.hale(['pair']);
    assert.match(shown.out, /Code +[A-Z0-9]{4}-[A-Z0-9]{4}\n/);
    assert.match(shown.out, /Link +hale:\/\/pair\?s=http/);
    const pairing = await s.json(['pair']);
    assert.match(pairing.link, /^hale:\/\/pair\?s=.+&c=[A-Z0-9]{8}$/);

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
    assert.match((await s.hale(['source'])).out, /^Send link for Source\. It can only send, and it is shown once\.\n\n  http:\/\/127\.0\.0\.1:\d+\/ingest\/hale_w_/);

    const key = await s.json(['agent', 'Claude']);
    assert.equal(key.name, 'Claude');
    assert.equal(key.link, `${s.base}/mcp/${key.token}`);
    assert.equal(key.authorization, `Bearer ${key.token}`);
    const printed = await s.hale(['agent', 'My', 'bot']);
    assert.match(printed.out, /^Agent link for My bot\. It can only read, and it is shown once\.\n\n  http:\/\/127\.0\.0\.1:\d+\/mcp\/hale_r_/);

    // The agent reads what the sources sent, through the one link the command printed: as tools
    // over MCP, and as text when the link is simply opened.
    const opened = await (await fetch(key.link)).text();
    assert.match(opened, /^Longevity briefing for /);
    assert.match(opened, /\] Recovery: HRV 7-day average 58 ms/);
    const tools = await (await fetch(key.link, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'get_metrics', arguments: { metrics: ['steps'], days: 2 } } }) })).json();
    assert.match(tools.result.content[0].text, /4321/);

    const listed = await s.hale(['links']);
    assert.match(listed.out, /source +iPhone/);
    assert.match(listed.out, /source +Garmin script +active/);
    assert.match(listed.out, /agent +Claude +active/);
    assert.match((await s.hale(['status'])).out, /Sources +iPhone \(active/);
    assert.match((await s.hale(['briefing'])).out, /^Longevity briefing for /);
    assert.equal((await s.json(['briefing'])).pillars.length, 4);

    // Taking access away again.
    const removed = await s.hale(['revoke', String(key.id)]);
    assert.match(removed.out, /Removed Claude\./);
    assert.equal((await fetch(`${s.base}/api/briefing`, { headers: { authorization: `Bearer ${key.token}` } })).status, 401);
    const missing = await s.hale(['revoke', '999']);
    assert.equal(missing.code, 1);
    assert.match(missing.err, /there is no 999/);
  } finally {
    s.close();
  }
});

// Every wait of "pair" divided by 40: it looks 20 times a second, for 15 seconds at most.
const QUICK = { HALE_TEST_HURRY: '40' };
const steps = (hours, value) => ({ metric: 'steps', start: isoAgo(hours), end: isoAgo(hours - 1), value, source: 'Apple Health' });

test('pair --wait tells a script when the phone has paired and when its first data is in', async () => {
  const s = await boot();
  let run;
  try {
    // An earlier phone with the same name: what it sent does not count for the new one.
    s.db.run("INSERT INTO sync_runs (provider, started, status, received) VALUES ('iPhone', ?, 'ok', '{\"steps\":999}')", Math.round(Date.now() / 1000) - 60);

    run = s.follow(['pair', '--json', '--wait'], QUICK);
    const pairing = JSON.parse(await run.next());
    assert.deepEqual(Object.keys(pairing), ['code', 'expires_in', 'server', 'reach', 'link']);
    const { token } = await (await s.post('/api/pair', { code: pairing.code, name: 'iPhone' })).json();
    const { id } = s.db.get("SELECT id FROM tokens WHERE name = 'iPhone'");
    assert.deepEqual(JSON.parse(await run.next()), { event: 'paired', id, name: 'iPhone' });

    // A delivery with nothing in it, and data from another source, are not its first data.
    await s.post('/ingest', { samples: [] }, token);
    const other = await s.json(['source', 'Garmin']);
    await s.post('/ingest', { samples: [steps(9, 5)] }, other.token);
    const waiting = run.next();
    assert.equal(await Promise.race([waiting, new Promise((r) => setTimeout(r, 200, 'still waiting'))]), 'still waiting');

    const sent = [steps(5, 100), steps(3, 200)];
    assert.equal((await s.post('/ingest', { samples: sent }, token)).status, 200);
    assert.deepEqual(JSON.parse(await waiting), {
      event: 'first_data', id, name: 'iPhone', records: 2, received: { steps: 2 },
      window_start: Date.parse(sent[0].start) / 1000, window_end: Date.parse(sent[1].end) / 1000,
    });
    assert.equal(await run.next(), undefined);
    assert.equal(await run.code, 0);

    // The same for a person whose output goes through a pipe.
    run = s.follow(['pair', '--wait'], QUICK);
    const code = (await run.until(/^ +Code /)).trim().split(/ +/)[1].replace('-', '');
    await run.until(/^Waiting for your iPhone…$/);
    const second = await (await s.post('/api/pair', { code, name: 'Work phone' })).json();
    assert.match(await run.next(), /^Paired with Work phone\. .*keep the app open/);
    await s.post('/ingest', { samples: [steps(4, 300)] }, second.token);
    assert.match(await run.next(), /^The first data from Work phone is in: 1 record, going back to \d{4}-\d\d-\d\d\.$/);
    assert.match(await run.next(), /^More of its history may still follow/);
    assert.equal(await run.code, 0);
  } finally {
    run?.stop();
    s.close();
  }
});

test('pair --wait does not wait forever, and pair in a script does not wait at all', async () => {
  const s = await boot();
  let run;
  try {
    // Without --wait it ends by itself, long before the first look at the server.
    for (const args of [['pair'], ['pair', '--json']]) {
      const plain = await s.hale(args);
      assert.equal(plain.code, 0);
      assert.doesNotMatch(plain.out, /Waiting|event/);
    }

    // The code expires: 10 minutes, here 0.3 seconds.
    const expired = await s.hale(['pair', '--json', '--wait'], { HALE_TEST_HURRY: '2000' });
    assert.equal(expired.code, 1);
    const lines = expired.out.trim().split('\n').map((line) => JSON.parse(line));
    assert.equal(lines.length, 2);
    assert.deepEqual(lines[1], { ok: false, error: 'The code has expired. Run "node hale pair" again.' });

    // Paired, and then nothing comes: 5 minutes, here 1 second. The pairing did succeed.
    run = s.follow(['pair', '--json', '--wait'], { HALE_TEST_HURRY: '300' });
    const { code } = JSON.parse(await run.next());
    await s.post('/api/pair', { code, name: 'iPhone' });
    const { event, id } = JSON.parse(await run.next());
    assert.equal(event, 'paired');
    assert.deepEqual(JSON.parse(await run.next()), { event: 'no_data_yet', id, name: 'iPhone', waited_seconds: 300 });
    assert.equal(await run.code, 0);
  } finally {
    run?.stop();
    s.close();
  }
});

test('agent --json without a name gives the address and creates no key', async () => {
  const s = await boot();
  try {
    assert.deepEqual(await s.json(['agent']), { mcp_url: `${s.base}/mcp`, reach: 'this-device', openapi: `${s.base}/openapi.json`, key_in_link: 'on' });
    assert.deepEqual(await s.json(['links']), []);
    const named = await s.json(['agent', 'Claude']);
    assert.match(named.token, /^hale_r_/);
    assert.deepEqual((await s.json(['links'])).map((t) => t.name), ['Claude']);
  } finally {
    s.close();
  }
});

test('targets, an export and erasing are handled from the terminal too', async () => {
  const s = await boot();
  try {
    assert.match((await s.hale(['targets'])).out, /steps +8000/);
    assert.deepEqual(await s.json(['targets', 'steps=9000', 'sleep_hours=7.5']), { sleep_hours: 7.5, steps: 9000, aerobic_min_week: 150, strength_days_week: 2 });
    const unknown = await s.hale(['targets', 'stepz=1']);
    assert.equal(unknown.code, 1);
    assert.match(unknown.err, /The names are: sleep_hours, steps/);
    const outOfRange = await s.hale(['targets', 'steps=5']);
    assert.equal(outOfRange.code, 1);
    assert.match(outOfRange.err, /steps must be between 1000 and 40000/);

    const dir = mkdtempSync(join(tmpdir(), 'hale-cli-'));
    const stamp = (hours) => new Date(Date.now() - hours * 3600_000).toISOString().slice(0, 19).replace('T', ' ') + ' +0000';
    const exportFile = join(dir, 'export.xml');
    writeFileSync(exportFile, `<?xml version="1.0" encoding="UTF-8"?>\n<HealthData locale="en_US">\n <Record type="HKQuantityTypeIdentifierStepCount" sourceName="Apple Watch" unit="count" startDate="${stamp(3)}" endDate="${stamp(2)}" value="1200"/>\n <Record type="HKQuantityTypeIdentifierHeartRate" sourceName="Apple Watch" unit="count/min" startDate="${stamp(3)}" endDate="${stamp(3)}" value="60"/>\n <Workout workoutActivityType="HKWorkoutActivityTypeTraditionalStrengthTraining" duration="40" durationUnit="min" sourceName="Apple Watch" startDate="${stamp(5)}" endDate="${stamp(4)}"/>\n</HealthData>\n`);
    const imported = await s.hale(['import', exportFile]);
    // The export holds a step count and a heart rate; both are kept now.
    assert.equal(imported.out, 'Imported 2 measurements and 1 workout.\n');
    assert.match((await s.hale(['status'])).out, /History +\d+ days? since \d{4}-\d\d-\d\d, 1 workout/);

    const other = join(dir, 'notes.txt');
    writeFileSync(other, 'nothing to see here');
    const wrong = await s.hale(['import', other]);
    assert.equal(wrong.code, 1);
    assert.match(wrong.err, /No relevant measurements found/);
    assert.equal((await s.hale(['import', join(dir, 'missing.zip')])).code, 1);

    const refused = await s.hale(['erase']);
    assert.equal(refused.code, 1);
    assert.match(refused.err, /node hale erase --yes/);
    assert.equal(s.db.get('SELECT COUNT(*) AS n FROM samples').n, 2);
    assert.equal((await s.hale(['erase', '--yes'])).code, 0);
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
    const wrongKey = await s.hale(['status'], { OWNER_KEY: 'not-the-owner-key-000000' });
    assert.equal(wrongKey.code, 1);
    assert.match(wrongKey.err, /Wrong owner key\./);
    const nobody = await s.hale(['status'], { HALE_URL: 'http://127.0.0.1:9' });
    assert.equal(nobody.code, 1);
    assert.match(nobody.err, /No Olna server answers at http:\/\/127\.0\.0\.1:9\. Start it with "node hale up"/);
    const noKey = await s.hale(['status'], { OWNER_KEY: '', DATA_DIR: join(tmpdir(), 'hale-nothing-here') });
    assert.equal(noKey.code, 1);
    assert.match(noKey.err, /The owner key was not found at .*owner-key/);
    const typo = await s.hale(['pear']);
    assert.equal(typo.code, 1);
    assert.match(typo.err, /There is no command "pear"\. Did you mean "pair"\?\n"node hale help" lists them\./);
    assert.match((await s.hale([])).out, /^Usage: node hale <command>/);
    // A script gets the failure as JSON on standard output.
    assert.deepEqual(JSON.parse((await s.hale(['revoke', '5', '--json'])).out).ok, false);
  } finally {
    s.close();
  }
});

test('the pairing code drawn in a terminal is the same code, dark on white', () => {
  const matrix = qrMatrix('hale://pair?s=http%3A%2F%2F192.168.1.20%3A4319&c=ABCD2345');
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
