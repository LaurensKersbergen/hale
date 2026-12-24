// Commands about the server itself: starting and stopping it, opening the page, finding out
// what is wrong and following what happens.
import { spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';

const REACHABLE = 'https://github.com/LaurensKersbergen/hale#make-it-reachable';
const START_SECONDS = 60;
const POLL_MS = 2000;
// For the tests: divides the time between two looks of "watch".
const HURRY = Number(process.env.HALE_TEST_HURRY) || 1;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export default function commands(h) {
  const port = URL.canParse(h.base) ? new URL(h.base).port : '';
  const { isHere } = h;
  const colours = process.stdout.isTTY && !process.env.NO_COLOR && process.env.TERM !== 'dumb';
  const paint = (code, text) => (colours ? `\x1b[${code}m${text}\x1b[0m` : text);

  // What answers: { version, starting }, { other: true } when it is not Olna, or null. A server
  // answers before it has opened its databases, and says so; one that is stopping is as good
  // as gone.
  const answers = async () => {
    const a = await h.send('/healthz', { timeout: 5000 });
    if (!a || a.data?.stopping === true) return null;
    return a.res.ok && a.data?.ok === true && typeof a.data.version === 'string' ? { version: a.data.version, starting: a.data.starting === true } : { other: true };
  };

  // What to do next, from what is connected already.
  const nextStep = (s) => {
    if (!s) return 'node hale doctor';
    if (!s.tokens.some((t) => t.scope === 'write') && s.last_sync == null) return 'node hale pair';
    if (!s.agents?.length && !s.tokens.some((t) => t.scope === 'read')) return 'node hale connect';
    return 'node hale today';
  };
  const WHY = { 'node hale pair': 'connects your iPhone', 'node hale connect': 'connects an assistant', 'node hale today': 'shows where you stand', 'node hale doctor': 'finds out what is wrong' };

  const files = () => {
    const folder = h.dataFolder();
    return { folder, log: join(folder, 'server.log'), pid: join(folder, 'server.pid') };
  };
  const alive = (pid) => {
    try {
      process.kill(pid, 0);
      return true;
    } catch (err) {
      return err.code === 'EPERM';
    }
  };
  // The process "up" started, when it still runs. A number can be given to another process
  // later, so what runs under it is looked at first.
  const started = () => {
    let pid;
    try {
      pid = Number(readFileSync(files().pid, 'utf8'));
    } catch {
      return null;
    }
    if (!Number.isInteger(pid) || pid < 2 || !alive(pid)) return null;
    if (process.platform !== 'win32') {
      const ps = spawnSync('ps', ['-o', 'args=', '-p', String(pid)], { encoding: 'utf8' });
      if (!ps.error && !ps.stdout.includes('server.js')) return null;
    }
    return pid;
  };

  // --- doctor ---------------------------------------------------------------------------------

  // Each check is { id, name, status: 'ok' | 'note' | 'problem', text, fix }. A note is
  // something to know, not something broken. A check that makes the others pointless ends it.
  async function examine() {
    const checks = [];
    const add = (id, name, status, text, fix) => checks.push({ id, name, status, text, ...(fix ? { fix } : {}) });

    if (!URL.canParse(h.base)) {
      add('server', 'Server', 'problem', `HALE_URL is "${h.base}", which is not an address.`, 'Write it as https://hale.example.com.');
      return checks;
    }
    const there = await answers();
    if (there == null) {
      add('server', 'Server', 'problem', `Nothing answers at ${h.base}.`, isHere ? 'Start it: node hale up' : 'Check HALE_URL, and whether that server is running.');
      return checks;
    }
    if (there.other) {
      add('server', 'Server', 'problem', `Something answers at ${h.base}, but it is not Olna.`, isHere ? 'Start Olna on another port: PORT=4320 node hale up. Set PORT for the other commands too.' : 'Check HALE_URL.');
      return checks;
    }
    if (there.starting) {
      add('server', 'Server', 'problem', `The server at ${h.base} is still starting. After an update it may be upgrading the archive.`, 'Look again in a moment: node hale doctor');
      return checks;
    }
    const { version } = there;
    if (version === h.version) add('server', 'Server', 'ok', `Version ${version} answers at ${h.base}.`);
    else add('server', 'Server', 'note', `The server runs version ${version} and these commands are version ${h.version}.`, isHere ? 'Restart it, so it runs the version in this folder.' : 'Update whichever is older.');

    const status = await h.look('/api/status');
    if (status.status !== 200) {
      const key = h.findKey();
      const file = key.from && !/_KEY$/.test(key.from);
      const fix = !key.key
        ? 'Run this in the folder the server runs in, or set OWNER_KEY.'
        : status.status === 401
          ? `The key came from ${key.from}. ${file ? 'If the server was started with OWNER_KEY, set the same one here.' : 'Set it to the key of this server.'}`
          : status.status === 429
            ? 'Wait 15 minutes; too many wrong keys were tried.'
            : `See what the server logged${isHere ? `: ${files().log}` : ''}.`;
      add('key', 'Key', 'problem', status.data.error || (status.status ? `The server answered with status ${status.status}.` : 'The server stopped answering.'), fix);
      return checks;
    }
    const s = status.data;
    add('key', 'Key', 'ok', 'Your key is accepted.');

    if (s.reach === 'public') {
      if (s.base_url.startsWith('https://')) {
        let there = null;
        try {
          const res = await fetch(`${s.base_url}/healthz`, { signal: AbortSignal.timeout(10_000) });
          there = res.ok && typeof (await res.json()).version === 'string';
        } catch {}
        if (there) add('address', 'Address', 'ok', `${s.base_url} can be reached from anywhere.`);
        else add('address', 'Address', 'problem', `${s.base_url} is the public address, but Olna does not answer there.`, 'Check PUBLIC_URL, and the tunnel or proxy in front of the server.');
      } else add('address', 'Address', 'problem', `${s.base_url} is public, but not HTTPS: your key and your data can be read on the way.`, `Put HTTPS in front of it: ${REACHABLE}`);
    } else add('address', 'Address', 'note', 'Your iPhone syncs on your own Wi-Fi only, and assistants in the cloud cannot reach this server.', `If you want either, give it a public HTTPS address: ${REACHABLE}`);

    // What the server itself says needs attention comes with a way out where it has none.
    const health = await h.look('/api/health');
    const report = health.status === 200 ? health.data : null;
    const senders = s.tokens.filter((t) => t.scope === 'write');
    const accounts = report?.connections ?? [];
    if (s.last_sync == null) {
      if (senders.length + accounts.length === 0) add('data', 'Data', 'problem', 'Nothing sends data yet.', 'Connect your iPhone: node hale pair. Or load an export: node hale import export.zip');
      else add('data', 'Data', 'problem', `${[...senders.map((t) => t.name), ...accounts.map((c) => c.provider)].join(', ')} is connected, but nothing has arrived.`, 'Open Olna on the phone and allow access to Health. "node hale watch" shows it coming in.');
    } else {
      const first = [...s.coverage.map((c) => c.first), s.workouts.first].filter(Boolean).sort()[0];
      add('data', 'Data', 'ok', `Last sync ${h.ago(s.last_sync)}${first ? `, history since ${first}` : ''}.`);
      if (senders.length + accounts.length === 0) add('source', 'Source', 'note', 'Nothing is connected that sends new data.', 'node hale pair connects your iPhone.');
    }
    for (const problem of report?.problems ?? []) {
      const fix = /^Nothing has arrived from/.test(problem)
        ? 'Open Olna on the phone: it sends when it opens. If it says it is not connected, run node hale pair.'
        : /needs a new sign-in/.test(problem)
          ? 'Sign in again: node hale connect fitbit'
          : undefined;
      add('health', 'Attention', 'problem', problem, fix);
    }
    if (!report) add('health', 'Attention', 'note', `How the server is doing could not be read: ${health.data.error || 'no answer'}`);

    const agents = [...(s.agents ?? []), ...s.tokens.filter((t) => t.scope === 'read' && !t.limited_to)];
    if (agents.length === 0) add('agents', 'Assistants', 'note', 'No assistant is connected.', 'If you want one: node hale connect');
    else {
      const last = Math.max(...agents.map((a) => a.last_used || 0));
      add('agents', 'Assistants', 'ok', `${h.plural(agents.length, 'assistant')} connected, ${last ? `last active ${h.ago(last)}` : 'none used yet'}.`);
    }
    return checks;
  }

  // --- opening the page -----------------------------------------------------------------------

  // Hands the browser an address that works once and sends it on to the page with the key. The
  // command that starts a browser can be seen by everyone on this computer; the key is not in it.
  function handOver(target) {
    const secret = `/${randomBytes(18).toString('base64url')}`;
    return new Promise((resolve) => {
      const done = (ok) => {
        clearTimeout(timer);
        server.close();
        server.closeAllConnections();
        resolve(ok);
      };
      const server = createServer((req, res) => {
        if (req.url !== secret) return res.writeHead(404).end();
        res.writeHead(302, { Location: target, 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer', Connection: 'close' }).end(() => done(true));
      });
      const timer = setTimeout(() => done(false), 20_000);
      server.on('error', () => done(false));
      server.listen(0, '127.0.0.1', () => {
        const address = `http://127.0.0.1:${server.address().port}${secret}`;
        // BROWSER is what other tools use too; the tests set it.
        const [program, args] = process.env.BROWSER
          ? [process.env.BROWSER, [address]]
          : process.platform === 'darwin'
            ? ['open', [address]]
            : process.platform === 'win32'
              ? ['rundll32', ['url.dll,FileProtocolHandler', address]]
              : ['xdg-open', [address]];
        const child = spawn(program, args, { stdio: 'ignore', detached: true });
        child.on('error', () => done(false));
        child.on('exit', (code) => code && done(false));
        child.unref();
      });
    });
  }

  return {
    usage: `  up                          start the server on this computer in the background, wait until it
                              answers and say what to do next. It writes to server.log in
                              the data folder and runs until "down" or a restart of the
                              computer. PORT, DATA_DIR and PUBLIC_URL count as with "npm start"
  down                        stop the server that "up" started
  open [--print]              open the web page in your browser, signed in; --print shows the
                              sign-in link instead. That link has your key in it
  doctor                      check the server, your key, its address, your data and your
                              assistants, with the way to fix what is wrong. Ends with
                              status 1 when something is. With --json: ok and checks, each
                              with id, status (ok, note or problem), text and fix
  watch                       follow what comes in and what agents read or change, as it happens,
                              until Ctrl+C. With --json one object per line, with
                              "event":"delivery" or "event":"activity"`,
    commands: {
      async up() {
        if (!isHere) h.fail(`HALE_URL is ${h.base}, which is not this computer. "up" starts a server here: leave HALE_URL out.`);
        const tell = async (more) => {
          const s = await h.look('/api/status');
          const next = nextStep(s.status === 200 ? s.data : null);
          if (h.asJson) return console.log(JSON.stringify({ ok: true, ...more, address: h.base, next }));
          console.log(`${more.started ? 'Olna is running' : 'Olna was already running'} at ${h.base}, version ${more.version}.`);
          if (more.version !== h.version) console.log(`This folder has version ${h.version}. To run that one, stop the server${started() ? ' with "node hale down"' : ''} and start it again.`);
          console.log(`\nNext: ${next.padEnd(18)} ${WHY[next]}`);
          if (next !== 'node hale today') console.log(`Or:   ${'node hale open'.padEnd(18)} opens the web page, signed in`);
          if (more.started) console.log(`\nIt runs in the background until "node hale down" or a restart of this computer. Log: ${more.log}`);
        };
        const until = Date.now() + START_SECONDS * 1000;
        let there = await answers();
        if (there?.other) h.fail(`Something else already answers at ${h.base}. Choose another port, for example: PORT=4320 node hale up. Set PORT for the other commands too.`);
        while (there?.starting && Date.now() < until) {
          await sleep(100);
          there = await answers();
        }
        if (there?.starting) h.fail(`The server at ${h.base} is still starting after ${START_SECONDS} seconds. Look again with "node hale doctor".`);
        if (there) return tell({ started: false, version: there.version });

        const { folder, log, pid } = files();
        mkdirSync(folder, { recursive: true, mode: 0o700 });
        // What an earlier run said is kept once: it may say why that one stopped.
        if (existsSync(log)) renameSync(log, `${log}.old`);
        const out = openSync(log, 'w', 0o600);
        const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', join(h.root, 'server.js')], {
          cwd: h.root,
          detached: true,
          windowsHide: true,
          stdio: ['ignore', out, out],
          env: { ...process.env, DATA_DIR: folder, PORT: port || '80' },
        });
        closeSync(out);
        let ended = null;
        child.on('error', (err) => (ended = err.message));
        child.on('exit', (code, signal) => (ended = `it ended with ${signal || `status ${code}`}`));
        if (child.pid) writeFileSync(pid, String(child.pid), { mode: 0o600 });
        while (Date.now() < until && ended == null) {
          await sleep(100);
          const now = await answers();
          if (now?.version && !now.starting && ended == null) {
            child.unref();
            return tell({ started: true, version: now.version, pid: child.pid, log });
          }
        }
        const lines = readFileSync(log, 'utf8').trim().split('\n').slice(-12).join('\n');
        if (ended == null) {
          child.unref();
          h.fail(`The server has started but is not ready after ${START_SECONDS} seconds. A large archive that is being upgraded takes longer. It goes on in the background; look again with "node hale doctor". Log: ${log}\n\n${lines}`);
        }
        rmSync(pid, { force: true });
        h.fail(`The server did not start: ${ended}. The end of ${log}:\n\n${lines}`);
      },

      async down() {
        if (!isHere) h.fail(`HALE_URL is ${h.base}, which is not this computer. "down" stops a server that "up" started here.`);
        const pid = started();
        if (!pid) {
          rmSync(files().pid, { force: true });
          if (!(await answers())) {
            console.log(h.asJson ? JSON.stringify({ ok: true, stopped: false }) : 'No server is running.');
            return;
          }
          h.fail(`The server at ${h.base} was not started with "node hale up". Stop it where it was started, for example with Ctrl+C.`);
        }
        process.kill(pid, 'SIGTERM');
        for (let i = 0; i < 300 && alive(pid); i++) await sleep(100);
        if (alive(pid)) h.fail(`The server (process ${pid}) is still busy after 30 seconds. Try again in a moment.`);
        rmSync(files().pid, { force: true });
        console.log(h.asJson ? JSON.stringify({ ok: true, stopped: true, pid }) : 'The server has stopped. "node hale up" starts it again.');
      },

      async open() {
        // Signs in first, so a wrong key is said here and not on a page.
        await h.api('/api/status');
        const link = `${h.base}/#key=${encodeURIComponent(h.findKey().key)}`;
        if (h.flags.has('--print')) return console.log(h.asJson ? JSON.stringify({ ok: true, link }) : link);
        if (!(await handOver(link))) h.fail(`No browser could be opened here. "node hale open --print" shows the sign-in link; it has your key in it. The page is at ${h.base}`);
        console.log(h.asJson ? JSON.stringify({ ok: true, address: h.base }) : `Opened ${h.base} in your browser.`);
      },

      async doctor() {
        const checks = await examine();
        const problems = checks.filter((c) => c.status === 'problem').length;
        if (h.asJson) console.log(JSON.stringify({ ok: problems === 0, checks }));
        else {
          const MARK = { ok: paint(32, '✓'), note: paint(36, 'i'), problem: paint(31, '✗') };
          const width = Math.max(...checks.map((c) => c.name.length));
          for (const c of checks) {
            console.log(`  ${MARK[c.status]} ${c.name.padEnd(width)}   ${c.text}`);
            if (c.fix) console.log(`    ${' '.repeat(width)}   ${c.status === 'problem' ? paint(1, `→ ${c.fix}`) : `→ ${c.fix}`}`);
          }
          console.log(problems ? `\n${h.plural(problems, 'thing')} to fix.` : '\nEverything works.');
        }
        if (problems) process.exitCode = 1;
      },

      async watch() {
        const say = (event, at, text) => console.log(h.asJson ? JSON.stringify(event) : `  ${new Date(at * 1000).toLocaleTimeString('sv-SE')}   ${text}`);
        const delivered = (r) => {
          const total = Object.values(r.received).reduce((a, b) => a + b, 0);
          const kinds = Object.entries(r.received).sort((a, b) => b[1] - a[1]).slice(0, 4).map(([kind, n]) => `${h.num(n)} ${kind}`);
          const more = Object.keys(r.received).length - kinds.length;
          if (r.status === 'error') return `${paint(31, 'failed')}: ${r.error}`;
          if (r.status !== 'ok') return r.status;
          return total || r.deleted ? `${h.plural(total, 'record')}${kinds.length ? ` (${kinds.join(', ')}${more > 0 ? ` and ${more} more kinds` : ''})` : ''}${r.deleted ? `, ${h.num(r.deleted)} removed` : ''}` : 'nothing new';
        };
        const acted = (e) => `${e.write ? 'changed' : e.outcome === 'ok' ? 'read' : e.outcome === 'refused' ? 'was refused' : 'got an error from'} ${e.what}${e.summary ? ` (${e.summary})` : ''}`;
        const newest = (list) => Math.max(0, ...list.map((x) => x.id));

        // The first look goes the usual way, so a wrong key or a server that is off is an error.
        let run = newest((await h.api('/api/sync-runs?limit=1')).runs);
        let act = newest((await h.api('/api/activity?limit=1')).entries);
        let revision = null;
        let gone = false;
        if (!h.asJson) console.log(`Following ${h.base}. Ctrl+C stops.\n`);
        process.on('SIGINT', () => process.exit(0));
        for (;;) {
          const now = await h.look('/api/changes', { timeout: 10_000 });
          if (now.status !== 200) {
            if ([401, 403, 429].includes(now.status)) h.fail(now.data.error || `The server answered with status ${now.status}.`);
            if (!gone && !h.asJson) console.log('  The server does not answer. Waiting for it to come back…');
            gone = true;
          } else {
            if (gone && !h.asJson) console.log('  The server is back.');
            gone = false;
            if (now.data.revision !== revision) {
              const [runs, activity] = await Promise.all([h.look('/api/sync-runs?limit=200'), h.look('/api/activity?limit=200')]);
              if (runs.status === 200 && activity.status === 200) {
                revision = now.data.revision;
                const news = [
                  ...runs.data.runs.filter((r) => r.id > run).map((r) => ({ at: r.started, event: { event: 'delivery', ...r }, text: `${r.provider.padEnd(18)} ${delivered(r)}` })),
                  ...activity.data.entries.filter((e) => e.id > act).map((e) => ({ at: e.at, event: { event: 'activity', ...e }, text: `${String(e.who.name).padEnd(18)} ${acted(e)}` })),
                ].sort((a, b) => a.at - b.at);
                for (const n of news) say(n.event, n.at, n.text);
                run = Math.max(run, newest(runs.data.runs));
                act = Math.max(act, newest(activity.data.entries));
              }
            }
          }
          await sleep(POLL_MS / HURRY);
        }
      },
    },
  };
}
