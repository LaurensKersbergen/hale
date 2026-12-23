import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { eraseData } from '../src/archive.js';
import { kindsStored, readingTotals } from '../src/counts.js';
import { openDb } from '../src/db.js';
import { ingest } from '../src/ingest.js';
import { metricTypes } from '../src/read.js';
import { applyRetention, forgetSource, setRetention } from '../src/retention.js';

const NOW = Date.UTC(2026, 11, 4, 12, 0, 0) / 1000;
const at = (h, day = '2026-12-04') => `${day}T${String(h).padStart(2, '0')}:00:00+01:00`;
const hr = (h, more = {}) => ({ metric: 'heart_rate', start: at(h), value: 60, source: 'Watch', id: `hr-${h}`, ...more });

// The kept counts are those of the readings themselves.
function right(db, readings) {
  const counted = db.all('SELECT metric, source_id, COUNT(*) AS n FROM samples GROUP BY metric, source_id ORDER BY metric, source_id').map((r) => ({ ...r }));
  assert.deepEqual(db.all('SELECT metric, source_id, n FROM reading_counts ORDER BY metric, source_id').map((r) => ({ ...r })), counted);
  assert.deepEqual({ ...readingTotals(db) }, { readings, kinds: new Set(counted.map((r) => r.metric)).size });
  assert.deepEqual(kindsStored(db), [...new Set(counted.map((r) => r.metric))]);
}

test('the kept counts follow every way readings come, change and go', () => {
  const db = openDb(':memory:');
  right(db, 0);
  const send = (body, provider = 'iPhone') => ingest(db, body, { now: NOW, provider });

  send({ samples: [hr(8), hr(9), hr(10), { metric: 'steps', start: at(8), end: at(9), value: 900, source: 'Watch' }] });
  right(db, 4);
  // Sent again, and twice in one request: the same readings.
  send({ samples: [hr(8), hr(9), hr(9), hr(11)] });
  right(db, 5);
  // The same reading, now from a device with a model: it moves to another source.
  send({ samples: [hr(8, { device: { model: 'Watch7,5' } })] });
  right(db, 5);
  assert.equal(db.get("SELECT COUNT(*) AS n FROM reading_counts WHERE metric = 'heart_rate'").n, 2);
  // Another provider, and a kind nobody knew.
  send({ samples: [hr(8), { metric: 'grip_strength', start: at(9), value: 48, unit: 'kg' }] }, 'Fitbit');
  right(db, 7);

  // Removed at the source; removed and sent again in one request.
  send({ deleted: ['hr-9', 'never-seen'] });
  right(db, 6);
  send({ deleted: ['hr-10'], samples: [hr(10)] });
  right(db, 6);

  // A send that fails halfway leaves nothing behind.
  db.raw.exec("CREATE TRIGGER stop BEFORE INSERT ON sync_runs WHEN NEW.status = 'ok' BEGIN SELECT RAISE(ABORT, 'no'); END");
  assert.throws(() => send({ samples: [hr(12)] }));
  db.raw.exec('DROP TRIGGER stop');
  right(db, 6);

  // One device, then a whole provider. The 10:00 reading came again without a model, and went
  // to the device known under that name, so it goes with it.
  forgetSource(db, { provider: 'iPhone', source_id: db.get("SELECT id FROM sources WHERE device_model = 'Watch7,5'").id });
  right(db, 4);
  forgetSource(db, { provider: 'Fitbit' });
  right(db, 2);

  // Retention, in slices smaller than what there is to remove.
  send({ samples: [1, 2, 3, 4, 5].map((h) => ({ metric: 'heart_rate', start: at(h, '2026-09-01'), value: 60, source: 'Watch' })) });
  right(db, 7);
  const heart = metricTypes(db).find((t) => t.code === 'heart_rate');
  assert.deepEqual([heart.readings, heart.first_day, heart.last_day, heart.providers], [6, '2026-09-01', '2026-12-04', ['iPhone']]);
  setRetention(db, 30, { confirm: true });
  applyRetention(db, { now: NOW, slice: 2 });
  right(db, 2);

  eraseData(db);
  right(db, 0);
  send({ samples: [hr(8)] });
  right(db, 1);
});

test('readings that an older version stored are counted when this one opens the database', () => {
  const dir = mkdtempSync(join(tmpdir(), 'hale-test-'));
  try {
    const file = join(dir, 'hale.db');
    const db = openDb(file);
    ingest(db, { samples: [hr(8), hr(9)] }, { now: NOW });
    db.close();
    // The older version knows nothing of the counts, and marks the file as its own.
    const old = new DatabaseSync(file);
    old.exec("DELETE FROM samples WHERE external_id = 'hr-8'; UPDATE samples SET metric = 'hrv'; PRAGMA user_version = 1;");
    old.close();
    const again = openDb(file);
    right(again, 1);
    again.close();
    // A database from before there were counts.
    const before = new DatabaseSync(file);
    before.exec('DROP TABLE reading_counts; PRAGMA user_version = 1;');
    before.close();
    const upgraded = openDb(file);
    right(upgraded, 1);
    upgraded.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
