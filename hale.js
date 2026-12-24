#!/usr/bin/env node
// Everything the web page can do, from a terminal or a script: node hale <command>
// It talks to a running server as the owner, over the same API the page uses.
// What only one command needs is loaded by that command, so every other one starts sooner.
import { createWriteStream, existsSync, openAsBlob, readFileSync, renameSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import completionCli from './cli/completion.js';
import contextCli from './cli/context.js';
import { allHelp, closest, helpFor, overview } from './cli/help.js';
import profileCli from './cli/profile.js';
import providersCli from './cli/providers.js';
import dataCli from './cli/data.js';
import readCli from './cli/read.js';
import replayCli from './cli/replay.js';
import serverCli from './cli/server.js';
import todayCli from './cli/today.js';
import usersCli from './cli/users.js';
import memoryCli from './cli/memory.js';

const USAGE = `Usage: node hale <command>

  status                      where the server is, when it last synced, what it holds
  pair [--wait]               show the code that pairs an iPhone, then wait for the phone and
                              its first data. A script gets the code only, unless it adds
                              --wait. With --json --wait, one JSON object per line: the
                              pairing, then "event":"paired", then "event":"first_data"
                              (or "no_data_yet" after 5 minutes)
  agent [name]                show the address an agent signs in at; with a name, create a
                              key for an agent that cannot sign in (the older way). With
                              --areas=sleep,workouts the key reads only those areas; with
                              --write=memory it may also remember things for you,
                              --write=memory,settings also change your targets.
                              --json without a name: mcp_url, reach, openapi, key_in_link
  allow <id> <areas|all>      change what an agent or a key may read, for example:
                              node hale allow a3 briefing,sleep,workouts. The areas are
                              briefing, profile, sleep, workouts, readings, events (meals,
                              the cycle and pregnancy) and sources. --write=memory lets it
                              remember things for you and keep your profile, settings
                              change your targets, birth year and maximum heart rate
                              (--write=memory,settings); --write=none takes it away
  activity [id] [--all]       what agents and keys read and changed, newest first; with an
                              id from "links", only that one
  connect [app]               the apps you can connect, and how; with an app (claude-code,
                              cursor, vscode, codex, ...) the exact steps for this server
  read-key <name> <list>      create a read key for a website or an app that only reads the
                              kinds you list, for example: sleep,workouts,hrv,resting_hr
  key-links [on|off]          show or set whether a key may be part of a link (agent links
                              and send links alike)
  source [name]               create the link any other source sends measurements through
  links                       list what is connected
  revoke <id>                 remove a source or an agent (the id from "links")
  briefing [YYYY-MM-DD]       print the briefing your agents get
  targets [name=value ...]    show or change the targets
  import <export.zip>         load an export from the Health app
  erase --yes                 delete all stored health data

  sources                     which devices and apps delivered data, and when each last did
  runs [provider]             the log of deliveries: what arrived, what failed
  export [file] [--raw]       everything you have stored as JSON lines, readable without Olna
  backup [file]               a copy of the database itself, safe to take while it runs
  health                      how the server is doing: version, disk, deliveries, what needs
                              attention. Ends with status 1 when something does
  help [command] [--all]      the commands in short; with one, everything about it; --all
                              everything about all of them
  version                     the version of these commands (also --version)
  rotate [--tokens]           print fresh keys and how to put them in place; --tokens also
                              disconnects every agent and source

  --json                      print the server's answer as JSON, for scripts and agents

The server is looked for on this computer. For one elsewhere, set HALE_URL and OWNER_KEY.
On a server you joined with an invitation, set HALE_URL and HALE_KEY (your own key).`;

const SHORT = { '-h': '--help', '-v': '--version' };
const args = process.argv.slice(2).map((a) => SHORT[a] ?? a);
const flags = new Set(args.filter((a) => a.startsWith('--')));
const [command, ...rest] = args.filter((a) => !a.startsWith('--'));
const asJson = flags.has('--json');
// An option with a value is written --name=value.
const option = (name) => [...flags].find((f) => f.startsWith(`--${name}=`))?.slice(name.length + 3) ?? null;
// --write=memory, --write=memory,settings or --write=none: what an agent may write. Undefined
// when not given.
function writeOption() {
  const value = option('write');
  if (value == null) return undefined;
  if (value === 'none') return 'none';
  return value.split(',').map((w) => w.replace(/^write:/, ''));
}
const base = (process.env.HALE_URL || `http://127.0.0.1:${process.env.PORT || 4319}`).replace(/\/+$/, '');

// ", may remember, may change settings": what a key or an agent may write, for "links".
const mayWrite = (writes) => (writes ?? []).map((w) => (w === 'memory' ? ', may remember' : w === 'settings' ? ', may change settings' : `, may write ${w}`)).join('');

function fail(message) {
  if (asJson) console.log(JSON.stringify({ ok: false, error: message }));
  else console.error(message);
  process.exit(1);
}

// The folder this file is in: where "npm start" runs the server and puts its data folder.
const root = dirname(fileURLToPath(import.meta.url));

// The data folder of the server on this computer: DATA_DIR, the one in the folder you are in,
// or the one next to this file, so the commands work from every folder. The last one only for a
// server on this computer: its key is not one to try on a server elsewhere.
const isHere = URL.canParse(base) && /^(localhost|\[::1\]|127\.[\d.]+)$/.test(new URL(base).hostname);
function dataFolder() {
  if (process.env.DATA_DIR) return resolve(process.env.DATA_DIR);
  const here = resolve('./data');
  return existsSync(join(here, 'owner-key')) || !isHere ? here : join(root, 'data');
}

// { key, from } or { missing }, the file that is not there.
function findKey() {
  // Someone who joined a server with an invitation signs in with their own key.
  for (const from of ['HALE_KEY', 'OWNER_KEY']) if (process.env[from]) return { key: process.env[from], from };
  const file = join(dataFolder(), 'owner-key');
  try {
    return { key: readFileSync(file, 'utf8').trim(), from: file };
  } catch {
    return { missing: file };
  }
}

function ownerKey() {
  if (!URL.canParse(base)) return fail(`HALE_URL is "${base}", which is not an address. Write it as https://hale.example.com.`);
  const found = findKey();
  return found.key ?? fail(`The owner key was not found at ${found.missing}. Run this in the folder the server runs in, or set OWNER_KEY.`);
}

let session = null;

// One request. Gives { res, data }, or null when nothing answers.
async function send(path, { method = 'GET', body, headers = {}, timeout } = {}) {
  let res;
  try {
    res = await fetch(base + path, {
      method,
      headers: { ...headers, ...(body ? { 'content-type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
      ...(timeout ? { signal: AbortSignal.timeout(timeout) } : {}),
    });
  } catch {
    return null;
  }
  return { res, data: await res.json().catch(() => ({})) };
}
const cookieOf = (res) => res.headers.getSetCookie()[0]?.split(';')[0] ?? null;

async function request(path, options) {
  const answer = await send(path, options);
  if (!answer) return fail(`No Olna server answers at ${base}. Start it with "node hale up", or set HALE_URL.`);
  if (!answer.res.ok) fail(answer.data.error || `The server answered with status ${answer.res.status}.`);
  return answer;
}

async function api(path, options = {}) {
  if (!session) session = cookieOf((await request('/api/login', { method: 'POST', body: { key: ownerKey() } })).res);
  return (await request(path, { ...options, headers: { cookie: session } })).data;
}

// The same for a command that goes on when something is wrong: { status, data }, with status 0
// when nothing answers. It signs in again when the session is no longer good.
async function look(path, options = {}) {
  for (let fresh = false; ; fresh = true) {
    if (!session) {
      const found = findKey();
      if (!found.key) return { status: 401, data: { error: `The owner key was not found at ${found.missing}.` } };
      const login = await send('/api/login', { method: 'POST', body: { key: found.key }, timeout: 10_000 });
      if (!login) return { status: 0, data: {} };
      if (!login.res.ok) return { status: login.res.status, data: login.data };
      session = cookieOf(login.res);
    }
    const answer = await send(path, { timeout: 30_000, ...options, headers: { cookie: session } });
    if (answer?.res.status === 401 && !fresh) {
      session = null;
      continue;
    }
    return answer ? { status: answer.res.status, data: answer.data } : { status: 0, data: {} };
  }
}

// Saves a download next to its final name first, so a broken transfer never replaces a good file.
async function download(path, file) {
  await api('/api/status');
  let res;
  try {
    res = await fetch(base + path, { headers: { cookie: session } });
  } catch {
    return fail(`No Olna server answers at ${base}.`);
  }
  if (!res.ok || !res.body) fail(`The server answered with status ${res.status}.`);
  const partial = `${file}.part`;
  const [{ Readable }, { pipeline }] = await Promise.all([import('node:stream'), import('node:stream/promises')]);
  await pipeline(Readable.fromWeb(res.body), createWriteStream(partial, { mode: 0o600 }));
  renameSync(partial, file);
  return statSync(file).size;
}

const stamp = () => new Date().toISOString().slice(0, 10);
const size = (bytes) => (bytes < 1024 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))} kB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`);

const num = (n) => Number(n).toLocaleString('en-US');
// "sleep, workouts and readings", or "everything", with the names the server gives the areas.
function readsText(list, known = []) {
  if (list == null || (known.length && known.every((a) => list.includes(a.area)))) return 'everything';
  const names = list.map((area) => known.find((a) => a.area === area)?.short ?? area);
  return names.length === 1 ? names[0] : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`;
}
const plural = (n, word, many = `${word}s`) => `${num(n)} ${n === 1 ? word : many}`;

function ago(epoch) {
  if (!epoch) return 'never';
  const min = Math.max(0, Math.round((Date.now() / 1000 - epoch) / 60));
  if (min < 1) return 'just now';
  if (min < 60) return `${min} min ago`;
  if (min < 48 * 60) return `${Math.round(min / 60)} h ago`;
  return `${Math.round(min / 1440)} days ago`;
}

function table(rows) {
  const width = Math.max(...rows.map(([label]) => label.length));
  return rows.map(([label, value]) => `  ${label.padEnd(width)}   ${value}`).join('\n');
}

const REACH = {
  'this-device': 'only this computer can reach it',
  network: 'reachable on your local network',
  public: 'reachable from anywhere',
};

// How long "pair" waits. The first data comes once the person has gone through the Health
// permission screen, so it gets more than the minute or two a sync takes.
const POLL_MS = 2000;
const FIRST_DATA_SECONDS = 300;
// For the tests: divides every wait of "pair".
const HURRY = Number(process.env.HALE_TEST_HURRY) || 1;

// Looks every two seconds until there is something, or the time is up. Null means it was.
async function poll(seconds, look) {
  const until = Date.now() + (seconds * 1000) / HURRY;
  while (Date.now() < until) {
    await new Promise((r) => setTimeout(r, POLL_MS / HURRY));
    const found = await look();
    if (found) return found;
  }
  return null;
}

// What a source delivered since it was connected, or null while no record of it is stored.
// The server files deliveries under the name of the source, so older ones of an earlier phone
// with the same name are left out by their time.
async function arrivedFrom({ name, created }) {
  const { runs } = await api(`/api/sync-runs?limit=500&provider=${encodeURIComponent(name)}`);
  const received = {};
  let from = null;
  let to = null;
  for (const r of runs) {
    if (r.status !== 'ok' || r.started < created) continue;
    for (const [kind, n] of Object.entries(r.received)) received[kind] = (received[kind] ?? 0) + n;
    if (r.window_start != null) from = Math.min(from ?? Infinity, r.window_start);
    if (r.window_end != null) to = Math.max(to ?? -Infinity, r.window_end);
  }
  const records = Object.values(received).reduce((a, b) => a + b, 0);
  return records ? { records, received, window_start: from, window_end: to } : null;
}

// How to connect each assistant, from public/agents.js: the web page shows the same.
async function connectApp() {
  const { APPS, APP_GROUPS, HOW, connectGuide, findApp, reachable } = await import('./public/agents.js');
  const s = await api('/api/status');
  const url = s.base_url;
  const cloudOff = (app) => !reachable(app, url, s.reach);
  const makeReachable = 'Make it reachable in the README shows a free way to get a public HTTPS address:\nhttps://github.com/LaurensKersbergen/hale#make-it-reachable';
  if (rest.length === 0) {
    if (asJson) return console.log(JSON.stringify({ mcp_url: `${url}/mcp`, reach: s.reach, apps: APPS.map((a) => ({ id: a.id, name: a.name, group: a.group, how: a.how, where: a.where, verified: a.verified, reachable: !cloudOff(a) })) }));
    console.log(`MCP address: ${url}/mcp\n`);
    const idWidth = Math.max(...APPS.map((a) => a.id.length));
    const nameWidth = Math.max(...APPS.map((a) => a.name.length));
    for (const group of APP_GROUPS) {
      console.log(group);
      for (const a of APPS.filter((x) => x.group === group)) {
        const marks = [a.verified && 'tried with Olna', cloudOff(a) && 'needs a public HTTPS address'].filter(Boolean).join(', ');
        console.log(`  ${a.id.padEnd(idWidth)}   ${a.name.padEnd(nameWidth)}   ${HOW[a.how].padEnd(15)}${marks ? `   ${marks}` : ''}`.trimEnd());
      }
    }
    console.log('\n"node hale connect <app>" prints the steps for one, with this server\'s address filled in.');
    if (APPS.some(cloudOff)) console.log(`\nThis server is not on a public HTTPS address, so only apps on this computer or your network can reach it.\n${makeReachable}`);
    return;
  }
  const app = findApp(rest.join(' '));
  if (!app) fail(`There is no app "${rest.join(' ')}" here. Choose one of: ${APPS.map((a) => a.id).join(', ')}.\nAny other app that takes an MCP address works with ${url}/mcp.`);
  const g = connectGuide(app, url);
  if (asJson) return console.log(JSON.stringify({ ...g, reach: s.reach, reachable: !cloudOff(app) }));
  const indent = (text) => text.split('\n').map((line) => `  ${line}`).join('\n');
  console.log(`${g.name}: ${g.sign_in === 'key' ? 'with an agent key' : 'it signs in, and you approve it on the Olna page'}.\n`);
  if (g.link) console.log(`${g.how === 'one-click' ? 'One click' : 'Open'}: ${g.link.href}\n`);
  console.log(g.steps.map((step, i) => `  ${i + 1}. ${step}`).join('\n'));
  for (const c of g.copy) console.log(`\n${c.label}:\n${indent(c.value)}`);
  for (const note of g.notes) console.log(`\n${note}`);
  if (cloudOff(app)) console.log(`\n${g.name} reaches Olna from ${g.maker}'s servers, which need a public HTTPS address, and this server is not on one yet.\n${makeReachable}`);
  console.log(`\n${g.verified ? 'Tried with Olna.' : 'Not tried with Olna yet: these steps follow the maker\'s documentation.'} ${g.docs[0]}`);
}

const commands = {
  async status() {
    const s = await api('/api/status');
    if (asJson) return console.log(JSON.stringify(s));
    const first = [...s.coverage.map((c) => c.first), s.workouts.first].filter(Boolean).sort()[0];
    const days = first ? Math.round((Date.now() - Date.parse(first + 'T00:00:00Z')) / 86400000) + 1 : 0;
    const named = (keep) => s.tokens.filter(keep).map((t) => `${t.name} (${t.last_used ? `active ${ago(t.last_used)}` : 'not used yet'})`);
    const readers = named((t) => t.limited_to);
    console.log(table([
      ['Server', `${s.base_url}, ${REACH[s.reach]}`],
      ['Last sync', ago(s.last_sync)],
      ['History', first ? `${plural(days, 'day')} since ${first}, ${plural(s.workouts.n, 'workout')}` : 'no health data yet'],
      ['Sources', named((t) => t.scope === 'write').join(', ') || 'none: run "node hale pair" for an iPhone'],
      ['Agents', named((t) => t.scope === 'read' && !t.limited_to).join(', ') || 'none: run "node hale agent"'],
      ...(readers.length ? [['Readers', readers.join(', ')]] : []),
    ]));
  },

  async pair() {
    const before = new Set((await api('/api/status')).tokens.map((t) => t.id));
    const p = await api('/api/pairing', { method: 'POST', body: {} });
    // A script that does not ask to wait gets the code and goes on.
    const wait = flags.has('--wait') || (process.stdout.isTTY && !asJson);
    const tell = (event, text) => console.log(asJson ? JSON.stringify(event) : text);
    if (asJson) console.log(JSON.stringify(p));
    else {
      const [{ qrMatrix }, { qrBlock }] = process.stdout.isTTY ? await Promise.all([import('./public/qr.js'), import('./src/terminal-qr.js')]) : [{}, {}];
      const matrix = qrMatrix?.(p.link);
      if (matrix) console.log(`\n${qrBlock(matrix)}\n`);
      console.log('Open the Olna app on your iPhone and scan this code, or enter it by hand:\n');
      console.log(table([['Server', p.server.replace(/^https?:\/\//, '')], ['Code', `${p.code.slice(0, 4)}-${p.code.slice(4)}`], ['Link', p.link]]));
      if (p.reach === 'this-device') console.log('\nThis address only works on this computer. Set HALE_URL to an address your iPhone can reach.');
      if (p.reach === 'network') console.log('\nThis is an address on your local network: your iPhone syncs whenever it is on the same Wi-Fi.');
    }
    if (!wait) return;

    if (!asJson) console.log('\nWaiting for your iPhone…');
    const phone = await poll(p.expires_in, async () => (await api('/api/status')).tokens.find((t) => t.scope === 'write' && !before.has(t.id)));
    if (!phone) fail('The code has expired. Run "node hale pair" again.');
    const { id, name } = phone;
    tell({ event: 'paired', id, name }, `Paired with ${name}. Allow Olna to read your health data on the phone and keep the app open. Waiting for its first data…`);

    // A first sync comes in many deliveries, the last few days first, and nothing the phone
    // sends says which one is the last. So this reports what is in, never that it is all.
    const first = await poll(FIRST_DATA_SECONDS, () => arrivedFrom(phone));
    if (!first) {
      return tell(
        { event: 'no_data_yet', id, name, waited_seconds: FIRST_DATA_SECONDS },
        `${name} is paired, but no data from it is stored after ${FIRST_DATA_SECONDS / 60} minutes. Open Olna on the phone and see what it says; it sends once it may read your health data. "node hale runs" shows what arrives.`,
      );
    }
    const day = new Date((first.window_start ?? 0) * 1000).toLocaleDateString('sv-SE');
    tell(
      { event: 'first_data', id, name, ...first },
      `The first data from ${name} is in: ${plural(first.records, 'record')}${first.window_start == null ? '' : `, going back to ${day}`}.\nMore of its history may still follow, so keep Olna open on the phone for a few minutes. "node hale status" shows how far back it reaches.`,
    );
  },

  async agent() {
    const s = await api('/api/status');
    const cloud = '\nAssistants that run in the cloud can only reach a public HTTPS address, and this server is not on one yet.\nThe README shows a free way to add it; this link keeps working afterwards.';
    const areas = option('areas');
    const writes = writeOption();
    // Without a name: the address an agent signs in at. No key is made.
    const wanted = rest.join(' ').trim();
    if (!wanted && !areas && !writes) {
      if (asJson) return console.log(JSON.stringify({ mcp_url: `${s.base_url}/mcp`, reach: s.reach, openapi: `${s.base_url}/openapi.json`, key_in_link: s.key_in_link }));
      console.log(`MCP address for an agent that can sign in:\n\n  ${s.base_url}/mcp\n`);
      console.log('Paste it where your agent asks for an MCP server or connector. It opens the web page, where you sign in and approve it.');
      console.log('You choose what it may read, and whether it may remember things for you, when you approve it. Change that with "node hale allow", and end it under Connections or with "node hale revoke".\n');
      console.log('For an agent that cannot sign in, the older way is a key: node hale agent <name>');
      if (s.reach !== 'public') console.log(cloud);
      return;
    }
    const t = await api('/api/tokens', { method: 'POST', body: { name: wanted || 'Agent', scope: 'read', ...(areas ? { areas: areas === 'all' ? 'all' : areas.split(',') } : {}), ...(writes ? { writes } : {}) } });
    const reads = `${t.areas ? ` It may read ${readsText(t.areas, s.areas)} only.` : ''}${t.writes?.length ? ' It may also remember things for you (see "node hale memories").' : ''}`;
    const inLink = s.key_in_link !== 'off';
    const links = { ...(inLink ? { link: `${s.base_url}/mcp/${t.token}` } : {}), mcp_url: `${s.base_url}/mcp`, authorization: `Bearer ${t.token}`, openapi: `${s.base_url}/openapi.json` };
    if (asJson) return console.log(JSON.stringify({ ...t, ...links, reach: s.reach, key_in_link: s.key_in_link }));
    if (inLink) {
      console.log(`Agent link for ${t.name}. ${t.writes?.length ? 'It is' : 'It can only read, and it is'} shown once.${reads}\n\n  ${links.link}\n`);
      console.log('Paste it where your agent asks for an MCP server or connector, without authentication: the key is in the link.');
      console.log('This is the older way: the key is part of the address, so it shows up in the request logs of whoever hosts this server.');
      console.log('Opened in a browser or fetched by a script, the same link shows today\'s briefing as text.\n');
    } else {
      console.log(`Agent key for ${t.name}. ${t.writes?.length ? 'It is' : 'It can only read, and it is'} shown once.${reads}`);
      console.log('Links with a key in them are turned off, so it works in an Authorization header only.\n');
    }
    console.log('Other ways to connect:');
    console.log(table([
      ['MCP address without the key', links.mcp_url],
      ['Authorization header', links.authorization],
      ['OpenAPI schema', links.openapi],
    ]));
    if (s.reach !== 'public') console.log(cloud);
  },

  // A key for a website or an app that shows a few kinds of data. It reads those through the
  // REST API and nothing else: no MCP, no briefing, no events.
  async 'read-key'() {
    const [name, list] = rest;
    if (!name || !list) fail('Usage: node hale read-key <name> <list>, for example: node hale read-key Website sleep,workouts,hrv,resting_hr\nThe list takes sleep, workouts and codes of kinds of readings ("node hale metrics" shows them).');
    const t = await api('/api/tokens', { method: 'POST', body: { name, scope: 'read', limited_to: list.split(',') } });
    const { base_url: url } = await api('/api/status');
    if (asJson) return console.log(JSON.stringify({ ...t, authorization: `Bearer ${t.token}`, base_url: url }));
    const metrics = t.limited_to.filter((x) => x !== 'sleep' && x !== 'workouts');
    console.log(`Read key for ${t.name}, limited to ${t.limited_to.join(', ')}. It is shown once.\n\n  ${t.token}\n`);
    console.log('Send it in a header, "Authorization: Bearer <key>". It reads these addresses and nothing else:');
    console.log(table([
      ...(metrics.length ? [['Day values', `${url}/api/metrics?metrics=${metrics.join(',')}&days=30`]] : []),
      ...(t.limited_to.includes('sleep') ? [['Nights', `${url}/api/sleep?days=30`]] : []),
      ...(t.limited_to.includes('workouts') ? [['Workouts', `${url}/api/workouts?days=30&details=true`]] : []),
    ]));
    console.log('\nKeep it on the server side of the website, never in a page a browser loads. "node hale revoke" ends it.');
  },

  async 'key-links'() {
    let { key_in_link: setting } = await api('/api/status');
    if (rest[0]) {
      if (rest[0] !== 'on' && rest[0] !== 'off') fail('Write "node hale key-links on" or "node hale key-links off".');
      setting = (await api('/api/key-in-link', { method: 'PUT', body: { enabled: rest[0] === 'on' } })).key_in_link;
    }
    if (asJson) return console.log(JSON.stringify({ key_in_link: setting }));
    console.log(setting === 'off'
      ? 'Links with a key in them are turned off, agent links and send links alike. A key works in an Authorization header only.'
      : 'Links with a key in them work. Such a key shows up in the request logs of whoever hosts this server; "node hale key-links off" turns them off.');
  },

  async source() {
    const t = await api('/api/tokens', { method: 'POST', body: { name: rest.join(' ') || 'Source', scope: 'write' } });
    const s = await api('/api/status');
    const inLink = s.key_in_link !== 'off';
    const links = { ...(inLink ? { link: `${s.base_url}/ingest/${t.token}` } : {}), ingest_url: `${s.base_url}/ingest`, authorization: `Bearer ${t.token}`, openapi: `${s.base_url}/openapi.json` };
    if (asJson) return console.log(JSON.stringify({ ...t, ...links, key_in_link: s.key_in_link }));
    if (!inLink) {
      console.log(`Send key for ${t.name}. It can only send, and it is shown once.\n`);
      console.log('Links with a key in them are turned off, so it works in an Authorization header only.\n');
      console.log(table([['Address', links.ingest_url], ['Authorization header', links.authorization]]));
      return console.log(`\nPOST measurements to the address as JSON, with that header. The format, with an example, is in ${links.openapi}`);
    }
    console.log(`Send link for ${t.name}. It can only send, and it is shown once.\n\n  ${links.link}\n`);
    console.log(`POST measurements to it as JSON. The format, with an example, is in ${links.openapi}`);
  },

  async links() {
    const { tokens, agents = [], areas: known } = await api('/api/status');
    if (asJson) return console.log(JSON.stringify(tokens));
    if (tokens.length + agents.length === 0) return console.log('Nothing is connected yet.');
    for (const t of tokens) {
      const kind = t.scope === 'write' ? 'source' : t.limited_to ? 'reader' : 'agent';
      const only = `${t.limited_to ? `, reads ${t.limited_to.join(', ')} only` : t.areas ? `, reads ${readsText(t.areas, known)}` : ''}${mayWrite(t.writes)}`;
      console.log(`  ${String(t.id).padStart(3)}   ${kind.padEnd(6)}   ${t.name.padEnd(24)} ${t.last_used ? `active ${ago(t.last_used)}` : 'not used yet'}${only}`);
    }
    // Agents that signed in have numbers of their own, written with an "a" in front.
    for (const a of agents) {
      const only = `${a.areas ? `, reads ${readsText(a.areas, known)}` : ''}${mayWrite(a.writes)}`;
      console.log(`  ${`a${a.id}`.padStart(3)}   ${'agent'.padEnd(6)}   ${a.name.padEnd(24)} signed in, ${a.last_used ? `active ${ago(a.last_used)}` : 'not used yet'}${only}`);
    }
  },

  // What an agent or a key may read, changed without connecting it again. It counts from its
  // next request. A key made for a website takes its own list: sleep, workouts and codes.
  async allow() {
    const [id, list] = rest;
    const writes = writeOption();
    const status = await api('/api/status');
    const names = status.areas.map((a) => a.area).join(', ');
    if (!id || (!list && !writes)) fail(`Usage: node hale allow <id> <areas> [--write=memory,settings|none], for example: node hale allow a3 briefing,sleep,workouts\nThe areas are ${names}; "all" is everything. --write=memory lets it remember things for you, --write=memory,settings also change your targets, birth year and maximum heart rate; --write=none takes that away. The id comes from "node hale links".`);
    const areas = list == null ? undefined : list === 'all' ? 'all' : list.split(',');
    const change = { ...(areas !== undefined ? { areas } : {}), ...(writes ? { writes } : {}) };
    const WRITES = { memory: 'remember things for you', settings: 'change your settings' };
    const remembers = (w) => (w?.length ? ` It may ${w.map((x) => WRITES[x] ?? x).join(' and ')}.` : ' It may not write anything.');
    const agent = (status.agents || []).find((a) => `a${a.id}` === id);
    if (agent) {
      const result = await api(`/api/oauth/grants/${agent.id}`, { method: 'PUT', body: change });
      return console.log(asJson ? JSON.stringify(result) : `${agent.name} may now read ${readsText(result.agent.areas, status.areas)}.${remembers(result.agent.writes)} It counts from its next request.`);
    }
    const key = status.tokens.find((t) => String(t.id) === id && t.scope === 'read');
    if (!key) fail(`Which one? Give the id of an agent or a read key from "node hale links"${id ? `; there is no ${id}` : ''}.`);
    // A key for a website reads its own short list and never writes.
    if (key.limited_to && writes) fail(`${key.name} is a key for a website or an app; it can only read. Make a key for an agent to let it remember things.`);
    const result = await api(`/api/tokens/${key.id}`, { method: 'PUT', body: key.limited_to ? { limited_to: list.split(',') } : change });
    if (asJson) return console.log(JSON.stringify(result));
    console.log(`${key.name} may now read ${result.token.limited_to ? `${result.token.limited_to.join(', ')} only` : readsText(result.token.areas, status.areas)}.${result.token.limited_to ? '' : remembers(result.token.writes)} It counts from its next request.`);
  },

  // What agents and keys read: one line per tool call, request or opened link.
  async activity() {
    const who = rest[0];
    const { entries } = await api(`/api/activity?limit=${flags.has('--all') ? 500 : 30}${who ? `&who=${encodeURIComponent(who)}` : ''}`);
    if (asJson) return console.log(JSON.stringify(entries));
    if (entries.length === 0) return console.log(who ? `Nothing read by ${who} yet.` : 'No agent or key has read anything yet.');
    for (const e of entries) {
      const when = new Date(e.at * 1000).toISOString().slice(0, 16).replace('T', ' ');
      // A change shows its id, so "node hale undo <id>" can take it back.
      const outcome = e.write ? (e.undone ? 'UNDONE' : `CHANGED #${e.id}`) : e.outcome === 'ok' ? size(e.bytes) : e.outcome === 'refused' ? 'REFUSED' : 'ERROR';
      console.log(`  ${when}   ${`${e.who.id} ${e.who.name}`.slice(0, 22).padEnd(22)} ${e.how.padEnd(4)}  ${e.what.padEnd(24)} ${(e.summary || '').slice(0, 40).padEnd(40)} ${outcome}`);
    }
    if (entries.some((e) => e.write && !e.undone)) console.log('\nUndo a change with "node hale undo <id>", the number after CHANGED #.');
  },

  async revoke() {
    const status = await api('/api/status');
    const signedIn = (status.agents || []).find((a) => `a${a.id}` === rest[0]);
    if (signedIn) {
      const result = await api(`/api/oauth/grants/${signedIn.id}`, { method: 'DELETE' });
      return console.log(asJson ? JSON.stringify(result) : `Removed ${signedIn.name}. It can no longer reach the server.`);
    }
    const found = status.tokens.find((t) => String(t.id) === rest[0]);
    if (!found) fail(`Which one? Give a number from "node hale links"${rest[0] ? `; there is no ${rest[0]}` : ''}.`);
    const result = await api(`/api/tokens/${found.id}`, { method: 'DELETE' });
    console.log(asJson ? JSON.stringify(result) : `Removed ${found.name}. It can no longer reach the server.`);
  },

  async briefing() {
    const b = await api(`/api/briefing${rest[0] ? `?date=${encodeURIComponent(rest[0])}` : ''}`);
    console.log(asJson ? JSON.stringify(b) : b.text);
  },

  async targets() {
    let { targets } = await api('/api/status');
    const changes = {};
    for (const pair of rest) {
      const [name, value] = pair.split('=');
      if (!(name in targets) || value === undefined || value === '') fail(`Write a target as name=value. The names are: ${Object.keys(targets).join(', ')}.`);
      changes[name] = Number(value);
    }
    if (rest.length) targets = await api('/api/targets', { method: 'PUT', body: changes });
    console.log(asJson ? JSON.stringify(targets) : table(Object.entries(targets).map(([name, value]) => [name, String(value)])));
  },

  async import() {
    if (!rest[0]) fail('Which file? Give the export.zip from the Health app (profile picture › Export All Health Data).');
    let file;
    try {
      file = await openAsBlob(rest[0]);
    } catch {
      fail(`${rest[0]} cannot be read.`);
    }
    const live = process.stdout.isTTY && !asJson;
    const known = {
      'not-a-zip': 'That is not a Health export. Choose export.zip from the Health app.',
      'no-export-xml': 'This zip has no export.xml inside. Choose export.zip from the Health app.',
      'unsupported-compression': 'This zip uses unsupported compression. Unpack it and choose export.xml.',
    };
    let totals;
    const { importFile } = await import('./public/import.js');
    try {
      totals = await importFile(file, {
        upload: (batch) => api('/ingest', { method: 'POST', body: batch }),
        onProgress: ({ samples, fraction }) => live && process.stdout.write(`\rReading… ${Math.round(fraction * 100)}% · ${num(samples)} measurements `),
      });
    } catch (err) {
      if (live) process.stdout.write('\n');
      fail(known[err.message] || `Import failed: ${err.message}`);
    }
    if (live) process.stdout.write('\r\x1b[K');
    if (asJson) return console.log(JSON.stringify(totals));
    if (totals.samples + totals.workouts === 0) fail('No relevant measurements found. Is this the export from the Health app?');
    console.log(`Imported ${plural(totals.samples, 'measurement')} and ${plural(totals.workouts, 'workout')}.`);
  },

  async sources() {
    const { sources, sync } = await api('/api/status');
    if (asJson) return console.log(JSON.stringify({ sources, sync }));
    if (sources.length === 0) return console.log('Nothing has delivered data yet.');
    for (const s of sources) {
      const what = [s.name || '(unnamed)', s.device_model, s.device_type !== 'unknown' ? s.device_type : ''].filter(Boolean).join(', ');
      console.log(`  ${String(s.id).padStart(3)}   ${s.provider.padEnd(16)} ${what.padEnd(44)} last seen ${ago(s.last_seen)}`);
    }
    const quiet = sync.filter((p) => p.quiet).map((p) => p.provider);
    if (quiet.length) console.log(`\nNothing has arrived for two days from: ${quiet.join(', ')}.`);
  },

  async runs() {
    const { runs } = await api(`/api/sync-runs?limit=30${rest[0] ? `&provider=${encodeURIComponent(rest.join(' '))}` : ''}`);
    if (asJson) return console.log(JSON.stringify(runs));
    if (runs.length === 0) return console.log('No deliveries yet.');
    for (const r of runs) {
      const total = Object.values(r.received).reduce((a, b) => a + b, 0);
      const what = r.status === 'ok' ? `${num(total)} records${r.deleted ? `, ${num(r.deleted)} removed` : ''}` : `failed: ${r.error}`;
      console.log(`  ${new Date(r.started * 1000).toISOString().slice(0, 16).replace('T', ' ')}   ${r.provider.padEnd(16)} ${r.kind.padEnd(10)} ${what}`);
    }
  },

  async export() {
    const file = rest[0] || `hale-export-${stamp()}.ndjson.gz`;
    const bytes = await download(`/api/export${flags.has('--raw') ? '?raw=1' : ''}`, file);
    console.log(asJson ? JSON.stringify({ ok: true, file, bytes }) : `Exported everything to ${file} (${size(bytes)}). Each line is one record: {"table": ..., "row": ...}.`);
  },

  async backup() {
    const file = rest[0] || `hale-backup-${stamp()}.db`;
    const bytes = await download('/api/backup', file);
    console.log(asJson ? JSON.stringify({ ok: true, file, bytes }) : `Backup saved to ${file} (${size(bytes)}). To restore, put it in the data folder as hale.db.`);
  },

  async health() {
    const h = await api('/api/health');
    if (asJson) console.log(JSON.stringify(h));
    else {
      const gb = (n) => (n == null ? 'unknown' : `${(n / 1073741824).toFixed(2)} GB`);
      console.log(table([
        ['Version', `${h.version}, schema ${h.schema_version}, up ${Math.round(h.uptime_seconds / 3600)} h, ${h.memory_mb} MB memory`],
        ['Disk', h.disk?.used != null ? `${Math.round(h.disk.used * 100)}% used, ${gb(h.disk.free_bytes)} free of ${gb(h.disk.total_bytes)}` : 'unknown'],
        ['Database', h.database ? `${size(h.database.bytes ?? 0)}, ${num(h.database.readings)} readings, ${size(h.database.raw_bytes)} of stored payloads` : 'unknown'],
        ['Deliveries', h.providers.map((p) => `${p.provider} ${p.disconnected ? 'disconnected' : p.quiet ? 'QUIET' : p.failing ? 'FAILING' : `ok ${ago(p.last_ok)}`}`).join(', ') || 'none yet'],
        ['Background', h.jobs.filter((j) => j.status === 'running').map((j) => `${j.name} (${num(j.done)} days done)`).join(', ') || 'nothing running'],
        ...(h.retention?.skipped_records ? [['Not stored', `${num(h.retention.skipped_records)} readings in the last ${h.retention.skipped_over_days} days were for day values that retention has frozen`]] : []),
      ]));
      if (h.upgrade_copy) console.log(`\nA copy of the database from before the last upgrade is kept until ${new Date(h.upgrade_copy.remove_after * 1000).toISOString().slice(0, 10)} (${size(h.upgrade_copy.bytes)}). The server removes it then.`);
      console.log(h.ok ? '\nNothing needs attention.' : `\nNeeds attention:\n${h.problems.map((p) => `  - ${p}`).join('\n')}`);
    }
    if (!h.ok) process.exit(1);
  },

  async rotate() {
    const { newKey } = await import('./src/secrets.js');
    const keys = { OWNER_KEY: newKey(), MASTER_KEY: newKey() };
    let revoked = null;
    if (flags.has('--tokens')) revoked = (await api('/api/tokens', { method: 'DELETE' })).revoked;
    if (asJson) return console.log(JSON.stringify({ ...keys, revoked }));
    if (revoked !== null) console.log(`Disconnected ${plural(revoked, 'agent or source', 'agents and sources')}. Pair the phone and create the agent links again.\n`);
    console.log('Fresh keys. They are not in use until you put them in place:\n');
    console.log(table([['OWNER_KEY', keys.OWNER_KEY], ['MASTER_KEY', keys.MASTER_KEY]]));
    console.log('\n1. Copy the current MASTER_KEY to a variable named MASTER_KEY_PREVIOUS.');
    console.log('2. Set OWNER_KEY and MASTER_KEY to the values above and restart the server.');
    console.log('   Signing in again is needed; stored credentials are re-encrypted at start.');
    console.log('3. Remove MASTER_KEY_PREVIOUS.');
    console.log('\nWithout these variables the keys live in the data folder as owner-key and master-key;\ndelete owner-key and restart to get a new one. Agents and sources keep working unless you add --tokens.');
  },

  async erase() {
    if (!flags.has('--yes')) fail('This deletes all stored health data and the profile you wrote for your agents; connections and targets are kept. To go ahead: node hale erase --yes');
    const result = await api('/api/data', { method: 'DELETE' });
    console.log(asJson ? JSON.stringify(result) : 'All health data is deleted. Pair the phone again to have it send its history once more.');
  },
};

// Each part of Hale outside the core brings its own commands.
const version = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version;
let moreUsage = '';
for (const part of [todayCli, readCli, dataCli, profileCli, memoryCli, contextCli, providersCli, replayCli, serverCli, usersCli, completionCli]) {
  // earlier: the commands so far, for a part that adds to one of the same name (forget).
  const added = part({ api, look, send, findKey, dataFolder, isHere, root, version, download, fail, table, num, plural, ago, size, stamp, asJson, flags, rest, base, reach: REACH, names: () => Object.keys(commands), earlier: { ...commands } });
  Object.assign(commands, added.commands);
  moreUsage += added.usage ? `\n${added.usage.replace(/\n+$/, '')}\n` : '';
}

// "connect fitbit" connects a provider (cli/providers.js). Every other "connect" is about an
// assistant.
const connectProvider = commands.connect;
commands.connect = () => (/^(fitbit|google-health|google)$/i.test(rest[0] || '') ? connectProvider() : connectApp());

const usage = USAGE.replace('\n  --json ', `${moreUsage}\n  --json `);
const unknown = (name) => {
  const near = closest(name, Object.keys(commands));
  fail(`There is no command "${name}".${near ? ` Did you mean "${near}"?` : ''}\n"node hale help" lists them.`);
};
commands.version = () => console.log(asJson ? JSON.stringify({ version }) : `Olna ${version}`);
commands.help = () => {
  const [name] = rest;
  if (!name) return console.log(flags.has('--all') ? allHelp(usage) : overview());
  if (!Object.hasOwn(commands, name)) unknown(name);
  console.log(helpFor(name, usage));
};

if (flags.has('--help') && command) {
  if (command !== 'help') rest.unshift(command);
  commands.help();
} else if (flags.has('--version') && !command) commands.version();
else if (!command) commands.help();
else if (!Object.hasOwn(commands, command)) unknown(command);
else await commands[command]();
