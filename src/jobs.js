// Work that takes longer than a request should: counting years of heart rate again after the
// zones moved, for one. A job is a generator that does a slice of work between two yields;
// the server answers other requests in between. Jobs live in this process only: one that is
// cut short by a restart is simply started again by whatever asked for it.
const jobs = [];
const KEEP = 20;

// owner says whose data a job works on, on a server with several people.
export function startJob(name, steps, { total = null, owner = null } = {}) {
  const job = { id: (jobs.at(-1)?.id ?? 0) + 1, name, status: 'running', done: 0, total, started: Date.now() / 1000, ended: null, error: null, owner };
  jobs.push(job);
  while (jobs.length > KEEP && jobs[0].status !== 'running') jobs.shift();
  job.finished = (async () => {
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
  })();
  return job;
}

// Without an owner: every job. With one: only the jobs on that person's data.
export const listJobs = (owner = null) =>
  jobs.filter((job) => owner == null || job.owner === owner).map(({ finished, owner: _, ...job }) => job);
