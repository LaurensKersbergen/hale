import { statSync, statfsSync } from 'node:fs';
import { readingTotals } from './counts.js';
import { UPGRADED_AT, upgradeCopy } from './db.js';
import { listJobs } from './jobs.js';
import { frozenStatus, retentionConfirmed, retentionStatus, unconfirmedNote } from './retention.js';

const DISK_FULL_AT = 0.85;
const QUIET_AFTER = 48 * 3600;
const EXPECTED_FOR = 30 * 86400;
// Retention runs once a day. Three days without a run means the daily run is not happening.
const RETENTION_LATE_AFTER = 3 * 86400;

// How the server is doing, for its owner: what a dashboard would show, as one answer, with
// the things that need attention spelled out. Counts and times only, never a health value.
// owner limits the jobs to one person's; disk: false leaves the disk of the server out.
export function healthReport({ db, dataDir, file, version, now = Date.now() / 1000, owner = null, disk: withDisk = true }) {
  const problems = [];

  let disk = null;
  if (withDisk) try {
    const s = statfsSync(dataDir);
    const total = s.blocks * s.bsize;
    const free = s.bavail * s.bsize;
    disk = { total_bytes: total, free_bytes: free, used: total ? Number((1 - free / total).toFixed(3)) : null };
    if (disk.used != null && disk.used >= DISK_FULL_AT) problems.push(`The disk is ${Math.round(disk.used * 100)}% full. Free up space or grow the volume before it stops accepting data.`);
  } catch {}

  let database = null;
  try {
    database = { bytes: file && file !== ':memory:' ? statSync(file).size : null, raw_bytes: db.get('SELECT COALESCE(SUM(LENGTH(payload)), 0) AS n FROM raw').n, readings: readingTotals(db).readings };
  } catch {}

  // A provider is expected when it delivered something itself in the last month and did not
  // say goodbye. Imports and replays are the owner's doing and are not waited for.
  const providers = db
    .all(
      `SELECT provider,
              MAX(CASE WHEN status = 'ok' AND kind IN ('live', 'historical', 'fetch') THEN started END) AS last_ok,
              MAX(CASE WHEN status = 'error' THEN started END) AS last_error,
              MAX(CASE WHEN status = 'disconnected' THEN started END) AS disconnected
       FROM sync_runs GROUP BY provider ORDER BY provider`,
    )
    .filter((p) => p.last_ok != null || p.last_error != null)
    .map((p) => {
      const gone = p.disconnected != null && p.disconnected >= (p.last_ok ?? 0);
      const expected = !gone && p.last_ok != null && now - p.last_ok < EXPECTED_FOR;
      const quiet = expected && now - p.last_ok > QUIET_AFTER;
      const failing = !gone && p.last_error != null && p.last_error > (p.last_ok ?? 0);
      if (quiet) problems.push(`Nothing has arrived from ${p.provider} for ${Math.round((now - p.last_ok) / 3600)} hours.`);
      else if (failing) problems.push(`The last delivery from ${p.provider} failed. See: node hale runs ${p.provider}`);
      return { provider: p.provider, last_ok: p.last_ok, quiet, failing, disconnected: gone };
    });

  const connections = db.all('SELECT provider, status, last_synced, last_error FROM connections ORDER BY provider');
  for (const c of connections) {
    if (c.status === 'reconnect') problems.push(`The connection to ${c.provider} needs a new sign-in.`);
  }

  const jobs = listJobs(owner);
  for (const j of jobs) if (j.status === 'failed') problems.push(`The job "${j.name}" failed: ${j.error}`);

  // How long readings are kept, and when that was last acted on.
  // With it: how many day values are frozen, and how many readings for those were left out
  // of recent deliveries. That is expected after retention, so it is a count, not a problem.
  const retention = { ...retentionStatus(db), confirmed: retentionConfirmed(db), ...frozenStatus(db, now) };
  // A number of days from before removing existed was never meant to delete anything.
  const unconfirmed = unconfirmedNote(db);
  if (unconfirmed) problems.push(unconfirmed);
  if (retention.confirmed && retention.last_run != null && now - retention.last_run > RETENTION_LATE_AFTER) {
    problems.push(`Readings are kept for ${retention.days} days, but nothing has been removed for ${Math.round((now - retention.last_run) / 86400)} days. To do it now: node hale retention --apply`);
  }

  // The copy from before an upgrade, for as long as there is one. It is not a problem: it
  // goes by itself. It is named so that nobody is surprised by a second file with their data.
  const copy = upgradeCopy(file, db.getSetting(UPGRADED_AT, null));

  // After a removal the write-ahead log is emptied. A download that kept reading can hold
  // that up; when it could not be done at all, that is something to know.
  const log = db.logState();
  if (log.failed != null) problems.push('After a removal the write-ahead log of the database could not be emptied, because something kept reading from it. Removed rows may still be in that file. It is emptied at the next removal or restart of the server.');

  return {
    ok: problems.length === 0,
    problems,
    version,
    schema_version: db.getSetting('schema_version', null),
    uptime_seconds: Math.round(process.uptime()),
    memory_mb: Math.round(process.memoryUsage().rss / 1048576),
    disk,
    database,
    providers,
    connections,
    retention,
    jobs,
    removal: { log_emptied: !log.pending && log.failed == null, waiting: log.pending, gave_up: log.failed },
    ...(copy ? { upgrade_copy: { bytes: copy.bytes, made: copy.made, remove_after: copy.remove_after } } : {}),
  };
}
