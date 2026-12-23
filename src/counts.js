// How many readings there are of each kind from each source, kept next to the readings
// (reading_counts). Counting them anew means reading the whole archive: over a second for
// three million readings, in which the server answers nobody else, and the page asks every
// 20 seconds.
//
// Whatever adds, moves or removes readings keeps a tally and writes it in the same
// transaction, so the counts are always those of the readings as they are stored. They are
// counted from the readings again whenever a version opens a database for the first time
// (db.js), which also covers readings that an older version stored in between.

// What one transaction changes: add(metric, sourceId, n) for every change, write() at the end.
export function createTally(db) {
  const changes = new Map();
  return {
    add(metric, sourceId, n) {
      const key = `${sourceId} ${metric}`;
      const row = changes.get(key);
      if (row) row.n += n;
      else changes.set(key, { metric, sourceId, n });
    },
    write() {
      for (const { metric, sourceId, n } of changes.values()) {
        if (n === 0) continue;
        db.run('INSERT INTO reading_counts (metric, source_id, n) VALUES (?, ?, ?) ON CONFLICT(metric, source_id) DO UPDATE SET n = n + excluded.n', metric, sourceId, n);
      }
      db.run('DELETE FROM reading_counts WHERE n <= 0');
      changes.clear();
    },
  };
}

// How many readings there are, and of how many kinds.
export const readingTotals = (db) => db.get('SELECT COALESCE(SUM(n), 0) AS readings, COUNT(DISTINCT metric) AS kinds FROM reading_counts');

// The kinds that have readings, from the readings themselves: for removing, where nothing may
// be passed over. It steps through the index from one kind to the next, so it takes as many
// steps as there are kinds and not as there are readings.
export const kindsStored = (db) =>
  db
    .all(
      `WITH RECURSIVE kinds (metric) AS (
         SELECT MIN(metric) FROM samples
         UNION ALL
         SELECT (SELECT MIN(s.metric) FROM samples s WHERE s.metric > kinds.metric) FROM kinds WHERE kinds.metric IS NOT NULL
       ) SELECT metric FROM kinds WHERE metric IS NOT NULL`,
    )
    .map((r) => r.metric);
