// The commands for a person at a terminal: today, week, workout, up, down, open, doctor,
// watch, help and completion. Each runs as a process of its own, as it does for them.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { openDb } from '../src/db.js';
import { createAuth } from '../src/auth.js';
import { createApp } from '../src/app.js';
import { closest } from '../cli/help.js';
import { bars } from '../cli/today.js';

const OWNER_KEY = 'test-owner-key-0123456789';
const CLI = fileURLToPath(new URL('../hale.js', import.meta.url));
const NODE = ['--disable-warning=ExperimentalWarning', CLI];
const { version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));

const run = (args, env = {}, cwd) =>
  new Promise((resolve) => {
    execFile(process.execPath, [...NODE, ...args], { cwd, env: { PATH: process.env.PATH, HALE_URL: 'http://127.0.0.1:9', OWNER_KEY, ...env } }, (error, out, err) => resolve({ code: error ? error.code : 0, out, err }));
  });

async function listen(handler) {
  const server = createServer(handler);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return { base: `http://127.0.0.1:${server.address().port}`, close: () => (server.close(), server.closeAllConnections()) };
}

async function boot() {
  const db = openDb(':memory:');
  const s = await listen(createApp({ db, auth: createAuth(db, OWNER_KEY) }));
  const env = { HALE_URL: s.base };
  const hale = (args, more = {}) => run(args, { ...env, ...more });
  const json = async (args) => JSON.parse((await hale([...args, '--json'])).out);
  const { token } = await json(['source', 'Watch']);
  const send = async (body) => {
    const res = await fetch(`${s.base}/ingest`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, body: JSON.stringify(body) });
    assert.equal(res.status, 200);
  };
  return { ...s, db, env, hale, json, send };
}

const day = (ago) => new Date(Date.now() - ago * 86400000).toISOString().slice(0, 10);
const at = (d, time) => `${d}T${time}:00+00:00`;

// Two weeks that differ: 7 hours of sleep and 6,000 steps a day, before that 8 and 9,000.
async function fill(s) {
  const samples = [];
  for (let ago = 1; ago <= 14; ago++) {
    const d = day(ago);
    const recent = ago <= 7;
    samples.push(
      { metric: 'sleep', start: at(d, '00:00'), end: at(d, recent ? '07:00' : '08:00'), value: 'core', source: 'Watch' },
      { metric: 'steps', start: at(d, '10:00'), end: at(d, '11:00'), value: recent ? 6000 : 9000, source: 'Watch' },
    );
  }
  for (let i = 0; i <= 30; i++) samples.push({ metric: 'heart_rate', start: at(day(2), `17:${String(i).padStart(2, '0')}`), value: 120 + i, source: 'Watch' });
  await s.send({
    samples,
    workouts: [
      { type: 'Running', start: at(day(9), '17:00'), end: at(day(9), '17:20'), source: 'Watch' },
      { type: 'Running', start: at(day(2), '17:00'), end: at(day(2), '17:30'), source: 'Watch', distance_m: 5000, energy_kcal: 350 },
      { type: 'Traditional Strength Training', start: at(day(2), '19:00'), end: at(day(2), '19:40'), source: 'Watch' },
    ],
  });
}

test('every command is in the short list and has a help text of its own', async () => {
  const [short, all, completion] = await Promise.all([run([]), run(['help', '--all']), run(['completion', 'bash', '--json'])]);
  assert.match(short.out, /^Usage: node hale <command>\n/);
  assert.equal((await run(['help'])).out, short.out);
  const names = JSON.parse(completion.out).commands;
  // What the program itself knows, from what it offers after "help".
  const known = JSON.parse(completion.out).after.help.filter((n) => !n.startsWith('--'));
  assert.deepEqual([...names].sort(), [...known].sort(), 'cli/help.js lists exactly the commands there are');
  assert.ok(names.length > 45);

  for (let i = 0; i < names.length; i += 8) {
    await Promise.all(names.slice(i, i + 8).map(async (name) => {
      assert.match(short.out, new RegExp(`^  ${name} {3,}\\S`, 'm'), name);
      const own = await run(['help', name]);
      assert.equal(own.code, 0, name);
      assert.ok(own.out.startsWith(`  ${name}`), `help ${name} starts with the command`);
      assert.ok(all.out.includes(own.out.split('\n')[0]), `help --all has ${name}`);
    }));
  }

  // --help and -h after a command are about that command, and nothing is run.
  const [long, dash] = await Promise.all([run(['erase', '--yes', '--help']), run(['pair', '-h'])]);
  assert.match(long.out, /^ {2}erase --yes +delete all stored health data/);
  assert.match(dash.out, /^ {2}pair \[--wait\][^]*For example:\n {2}node hale pair\n/);
});

test('a mistyped command is answered with the one that was meant', async () => {
  const names = ['status', 'pair', 'workouts', 'workout', 'up', 'health', 'completion'];
  assert.equal(closest('staus', names), 'status');
  assert.equal(closest('sttaus', names), 'status');
  assert.equal(closest('Pair', names), 'pair');
  assert.equal(closest('compl', names), 'completion');
  assert.equal(closest('banana', names), null);
  assert.equal(closest('xyz', names), null);

  const [typo, wild, asJson, v, dash, vJson] = await Promise.all([run(['docter']), run(['banana']), run(['staus', '--json']), run(['--version']), run(['-v']), run(['version', '--json'])]);
  assert.equal(typo.code, 1);
  assert.match(typo.err, /^There is no command "docter"\. Did you mean "doctor"\?\n/);
  assert.doesNotMatch(wild.err, /Did you mean/);
  assert.equal(JSON.parse(asJson.out).ok, false);
  assert.equal(v.out, `Olna ${version}\n`);
  assert.equal(dash.out, v.out);
  assert.deepEqual(JSON.parse(vJson.out), { version });
});

test('today, week and workout show the numbers of the briefing', async () => {
  const s = await boot();
  try {
    const [t, w, none] = await Promise.all([s.hale(['today']), s.hale(['week']), s.hale(['workout'])]);
    assert.match(t.out, /^There is no health data yet\. "node hale pair"/);
    assert.match(w.out, /^There is no health data yet\./);
    assert.equal(none.code, 1);
    assert.match(none.err, /^There are no workouts yet\./);

    await fill(s);
    const [today, briefing, todayJson] = await Promise.all([s.hale(['today', day(1)]), s.json(['briefing', day(1)]), s.json(['today', day(1)])]);
    assert.deepEqual(todayJson.pillars, briefing.pillars);
    for (const p of briefing.pillars) {
      assert.match(today.out, new RegExp(`^${p.name}( · |$)`, 'm'));
      // Every part of the summary is there, whatever line it was broken on.
      const flat = today.out.replace(/\s+/g, ' ').toLowerCase();
      for (const part of p.summary.split('; ')) assert.ok(flat.includes(part.toLowerCase()), part);
    }
    // eslint-disable-next-line no-control-regex
    assert.doesNotMatch(today.out, /\x1b/, 'no colours through a pipe');

    const [week, table] = await Promise.all([s.json(['week', day(1)]), s.hale(['week', day(1)])]);
    assert.equal(week.days.length, 7);
    assert.deepEqual([week.from, week.to], [day(7), day(1)]);
    assert.ok(week.days.every((d) => d.sleep_min === 420 && d.steps === 6000));
    assert.deepEqual(week.days[5].workouts.map((x) => x.type), ['Running', 'Traditional Strength Training']);
    const facts = Object.assign({}, ...briefing.pillars.map((p) => p.facts));
    assert.equal(week.this_week.sleep_min, facts.avg_7d_min);
    assert.equal(week.this_week.steps, facts.steps_avg_7d);
    assert.equal(week.this_week.strength_days, 1);
    assert.equal(week.week_before.sleep_min, 480);
    assert.equal(week.week_before.steps, 9000);
    assert.match(table.out, /^ {2}7 days +7h00 /m);
    assert.match(table.out, /^ {2}Week before +8h00 +9,000 /m);
    assert.match(table.out, /^ {2}Target +7h +8,000 +150 +2 strength days$/m);

    // A week before the archive starts is empty, not the last one that has data.
    const first = await s.json(['week', day(8)]);
    assert.deepEqual(Object.values(first.week_before), [null, null, null, null, null, null]);

    const [last, running, both, bothJson, yoga, wrong] = await Promise.all([s.hale(['workout']), s.hale(['workout', 'running']), s.hale(['workout', day(2)]), s.json(['workout', day(2)]), s.hale(['workout', 'yoga']), s.hale(['week', 'yesterday'])]);
    assert.match(last.out, /^Traditional Strength Training, /);
    assert.match(last.out, /Counts as +strength training/);
    assert.match(running.out, /^Running, /);
    assert.match(running.out, /Time +17:00 to 17:30, 30 min\n/);
    assert.match(running.out, /Distance +5\.00 km, 6:00 per km\n/);
    assert.match(running.out, /Heart rate +135 bpm on average, 150 at most\n +▁[▁-█]+█ +\d+–\d+ bpm\n/);
    assert.equal(both.out.match(/^\S.*, /gm).length, 2);
    assert.deepEqual(bothJson.workouts.map((x) => x.minutes), [30, 40]);
    assert.ok(bothJson.workouts[0].heart.curve.length > 2);
    assert.equal(yoga.code, 1);
    assert.match(yoga.err, /no workout like "yoga"\. There is: Running, Traditional Strength Training\./);
    assert.match(wrong.err, /^Usage: node hale week \[YYYY-MM-DD\]/);
  } finally {
    s.close();
  }
  assert.equal(bars([1, null, 2, 3]), '▁ ▅█');
  assert.equal(bars([5, 5]), '▄▄');
});

test('doctor names what is wrong, with the way to fix it, and ends with status 1', async () => {
  const s = await boot();
  const other = await listen((req, res) => res.end('hello'));
  const early = await listen((req, res) => res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ ok: true, version, starting: true })));
  try {
    const check = async (env) => {
      const r = await run(['doctor', '--json'], env);
      return { code: r.code, ...JSON.parse(r.out) };
    };
    const found = (r, id) => r.checks.find((c) => c.id === id);
    const [off, notOlna, wrongKey, noKey, empty] = await Promise.all([check({}), check({ HALE_URL: other.base }), check({ ...s.env, OWNER_KEY: 'wrong' }), check({ ...s.env, OWNER_KEY: '', DATA_DIR: join(tmpdir(), 'hale-nothing-here') }), check(s.env)]);
    assert.deepEqual([off.code, off.ok, off.checks.length], [1, false, 1]);
    assert.match(found(off, 'server').fix, /node hale up/);
    assert.match(found(notOlna, 'server').text, /not Olna/);
    assert.equal(notOlna.code, 1);
    const starting = await check({ HALE_URL: early.base });
    assert.deepEqual([starting.code, starting.checks.length], [1, 1]);
    assert.match(found(starting, 'server').text, /still starting/);
    assert.equal(found(wrongKey, 'key').status, 'problem');
    assert.match(found(wrongKey, 'key').fix, /came from OWNER_KEY/);
    assert.match(found(noKey, 'key').text, /was not found at .*owner-key/);
    // A source that never sent anything is something to fix; having no assistant is not.
    assert.equal(empty.code, 1);
    assert.match(found(empty, 'data').text, /^Watch is connected, but nothing has arrived/);
    assert.equal(found(empty, 'agents').status, 'note');

    await fill(s);
    await s.json(['agent', 'Claude']);
    const good = await s.hale(['doctor']);
    assert.equal(good.code, 0, good.out);
    assert.match(good.out, /✓ Data +Last sync just now/);
    assert.match(good.out, /✓ Assistants +1 assistant connected, none used yet/);
    assert.match(good.out, /\nEverything works\.\n$/);
    assert.ok(!good.out.includes(OWNER_KEY));

    // What the server says needs attention is a problem here too.
    s.db.run("UPDATE sync_runs SET started = started - 3 * 86400, ended = ended - 3 * 86400");
    const quiet = await check(s.env);
    assert.equal(quiet.code, 1);
    assert.match(found(quiet, 'health').text, /^Nothing has arrived from Watch for 72 hours/);
    assert.match(found(quiet, 'health').fix, /Open Olna on the phone/);
  } finally {
    s.close();
    other.close();
    early.close();
  }
});

test('watch tells what comes in and what agents read, as it happens', async () => {
  const s = await boot();
  let child;
  try {
    await fill(s);
    const { token } = await s.json(['agent', 'Claude']);
    child = spawn(process.execPath, [...NODE, 'watch', '--json'], { env: { PATH: process.env.PATH, OWNER_KEY, ...s.env, HALE_TEST_HURRY: '40' }, stdio: ['ignore', 'pipe', 'inherit'] });
    const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
    // It says nothing about what was there before it started, so what is sent now is repeated
    // until the first line comes.
    let seen = false;
    const first = lines.next().then((l) => ((seen = true), JSON.parse(l.value)));
    for (let i = 0; !seen && i < 100; i++) {
      await s.send({ samples: [{ metric: 'steps', start: at(day(0), '00:00'), end: at(day(0), '00:01'), value: 100 + i, source: 'Watch' }] });
      await new Promise((r) => setTimeout(r, 100));
    }
    const delivery = await first;
    assert.deepEqual([delivery.event, delivery.provider, delivery.received], ['delivery', 'Watch', { steps: 1 }]);
    await fetch(`${s.base}/api/sleep?days=2`, { headers: { authorization: `Bearer ${token}` } });
    let event;
    do event = JSON.parse((await lines.next()).value); while (event.event !== 'activity');
    assert.equal(event.who.name, 'Claude');
    assert.equal(event.what, '/api/sleep');
  } finally {
    child?.kill();
    s.close();
  }
});

test('open signs the browser in without the key on its command line', { skip: process.platform === 'win32' }, async () => {
  const s = await boot();
  const folder = mkdtempSync(join(tmpdir(), 'hale-open-'));
  try {
    // Stands in for a browser: writes down what it was started with and where it was sent.
    const browser = join(folder, 'browser');
    writeFileSync(browser, `#!${process.execPath}\nfetch(process.argv[2], { redirect: 'manual' }).then((r) => require('node:fs').writeFileSync(${JSON.stringify(join(folder, 'seen.json'))}, JSON.stringify({ args: process.argv.slice(2), status: r.status, to: r.headers.get('location') })));\n`);
    chmodSync(browser, 0o755);
    const opened = await s.hale(['open'], { BROWSER: browser });
    assert.equal(opened.code, 0, opened.err);
    assert.ok(!opened.out.includes(OWNER_KEY));
    for (let i = 0; i < 50 && !existsSync(join(folder, 'seen.json')); i++) await new Promise((r) => setTimeout(r, 50));
    const seen = JSON.parse(readFileSync(join(folder, 'seen.json'), 'utf8'));
    assert.equal(seen.status, 302);
    assert.equal(seen.to, `${s.base}/#key=${OWNER_KEY}`);
    assert.ok(!seen.args.join(' ').includes(OWNER_KEY));
    // The address worked once.
    await assert.rejects(fetch(seen.args[0]));

    const [printed, none, wrong] = await Promise.all([s.hale(['open', '--print']), s.hale(['open'], { BROWSER: join(folder, 'nothing') }), s.hale(['open'], { BROWSER: browser, OWNER_KEY: 'wrong' })]);
    assert.equal(printed.out, `${s.base}/#key=${OWNER_KEY}\n`);
    assert.equal(none.code, 1);
    assert.match(none.err, /open --print/);
    assert.ok(!none.err.includes(OWNER_KEY));
    assert.match(wrong.err, /Wrong owner key/);
  } finally {
    s.close();
    rmSync(folder, { recursive: true, force: true });
  }
});

test('up starts a server in the background and down stops it', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'hale-up-'));
  const data = join(folder, 'data');
  const free = await listen(() => {});
  const { port } = new URL(free.base);
  const env = { HALE_URL: '', OWNER_KEY: '', PORT: port, DATA_DIR: data };
  const json = async (args) => JSON.parse((await run([...args, '--json'], env)).out);
  try {
    free.close();
    const nothing = await run(['down'], env);
    assert.equal(nothing.out, 'No server is running.\n');

    const up = await json(['up']);
    assert.deepEqual([up.ok, up.started, up.version, up.next], [true, true, version, 'node hale pair']);
    assert.equal((await fetch(`http://127.0.0.1:${port}/healthz`)).status, 200);
    if (process.platform !== 'win32') for (const f of ['server.log', 'server.pid', 'owner-key']) assert.equal(statSync(join(data, f)).mode & 0o077, 0, f);
    assert.ok(!readFileSync(join(data, 'server.log'), 'utf8').includes(readFileSync(join(data, 'owner-key'), 'utf8').trim()));

    const [again, status] = await Promise.all([run(['up'], env), run(['status'], env)]);
    assert.match(again.out, /^Olna was already running at /);
    assert.match(status.out, /no health data yet/);

    assert.deepEqual(await json(['down']), { ok: true, stopped: true, pid: up.pid });
    await assert.rejects(fetch(`http://127.0.0.1:${port}/healthz`));
    assert.ok(!existsSync(join(data, 'server.pid')));

    // A number left behind by a crash may belong to another process by now: that one is left alone.
    writeFileSync(join(data, 'server.pid'), String(process.pid));
    assert.equal((await json(['down'])).stopped, false);

    const [elsewhere, taken] = await Promise.all([
      run(['up'], { HALE_URL: 'https://hale.example.com' }),
      listen((req, res) => res.end('hello')).then(async (o) => {
        const r = await run(['up'], { ...env, PORT: new URL(o.base).port });
        o.close();
        return r;
      }),
    ]);
    assert.match(elsewhere.err, /not this computer/);
    // The commands find the key next to them from every folder, but never for a server elsewhere.
    const empty = mkdtempSync(join(folder, 'elsewhere-'));
    const lookup = (url) => run(['status'], { HALE_URL: url, OWNER_KEY: '' }, empty);
    const [here, remote] = await Promise.all([lookup('http://127.0.0.1:9'), lookup('http://hale.invalid')]);
    assert.match((await lookup('nonsense')).err, /^HALE_URL is "nonsense", which is not an address/);
    if (!existsSync(join(CLI, '..', 'data', 'owner-key'))) assert.ok(here.err.includes(join(CLI, '..', 'data', 'owner-key')), here.err);
    assert.match(remote.err, /elsewhere-[^/]+\/data\/owner-key/);
    assert.match(taken.err, /Something else already answers/);
    // One that has only just begun to answer is waited for: it does not take questions yet.
    let asked = 0;
    const db = openDb(':memory:');
    const app = createApp({ db, auth: createAuth(db, OWNER_KEY) });
    const slow = await listen((req, res) => (req.url === '/healthz' && ++asked < 4 ? res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ ok: true, version, starting: true })) : app(req, res)));
    const waited = await run(['up'], { ...env, OWNER_KEY, PORT: new URL(slow.base).port });
    slow.close();
    assert.match(waited.out, /^Olna was already running/);
    assert.ok(asked >= 4);
    // A server that cannot start says why.
    const broken = await run(['up'], { ...env, NODE_ENV: 'production', OWNER_KEY: 'short' });
    assert.equal(broken.code, 1);
    assert.match(broken.err, /The server did not start: it ended with status 1\.[^]*OWNER_KEY is /);
  } finally {
    await run(['down'], env);
    rmSync(folder, { recursive: true, force: true });
  }
});

test('the Tab key completes commands and leaves the rest of node alone', async () => {
  const [bash, zsh, fish, guess, unknown] = await Promise.all([run(['completion', 'bash']), run(['completion', 'zsh']), run(['completion', 'fish']), run(['completion'], { SHELL: '/bin/zsh' }), run(['completion', 'tcsh'])]);
  assert.equal(guess.out, zsh.out);
  assert.match(zsh.out, /^compdef _olna node hale$/m);
  assert.match(fish.out, /-a 'doctor' -d 'find what is wrong, and how to fix it'/);
  assert.equal(unknown.code, 1);
  assert.match(unknown.err, /Choose one of: bash, zsh, fish/);

  const complete = (...words) =>
    new Promise((resolve, reject) => {
      const script = `${bash.out}\nCOMP_WORDS=("$@"); COMP_CWORD=$(($#-1)); COMPREPLY=(); _olna; echo "\${COMPREPLY[*]}"`;
      execFile('bash', ['-c', script, 'bash', ...words], (err, out) => (err?.code === 'ENOENT' ? resolve(null) : err ? reject(err) : resolve(out.trim())));
    });
  const got = await Promise.all([complete('node', 'hale', 'doc'), complete('hale', 'wo'), complete('node', 'hale', 'workouts', 'st'), complete('node', 'server.js', ''), complete('node', 'ha')]);
  if (got[0] != null) assert.deepEqual(got, ['doctor', 'workouts workout', 'stats', '', '']);
});
