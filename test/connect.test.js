import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openAccounts } from '../src/accounts.js';
import { openDb } from '../src/db.js';
import { createAuth } from '../src/auth.js';
import { createApp } from '../src/app.js';
import { APPS, APP_GROUPS, HOW, SERVER_NAME, connectGuide, findApp, reachable } from '../public/agents.js';

const OWNER_KEY = 'test-owner-key-0123456789';
const CLI = fileURLToPath(new URL('../hale.js', import.meta.url));
const BASE = 'https://health.example.com';
const MCP = `${BASE}/mcp`;
const guide = (id, base = BASE) => connectGuide(findApp(id), base);
const unbase64 = (text) => Buffer.from(text, 'base64').toString('utf8');
// What a POSIX shell makes of a command line: one argument per line.
const words = (line) => execFileSync('/bin/sh', ['-c', `printf '%s\\n' ${line}`], { encoding: 'utf8' }).trimEnd().split('\n');

test('every app has steps, documentation and a place in the chooser', () => {
  assert.equal(new Set(APPS.map((a) => a.id)).size, APPS.length);
  for (const app of APPS) {
    const g = connectGuide(app, BASE);
    assert.ok(APP_GROUPS.includes(app.group), app.id);
    assert.ok(HOW[app.how], app.id);
    assert.ok(['device', 'cloud'].includes(app.where), app.id);
    assert.ok(g.steps.length > 0 && g.steps.every((s) => typeof s === 'string' && s.endsWith('.')), app.id);
    assert.ok(g.docs.length > 0 && g.docs.every((d) => d.startsWith('https://')), app.id);
    if (app.where === 'cloud') assert.ok(g.maker, app.id);
    assert.equal(g.mcp_url, MCP);
    // The address is in what is copied or in the link, so nobody types it.
    assert.ok(g.copy.some((c) => c.value.includes(MCP)) || g.link?.href.includes(encodeURIComponent(MCP)), app.id);
    assert.equal(g.how === 'one-click', Boolean(g.link) && !g.link.href.startsWith('https://'), app.id);
    // Nothing but the bot needs a key, and nothing carries one.
    assert.equal(g.sign_in, app.id === 'api' ? 'key' : 'oauth');
    assert.doesNotMatch(JSON.stringify(g), /hale_[rw]_/);
    // The place for a plugin that gives an assistant the briefing by itself, later.
    assert.equal(g.context, null);
  }
  // Only Claude Code has been tried against an Olna server.
  assert.deepEqual(APPS.filter((a) => a.verified).map((a) => a.id), ['claude-code']);
});

test('an app is found by its id or by its name as someone types it', () => {
  assert.equal(findApp('claude-code').id, 'claude-code');
  assert.equal(findApp('Claude Code').id, 'claude-code');
  assert.equal(findApp('claude').id, 'claude');
  assert.equal(findApp('VSCode').id, 'vscode');
  assert.equal(findApp('vs code').id, 'vscode');
  assert.equal(findApp('lm studio').id, 'lmstudio');
  assert.equal(findApp('nope'), null);
  assert.equal(findApp(''), null);
});

test('the one-click links carry the address the way each app reads it', () => {
  // Cursor and LM Studio: the server's own settings as JSON, base64, then URL-encoded.
  for (const [id, prefix] of [['cursor', 'cursor://anysphere.cursor-deeplink/mcp/install?'], ['lmstudio', 'lmstudio://add_mcp?']]) {
    const { href } = guide(id).link;
    assert.ok(href.startsWith(prefix), href);
    const query = new URLSearchParams(href.slice(prefix.length));
    assert.equal(query.get('name'), SERVER_NAME);
    assert.deepEqual(JSON.parse(unbase64(query.get('config'))), { url: MCP });
    // A base64 "=" or "+" would change meaning in a query, so it is encoded.
    assert.doesNotMatch(href.split('config=')[1], /[=+/]/);
  }
  // VS Code: the whole server, with its name, as URL-encoded JSON after the question mark.
  const vscode = guide('vscode').link.href;
  assert.ok(vscode.startsWith('vscode:mcp/install?'));
  const raw = vscode.slice('vscode:mcp/install?'.length);
  assert.doesNotMatch(raw, /[{}":\/ ]/);
  assert.deepEqual(JSON.parse(decodeURIComponent(raw)), { name: SERVER_NAME, type: 'http', url: MCP });
  // Goose: plain query parameters, URL-encoded, a space as %20.
  const goose = guide('goose').link.href;
  assert.ok(goose.startsWith('goose://extension?'));
  assert.doesNotMatch(goose, /\+/);
  const params = new URLSearchParams(goose.slice('goose://extension?'.length));
  assert.equal(params.get('url'), MCP);
  assert.equal(params.get('type'), 'streamable_http');
  assert.equal(params.get('id'), SERVER_NAME);
});

test('an unusual address stays one value in every link, command and config', () => {
  // An operator can set PUBLIC_URL to anything; the address must come out of each format whole.
  const base = "https://health.example.com:8443/a b/it's&x=1#y";
  const mcp = `${base}/mcp`;
  assert.deepEqual(JSON.parse(unbase64(new URLSearchParams(guide('cursor', base).link.href.split('?')[1]).get('config'))), { url: mcp });
  assert.equal(JSON.parse(decodeURIComponent(guide('vscode', base).link.href.slice('vscode:mcp/install?'.length))).url, mcp);
  assert.equal(new URLSearchParams(guide('goose', base).link.href.split('?')[1]).get('url'), mcp);
  // The shell gets the address as one argument, quote and all.
  assert.deepEqual(words(guide('claude-code', base).copy[0].value), ['claude', 'mcp', 'add', '--transport', 'http', SERVER_NAME, '--scope', 'user', mcp]);
  assert.deepEqual(words(guide('gemini', base).copy[0].value).at(-1), mcp);
  assert.deepEqual(words(guide('copilot-cli', base).copy[0].value).at(-1), mcp);
  assert.deepEqual(words(guide('codex', base).copy[0].value.split('\n')[0]).at(-1), mcp);
  // A plain address is left as it is, so the command reads as the documentation shows it.
  assert.equal(guide('claude-code').copy[0].value, `claude mcp add --transport http ${SERVER_NAME} --scope user ${MCP}`);
  // JSON and TOML blocks hold it as a quoted string.
  assert.equal(JSON.parse(guide('cursor', base).copy[0].value).mcpServers[SERVER_NAME].url, mcp);
  assert.equal(JSON.parse(guide('zed', base).copy[0].value).context_servers[SERVER_NAME].url, mcp);
  assert.equal(JSON.parse(guide('windsurf', base).copy[0].value).mcpServers[SERVER_NAME].serverUrl, mcp);
  assert.equal(JSON.parse(guide('gemini', base).copy[1].value).mcpServers[SERVER_NAME].httpUrl, mcp);
  const toml = guide('codex', base).copy[1].value;
  assert.equal(toml.split('\n')[0], `[mcp_servers.${SERVER_NAME}]`);
  assert.equal(JSON.parse(toml.split('\n')[1].replace(/^url = /, '')), mcp);
  // A trailing slash on the server's address does not double.
  assert.equal(guide('claude', `${BASE}/`).mcp_url, MCP);
});

test('apps in the cloud need a public HTTPS address; apps on the computer do not', () => {
  const claude = findApp('claude');
  const cursor = findApp('cursor');
  assert.equal(reachable(claude, BASE, 'public'), true);
  assert.equal(reachable(claude, 'http://203.0.113.5:4319', 'public'), false);
  assert.equal(reachable(claude, 'http://localhost:4319', 'this-device'), false);
  assert.equal(reachable(claude, 'http://192.168.1.20:4319', 'network'), false);
  assert.equal(reachable(cursor, 'http://localhost:4319', 'this-device'), true);
  assert.equal(reachable(findApp('api'), 'http://localhost:4319', 'this-device'), false);
});

async function boot() {
  const db = openDb(':memory:');
  const server = createServer(createApp({ db, auth: createAuth(db, OWNER_KEY) }));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const hale = (args) =>
    new Promise((resolve) => {
      execFile(process.execPath, ['--disable-warning=ExperimentalWarning', CLI, ...args], { env: { PATH: process.env.PATH, HALE_URL: base, OWNER_KEY } }, (error, stdout, stderr) =>
        resolve({ code: error ? error.code : 0, out: stdout, err: stderr }),
      );
    });
  return { base, hale, close: () => server.close() };
}

test('node hale connect lists the apps and prints the steps for one, for this server', async () => {
  const s = await boot();
  try {
    const list = await s.hale(['connect']);
    assert.equal(list.code, 0);
    assert.match(list.out, new RegExp(`^MCP address: ${s.base}/mcp\\n`));
    for (const app of APPS) assert.match(list.out, new RegExp(`\\n  ${app.id} +${app.name.replace(/[()]/g, '\\$&')} `));
    assert.match(list.out, /claude-code +Claude Code +a command +tried with Olna/);
    // This server is on 127.0.0.1: the apps in the cloud cannot reach it, and it says so.
    assert.match(list.out, /claude +Claude +in its settings +needs a public HTTPS address/);
    assert.doesNotMatch(list.out, /cursor +Cursor +one click +needs/);
    assert.match(list.out, /#make-it-reachable/);

    const listed = JSON.parse((await s.hale(['connect', '--json'])).out);
    assert.equal(listed.mcp_url, `${s.base}/mcp`);
    assert.equal(listed.reach, 'this-device');
    assert.deepEqual(listed.apps.map((a) => a.id), APPS.map((a) => a.id));
    assert.equal(listed.apps.find((a) => a.id === 'chatgpt').reachable, false);
    assert.equal(listed.apps.find((a) => a.id === 'codex').reachable, true);

    // One app: the same as the web page builds, with this server's address in it.
    const cursor = JSON.parse((await s.hale(['connect', 'cursor', '--json'])).out);
    assert.deepEqual({ ...cursor, reach: undefined, reachable: undefined }, { ...connectGuide(findApp('cursor'), s.base), reach: undefined, reachable: undefined });
    const shown = await s.hale(['connect', 'Claude', 'Code']);
    assert.match(shown.out, /^Claude Code: it signs in, and you approve it on the Olna page\./);
    assert.ok(shown.out.includes(`\n  claude mcp add --transport http olna --scope user ${s.base}/mcp\n`));
    assert.match(shown.out, /Tried with Olna\./);
    const cursorText = (await s.hale(['connect', 'cursor'])).out;
    assert.ok(cursorText.includes(`One click: ${cursor.link.href}\n`));
    const claude = (await s.hale(['connect', 'claude'])).out;
    assert.match(claude, /Claude reaches Olna from Anthropic's servers, which need a public HTTPS address/);
    assert.match(claude, /Not tried with Olna yet/);

    const unknown = await s.hale(['connect', 'nope']);
    assert.equal(unknown.code, 1);
    assert.match(unknown.err, /There is no app "nope" here\. Choose one of: claude, chatgpt/);
    // "connect fitbit" still connects Fitbit: here it says what the server lacks for that.
    const fitbit = await s.hale(['connect', 'fitbit']);
    assert.match(fitbit.err, /provider/);
    assert.doesNotMatch(fitbit.err + fitbit.out, /no app|MCP address/);
    assert.match((await s.hale(['help', 'connect'])).out, /connect \[app\] +the apps you can connect/);
  } finally {
    s.close();
  }
});

test('the server serves the app definitions to the page, and they hold nothing of anyone', async () => {
  const s = await boot();
  try {
    const res = await fetch(`${s.base}/agents.js`);
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type'), /^text\/javascript/);
    const text = await res.text();
    assert.match(text, /export const APPS/);
    assert.doesNotMatch(text, /hale_[rw]_|OWNER_KEY|test-owner-key/);
  } finally {
    s.close();
  }
});

test('server.json is an entry the MCP Registry takes, with a place for each install\'s own address', () => {
  const entry = JSON.parse(readFileSync(new URL('../server.json', import.meta.url), 'utf8'));
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  assert.equal(entry.$schema, 'https://static.modelcontextprotocol.io/schemas/2025-12-11/server.schema.json');
  // The registry grants io.github.<owner>/* exactly as GitHub writes the owner.
  assert.equal(entry.name, 'io.github.LaurensKersbergen/olna');
  assert.match(entry.name, /^[a-zA-Z0-9.-]+\/[a-zA-Z0-9._-]+$/);
  assert.ok(entry.description.length >= 1 && entry.description.length <= 100);
  assert.ok(entry.title.length <= 100);
  // The workflow writes the version of package.json in before publishing.
  assert.match(entry.version, /^\d+\.\d+\.\d+$/);
  assert.match(pkg.version, /^\d+\.\d+\.\d+$/);
  assert.match(entry.websiteUrl, /^https:\/\//);
  assert.equal(entry.packages, undefined);
  // One remote, the address a template: every variable in it is declared and has to be given.
  assert.equal(entry.remotes.length, 1);
  const [remote] = entry.remotes;
  assert.equal(remote.type, 'streamable-http');
  assert.equal(remote.url, 'https://{host}/mcp');
  for (const [, name] of remote.url.matchAll(/\{([^}]+)\}/g)) assert.equal(remote.variables[name]?.isRequired, true, name);
  assert.equal(remote.variables.host.default, undefined);
  // Signing in is found through the OAuth descriptions, so the entry asks for no header or key.
  assert.equal(remote.headers, undefined);

  // The workflow that publishes it runs only when someone starts it.
  const workflow = readFileSync(new URL('../.github/workflows/mcp-registry.yml', import.meta.url), 'utf8');
  const on = /^on:\n((?: .*\n)+)/m.exec(workflow)[1];
  assert.equal(on.trim(), 'workflow_dispatch:');
  assert.match(workflow, /id-token: write/);
  assert.match(workflow, /cosign verify-blob/);
});

test('the server card says where to connect, to anyone, and is the same for everyone on a server', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'hale-card-'));
  const accounts = openAccounts({ dataDir, ownerKey: OWNER_KEY });
  const server = createServer(createApp({ accounts, dataDir }));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = (path, { method = 'GET', body, headers = {} } = {}) =>
    fetch(base + path, { method, headers: { ...headers, ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
  try {
    // Two people on one server, each with a key and an agent key of their own.
    const login = await call('/api/login', { method: 'POST', body: { key: OWNER_KEY } });
    const admin = { cookie: login.headers.getSetCookie()[0].split(';')[0] };
    assert.equal((await call('/api/consent', { method: 'POST', body: { consent: true }, headers: admin })).status, 200);
    const invitation = await (await call('/api/admin/invitations', { method: 'POST', body: {}, headers: admin })).json();
    const joined = await (await call('/api/join', { method: 'POST', body: { code: invitation.code, name: 'Anna', consent: true } })).json();
    const anna = { cookie: (await call('/api/login', { method: 'POST', body: { key: joined.key } })).headers.getSetCookie()[0].split(';')[0] };
    const agentKey = (await (await call('/api/tokens', { method: 'POST', body: { scope: 'read', name: 'Bot' }, headers: anna })).json()).token;
    assert.match(agentKey, /^hale_r_/);

    const res = await call('/mcp/server-card');
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('content-type'), 'application/mcp-server-card+json');
    assert.equal(res.headers.get('access-control-allow-origin'), '*');
    assert.equal(res.headers.get('cache-control'), 'public, max-age=3600');
    const text = await res.text();
    const card = JSON.parse(text);
    assert.equal(card.$schema, 'https://static.modelcontextprotocol.io/schemas/v1/server-card.schema.json');
    assert.equal(card.name, 'io.github.LaurensKersbergen/olna');
    assert.equal(card.version, JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version);
    assert.deepEqual(card.remotes.map((r) => [r.type, r.url]), [['streamable-http', `${base}/mcp`]]);
    assert.ok(card.remotes[0].supportedProtocolVersions.includes('2026-07-28'));
    // Nothing of anyone: the same answer signed out, for the admin, for Anna and for her agent.
    for (const headers of [admin, anna, { authorization: `Bearer ${agentKey}` }]) {
      assert.equal(await (await call('/mcp/server-card', { headers })).text(), text);
    }
    for (const secret of [OWNER_KEY, joined.key, agentKey, admin.cookie.split('=')[1], 'Anna']) assert.ok(!text.includes(secret));
    // Asked again with the tag it got, a client gets nothing new; a browser may ask first.
    const again = await call('/mcp/server-card', { headers: { 'if-none-match': res.headers.get('etag') } });
    assert.equal(again.status, 304);
    const preflight = await call('/mcp/server-card', { method: 'OPTIONS' });
    assert.equal(preflight.status, 204);
    assert.equal(preflight.headers.get('access-control-allow-methods'), 'GET');
    // The address of the card is not an agent link, and the agent links still work.
    assert.equal((await call(`/mcp/${agentKey}`)).status, 200);
    assert.equal((await call('/mcp/server-card', { method: 'POST', body: {} })).status, 401);
  } finally {
    await new Promise((r) => server.close(r));
    accounts.close();
    rmSync(dataDir, { recursive: true, force: true });
  }
});
