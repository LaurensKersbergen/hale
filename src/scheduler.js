// Work Hale does by itself on a clock, such as fetching from a provider every hour.
// It runs inside the server: a volume belongs to one service, so a separate cron service
// could not reach the database.
import { PROVIDER, syncGoogleHealth } from './providers/google-health.js';

const HOUR = 3600_000;

// sync, every, jitter and random are there for the tests; the server passes db and secrets.
//   every   the time between two fetches
//   jitter  how far a fetch may move either way, so not every Hale asks Google on the hour
export function startScheduler({ db, secrets, log = console.log, sync = syncGoogleHealth, every = HOUR, jitter = 5 * 60_000, random = Math.random }) {
  let timer = null;
  let running = false;
  let stopped = false;
  let failures = 0;

  const connected = () => Boolean(db.get("SELECT 1 AS yes FROM connections WHERE provider = ? AND status = 'active'", PROVIDER));

  // One fetch. Answers what it did; never throws, because nothing catches what a timer throws.
  async function tick() {
    if (running) return 'busy';
    running = true;
    try {
      // A connection that needs a new sign-in is left alone: asking every hour changes nothing.
      if (!secrets || !connected()) return 'idle';
      const result = await sync({ db, secrets, cause: 'schedule' });
      if (result.ok || result.skipped) return 'ran';
      log(`Fitbit fetch failed: ${result.error}`);
      return 'failed';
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

  return {
    tick,
    stop() {
      stopped = true;
      clearTimeout(timer);
    },
  };
}
