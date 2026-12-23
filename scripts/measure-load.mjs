// Many phones sending their history at the same moment, against a server of its own.
//
//   node scripts/measure-load.mjs [--people=1000] [--sends=3] [--readings=5000] [--server=<folder of another version>]
//
// It makes the people in a temporary data folder, starts the server on it, and lets every
// phone send like the iPhone app does: gzipped, three requests at a time, coming back when the
// server says so. Meanwhile some phones send a little new data, and the health check is asked
// all the time: that shows whether the rest of the server still answers. The folder is removed
// at the end. It needs about half a gigabyte of free disk for every million readings (15 million as it stands).
import { spawn, execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync, statSync, readdirSync } from 'node:fs';
import { Agent, request } from 'node:http';
import { availableParallelism, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { gzipSync } from 'node:zlib';

const option = (name, fallback) => process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3) ?? fallback;
const people = Number(option('people', 1000));
const sends = Number(option('sends', 3));
const readings = Number(option('readings', 5000));
const repo = resolve(option('server', join(dirname(fileURLToPath(import.meta.url)), '..')));
const port = Number(option('port', 4700 + (process.pid % 200)));
const AT_ONCE = 3;
const GIVE_UP_MS = 60_000; // the app's own limit for one request

const dataDir = mkdtempSync(join(tmpdir(), 'hale-load-'));
const pause = (ms) => new Promise((r) => setTimeout(r, ms));
const at = (list, share) => [...list].sort((a, b) => a - b)[Math.min(list.length - 1, Math.floor(list.length * share))] ?? 0;
const seconds = (ms) => `${(ms / 1000).toFixed(ms < 9950 ? 2 : 0)} s`;

const { openAccounts } = await import(pathToFileURL(join(repo, 'src/accounts.js')));
const accounts = openAccounts({ dataDir, ownerKey: 'load-test-owner-key-0123456789' });
const tokens = [];
for (let i = 0; i < people; i++) {
  const { user } = accounts.join(accounts.createInvitation().code, `Person ${i}`, 'load', Date.now(), { consent: '1' });
  const handle = accounts.acquireById(user.id);
  tokens.push(handle.auth.createToken('iPhone', 'write').token);
  handle.release();
}
accounts.close();

// The same readings for everyone: each person has a file of their own, so nothing is shared.
const iso = (t) => new Date(t * 1000).toISOString().slice(0, 19) + '+00:00';
const now = Math.floor(Date.now() / 1000);
const KINDS = ['heart_rate', 'steps', 'active_energy', 'hrv', 'respiratory_rate'];
const body = (n, from) => gzipSync(JSON.stringify({ samples: Array.from({ length: n }, (_, i) => ({ metric: KINDS[i % 5], start: iso(now - from - i * 60), end: iso(now - from - i * 60), value: 50 + (i % 40), source: 'Apple Watch', id: randomUUID().toUpperCase() })) }), { level: 1 });
const history = Array.from({ length: sends }, (_, n) => body(readings, 86400 + n * readings * 60));
const fresh = body(20, 60);

const server = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', 'server.js'], { cwd: repo, env: { ...process.env, DATA_DIR: dataDir, OWNER_KEY: 'load-test-owner-key-0123456789', PORT: String(port), HOST: '127.0.0.1', ACCESS_LOG: 'off' }, stdio: ['ignore', 'ignore', 'inherit'] });
const agent = new Agent({ keepAlive: true, maxSockets: Infinity });
// A connection that breaks between two requests is made again; it is not the end of the test.
agent.on('free', (socket) => socket.listenerCount('error') === 0 && socket.on('error', () => {}));
const ask = (method, path, { token, type, payload } = {}) =>
  new Promise((done) => {
    const began = performance.now();
    const end = (status, headers = {}) => done({ status, headers, ms: performance.now() - began });
    const req = request({ agent, host: '127.0.0.1', port, method, path, headers: payload ? { authorization: `Bearer ${token}`, 'content-type': 'application/json', 'content-encoding': 'gzip', 'content-length': payload.length, 'x-hale-sync-type': type } : {} }, (res) => res.resume().on('end', () => end(res.statusCode, res.headers)));
    req.setTimeout(GIVE_UP_MS, () => req.destroy());
    req.on('error', () => end(0));
    req.end(payload);
  });

let failed = false;
try {
  while ((await ask('GET', '/healthz')).status !== 200) await pause(100);
  const result = { stored: 0, lost: 0, later: 0, history: [], live: [], health: [], memory: 0 };
  const sent = async (token, payload, type) => {
    // As long as the app goes along with a busy server, and one more try after no answer at all.
    for (let patience = 900, tries = 2; ; ) {
      const answer = await ask('POST', '/ingest', { token, type, payload });
      if (answer.status === 200) return answer;
      const wait = Number(answer.headers['retry-after']);
      if (answer.status === 503 && wait <= patience) {
        result.later++;
        patience -= wait;
        await pause(wait * (1 + Math.random() / 4) * 1000);
      } else if (--tries === 0) return answer;
    }
  };
  const phone = async (token) => {
    const left = [...history];
    await Promise.all(
      Array.from({ length: AT_ONCE }, async () => {
        while (left.length) {
          const answer = await sent(token, left.shift(), 'historical');
          if (answer.status === 200) (result.stored++, result.history.push(answer.ms));
          else result.lost++;
        }
      }),
    );
  };
  let busy = true;
  const meanwhile = async (each, every) => {
    while (busy) {
      await each();
      await pause(every);
    }
  };
  const began = performance.now();
  const side = [
    meanwhile(async () => result.health.push((await ask('GET', '/healthz')).ms), 50),
    meanwhile(async () => {
      const answer = await sent(tokens[Math.floor(Math.random() * people)], fresh, 'live');
      if (answer.status === 200) result.live.push(answer.ms);
      else result.lost++;
    }, 100),
    meanwhile(() => {
// The server and the processes it stores sends in.
      let list = '';
      try {
        list = execFileSync('ps', ['-axo', 'pid=,ppid=,rss='], { stdio: ['ignore', 'pipe', 'ignore'] }).toString();
      } catch {}
      const all = list.trim().split('\n').map((line) => line.trim().split(/\s+/).map(Number));
      const mine = all.filter(([pid, parent]) => pid === server.pid || parent === server.pid);
      result.memory = Math.max(result.memory, mine.reduce((sum, [, , kb]) => sum + kb, 0) / 1024);
    }, 500),
  ];
  await Promise.all(tokens.map(phone));
  const took = performance.now() - began;
  busy = false;
  await Promise.all(side);

  const size = (dir) => readdirSync(dir, { withFileTypes: true }).reduce((n, f) => n + (f.isDirectory() ? size(join(dir, f.name)) : statSync(join(dir, f.name)).size), 0);
  const total = people * sends;
  console.log(`${people} people, ${total} sends of ${readings} readings, ${availableParallelism()} processors`);
  console.log(`all of it in        ${seconds(took)}: ${Math.round(result.stored / (took / 1000))} sends or ${Math.round((result.stored * readings) / (took / 1000)).toLocaleString('en')} readings a second`);
  console.log(`stored, lost        ${result.stored}, ${result.lost}`);
  console.log(`told to come back   ${result.later} times`);
  console.log(`a send of history   half within ${seconds(at(result.history, 0.5))}, 95% within ${seconds(at(result.history, 0.95))}`);
  console.log(`a send of new data  half within ${seconds(at(result.live, 0.5))}, 95% within ${seconds(at(result.live, 0.95))} (${result.live.length})`);
  console.log(`the health check    half within ${seconds(at(result.health, 0.5))}, slowest ${seconds(at(result.health, 1))} (${result.health.length})`);
  console.log(`memory, disk        ${Math.round(result.memory)} MB at most, ${(size(dataDir) / 1e9).toFixed(1)} GB`);
  failed = result.lost > 0;
} finally {
  agent.destroy();
  const ended = new Promise((r) => server.once('exit', r));
  server.kill();
  await ended;
  rmSync(dataDir, { recursive: true, force: true });
}
process.exit(failed ? 1 : 0);
