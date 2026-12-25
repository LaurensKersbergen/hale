// What the first public launch added: the papers served by the server itself, consent for
// health data with a record of it, and removal that also holds on disk.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { DatabaseSync } from 'node:sqlite';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openAccounts } from '../src/accounts.js';
import { createApp } from '../src/app.js';
import { eraseData, exportLines } from '../src/archive.js';
import { createAuth } from '../src/auth.js';
import { SCHEMA_VERSION, UPGRADE_COPY_DAYS, openDb, removeUpgradeCopy, upgradeCopy } from '../src/db.js';
import { healthReport } from '../src/health.js';
import { ingest } from '../src/ingest.js';
import { createLegal, legalHtml, openDecisions, privacyVersionOf } from '../src/legal.js';
import { renderMarkdown, stripComments } from '../src/markdown.js';
import { PROVIDER } from '../src/providers/google-health.js';
import { replay } from '../src/replay.js';
import { applyRetention, forgetSource, setRetention } from '../src/retention.js';
import { startScheduler, upkeep } from '../src/scheduler.js';
import { createSecrets } from '../src/secrets.js';

const OWNER_KEY = 'test-owner-key-0123456789';
const DOCS = new URL('../docs/', import.meta.url);

async function serve(app) {
  const server = createServer(app);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = async (path, { method = 'GET', body, headers = {} } = {}) => {
    const res = await fetch(base + path, {
      method,
      headers: { ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...headers },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    const isJson = (res.headers.get('content-type') || '').startsWith('application/json');
    return { status: res.status, headers: res.headers, text, json: text && isJson ? JSON.parse(text) : null };
  };
  const signIn = async (key) => {
    const login = await call('/api/login', { method: 'POST', body: { key } });
    assert.equal(login.status, 200);
    const cookie = login.headers.get('set-cookie').split(';')[0];
    const as = (path, opts = {}) => call(path, { ...opts, headers: { ...opts.headers, cookie } });
    as.cookie = cookie;
    return as;
  };
  return { base, call, signIn, stop: () => new Promise((r) => server.close(r)) };
}

// A server with several people on a data folder of its own.
async function several(options = {}) {
  const dataDir = mkdtempSync(join(tmpdir(), 'hale-launch-'));
  const accounts = openAccounts({ dataDir, ownerKey: OWNER_KEY });
  const app = createApp({ accounts, dataDir, ...options });
  const s = await serve(app);
  const admin = await s.signIn(OWNER_KEY);
  const invite = async () => (await admin('/api/admin/invitations', { method: 'POST', body: {} })).json.code;
  const close = async () => {
    await s.stop();
    accounts.close();
    rmSync(dataDir, { recursive: true, force: true });
  };
  return { ...s, app, dataDir, accounts, admin, invite, close };
}

// A server for one person, the way an install of one is.
async function one(options = {}) {
  const db = openDb(':memory:');
  const s = await serve(createApp({ db, auth: createAuth(db, OWNER_KEY), ...options }));
  return { ...s, db, owner: await s.signIn(OWNER_KEY), close: s.stop };
}

// Every tag in a piece of HTML, by name.
const tagsIn = (html) => [...html.matchAll(/<\/?([a-zA-Z][a-zA-Z0-9]*)/g)].map((m) => m[1].toLowerCase());
const hrefsIn = (html) => [...html.matchAll(/href="([^"]*)"/g)].map((m) => m[1]);

// ------------------------------------------------------------------ the renderer

const HOSTILE = `# Title <script>alert(1)</script>

A paragraph with <script src="https://evil.example/x.js"></script> and <img src=x onerror="alert(2)"> in it.

[click me](javascript:alert(3)) and [me too](JAVASCRIPT:alert(4)) and [data](data:text/html,<script>alert(5)</script>)
and [vbs](vbscript:x) and [relative](../../etc/passwd) and [good](https://example.com/a?b=1&c=2) and [plain](http://example.org).

<a href="javascript:alert(6)">raw link</a> <iframe src="https://evil.example"></iframe> <style>body{display:none}</style>

- item with <b onmouseover="alert(7)">bold</b>
- \`code with <script>alert(8)</script>\`
- [broken"quote](https://example.com/"onmouseover="alert(9))

1. first
2. second <svg onload=alert(10)>

| Head <script>x</script> | Two |
| --- | --- |
| cell <img src=x> | [x](javascript:alert(11)) |

\`\`\`
<script>alert(12)</script>
\`\`\`

<https://example.com/auto> and <javascript:alert(13)> and <!-- a note --> **bold <u>u</u>** *em <i>i</i>*

[DECISION: something the owner still has to write]
`;

test('the renderer never emits a tag or an address that comes from the Markdown', () => {
  const html = renderMarkdown(HOSTILE);
  const allowed = new Set(['h1', 'p', 'a', 'ul', 'ol', 'li', 'code', 'pre', 'strong', 'em', 'div', 'table', 'thead', 'tbody', 'tr', 'th', 'td']);
  const tags = tagsIn(html);
  for (const tag of tags) assert.ok(allowed.has(tag), `unexpected tag <${tag}>`);
  for (const never of ['script', 'img', 'iframe', 'style', 'svg', 'b', 'u', 'i']) assert.ok(!tags.includes(never), `<${never}> got through`);
  // What was a tag in the file is still there, as text.
  assert.match(html, /&#60;script&#62;alert\(1\)&#60;\/script&#62;/);
  assert.match(html, /&#60;img src=x onerror=&#34;alert\(2\)&#34;&#62;/);
  // No attribute but the ones written out in the renderer, so no handler either.
  const attributes = [...html.matchAll(/<[a-zA-Z][^>]*?\s([a-zA-Z-]+)=/g)].map((m) => m[1]);
  for (const name of attributes) assert.ok(['href', 'rel', 'class'].includes(name), `unexpected attribute ${name}`);
  assert.doesNotMatch(html, /<[^>]*\son[a-z]+=/i);
  // Only http and https addresses become links.
  const hrefs = hrefsIn(html);
  assert.deepEqual(hrefs, ['https://example.com/a?b=1&#38;c=2', 'http://example.org', 'https://example.com/auto']);
  assert.doesNotMatch(html, /href="(?!https?:\/\/)/i);
  // The text of a refused link stays; its address does not become one.
  assert.match(html, /click me/);
  assert.match(html, /raw link/);
  // A comment is a note for the editor of the file and is left out.
  assert.doesNotMatch(html, /a note/);
  // What it does know.
  assert.match(html, /<ul><li>item with/);
  assert.match(html, /<ol><li>first<\/li><li>second/);
  assert.match(html, /<pre><code>&#60;script&#62;alert\(12\)&#60;\/script&#62;<\/code><\/pre>/);
  assert.match(html, /<strong>bold &#60;u&#62;u&#60;\/u&#62;<\/strong>/);
  assert.match(html, /<th>Two<\/th>/);
});

test('a link between the pages points at this server, and nothing else on disk is reachable', () => {
  const linkFor = (href) => ({ 'security.md': '/security' })[href] || null;
  const html = renderMarkdown('[a](security.md) [b](../LICENSE) [c](//evil.example) [d](/api/export) [e](security.md"onclick="x)', { linkFor });
  assert.deepEqual(hrefsIn(html), ['/security']);
  // A resolver that answers something odd is not believed.
  assert.deepEqual(hrefsIn(renderMarkdown('[a](x)', { linkFor: () => 'javascript:alert(1)' })), []);
  assert.deepEqual(hrefsIn(renderMarkdown('[a](x)', { linkFor: () => '//evil.example' })), []);
});

test('a page with an open decision says it is a draft, and a finished one does not', () => {
  const draft = legalHtml('# Privacy\n\nRun by [DECISION: legal name].\n', 'Privacy statement');
  assert.match(draft, /Draft: not final/);
  const final = legalHtml('# Privacy\n\nRun by Example B.V.\n', 'Privacy statement');
  assert.doesNotMatch(final, /Draft: not final/);
  assert.equal(openDecisions('a [DECISION: x] b [DECISION: y]'), 2);
  assert.equal(privacyVersionOf('# P\n\nVersion: 2027-01\n\ntext'), '2027-01');
  assert.equal(privacyVersionOf('# P\n\ntext'), 'unversioned');
  // The title of the browser tab is text as well.
  assert.match(legalHtml('# A <script>alert(1)</script>\n', 'x'), /<title>A &#60;script&#62;alert\(1\)&#60;\/script&#62; · Olna<\/title>/);
});

// ------------------------------------------------------------------ the pages

test('/privacy, /terms and /security are served by the server itself, to anyone', async () => {
  const s = await one();
  try {
    for (const [path, file, title] of [['/privacy', 'privacy.md', 'Privacy statement'], ['/terms', 'terms.md', 'Terms of use'], ['/security', 'security.md', 'Security']]) {
      const res = await s.call(path);
      assert.equal(res.status, 200, path);
      assert.match(res.headers.get('content-type'), /^text\/html; charset=utf-8/);
      // The same strict policy as the rest: no script, no inline style, nothing from elsewhere.
      assert.match(res.headers.get('content-security-policy'), /default-src 'self'; script-src 'self'; style-src 'self'/);
      assert.ok(res.text.includes(`<h1>${title}</h1>`), path);
      assert.doesNotMatch(res.text, /<script|<style|\sstyle=|\son[a-z]+=/i);
      for (const href of hrefsIn(res.text)) assert.match(href, /^(https?:\/\/|\/(privacy|terms|security|icon\.svg|style\.css|brand\.css|tokens\.css)?$)/, `${path}: ${href}`);
      // The banner is there for exactly as long as the owner has decisions left in the file.
      const open = openDecisions(readFileSync(new URL(file, DOCS), 'utf8'));
      assert.equal(res.text.includes('Draft: not final'), open > 0, path);
      // Notes for the release are not shown to readers.
      assert.doesNotMatch(res.text, /verify at release/);
    }
    // The pages link to each other.
    assert.ok(hrefsIn((await s.call('/privacy')).text).includes('/security'));
    assert.equal((await s.call('/privacy', { method: 'POST', body: {} })).status, 404);
    assert.equal((await s.call('/privacy.md')).status, 404);
    assert.equal((await s.call('/docs/privacy.md')).status, 404);
  } finally {
    await s.close();
  }
});

test('a hostile file is served as text: a script tag and a javascript: link do nothing', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'hale-papers-'));
  writeFileSync(join(dir, 'privacy.md'), HOSTILE);
  writeFileSync(join(dir, 'terms.md'), '# Terms\n\nFinal text. See [privacy](privacy.md) and [security](security.md).\n');
  const s = await one({ legal: createLegal({ dir }) });
  try {
    const res = await s.call('/privacy');
    assert.equal(res.status, 200);
    const body = res.text.slice(res.text.indexOf('<main'));
    for (const never of ['script', 'img', 'iframe', 'style', 'svg']) assert.ok(!tagsIn(body).includes(never), `<${never}> got through`);
    assert.doesNotMatch(res.text, /href="\s*(javascript|data|vbscript):/i);
    assert.doesNotMatch(res.text, /<[^>]*\son[a-z]+=/i);
    assert.match(res.text, /Draft: not final/);
    const terms = await s.call('/terms');
    assert.doesNotMatch(terms.text, /Draft: not final/);
    assert.deepEqual(hrefsIn(terms.text.slice(terms.text.indexOf('<h1>'))), ['/privacy', '/security']);
    // A page whose file is not there is not found, and the others go on.
    assert.equal((await s.call('/security')).status, 404);
    // A changed file is shown as changed.
    writeFileSync(join(dir, 'terms.md'), '# Terms\n\nNew text with [DECISION: one thing].\n');
    assert.match((await s.call('/terms')).text, /Draft: not final/);
  } finally {
    await s.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

// ------------------------------------------------------------------ consent

test('joining needs the tick for health data, and the server keeps when and for which version', async () => {
  const s = await several();
  try {
    const code = await s.invite();
    const version = privacyVersionOf(readFileSync(new URL('privacy.md', DOCS), 'utf8'));
    // Without the tick, and with anything that is not exactly true, nobody joins.
    for (const consent of [undefined, false, null, 'true', 1, 'yes', {}]) {
      const refused = await s.call('/api/join', { method: 'POST', body: { code, name: 'Mila', ...(consent === undefined ? {} : { consent }) } });
      assert.equal(refused.status, 400, JSON.stringify(consent));
      assert.match(refused.json.error, /only with your consent/);
      assert.equal(refused.json.key, undefined);
    }
    assert.equal((await s.admin('/api/admin/users')).json.users.length, 1, 'nobody was made');
    // The refusals did not use the code up.
    const before = Math.floor(Date.now() / 1000);
    const joined = await s.call('/api/join', { method: 'POST', body: { code, name: 'Mila', consent: true } });
    assert.equal(joined.status, 201);
    const mila = await s.signIn(joined.json.key);
    const me = (await mila('/api/me')).json;
    assert.deepEqual({ name: me.name, role: me.role }, { name: 'Mila', role: 'member' });
    assert.equal(me.consent.version, version);
    assert.equal(me.consent.current_version, version);
    assert.equal(me.consent.needed, false);
    assert.ok(me.consent.given_at >= before && me.consent.given_at <= before + 5);
    // The record is in the list of people on disk.
    const sys = new DatabaseSync(join(s.dataDir, 'system.db'), { readOnly: true });
    const row = sys.prepare("SELECT consent_at, consent_version FROM users WHERE name = 'Mila'").get();
    sys.close();
    assert.deepEqual({ ...row }, { consent_at: me.consent.given_at, consent_version: version });
    // A wrong code is still told apart from a missing tick, and still counted.
    assert.equal((await s.call('/api/join', { method: 'POST', body: { code: 'AAAAA-AAAAA-AAAAA-AAAAA', name: 'Eve' } })).status, 401);
  } finally {
    await s.close();
  }
});

test('the admin of an existing server is asked once, as soon as they are not alone', async () => {
  const s = await several();
  try {
    // Alone on a server that is not hosted: not asked.
    assert.deepEqual((await s.admin('/api/me')).json.consent, { given_at: null, version: null, current_version: (await s.admin('/api/me')).json.consent.current_version, needed: false });
    const joined = (await s.call('/api/join', { method: 'POST', body: { code: await s.invite(), name: 'Mila', consent: true } })).json;
    // Now there are two.
    assert.equal((await s.admin('/api/me')).json.consent.needed, true);
    assert.equal((await s.admin('/api/consent', { method: 'POST', body: {} })).status, 400);
    assert.equal((await s.admin('/api/consent', { method: 'POST', body: { consent: 'true' } })).status, 400);
    assert.equal((await s.admin('/api/me')).json.consent.needed, true);
    assert.equal((await s.call('/api/consent', { method: 'POST', body: { consent: true } })).status, 401, 'not without signing in');
    const given = await s.admin('/api/consent', { method: 'POST', body: { consent: true } });
    assert.equal(given.status, 200);
    assert.equal(given.json.consent.needed, false);
    const first = (await s.admin('/api/me')).json.consent;
    assert.equal(first.needed, false);
    assert.equal(typeof first.given_at, 'number');
    assert.equal(first.version, first.current_version);
    // Asking again changes nothing: the record is of the first time.
    await s.admin('/api/consent', { method: 'POST', body: { consent: true } });
    assert.deepEqual((await s.admin('/api/me')).json.consent, first);

    // A member from before consent was recorded is asked as well, and only for themselves.
    const sys = new DatabaseSync(join(s.dataDir, 'system.db'));
    sys.prepare("UPDATE users SET consent_at = NULL, consent_version = NULL WHERE name = 'Mila'").run();
    sys.close();
    const mila = await s.signIn(joined.key);
    assert.equal((await mila('/api/me')).json.consent.needed, true);
    assert.equal((await mila('/api/consent', { method: 'POST', body: { consent: true } })).json.consent.needed, false);
    assert.deepEqual((await s.admin('/api/me')).json.consent, first);
  } finally {
    await s.close();
  }
});

test('a list of people from before 3.0 gets the columns for consent, and nobody loses their account', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'hale-launch-old-'));
  try {
    const old = new DatabaseSync(join(dataDir, 'system.db'));
    old.exec(`CREATE TABLE users (id INTEGER PRIMARY KEY AUTOINCREMENT, slug TEXT NOT NULL UNIQUE, name TEXT NOT NULL, role TEXT NOT NULL CHECK (role IN ('admin', 'member')), key_hash TEXT UNIQUE, created INTEGER NOT NULL, removed INTEGER);
      INSERT INTO users (slug, name, role, created) VALUES ('default', 'Admin', 'admin', 1);
      INSERT INTO users (slug, name, role, key_hash, created) VALUES ('u0123456789ab', 'Old Member', 'member', 'x', 2);`);
    old.close();
    const accounts = openAccounts({ dataDir, ownerKey: OWNER_KEY });
    const s = await serve(createApp({ accounts, dataDir }));
    try {
      const admin = await s.signIn(OWNER_KEY);
      assert.deepEqual((await admin('/api/admin/users')).json.users.map((u) => u.name), ['Admin', 'Old Member']);
      assert.equal((await admin('/api/me')).json.consent.needed, true);
    } finally {
      await s.stop();
      accounts.close();
    }
  } finally {
    rmSync(dataDir, { recursive: true, force: true });
  }
});

test('an install of one is not asked, unless it is run as a hosted service', async () => {
  const home = await one();
  try {
    const me = (await home.owner('/api/me')).json;
    assert.deepEqual({ name: me.name, role: me.role, needed: me.consent.needed, given_at: me.consent.given_at }, { name: 'Owner', role: 'admin', needed: false, given_at: null });
    const health = (await home.owner('/api/health')).json;
    assert.equal(health.privacy, undefined);
    assert.ok(!health.problems.some((p) => /privacy statement/.test(p)));
  } finally {
    await home.close();
  }

  const dir = mkdtempSync(join(tmpdir(), 'hale-papers-'));
  writeFileSync(join(dir, 'privacy.md'), '# Privacy\n\nVersion: 7\n\nRun by [DECISION: legal name], at [DECISION: address].\n');
  const hosted = await one({ hosted: true, legal: createLegal({ dir }) });
  try {
    assert.deepEqual((await hosted.owner('/api/me')).json.consent, { given_at: null, version: null, current_version: '7', needed: true });
    // While the statement has open decisions, the admin of a hosted server is told.
    let health = (await hosted.owner('/api/health')).json;
    assert.equal(health.ok, false);
    assert.deepEqual(health.privacy, { version: '7', open_decisions: 2 });
    assert.equal(health.problems.filter((p) => /privacy statement still has open decisions/.test(p)).length, 1);
    // Consent is recorded against the version on the page, and stays with the first one.
    assert.equal((await hosted.owner('/api/consent', { method: 'POST', body: { consent: true } })).status, 200);
    writeFileSync(join(dir, 'privacy.md'), '# Privacy\n\nVersion: 8\n\nRun by Example B.V.\n');
    const consent = (await hosted.owner('/api/me')).json.consent;
    assert.deepEqual({ version: consent.version, current_version: consent.current_version, needed: consent.needed }, { version: '7', current_version: '8', needed: false });
    assert.deepEqual(hosted.db.getSetting('consent'), { at: consent.given_at, version: '7' });
    // Once every decision is filled in, the problem is gone.
    health = (await hosted.owner('/api/health')).json;
    assert.deepEqual(health.privacy, { version: '8', open_decisions: 0 });
    assert.ok(!health.problems.some((p) => /privacy statement/.test(p)));
  } finally {
    await hosted.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('on a hosted server a member does not hear about the papers, and the admin does', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'hale-papers-'));
  // Mila joins while the statement is finished. After that the owner opens a decision again.
  writeFileSync(join(dir, 'privacy.md'), '# Privacy\n\nVersion: 3\n\nFinished.\n');
  const s = await several({ hosted: true, legal: createLegal({ dir }) });
  try {
    assert.equal((await s.admin('/api/me')).json.consent.needed, true, 'hosted: asked even when alone');
    const joined = (await s.call('/api/join', { method: 'POST', body: { code: await s.invite(), name: 'Mila', consent: true, email: 'mila@example.com' } })).json;
    const mila = await s.signIn(joined.key);
    assert.equal((await mila('/api/me')).json.consent.version, '3');
    writeFileSync(join(dir, 'privacy.md'), '# Privacy\n\nVersion: 3\n\n[DECISION: everything]\n');
    const theirs = (await mila('/api/health')).json;
    assert.equal(theirs.privacy, undefined);
    assert.ok(!theirs.problems.some((p) => /privacy statement/.test(p)));
    assert.ok((await s.admin('/api/health')).json.problems.some((p) => /privacy statement still has open decisions/.test(p)));
  } finally {
    await s.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

// ------------------------------------------------------------------ removed means removed

const NOW = Date.UTC(2026, 11, 4, 8) / 1000;
const SECRET_NAME = 'Zebrafinch-Watch-7731';
const payload = () => ({
  samples: Array.from({ length: 400 }, (_, i) => ({ metric: 'heart_rate', start: new Date((NOW - i * 60) * 1000).toISOString(), value: 60 + (i % 9), source: SECRET_NAME })),
});
const filesHold = (dir, text) => readdirSync(dir).filter((name) => readFileSync(join(dir, name)).includes(text));

test('deleted health data is overwritten in the file, not only marked as free', () => {
  const dir = mkdtempSync(join(tmpdir(), 'hale-wipe-'));
  try {
    const file = join(dir, 'hale.db');
    const db = openDb(file);
    assert.equal(db.raw.prepare('PRAGMA secure_delete').get().secure_delete, 1);
    ingest(db, payload(), { now: NOW, provider: 'iPhone' });
    db.raw.exec('PRAGMA wal_checkpoint(TRUNCATE)');
    assert.deepEqual(filesHold(dir, SECRET_NAME), ['hale.db'], 'the name of the watch is in the file while the data is there');
    eraseData(db);
    assert.equal(db.get('SELECT COUNT(*) AS n FROM samples').n, 0);
    // Not in the database file, and not in the log next to it, while the server still runs.
    assert.deepEqual(filesHold(dir, SECRET_NAME), []);
    db.close();
    assert.deepEqual(filesHold(dir, SECRET_NAME), []);
    // It is asked for on every connection, so also after a restart.
    const again = openDb(file);
    assert.equal(again.raw.prepare('PRAGMA secure_delete').get().secure_delete, 1);
    again.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// A database as version 1 left it, so that opening it makes a copy first.
function oldDatabase(file) {
  const old = new DatabaseSync(file);
  old.exec(`
    CREATE TABLE samples (metric TEXT NOT NULL, start INTEGER NOT NULL, end INTEGER NOT NULL, tz INTEGER NOT NULL, day TEXT NOT NULL, value REAL NOT NULL, source TEXT NOT NULL DEFAULT '', prio INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (metric, start, end, source)) WITHOUT ROWID;
    INSERT INTO samples VALUES ('steps', 1796367600, 1796371200, 60, '2026-12-04', 900, '${SECRET_NAME}', 1);
  `);
  old.close();
}
const age = (file, days) => {
  const then = Date.now() / 1000 - days * 86400;
  utimesSync(file, then, then);
};

test('the copy from before an upgrade is reported while it exists and goes after 14 days', () => {
  const dir = mkdtempSync(join(tmpdir(), 'hale-copy-'));
  try {
    assert.equal(UPGRADE_COPY_DAYS, 14);
    const file = join(dir, 'hale.db');
    const copy = `${file}.before-upgrade`;
    oldDatabase(file);
    let db = openDb(file);
    assert.equal(db.copiedTo, copy);
    assert.equal(db.getSetting('schema_version'), SCHEMA_VERSION);

    // The health report names it, with the day it goes, and does not call it a problem.
    // The database wrote down when it was upgraded. The copy goes 14 days after that and
    // after the date on the file, whichever is later.
    const upgraded = db.getSetting('upgraded_at');
    assert.ok(Math.abs(upgraded - Date.now() / 1000) < 5);
    let report = healthReport({ db, dataDir: dir, file, version: 'x' });
    assert.equal(report.upgrade_copy.remove_after, Math.max(report.upgrade_copy.made, upgraded) + 14 * 86400);
    assert.ok(report.upgrade_copy.bytes > 0);
    assert.ok(!report.problems.some((p) => /copy|upgrade/i.test(p)));

    // Thirteen days old: it stays, at the daily round and when the database is opened.
    age(copy, 13);
    upkeep(db, () => ({ finished: Promise.resolve() }));
    db.close();
    db = openDb(file);
    assert.equal(db.copiedTo, null);
    assert.equal(existsSync(copy), true);

    // A file dated fifteen days ago is not enough: the upgrade itself was a moment ago.
    // A date on a file can be wrong, after a restore or a clock that jumped.
    age(copy, 15);
    upkeep(db, () => ({ finished: Promise.resolve() }));
    assert.equal(existsSync(copy), true, 'the date on the file alone does not remove the copy');
    assert.equal(removeUpgradeCopy(file, { upgradedAt: upgraded }), false);
    db.close();
    db = openDb(file);
    assert.equal(existsSync(copy), true, 'nor does opening the database');
    // The other way round does not remove it either: an upgrade long ago, a file from today.
    db.setSetting('upgraded_at', upgraded - 15 * 86400);
    age(copy, 0);
    upkeep(db, () => ({ finished: Promise.resolve() }));
    assert.equal(existsSync(copy), true, 'the recorded time alone does not remove the copy');

    // Both fifteen days old: the daily round takes it away.
    age(copy, 15);
    upkeep(db, () => ({ finished: Promise.resolve() }));
    assert.equal(existsSync(copy), false);
    report = healthReport({ db, dataDir: dir, file, version: 'x' });
    assert.equal(report.upgrade_copy, undefined);
    assert.equal(upgradeCopy(file), null);
    db.close();

    // And so does opening the database, for a server that is restarted every night.
    writeFileSync(copy, 'old');
    age(copy, 15);
    openDb(file).close();
    assert.equal(existsSync(copy), false);
    assert.equal(removeUpgradeCopy(file), false, 'nothing left to remove');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('deleting all health data takes the copy from before the upgrade with it', () => {
  const dir = mkdtempSync(join(tmpdir(), 'hale-copy-'));
  try {
    const file = join(dir, 'hale.db');
    oldDatabase(file);
    const db = openDb(file);
    assert.deepEqual(filesHold(dir, SECRET_NAME).includes('hale.db.before-upgrade'), true);
    eraseData(db);
    assert.equal(existsSync(`${file}.before-upgrade`), false);
    assert.deepEqual(filesHold(dir, SECRET_NAME), []);
    db.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('removing an account removes the copy from before an upgrade as well', async () => {
  const s = await several();
  try {
    const joined = (await s.call('/api/join', { method: 'POST', body: { code: await s.invite(), name: 'Mila', consent: true } })).json;
    const mila = await s.signIn(joined.key);
    const slug = readdirSync(join(s.dataDir, 'users'))[0];
    const folder = join(s.dataDir, 'users', slug);
    writeFileSync(join(folder, 'hale.db.before-upgrade'), `a copy that holds ${SECRET_NAME}`);
    // Their own health report says the copy is there. The admin's does not: it is not theirs.
    assert.equal(typeof (await mila('/api/health')).json.upgrade_copy.remove_after, 'number');
    assert.equal((await s.admin('/api/health')).json.upgrade_copy, undefined);
    assert.equal((await mila('/api/account', { method: 'DELETE', body: { key: joined.key } })).status, 200);
    assert.equal(existsSync(folder), false);
  } finally {
    await s.close();
  }
});

// ------------------------------------------------------------------ consent, kept by the server

const bearer = (token) => ({ authorization: `Bearer ${token}` });
// A finished privacy statement in a folder of its own, for a server that is run as a service.
function finishedPapers(version = '5') {
  const dir = mkdtempSync(join(tmpdir(), 'hale-papers-'));
  writeFileSync(join(dir, 'privacy.md'), `# Privacy\n\nVersion: ${version}\n\nFinished.\n`);
  return dir;
}
// Takes away the record of consent, as it is for someone who was here before 3.0.
function forgetConsent(dataDir, name) {
  const sys = new DatabaseSync(join(dataDir, 'system.db'));
  sys.prepare('UPDATE users SET consent_at = NULL, consent_version = NULL WHERE name = ?').run(name);
  sys.close();
}
// One hour of steps. Each value gets an hour of its own, so two of them are two readings.
const steps = (value, id) => {
  const start = Math.floor(Date.now() / 3600_000) * 3600_000 - (2 + (value % 20)) * 3600_000;
  return { samples: [{ id, metric: 'steps', start: new Date(start).toISOString(), end: new Date(start + 3600_000).toISOString(), value, source: 'Watch' }] };
};

test('without consent the server stores, fetches and shows nothing for a person, and they can still take their data out and leave', async () => {
  const dir = finishedPapers();
  const secrets = createSecrets({ current: 'm'.repeat(40) });
  const s = await several({ hosted: true, legal: createLegal({ dir }), secrets });
  try {
    const join = async (name) => {
      const joined = (await s.call('/api/join', { method: 'POST', body: { code: await s.invite(), name, consent: true, email: 'mila@example.com' } })).json;
      const as = await s.signIn(joined.key);
      const id = (await s.admin('/api/admin/users')).json.users.find((u) => u.name === name).id;
      return { as, key: joined.key, id };
    };
    const mila = await join('Mila');
    const noor = await join('Noor');
    // What Mila set up while her consent stood: a phone, an agent, a pairing code, a reading.
    const send = (await mila.as('/api/tokens', { method: 'POST', body: { scope: 'write', name: 'iPhone' } })).json;
    const read = (await mila.as('/api/tokens', { method: 'POST', body: { scope: 'read', name: 'Agent' } })).json;
    const pairing = (await mila.as('/api/pairing', { method: 'POST', body: {} })).json;
    assert.equal((await s.call('/ingest', { method: 'POST', body: steps(4411, 'a'), headers: bearer(send.token) })).status, 200);
    const readings = () => {
      const handle = s.accounts.acquireById(mila.id);
      try {
        return handle.db.get('SELECT COUNT(*) AS n FROM samples').n;
      } finally {
        handle.release();
      }
    };
    assert.equal(readings(), 1);
    for (const person of [mila, noor]) {
      const handle = s.accounts.acquireById(person.id);
      handle.db.run("INSERT INTO connections (provider, account, status, secret, scopes, cursor, connected) VALUES (?, ?, 'active', ?, '', '{}', 1)", PROVIDER, `${person.id}@example.com`, secrets.seal({ refresh_token: 'x' }));
      handle.release();
    }

    forgetConsent(s.dataDir, 'Mila');
    assert.equal((await mila.as('/api/me')).json.consent.needed, true);
    const refused = async (res, what) => {
      const answer = await res;
      assert.equal(answer.status, 403, what);
      assert.match(answer.json?.error ?? answer.text, /only with consent, and this person has not given it yet/, what);
    };

    // A source is refused, with a status the phone app treats as "try again later": on 401 it
    // would give up its pairing. Nothing is stored.
    await refused(s.call('/ingest', { method: 'POST', body: steps(4412, 'b'), headers: bearer(send.token) }), 'send key');
    await refused(s.call(`/ingest/${send.token}`, { method: 'POST', body: steps(4413, 'c') }), 'send link');
    await refused(mila.as('/api/ingest', { method: 'POST', body: steps(4414, 'd') }), 'upload on the page');
    await refused(s.call('/api/pair', { method: 'POST', body: { code: pairing.code, name: 'iPhone 2' } }), 'pairing');
    assert.equal(readings(), 1);

    // Every read: REST and MCP with an agent key, the page, and the screen that approves an agent.
    for (const path of ['/api/briefing', '/api/metrics?days=7', '/api/workouts', '/api/readings?metrics=steps&days=7', '/api/sleep', '/api/events', '/api/sources', '/api/metric-types', '/api/workouts/stats']) {
      await refused(s.call(path, { headers: bearer(read.token) }), path);
    }
    await refused(s.call('/mcp', { method: 'POST', body: { jsonrpc: '2.0', id: 1, method: 'tools/list' }, headers: bearer(read.token) }), 'MCP');
    await refused(s.call('/mcp', { headers: bearer(read.token) }), 'the briefing as text');
    await refused(s.call(`/mcp/${read.token}`), 'agent link');
    for (const path of ['/api/status', '/api/briefing', '/api/sync-runs', '/api/raw', '/api/jobs', '/api/providers', '/api/health', '/api/profile', '/api/priorities']) await refused(mila.as(path), path);
    await refused(mila.as('/api/oauth/consent', { method: 'POST', body: { query: '?client_id=x' } }), 'approving an agent');

    // Nothing new is set up either.
    await refused(mila.as('/api/tokens', { method: 'POST', body: { scope: 'read', name: 'More' } }), 'making a key');
    await refused(mila.as('/api/pairing', { method: 'POST', body: {} }), 'making a pairing code');
    await refused(mila.as(`/api/providers/${PROVIDER}/connect`, { method: 'POST', body: {} }), 'connecting Fitbit');
    await refused(mila.as(`/api/providers/${PROVIDER}/sync`, { method: 'POST', body: {} }), 'fetching now');
    // A page for a person, so it says the same in plain words.
    const link = await mila.as(`/api/providers/${PROVIDER}/start`);
    assert.equal(link.status, 403);
    assert.match(link.text, /Olna first needs your permission to keep your health data/);
    await refused(mila.as('/api/replay', { method: 'POST', body: {} }), 'replay');

    // The hourly round skips her and fetches for Noor, who agreed.
    const fetched = [];
    const scheduler = startScheduler({ people: s.accounts, secrets, allowed: (user) => !s.app.consentNeeded(user), log: () => {}, sync: async ({ db }) => (fetched.push(db.get('SELECT account FROM connections').account), { ok: true }) });
    try {
      await scheduler.tick();
      assert.deepEqual(fetched, [`${noor.id}@example.com`]);

      // What stays open: who you are, your data on the way out.
      assert.equal((await mila.as('/api/me')).status, 200);
      const exported = await fetch(`${s.base}/api/export`, { headers: { cookie: mila.as.cookie } });
      assert.equal(exported.status, 200);
      assert.match(gunzipSync(Buffer.from(await exported.arrayBuffer())).toString('utf8'), /"value":4411/);
      assert.equal((await mila.as('/api/backup')).status, 200);
      // Nobody else is held up, and the admin still runs the server.
      assert.equal((await noor.as('/api/briefing')).status, 200);
      assert.equal((await s.admin('/api/admin/users')).status, 200);
      assert.equal((await s.admin('/api/health')).status, 200);

      // She agrees: everything works again, the pairing code included.
      assert.equal((await mila.as('/api/consent', { method: 'POST', body: { consent: true } })).status, 200);
      assert.equal((await s.call('/ingest', { method: 'POST', body: steps(4412, 'b'), headers: bearer(send.token) })).status, 200);
      assert.equal(readings(), 2);
      assert.equal((await s.call('/api/briefing', { headers: bearer(read.token) })).status, 200);
      assert.equal((await s.call('/api/pair', { method: 'POST', body: { code: pairing.code, name: 'iPhone 2' } })).status, 200);
      fetched.length = 0;
      await scheduler.tick();
      assert.deepEqual(fetched, [`${mila.id}@example.com`, `${noor.id}@example.com`]);
    } finally {
      scheduler.stop();
    }

    // Someone who does not agree can remove what is there and leave.
    forgetConsent(s.dataDir, 'Mila');
    await refused(mila.as('/api/status'), 'asked again');
    const keys = (await s.accounts.acquireById(mila.id)).auth.listTokens();
    assert.equal((await mila.as(`/api/tokens/${keys[0].id}`, { method: 'DELETE' })).status, 200);
    assert.equal((await mila.as(`/api/providers/${PROVIDER}`, { method: 'DELETE' })).status, 200);
    assert.equal((await mila.as('/api/sources/data', { method: 'DELETE', body: { provider: 'iPhone' } })).status, 200);
    assert.equal((await mila.as('/api/data', { method: 'DELETE', body: {} })).status, 200);
    assert.equal(readings(), 0);
    assert.equal((await mila.as('/api/account', { method: 'DELETE', body: { key: mila.key } })).status, 200);
    assert.equal((await s.admin('/api/admin/users')).json.users.some((u) => u.name === 'Mila'), false);
  } finally {
    await s.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a hosted install of one refuses the phone and the agent until the owner has agreed', async () => {
  const dir = finishedPapers();
  const db = openDb(':memory:');
  const auth = createAuth(db, OWNER_KEY);
  // Keys from before the server was run as a service.
  const send = auth.createToken('iPhone', 'write').token;
  const read = auth.createToken('Agent', 'read').token;
  const s = await serve(createApp({ db, auth, hosted: true, legal: createLegal({ dir }) }));
  try {
    const owner = await s.signIn(OWNER_KEY);
    const sent = await s.call('/ingest', { method: 'POST', body: steps(77, 'a'), headers: bearer(send) });
    assert.equal(sent.status, 403);
    assert.match(sent.json.error, /keeps its data and can send it again/);
    assert.equal(db.get('SELECT COUNT(*) AS n FROM samples').n, 0);
    assert.equal(db.get('SELECT COUNT(*) AS n FROM raw').n, 0, 'the payload is not kept either');
    assert.equal((await s.call('/api/briefing', { headers: bearer(read) })).status, 403);
    assert.equal((await s.call('/mcp', { method: 'POST', body: { jsonrpc: '2.0', id: 1, method: 'tools/list' }, headers: bearer(read) })).status, 403);
    assert.equal((await owner('/api/status')).status, 403);
    assert.equal((await owner('/api/export')).status, 200);
    assert.equal((await owner('/api/health')).status, 200, 'whoever runs the server sees how it is doing');
    const pairing = auth.createPairing();
    assert.equal((await s.call('/api/pair', { method: 'POST', body: { code: pairing.code, name: 'iPhone' } })).status, 403);
    assert.equal((await owner('/api/consent', { method: 'POST', body: { consent: true } })).status, 200);
    assert.equal((await s.call('/ingest', { method: 'POST', body: steps(77, 'a'), headers: bearer(send) })).status, 200);
    assert.equal((await s.call('/api/briefing', { headers: bearer(read) })).status, 200);
    assert.equal((await s.call('/api/pair', { method: 'POST', body: { code: pairing.code, name: 'iPhone' } })).status, 200);
    // Deleting all health data is not taking consent back: the record stays.
    assert.equal((await owner('/api/data', { method: 'DELETE', body: {} })).status, 200);
    assert.equal((await owner('/api/me')).json.consent.needed, false);
  } finally {
    await s.stop();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a hosted server takes nobody in while its privacy statement is missing, too large or unfinished', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'hale-papers-'));
  const s = await several({ hosted: true, legal: createLegal({ dir, maxBytes: 2000 }) });
  try {
    const code = await s.invite();
    const tryJoin = () => s.call('/api/join', { method: 'POST', body: { code, name: 'Mila', consent: true, email: 'mila@example.com' } });
    const problems = async () => (await s.admin('/api/health')).json.problems.filter((p) => /privacy statement/.test(p));
    // Missing.
    let refused = await tryJoin();
    assert.equal(refused.status, 503);
    assert.match(refused.json.error, /privacy statement is not finished.*Your invitation code was not used/);
    assert.match((await problems())[0], /is missing.*Nobody can join/);
    // Unfinished.
    writeFileSync(join(dir, 'privacy.md'), '# Privacy\n\nVersion: 2\n\nRun by [DECISION: legal name].\n');
    assert.equal((await tryJoin()).status, 503);
    assert.match((await problems())[0], /open decisions \(1\)\. Nobody can join until every \[DECISION\]/);
    // Too large to be a page.
    writeFileSync(join(dir, 'privacy.md'), `# Privacy\n\nVersion: 2\n\n${'word '.repeat(1000)}\n`);
    assert.equal((await tryJoin()).status, 503);
    assert.equal((await s.call('/privacy')).status, 404);
    assert.match((await problems())[0], /too large to serve/);
    assert.equal((await s.admin('/api/admin/users')).json.users.length, 1);
    // Finished: the same code still works, and consent is recorded against a real version.
    writeFileSync(join(dir, 'privacy.md'), '# Privacy\n\nVersion: 2\n\nRun by Example B.V.\n\n<!-- [DECISION: a note that is not shown] -->\n');
    const joined = await tryJoin();
    assert.equal(joined.status, 201);
    assert.deepEqual(await problems(), []);
    const mila = await s.signIn(joined.json.key);
    assert.equal((await mila('/api/me')).json.consent.version, '2');
  } finally {
    await s.close();
    rmSync(dir, { recursive: true, force: true });
  }
  // Not run as a service: joining does not look at the statement.
  const own = await several({ legal: createLegal({ dir: join(tmpdir(), 'hale-no-such-folder') }) });
  try {
    assert.equal((await own.call('/api/join', { method: 'POST', body: { code: await own.invite(), name: 'Mila', consent: true } })).status, 201);
  } finally {
    await own.close();
  }
});

// ------------------------------------------------------------------ removal, also in the log

const walk = (dir) => readdirSync(dir).flatMap((name) => (statSync(join(dir, name)).isDirectory() ? walk(join(dir, name)) : [join(dir, name)]));
const anyFileHolds = (dir, text) => walk(dir).filter((path) => readFileSync(path).includes(text)).map((path) => path.slice(dir.length + 1));
// A unit nobody else uses: it is stored with the reading itself and nowhere else.
const SECRET_UNIT = 'zq-unit-7731';
const marked = (n, at, extra = {}) => ({ samples: Array.from({ length: n }, (_, i) => ({ id: `HK-${i}`, metric: 'heart_rate', start: new Date((at - i * 60) * 1000).toISOString(), value: 60 + (i % 9), unit: SECRET_UNIT, source: 'Watch', ...extra })) });

test('forget, retention and a deletion from the source leave nothing in the write-ahead log while the server runs', () => {
  const dir = mkdtempSync(join(tmpdir(), 'hale-log-'));
  try {
    // Forget.
    let db = openDb(join(dir, 'hale.db'));
    ingest(db, marked(400, NOW), { now: NOW, provider: 'iPhone', raw: false });
    assert.ok(filesHold(dir, SECRET_UNIT).length > 0, 'the unit is on disk while the readings are there');
    forgetSource(db, { provider: 'iPhone' });
    assert.deepEqual(filesHold(dir, SECRET_UNIT), []);
    assert.deepEqual(db.logState(), { pending: false, failed: null });

    // A record the source deleted.
    ingest(db, marked(1, NOW), { now: NOW, provider: 'iPhone', raw: false });
    assert.ok(filesHold(dir, SECRET_UNIT).length > 0);
    assert.equal(ingest(db, { deleted: ['HK-0'] }, { now: NOW + 5, provider: 'iPhone', raw: false }).deleted, 1);
    assert.deepEqual(filesHold(dir, SECRET_UNIT), []);

    // Retention.
    ingest(db, marked(400, NOW - 200 * 86400), { now: NOW, provider: 'iPhone', raw: false });
    assert.ok(filesHold(dir, SECRET_UNIT).length > 0);
    setRetention(db, 30, { confirm: true });
    assert.equal(applyRetention(db, { now: NOW }).removed.samples, 400);
    assert.deepEqual(filesHold(dir, SECRET_UNIT), []);
    db.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a removal during a download empties the log once the download is done, and says so when it cannot', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'hale-busy-'));
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  try {
    const file = join(dir, 'hale.db');
    const db = openDb(file);
    ingest(db, marked(3000, NOW), { now: NOW, provider: 'iPhone', raw: false });
    // An export that is being downloaded: it reads on while the person deletes everything.
    const download = exportLines(db)[Symbol.iterator]();
    for (let i = 0; i < 50; i++) download.next();
    eraseData(db);
    assert.equal(db.get('SELECT COUNT(*) AS n FROM samples').n, 0);
    assert.equal(db.logState().pending, true, 'the log cannot be emptied under a reader, so it is tried again');
    download.return();
    for (let i = 0; i < 40 && db.logState().pending; i++) await wait(50);
    assert.deepEqual(db.logState(), { pending: false, failed: null });
    assert.deepEqual(filesHold(dir, SECRET_UNIT), []);
    assert.equal(healthReport({ db, dataDir: dir, file, version: 'x' }).removal.log_emptied, true);

    // A reader that never ends: after its time the server gives up, says so once in the log,
    // and the health report keeps saying it.
    ingest(db, marked(50, NOW), { now: NOW, provider: 'iPhone', raw: false });
    const stuck = exportLines(db)[Symbol.iterator]();
    for (let i = 0; i < 5; i++) stuck.next();
    const said = [];
    assert.equal(db.foldLog({ everyMs: 5, giveUpMs: 40, onFail: (line) => said.push(line) }), false);
    for (let i = 0; i < 40 && db.logState().pending; i++) await wait(25);
    assert.equal(typeof db.logState().failed, 'number');
    assert.equal(said.length, 1);
    assert.match(said[0], /write-ahead log of .*hale\.db could not be emptied/);
    let report = healthReport({ db, dataDir: dir, file, version: 'x' });
    assert.equal(report.ok, false);
    assert.ok(report.problems.some((p) => /write-ahead log of the database could not be emptied/.test(p)));
    assert.equal(report.removal.log_emptied, false);
    // The next removal after the reader is gone puts it right.
    stuck.return();
    assert.equal(db.foldLog(), true);
    report = healthReport({ db, dataDir: dir, file, version: 'x' });
    assert.ok(!report.problems.some((p) => /write-ahead/.test(p)));
    db.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a removed person, invitation and key leave no name or hash in the list of people or its log', async () => {
  const s = await several();
  try {
    const NAME = 'Xylophanta Quirrel';
    const sha = (text) => createHash('sha256').update(text).digest('hex');
    const code = await s.invite();
    const joined = (await s.call('/api/join', { method: 'POST', body: { code, name: NAME, consent: true } })).json;
    const mila = await s.signIn(joined.key);
    const token = (await mila('/api/tokens', { method: 'POST', body: { scope: 'read', name: 'Agent' } })).json;
    const unused = (await s.admin('/api/admin/invitations', { method: 'POST', body: {} })).json;
    const inviteHash = sha(`invite:${unused.code.replaceAll('-', '')}`);
    assert.ok(anyFileHolds(s.dataDir, NAME).length > 0);
    assert.ok(anyFileHolds(s.dataDir, sha(joined.key)).length > 0);
    assert.ok(anyFileHolds(s.dataDir, inviteHash).length > 0);

    assert.equal((await s.admin('/api/admin/invitations', { method: 'DELETE', body: { id: unused.id } })).status, 200);
    assert.deepEqual(anyFileHolds(s.dataDir, inviteHash), []);
    assert.equal((await mila(`/api/tokens/${token.id}`, { method: 'DELETE' })).status, 200);
    assert.deepEqual(anyFileHolds(s.dataDir, sha(token.token)).filter((path) => path.startsWith('system.db')), [], 'the pointer to a revoked key is gone');
    assert.equal((await mila('/api/account', { method: 'DELETE', body: { key: joined.key } })).status, 200);
    // The server is still running: nothing was closed to get here.
    assert.deepEqual(anyFileHolds(s.dataDir, NAME), []);
    assert.deepEqual(anyFileHolds(s.dataDir, sha(joined.key)), []);
  } finally {
    await s.close();
  }
});

test('a record deleted at the source stays in the payload it arrived in, as the papers say, until the payloads are removed', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'hale-raw-'));
  const file = join(dir, 'hale.db');
  const db = openDb(file);
  const auth = createAuth(db, OWNER_KEY);
  const s = await serve(createApp({ db, auth }));
  try {
    const owner = await s.signIn(OWNER_KEY);
    const send = auth.createToken('iPhone', 'write').token;
    const post = (body) => s.call('/ingest', { method: 'POST', body, headers: bearer(send) });
    assert.equal((await post({ samples: [{ id: 'HK-UUID-1', metric: 'weight', start: new Date().toISOString(), value: 71.234, source: 'Scale' }] })).status, 200);
    assert.equal((await post({ deleted: ['HK-UUID-1'] })).json.deleted, 1);
    assert.equal(db.get('SELECT COUNT(*) AS n FROM samples').n, 0);
    // The reading is gone, and reading the payloads again does not bring it back.
    await replay(db);
    assert.equal(db.get('SELECT COUNT(*) AS n FROM samples').n, 0);
    // The payload it arrived in still holds it.
    const payloads = db.all('SELECT payload FROM raw').map((row) => Buffer.from(row.payload));
    assert.equal(payloads.filter((gz) => gunzipSync(gz).toString('utf8').includes('71.234')).length, 1);
    const bytes = payloads.find((gz) => gunzipSync(gz).toString('utf8').includes('71.234')).subarray(10, 34);
    assert.deepEqual(filesHold(dir, bytes).length > 0, true);
    // The privacy statement and the data model say exactly that, and how to remove it now.
    const privacy = readFileSync(new URL('privacy.md', DOCS), 'utf8');
    assert.match(privacy, /A record you delete at the source later is removed from your readings, but it stays inside the stored payload until that payload goes/);
    assert.match(privacy, /To remove the stored payloads now and keep your readings: \*Settings › Keep original payloads › Turn off\*, and choose to remove the payloads stored so far/);
    assert.match(readFileSync(new URL('data-model.md', DOCS), 'utf8'), /stays inside the payload it arrived in until that payload goes/);

    // Turning payload keeping off keeps what is stored, unless the person asks to remove it.
    const deliveries = db.get('SELECT COUNT(*) AS n FROM sync_runs').n;
    assert.equal((await owner('/api/raw-storage', { method: 'PUT', body: { enabled: true, remove: true } })).status, 400);
    assert.deepEqual((await owner('/api/raw-storage', { method: 'PUT', body: { enabled: false } })).json, { ok: true, raw_storage: 'off' });
    assert.equal(db.get('SELECT COUNT(*) AS n FROM raw').n, 2);
    assert.deepEqual((await owner('/api/raw-storage', { method: 'PUT', body: { enabled: false, remove: true } })).json, { ok: true, raw_storage: 'off', removed: 2 });
    assert.equal(db.get('SELECT COUNT(*) AS n FROM raw').n, 0);
    assert.equal(db.get('SELECT COUNT(*) AS n FROM sync_runs WHERE raw_id IS NOT NULL').n, 0);
    assert.equal(db.get('SELECT COUNT(*) AS n FROM sync_runs').n, deliveries, 'the delivery log stays');
    assert.deepEqual(filesHold(dir, bytes), [], 'the payload is in no file any more');
  } finally {
    await s.stop();
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

// ------------------------------------------------------------------ what the papers promise

test('the privacy statement names every cookie the server sets, and says a Fitbit fetch is kept as a payload', () => {
  const src = fileURLToPath(new URL('../src/', import.meta.url));
  const set = new Set();
  for (const path of walk(src).filter((p) => p.endsWith('.js'))) {
    const code = readFileSync(path, 'utf8');
    if (!code.includes('Set-Cookie')) continue;
    for (const m of code.matchAll(/[`'"](hale_[a-z_]+)=/g)) set.add(m[1]);
    for (const m of code.matchAll(/COOKIE = '([a-z_]+)'/g)) set.add(m[1]);
  }
  assert.deepEqual([...set].sort(), ['hale_connect', 'hale_session']);
  const privacy = readFileSync(new URL('privacy.md', DOCS), 'utf8');
  const row = privacy.split('\n').find((line) => line.startsWith('| Cookies |'));
  assert.deepEqual([...new Set(row.match(/hale_[a-z_]+/g))].sort(), [...set].sort());
  assert.match(row, /`hale_session` keeps you signed in on the web page for 30 days/);
  assert.match(row, /`hale_connect` is set only when you connect Fitbit.*lasts 10 minutes at most/);
  assert.match(row, /There are no other cookies/);
  // A fetch from Fitbit is stored as a payload like any delivery; both places say so.
  assert.match(privacy, /Each delivery from the app or a send link, and each fetch from Fitbit, is also kept in its original form/);
  assert.match(readFileSync(new URL('../public/views.js', import.meta.url), 'utf8'), /Olna also keeps a copy of everything exactly as Google sent it, unless you turn off Keep original payloads under Settings/);
});

test('the texts people decide on say what is sent and what stays', () => {
  const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
  // The iPhone asks for meals, the cycle log and pregnancy, so the texts that ask name them.
  assert.match(read('ios/Hale/HealthReader.swift'), /feeds\.append\(Feed\.meals\)[\s\S]*Cycle\.kinds\.map/);
  assert.match(read('ios/Hale/HealthReader.swift'), /\.pregnancy, /);
  const purpose = /NSHealthShareUsageDescription: (.*)/.exec(read('ios/project.yml'))[1];
  for (const word of [/meals/, /cycle log/, /pregnancy/, /sleep/, /workouts/]) assert.match(purpose, word);
  const pairing = /SheetPage\(title: "What is sent"\) \{([\s\S]*?)\} bottom:/.exec(read('ios/Hale/PairView.swift'))[1];
  for (const word of [/meals/, /cycle log/, /pregnancy/, /sleep/, /workouts/, /every other kind of data/, /sends your Apple Health data/, /What you do not allow stays on this iPhone\./]) assert.match(pairing, word);
  assert.match(read('README.md'), /plus sleep, mindful minutes, workouts, meals and the cycle log \(which includes pregnancy and pregnancy tests\)/);
  // Forgetting a source says what stays, before and after.
  const views = read('public/views.js');
  assert.match(views, /days whose detail retention has already removed keep their day values/);
  assert.match(views, /if \(done\.frozen_days\) await tell\('Some day values stayed', done\.frozen\)/);
  // Deleting all health data is not withdrawing consent, and no text says it is.
  const page = read('public/app.js');
  assert.doesNotMatch(page, /that means deleting all health data/);
  assert.match(page, /Deleting all health data under Settings removes the data, and keeps the record that you agreed/);
});

// ------------------------------------------------------------------ the renderer, under load

test('a file made to be slow is rendered in the time its length takes', () => {
  const timed = (text) => {
    const began = process.hrtime.bigint();
    renderMarkdown(text);
    return Number(process.hrtime.bigint() - began) / 1e6;
  };
  for (const [name, text] of [
    ['brackets', '['.repeat(100_000)],
    ['brackets before one closing bracket', `${'['.repeat(100_000)}]`],
    ['links that never end', '[a]('.repeat(50_000)],
    ['comments that never end', '<!--'.repeat(250_000)],
    ['comments over many lines', `${'<!--\n'.repeat(100_000)}-->`],
    ['stars', '*'.repeat(100_000)],
    ['angle brackets', '<'.repeat(100_000)],
  ]) {
    const ms = timed(text);
    assert.ok(ms < 1500, `${name}: ${Math.round(ms)} ms`);
  }
});

test('comments, code blocks and links inside links are read the way the page shows them', () => {
  // A comment is left out, and a marker or a version inside it does not count.
  assert.equal(openDecisions('text\n\n<!-- [DECISION: a note] -->\n'), 0);
  assert.doesNotMatch(legalHtml('# P\n\n<!-- [DECISION: a note] -->\n\nDone.\n', 'P'), /Draft: not final/);
  assert.equal(openDecisions('<!-- one\n[DECISION: a]\n-->\n[DECISION: b]'), 1);
  assert.equal(privacyVersionOf('<!--\nVersion: hidden\n-->\nVersion: real\n'), 'real');
  // A code block is shown as it is: a comment in it stays, and its "Version:" is an example.
  const html = renderMarkdown('before\n\n```\n<!-- kept -->\nVersion: fake\n```\n\nafter <!-- gone --> end');
  assert.match(html, /<pre><code>&#60;!-- kept --&#62;\nVersion: fake<\/code><\/pre>/);
  assert.doesNotMatch(html, /gone/);
  assert.match(html, /<p>after  end<\/p>/);
  assert.equal(privacyVersionOf('```\nVersion: fake\n```\n\nVersion: real\n'), 'real');
  assert.equal(privacyVersionOf('```\nVersion: fake\n```\n'), 'unversioned');
  // A comment that is never closed hides nothing.
  assert.match(renderMarkdown('shown <!-- and this too'), /shown &#60;!-- and this too/);
  assert.equal(stripComments('a <!-- x\n\n# gone\n\n --> b'), 'a  b');
  // A link in the text of a link is text: an anchor never sits inside an anchor.
  for (const text of ['[see <https://inner.example> here](https://outer.example)', '[**bold <https://inner.example>**](https://outer.example)', '[*a* [b](https://inner.example)](https://outer.example)']) {
    const out = renderMarkdown(text);
    assert.doesNotMatch(out, /<a [^>]*>(?:(?!<\/a>).)*<a /, text);
  }
  assert.equal(renderMarkdown('[see <https://inner.example> here](https://outer.example)'), '<p><a href="https://outer.example" rel="noopener noreferrer">see https://inner.example here</a></p>');
});

test('a page is rendered once per change of its file, and a file too large to be a page is not served', () => {
  const dir = mkdtempSync(join(tmpdir(), 'hale-papers-'));
  try {
    const file = join(dir, 'privacy.md');
    writeFileSync(file, '# Privacy\n\nVersion: 1\n\nFirst.\n');
    utimesSync(file, 1_700_000_000, 1_700_000_000);
    const legal = createLegal({ dir, maxBytes: 4096 });
    assert.match(legal.page('/privacy'), /First\./);
    assert.deepEqual(legal.privacy(), { version: '1', open_decisions: 0 });
    // Same file, same time and size: the stored page is given again, the file is not read.
    writeFileSync(file, '# Privacy\n\nVersion: 2\n\nOther.\n');
    utimesSync(file, 1_700_000_000, 1_700_000_000);
    assert.match(legal.page('/privacy'), /First\./);
    assert.equal(legal.privacy().version, '1');
    // A change is seen.
    writeFileSync(file, '# Privacy\n\nVersion: 3\n\nChanged now.\n');
    assert.match(legal.page('/privacy'), /Changed now\./);
    assert.equal(legal.privacy().version, '3');
    // Too large: not read, not served, and consent has nothing to be recorded against.
    writeFileSync(file, `# Privacy\n\nVersion: 4\n\n${'[DECISION '.repeat(1000)}\n`);
    assert.equal(legal.page('/privacy'), null);
    assert.deepEqual(legal.privacy(), { version: 'unversioned', open_decisions: null, too_large: true });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ------------------------------------------------------------------ the monitor

test('the monitor hands the alert address to curl on standard input, never on its command line', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'hale-watch-'));
  try {
    // A stand-in for curl that writes down how it was called and answers nothing.
    writeFileSync(join(dir, 'curl'), `#!/bin/sh\nprintf '%s\\n' "$*" >>"${dir}/args"\ncase "$*" in *--config*) cat >>"${dir}/stdin" ;; esac\nexit 0\n`);
    chmodSync(join(dir, 'curl'), 0o755);
    const ALERT = 'https://alerts.example.com/secret-topic-93817';
    const run = (alert) => new Promise((resolve) => execFile('sh', [fileURLToPath(new URL('../scripts/watch.sh', import.meta.url))], { env: { PATH: `${dir}:${process.env.PATH}`, HALE_URL: 'https://hale.example.com', ALERT_URL: alert, WATCH_GRACE: '1' } }, (error, stdout, stderr) => resolve({ code: error?.code ?? 0, stdout, stderr })));
    const out = await run(ALERT);
    assert.equal(out.code, 1);
    assert.match(out.stdout, /^Olna at https:\/\/hale\.example\.com: /);
    const args = readFileSync(join(dir, 'args'), 'utf8');
    assert.doesNotMatch(args, /secret-topic-93817|alerts\.example\.com/);
    assert.match(args, /--data-binary Olna at https:\/\/hale\.example\.com: .* --config -/);
    assert.equal(readFileSync(join(dir, 'stdin'), 'utf8'), `url = "${ALERT}"\n`);
    // An address that could break out of the config line is not sent at all.
    rmSync(join(dir, 'stdin'));
    const odd = await run('https://alerts.example.com/x"\noutput = "/tmp/y');
    assert.match(odd.stderr, /ALERT_URL holds a quote, a backslash or a line break/);
    assert.equal(existsSync(join(dir, 'stdin')), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
