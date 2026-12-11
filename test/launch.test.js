// What the first public launch added: the papers served by the server itself, consent for
// health data with a record of it, and removal that also holds on disk.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { DatabaseSync } from 'node:sqlite';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openAccounts } from '../src/accounts.js';
import { createApp } from '../src/app.js';
import { eraseData } from '../src/archive.js';
import { createAuth } from '../src/auth.js';
import { SCHEMA_VERSION, UPGRADE_COPY_DAYS, openDb, removeUpgradeCopy, upgradeCopy } from '../src/db.js';
import { healthReport } from '../src/health.js';
import { ingest } from '../src/ingest.js';
import { createLegal, legalHtml, openDecisions, privacyVersionOf } from '../src/legal.js';
import { renderMarkdown } from '../src/markdown.js';
import { upkeep } from '../src/scheduler.js';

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
    return (path, opts = {}) => call(path, { ...opts, headers: { ...opts.headers, cookie } });
  };
  return { base, call, signIn, stop: () => new Promise((r) => server.close(r)) };
}

// A server with several people on a data folder of its own.
async function several(options = {}) {
  const dataDir = mkdtempSync(join(tmpdir(), 'hale-launch-'));
  const accounts = openAccounts({ dataDir, ownerKey: OWNER_KEY });
  const s = await serve(createApp({ accounts, dataDir, ...options }));
  const admin = await s.signIn(OWNER_KEY);
  const invite = async () => (await admin('/api/admin/invitations', { method: 'POST', body: {} })).json.code;
  const close = async () => {
    await s.stop();
    accounts.close();
    rmSync(dataDir, { recursive: true, force: true });
  };
  return { ...s, dataDir, accounts, admin, invite, close };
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
  assert.match(legalHtml('# A <script>alert(1)</script>\n', 'x'), /<title>A &#60;script&#62;alert\(1\)&#60;\/script&#62; · Hale<\/title>/);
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
      for (const href of hrefsIn(res.text)) assert.match(href, /^(https?:\/\/|\/(privacy|terms|security|icon\.svg|style\.css)?$)/, `${path}: ${href}`);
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
  writeFileSync(join(dir, 'privacy.md'), '# Privacy\n\n[DECISION: everything]\n');
  const s = await several({ hosted: true, legal: createLegal({ dir }) });
  try {
    assert.equal((await s.admin('/api/me')).json.consent.needed, true, 'hosted: asked even when alone');
    const joined = (await s.call('/api/join', { method: 'POST', body: { code: await s.invite(), name: 'Mila', consent: true } })).json;
    const mila = await s.signIn(joined.key);
    assert.equal((await mila('/api/me')).json.consent.version, 'unversioned');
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
    let report = healthReport({ db, dataDir: dir, file, version: 'x' });
    assert.equal(report.upgrade_copy.remove_after, report.upgrade_copy.made + 14 * 86400);
    assert.ok(report.upgrade_copy.bytes > 0);
    assert.ok(!report.problems.some((p) => /copy|upgrade/i.test(p)));

    // Thirteen days old: it stays, at the daily round and when the database is opened.
    age(copy, 13);
    upkeep(db, () => ({ finished: Promise.resolve() }));
    db.close();
    db = openDb(file);
    assert.equal(db.copiedTo, null);
    assert.equal(existsSync(copy), true);

    // Fifteen days old: the daily round takes it away.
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
