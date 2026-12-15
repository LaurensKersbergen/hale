import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { dbFile, openDb } from '../src/db.js';
import { exportLines } from '../src/archive.js';
import { ingest } from '../src/ingest.js';
import { TOOLS } from '../src/mcp.js';

// These literals belong to installed clients. Do not rename them with the display copy.
const source = path => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

test('an existing Hale installation reopens each archive and exports the same readings', t => {
  const root = mkdtempSync(join(tmpdir(), 'rebrand-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'users', 'anna'), { recursive: true });
  for (const [account, folder, value] of [['default', root, 61], ['anna', join(root, 'users', 'anna'), 74]]) {
    const original = openDb(join(folder, 'hale.db'));
    try {
      ingest(original, { samples: [{ metric: 'heart_rate', start: '2026-12-04T08:00:00+01:00', value }] });
    } finally {
      original.close();
    }
    const reopened = openDb(dbFile(root, account));
    try {
      const rows = [...exportLines(reopened)].map(line => JSON.parse(line));
      assert.equal(rows[0].row.format, 'hale-export-1');
      assert.deepEqual(rows.filter(r => r.table === 'samples').map(r => r.row.value), [value]);
    } finally {
      reopened.close();
    }
  }
});

test('existing MCP clients can still request every original tool', () => {
  const names = new Set(TOOLS.map(tool => tool.name));
  for (const name of ['get_longevity_briefing', 'list_metrics', 'get_metrics', 'get_sleep',
    'get_workouts', 'get_sources', 'get_events']) {
    assert.ok(names.has(name), `Missing MCP tool: ${name}`);
  }
});

test('the iOS display name can change without losing the installed app, pairing or background sync', () => {
  const project = source('ios/project.yml');
  const connection = source('ios/Hale/Connection.swift');
  const wakeups = source('ios/Hale/Wakeups.swift');
  assert.match(project, /^\s*CFBundleDisplayName:\s*Olna\s*$/m);
  assert.match(project, /^\s*PRODUCT_BUNDLE_IDENTIFIER:\s*dev\.hale\.app\s*$/m);
  assert.match(project, /CFBundleURLSchemes:\s*-\s*hale\s*$/m);
  assert.match(connection, /url\.scheme\?\.lowercased\(\)\s*==\s*"hale"/);
  assert.match(connection, /kSecAttrService as String:\s*"dev\.hale\.connection"/);
  assert.match(connection, /kSecAttrAccount as String:\s*"server"/);
  for (const id of ['dev.hale.app.refresh', 'dev.hale.app.processing']) {
    assert.ok(project.includes(`- ${id}`), `Missing iOS registration: ${id}`);
    assert.ok(wakeups.includes(`"${id}"`), `Missing background task: ${id}`);
  }
});

test('web preferences survive the display rename on the same origin', () => {
  const app = source('public/app.js');
  for (const method of ['getItem', 'setItem']) {
    assert.ok(app.includes(`localStorage.${method}('hale-onboarded'`), method);
  }
  assert.ok(source('public/ui.js').includes("'hale-shortcuts-off'"));
});
