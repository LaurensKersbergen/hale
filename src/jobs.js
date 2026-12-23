// Work that takes longer than a request should: counting years of heart rate again after the
// zones moved, for one. A job is a generator that does a slice of work between two yields;
// the server answers other requests in between. Jobs live in this process only: one that is
// cut short by a restart is simply started again by whatever asked for it.
//
// The jobs of one person run one at a time, in the order they were started. Two that rewrite
// the same archive in turns (one removing old readings, one counting days again) would work
// from lists the other has made stale. A job that has to wait says so with the status
// "waiting". Each person has a queue of their own, and the queues take turns slice by slice,
// so one person's long or many jobs never hold up another person's.
//
// A job that is asked for again while it still waits is not stacked: the waiting one takes
// the new work and keeps its place. Thirty profile changes in a row are one recount, not thirty.
import { takeTurn } from './turns.js';

const jobs = [];
// How many jobs are remembered for one person.
const KEEP = 20;
const open = (job) => job.status === 'running' || job.status === 'waiting';
// The end of each person's queue, by owner.
const queues = new Map();

// owner says whose data a job works on, on a server with several people. db is the database it
// writes to: every slice then waits until no send is being stored in it.
export function startJob(name, steps, { total = null, owner = null, db = null } = {}) {
  const waiting = jobs.find((j) => j.status === 'waiting' && j.name === name && j.owner === owner);
  if (waiting) {
    waiting.steps = steps;
    waiting.total = total;
    return waiting;
  }
  const job = { id: (jobs.at(-1)?.id ?? 0) + 1, name, status: jobs.some((j) => open(j) && j.owner === owner) ? 'waiting' : 'running', done: 0, total, started: Date.now() / 1000, ended: null, error: null, owner, steps };
  jobs.push(job);
  // Old jobs are forgotten per person, so one person's many jobs never push out what
  // another person still wants to read.
  const forget = () => {
    const own = jobs.filter((j) => j.owner === owner);
    for (const old of own.slice(0, Math.max(0, own.length - KEEP))) {
      if (open(old)) break;
      jobs.splice(jobs.indexOf(old), 1);
    }
  };
  forget();
  const run = async () => {
    job.status = 'running';
    try {
      const work = job.steps;
      job.steps = null;
      const slices = work[Symbol.iterator]();
      for (;;) {
        const done = db ? await takeTurn(db) : null;
        let slice;
        try {
          slice = slices.next();
        } finally {
          done?.();
        }
        if (slice.done) break;
        if (typeof slice.value === 'number') job.done += slice.value;
        await new Promise((r) => setImmediate(r));
      }
      job.status = 'done';
    } catch (err) {
      job.status = 'failed';
      job.error = String(err?.message || err).slice(0, 300);
    }
    job.ended = Date.now() / 1000;
    forget();
    return job;
  };
  // run never rejects, so one job that fails does not stop the ones after it.
  job.finished = (queues.get(owner) ?? Promise.resolve()).then(run);
  queues.set(owner, job.finished);
  // The last job of a queue takes the queue with it, so a removed person leaves nothing here.
  job.finished.then(() => queues.get(owner) === job.finished && queues.delete(owner));
  return job;
}

// Without an owner: every job. With one: only the jobs on that person's data.
export const listJobs = (owner = null) =>
  jobs.filter((job) => owner == null || job.owner === owner).map(({ finished, steps, owner: _, ...job }) => job);
