#!/usr/bin/env node
// Everything the web page can do, from a terminal or a script: node vitals <command>
// It talks to a running server as the owner, over the same API the page uses.
import { openAsBlob, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { importFile } from './public/import.js';
import { qrMatrix } from './public/qr.js';
import { qrBlock } from './src/terminal-qr.js';

const USAGE = `Usage: node vitals <command>

  status                      where the server is, when it last synced, what it holds
  pair                        show the code that pairs an iPhone, and wait for it
  agent [name]                create the link an agent reads your pillars through
  source [name]               create the link any other source sends measurements through
  links                       list what is connected
  revoke <id>                 remove a source or an agent
  briefing [YYYY-MM-DD]       print the briefing your agents get
  targets [name=value ...]    show or change the targets
  import <export.zip>         load an export from the Health app
  erase --yes                 delete all stored health data

  --json                      print the server's answer as JSON, for scripts and agents

The server is looked for on this computer. For one elsewhere, set VITALS_URL and OWNER_KEY.`;

const args = process.argv.slice(2);
const flags = new Set(args.filter((a) => a.startsWith('--')));
const [command, ...rest] = args.filter((a) => !a.startsWith('--'));
const asJson = flags.has('--json');
const base = (process.env.VITALS_URL || `http://127.0.0.1:${process.env.PORT || 4319}`).replace(/\/+$/, '');

function fail(message) {
  if (asJson) console.log(JSON.stringify({ ok: false, error: message }));
  else console.error(message);
  process.exit(1);
}

function ownerKey() {
  if (process.env.OWNER_KEY) return process.env.OWNER_KEY;
  const file = join(resolve(process.env.DATA_DIR || './data'), 'owner-key');
  try {
    return readFileSync(file, 'utf8').trim();
  } catch {
    return fail(`The owner key was not found at ${file}. Run this in the folder the server runs in, or set OWNER_KEY.`);
  }
}

let session = null;

async function request(path, { method = 'GET', body, headers = {} } = {}) {
  let res;
  try {
    res = await fetch(base + path, {
      method,
      headers: { ...headers, ...(body ? { 'content-type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
  } catch {
    return fail(`No Vitals server answers at ${base}. Start it with "npm start", or set VITALS_URL.`);
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) fail(data.error || `The server answered with status ${res.status}.`);
  return { res, data };
}

async function api(path, options = {}) {
  if (!session) {
    const { res } = await request('/api/login', { method: 'POST', body: { key: ownerKey() } });
    session = res.headers.getSetCookie()[0].split(';')[0];
  }
  return (await request(path, { ...options, headers: { cookie: session } })).data;
}

const num = (n) => Number(n).toLocaleString('en-US');
const plural = (n, word) => `${num(n)} ${word}${n === 1 ? '' : 's'}`;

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

const commands = {
  async status() {
    const s = await api('/api/status');
    if (asJson) return console.log(JSON.stringify(s));
    const first = [...s.coverage.map((c) => c.first), s.workouts.first].filter(Boolean).sort()[0];
    const days = first ? Math.round((Date.now() - Date.parse(first + 'T00:00:00Z')) / 86400000) + 1 : 0;
    const named = (scope) => s.tokens.filter((t) => t.scope === scope).map((t) => `${t.name} (${t.last_used ? `active ${ago(t.last_used)}` : 'not used yet'})`);
    console.log(table([
      ['Server', `${s.base_url}, ${REACH[s.reach]}`],
      ['Last sync', ago(s.last_sync)],
      ['History', first ? `${plural(days, 'day')} since ${first}, ${plural(s.workouts.n, 'workout')}` : 'no health data yet'],
      ['Sources', named('write').join(', ') || 'none: run "node vitals pair" for an iPhone'],
      ['Agents', named('read').join(', ') || 'none: run "node vitals agent"'],
    ]));
  },

  async pair() {
    const before = new Set((await api('/api/status')).tokens.map((t) => t.id));
    const p = await api('/api/pairing', { method: 'POST', body: {} });
    if (asJson) return console.log(JSON.stringify(p));
    const matrix = process.stdout.isTTY ? qrMatrix(p.link) : null;
    if (matrix) console.log(`\n${qrBlock(matrix)}\n`);
    console.log('Open the Vitals app on your iPhone and scan this code, or enter it by hand:\n');
    console.log(table([['Server', p.server.replace(/^https?:\/\//, '')], ['Code', `${p.code.slice(0, 4)}-${p.code.slice(4)}`], ['Link', p.link]]));
    if (p.reach === 'this-device') console.log('\nThis address only works on this computer. Set VITALS_URL to an address your iPhone can reach.');
    if (p.reach === 'network') console.log('\nThis is an address on your local network: your iPhone syncs whenever it is on the same Wi-Fi.');
    if (!process.stdout.isTTY) return;

    console.log('\nWaiting for your iPhone…');
    const until = Date.now() + p.expires_in * 1000;
    while (Date.now() < until) {
      await new Promise((r) => setTimeout(r, 2000));
      const phone = (await api('/api/status')).tokens.find((t) => t.scope === 'write' && !before.has(t.id));
      if (phone) return console.log(`Paired with ${phone.name}. Its history arrives within a minute or two.`);
    }
    fail('The code has expired. Run "node vitals pair" again.');
  },

  async agent() {
    const t = await api('/api/tokens', { method: 'POST', body: { name: rest.join(' ') || 'Agent', scope: 'read' } });
    const s = await api('/api/status');
    const links = { link: `${s.base_url}/mcp/${t.token}`, mcp_url: `${s.base_url}/mcp`, authorization: `Bearer ${t.token}`, openapi: `${s.base_url}/openapi.json` };
    if (asJson) return console.log(JSON.stringify({ ...t, ...links, reach: s.reach }));
    console.log(`Agent link for ${t.name}. It can only read, and it is shown once.\n\n  ${links.link}\n`);
    console.log('Paste it where your agent asks for an MCP server or connector, without authentication: the key is in the link.');
    console.log('Opened in a browser or fetched by a script, the same link shows today\'s briefing as text.\n');
    console.log('Other ways to connect:');
    console.log(table([
      ['MCP address without the key', links.mcp_url],
      ['Authorization header', links.authorization],
      ['OpenAPI schema', links.openapi],
    ]));
    if (s.reach !== 'public') console.log('\nAssistants that run in the cloud can only reach a public HTTPS address, and this server is not on one yet.\nThe README shows a free way to add it; this link keeps working afterwards.');
  },

  async source() {
    const t = await api('/api/tokens', { method: 'POST', body: { name: rest.join(' ') || 'Source', scope: 'write' } });
    const s = await api('/api/status');
    const links = { link: `${s.base_url}/ingest/${t.token}`, openapi: `${s.base_url}/openapi.json` };
    if (asJson) return console.log(JSON.stringify({ ...t, ...links }));
    console.log(`Send link for ${t.name}. It can only send, and it is shown once.\n\n  ${links.link}\n`);
    console.log(`POST measurements to it as JSON. The format, with an example, is in ${links.openapi}`);
  },

  async links() {
    const { tokens } = await api('/api/status');
    if (asJson) return console.log(JSON.stringify(tokens));
    if (tokens.length === 0) return console.log('Nothing is connected yet.');
    for (const t of tokens) {
      console.log(`  ${String(t.id).padStart(3)}   ${(t.scope === 'write' ? 'source' : 'agent').padEnd(6)}   ${t.name.padEnd(24)} ${t.last_used ? `active ${ago(t.last_used)}` : 'not used yet'}`);
    }
  },

  async revoke() {
    const found = (await api('/api/status')).tokens.find((t) => String(t.id) === rest[0]);
    if (!found) fail(`Which one? Give a number from "node vitals links"${rest[0] ? `; there is no ${rest[0]}` : ''}.`);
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

  async erase() {
    if (!flags.has('--yes')) fail('This deletes all stored health data; connections and targets are kept. To go ahead: node vitals erase --yes');
    const result = await api('/api/data', { method: 'DELETE' });
    console.log(asJson ? JSON.stringify(result) : 'All health data is deleted. Pair the phone again to have it send its history once more.');
  },
};

if (!command || command === 'help' || flags.has('--help')) {
  console.log(USAGE);
} else if (!Object.hasOwn(commands, command)) {
  fail(`There is no command "${command}".\n\n${USAGE}`);
} else {
  await commands[command]();
}
