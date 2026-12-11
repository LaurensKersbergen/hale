// Work that takes longer than a request should: counting years of heart rate again after the
// zones moved, for one. A job is a generator that does a slice of work between two yields;
// the server answers other requests in between. Jobs live in this process only: one that is
// cut short by a restart is simply started again by whatever asked for it.
//
// Jobs run one at a time, in the order they were started. Two that rewrite the archive in
// turns (one removing old readings, one counting days again) would work from lists the other
// has made stale. A job that has to wait says so with the status "waiting".
const jobs = [];
const KEEP = 20;
const open = (job) => job.status === 'running' || job.status === 'waiting';
let last = Promise.resolve();

// owner says whose data a job works on, on a server with several people.
export function startJob(name, steps, { total = null, owner = null } = {}) {
  const job = { id: (jobs.at(-1)?.id ?? 0) + 1, name, status: jobs.some(open) ? 'waiting' : 'running', done: 0, total, started: Date.now() / 1000, ended: null, error: null, owner };
  jobs.push(job);
  while (jobs.length > KEEP && !open(jobs[0])) jobs.shift();
  const run = async () => {
    job.status = 'running';
    try {
      for (const step of steps) {
        if (typeof step === 'number') job.done += step;
        await new Promise((r) => setImmediate(r));
      }
      job.status = 'done';
    } catch (err) {
      job.status = 'failed';
      job.error = String(err?.message || err).slice(0, 300);
    }
    job.ended = Date.now() / 1000;
    return job;
  };
  // run never rejects, so one job that fails does not stop the ones after it.
  job.finished = last = last.then(run);
  return job;
}

// Without an owner: every job. With one: only the jobs on that person's data.
export const listJobs = (owner = null) =>
  jobs.filter((job) => owner == null || job.owner === owner).map(({ finished, owner: _, ...job }) => job);
