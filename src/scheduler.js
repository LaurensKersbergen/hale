// Work Hale does by itself on a clock, such as fetching from a provider every hour.
// It runs inside the server: a volume belongs to one service, so a separate cron service
// could not reach the database.
import { PROVIDER, syncGoogleHealth } from './providers/google-health.js';
import { NAPS_LEVEL, napBackfillSteps } from './aggregate.js';
import { UPGRADED_AT, externalIndexDue, removeUpgradeCopy } from './db.js';
import { pruneActivity } from './activity.js';
import { purgeForgotten } from './memory.js';
import { startJob } from './jobs.js';
import { retentionDays, retentionSteps } from './retention.js';
import { takeTurn } from './turns.js';

const HOUR = 3600_000;

// Housekeeping on the archive, as jobs that work in slices between requests: once, the day
// values that are new in this version; every time, what is older than the owner keeps, and
// the copy from before an upgrade once it has had its time. The record of what agents read
// keeps 400 days, and what was forgotten in the memory 30; each is one quick removal, not a job.
// The jobs run one after the other (jobs.js), never in turns.
export function upkeep(db, start = startJob, now = Date.now()) {
  // The copy from before an upgrade is taken away once it is two weeks old.
  removeUpgradeCopy(db.path, { upgradedAt: db.getSetting(UPGRADED_AT, null) });
  pruneActivity(db, now);
  purgeForgotten(db, now / 1000);
  const started = [];
  if (db.getSetting('derived_naps', 0) < NAPS_LEVEL) started.push(start('work out naps and core sleep in stored nights', napBackfillSteps(db)));
  if (retentionDays(db) != null) started.push(start('apply retention', retentionSteps(db)));
  return started;
}

// sync, every, jitter and random are there for the tests; the server passes secrets and either
// db (one person) or people (everyone on the server: each of them is done in turn, with their
// own database, and one person's failure does not stop the round for the others).
//   every   the time between two fetches
//   jitter  how far a fetch may move either way, so not every Hale asks Google on the hour
//   upkeepEvery, upkeepAfter  the time between two rounds of housekeeping, and until the first
//   budget, together  with several people: how long a round waits for one person's fetch
//           before it goes on to the next, and how many people are fetched for at the same
//           time. One slow account then does not keep the others waiting. A fetch that runs
//           over its time is not stopped; it finishes on its own.
//   sends   stores what was fetched, and builds indexes, in another process (sends.js)
//   allowed(user)  false for a person nothing may be fetched for: someone who is asked for
//           consent for health data and has not given it. Their fetch is skipped, every round.
export function startScheduler({ db, people = null, secrets, allowed = () => true, log = console.log, sync = syncGoogleHealth, every = HOUR, jitter = 5 * 60_000, random = Math.random, sends = null, upkeepEvery = 24 * HOUR, upkeepAfter = 2 * 60_000, budget = 10 * 60_000, together = 2 }) {
  let timer = null;
  let upkeepTimer = null;
  let running = false;
  let stopped = false;
  let failures = 0;

  const connected = (db) => Boolean(db.get("SELECT 1 AS yes FROM connections WHERE provider = ? AND status = 'active'", PROVIDER));
  const each = people ? (fn, onError, options) => people.each(fn, onError, options) : async (fn) => fn(db, null);

  // One round of fetches. Answers what it did; never throws, because nothing catches what a
  // timer throws.
  async function tick() {
    if (running) return 'busy';
    running = true;
    try {
      if (!secrets) return 'idle';
      let outcome = 'idle';
      const failed = (reason) => {
        log(`Fitbit fetch failed: ${reason}`);
        outcome = 'failed';
      };
      await each(
        async (db, user) => {
          if (!allowed(user)) return;
          // A connection that needs a new sign-in is left alone: asking every hour changes nothing.
          if (!connected(db)) return;
          const result = await sync({ db, secrets, cause: 'schedule', ...(sends ? { store: (body, options) => sends.store(db, { body }, options, { patient: true }) } : {}) });
          if (!result.ok && !result.skipped) failed(result.error);
          else if (outcome === 'idle') outcome = 'ran';
        },
        (err) => failed(err?.message || err),
        { concurrency: together, budgetMs: budget, onSlow: () => log(`A Fitbit fetch is taking more than ${Math.round(budget / 1000)} seconds. The round goes on with the other people.`) },
      );
      return outcome;
    } catch (err) {
      log(`Fitbit fetch failed: ${err?.message || err}`);
      return 'failed';
    } finally {
      running = false;
    }
  }

  function plan(delay) {
    if (stopped) return;
    timer = setTimeout(async () => {
      const outcome = await tick();
      // After a failure the next try comes sooner, and later each time: 5, 15, 45 minutes
      // for an hourly fetch. A hiccup at Google then costs minutes of data, not an hour.
      failures = outcome === 'failed' ? failures + 1 : 0;
      const wait = failures ? Math.min(every, (every / 12) * 3 ** (failures - 1)) : every + jitter * (random() * 2 - 1);
      plan(wait);
    }, Math.max(0, delay));
    // The timer must not keep a process alive that has nothing else to do.
    timer.unref();
  }

  // The first fetch comes soon after the start, so a deploy does not cost an hour of data.
  plan(Math.min(every, 30_000) + jitter * random());

  // Retention runs once a day, and first a little after the start: a server that is
  // restarted every night would otherwise never reach its daily run.
  function planUpkeep(delay) {
    if (stopped) return;
    upkeepTimer = setTimeout(() => {
      const failed = (err) => log(`Housekeeping failed: ${err?.message || err}`);
      // A person's database stays open until their jobs are done.
      each(async (db, user) => {
        // Old lines of the activity log go here and now, so this waits for its turn to write.
        const done = await takeTurn(db);
        let jobs;
        try {
          jobs = upkeep(db, (name, steps) => startJob(name, steps, { owner: user?.id ?? null, db }));
        } finally {
          done();
        }
        await Promise.all(jobs.map((job) => job.finished));
        if (sends && externalIndexDue(db)) await sends.index(db);
      }, failed).catch(failed);
      planUpkeep(upkeepEvery);
    }, Math.max(0, delay));
    upkeepTimer.unref();
  }
  planUpkeep(upkeepAfter);

  return {
    tick,
    stop() {
      stopped = true;
      clearTimeout(timer);
      clearTimeout(upkeepTimer);
    },
  };
}
