// Storing what phones and other sources send, for many people at the same time.
//
// Reading a send, unpacking it and writing it to the database takes a tenth of a second or so
// of pure work. Done on the main thread that is a tenth of a second in which nobody else gets
// an answer. So it happens in processes of their own: each person has a database file of their
// own, which means that sends of different people never wait for each other's file, and the
// number of processors decides how many are stored at once.
//
// Processes and not threads: a Node that uses the SQLite of the system, such as Homebrew's,
// shares one lock for all memory SQLite asks for between its threads. Eight threads stored
// less there than one.
//
//   workers    how many processes at most; they start when there is work for them. 0 stores
//              in this process, which is what the tests and a database in memory use
//   maxWaitMs  how long a send may wait for its turn before the sender is told to come back.
//              The iPhone app gives up on a request after 60 seconds without news
//   memory     how many bytes of unread sends are kept in memory at once. The others are not
//              read from the network until there is room
//
// What waits is taken in this order: new data first, history after it. Someone who opens the
// app sees today arrive, also while a thousand others send years of history.
import { fork } from 'node:child_process';
import { availableParallelism, totalmem } from 'node:os';
import { fileURLToPath } from 'node:url';
import { HttpError, parseBody, unpack } from './body.js';
import { buildExternalIndex } from './db.js';
import { IngestError, ingest } from './ingest.js';
import * as logger from './log.js';
import { takeTurn } from './turns.js';

const MB = 1024 * 1024;
const WORKER = fileURLToPath(new URL('./send-worker.js', import.meta.url));
const MOST_WORKERS = 8;
// How many sends may wait outside. Each of them already fills a buffer of the network, a
// hundred kilobytes or more, which is memory of this computer too.
const MOST_WAITING = 1000;

const WORKER_MEMORY = 250 * MB;

// One processor is left for the server itself, which answers everything else, and half of the
// memory. In a container the memory is what the container may use, not what the computer has.
export function defaultWorkers({ processors = availableParallelism(), bytes = Math.min(totalmem(), process.constrainedMemory() || Infinity) } = {}) {
  return Math.max(1, Math.min(MOST_WORKERS, processors - 1, Math.floor(bytes / 2 / WORKER_MEMORY)));
}

export function createSends({ workers: most = 0, maxWaitMs = 40_000, memory = 128 * MB, mostWaiting = MOST_WAITING, random = Math.random } = {}) {
  let closed = false;

  // --- too busy -------------------------------------------------------------------------
  // The usual time one send takes, from the ones before it, and how many are read and not
  // stored yet. With the ones outside that says how long a new one would wait.
  let usualMs = 100;
  let ready = 0;
  const queue = { live: [], history: [] };
  const backlogMs = () => ((ready + queue.live.length + queue.history.length) * usualMs) / Math.max(1, most);
  // Each sender hears a slightly different time, so they do not all come back at once.
  const busy = () => {
    const seconds = Math.ceil(Math.min(120, 5 + (backlogMs() / 1000) * (0.75 + random() / 2)));
    return new HttpError(503, 'The server is storing a lot of data right now. Nothing was stored from this request; send it again in a moment.', { 'Retry-After': String(seconds) });
  };

  // --- room in memory -------------------------------------------------------------------
  let held = 0;
  const heldBy = new Map();
  // One person gets a quarter of the room at most, or one send when that is larger.
  const overShare = (person, bytes) => heldBy.has(person) && heldBy.get(person) + bytes > memory / 4;
  const fits = (bytes) => held === 0 || held + bytes <= memory;
  const claim = ({ person, bytes }) => {
    held += bytes;
    heldBy.set(person, (heldBy.get(person) ?? 0) + bytes);
    let freed = false;
    return () => {
      if (freed) return;
      freed = true;
      held -= bytes;
      const left = heldBy.get(person) - bytes;
      if (left > 0) heldBy.set(person, left);
      else heldBy.delete(person);
      letIn();
    };
  };
  function letIn() {
    for (const line of [queue.live, queue.history]) {
      for (let i = 0; i < line.length; ) {
        const waiting = line[i];
        // Someone over their share is passed over. Someone the room is too small for is
        // waited for, or a large send would never get in between small ones.
        if (overShare(waiting.person, waiting.bytes)) i++;
        else if (!fits(waiting.bytes)) return;
        else {
          line.splice(i, 1);
          clearTimeout(waiting.timer);
          waiting.resolve(claim(waiting));
        }
      }
    }
  }

  // Waits until a send of this many bytes may be read, and answers with the function that
  // gives the room back. Throws 503 when that takes too long, or clearly would.
  //   live  new data, not history: goes first, and is not turned away beforehand
  function admit(bytes, person, { live = false } = {}) {
    const line = live ? queue.live : queue.history;
    if (closed || line.length >= mostWaiting || (!live && backlogMs() > maxWaitMs)) return Promise.reject(busy());
    return new Promise((resolve, reject) => {
      const waiting = { bytes: Math.max(1, bytes), person, resolve, reject };
      waiting.timer = setTimeout(() => {
        line.splice(line.indexOf(waiting), 1);
        reject(busy());
        // It may have been the one the others were waiting behind.
        letIn();
      }, maxWaitMs);
      line.push(waiting);
      letIn();
    });
  }

  // --- the processes --------------------------------------------------------------------
  const workers = new Set();
  const jobs = { live: [], history: [] };
  let nextId = 1;

  // A process with nothing to do does not keep the server from ending.
  const rest = ({ child }) => (child.unref(), child.channel?.unref());
  const wake = ({ child }) => (child.ref(), child.channel?.ref());
  // One that just died answers through its exit, not here.
  const tell = ({ child }, message) => child.connected && child.send(message, () => {});

  function startWorker() {
    // "advanced" sends bytes as bytes.
    const child = fork(WORKER, { serialization: 'advanced', execArgv: ['--disable-warning=ExperimentalWarning'] });
    const worker = { child, job: null, files: new Set() };
    rest(worker);
    child.on('message', ({ id, result, error, unfolded }) => {
      const { job } = worker;
      if (!job || job.id !== id) return;
      worker.job = null;
      rest(worker);
      if (error) job.reject(revive(error));
      else job.resolve({ result, unfolded });
      hand();
    });
    // A process that dies takes one send with it, not the server. The sender tries again.
    const gone = (why) => {
      if (!workers.delete(worker)) return;
      if (!closed) logger.error('a process that stores sends stopped', { reason: String(why) });
      worker.job?.reject(busy());
      worker.job = null;
      if (!closed) hand();
    };
    child.on('error', (err) => gone(err?.message || err));
    child.on('exit', (code, signal) => gone(signal || `exit code ${code}`));
    workers.add(worker);
    return worker;
  }

  const revive = (error) => {
    if (error.kind === 'http') return new HttpError(error.status, error.message, error.headers);
    const Kind = error.kind === 'ingest' ? IngestError : error.kind === 'range' ? RangeError : Error;
    return new Kind(error.message);
  };

  // Gives waiting work to processes that have none. One that already has the person's
  // database open is preferred.
  function hand() {
    for (;;) {
      const line = jobs.live.length ? jobs.live : jobs.history;
      if (line.length === 0) return;
      const idle = [...workers].filter((w) => !w.job);
      const { file } = line[0].message;
      let worker = idle.find((w) => w.files.has(file)) ?? idle[0];
      if (!worker) {
        if (workers.size >= most) return;
        worker = startWorker();
      }
      const job = line.shift();
      clearTimeout(job.timer);
      worker.job = job;
      worker.files.add(file);
      wake(worker);
      tell(worker, { ...job.message, id: job.id });
    }
  }

  function elsewhere(message, { live = false, wait = null } = {}) {
    if (closed) return Promise.reject(busy());
    return new Promise((resolve, reject) => {
      const job = { id: nextId++, message, resolve, reject, timer: null };
      if (wait != null) {
        job.timer = setTimeout(() => {
          for (const line of [jobs.live, jobs.history]) if (line.includes(job)) line.splice(line.indexOf(job), 1);
          reject(busy());
        }, wait);
      }
      (live ? jobs.live : jobs.history).push(job);
      hand();
    });
  }

  // New data has to wait for a send of the same person that is ahead of it. That one then goes
  // in front too, or today would wait behind the history of everyone else.
  function hurry(file) {
    const i = jobs.history.findIndex((job) => job.message.file === file);
    if (i >= 0) jobs.live.push(...jobs.history.splice(i, 1));
  }

  const apart = (db) => most > 0 && Boolean(db.path) && db.path !== ':memory:';

  // Stores one send in this person's database and answers what ingest() answers.
  //   what     { bytes, encoding, limit } as it came in, or { body } when it is read already
  //   options  what ingest() takes
  //   live     new data goes before history
  //   patient  waits for as long as it takes; for the server's own work, which has no sender
  //            that gives up
  async function store(db, what, options = {}, { live = false, patient = false } = {}) {
    const until = Date.now() + maxWaitMs;
    ready++;
    let done = null;
    try {
      if (live) hurry(db.path);
      done = await takeTurn(db, { maxWaitMs: patient ? null : maxWaitMs, first: live });
      if (!done) throw busy();
      if (!apart(db)) return ingest(db, what.body ?? parseBody(unpack(what.bytes, what.encoding, what.limit)), options);
      const { result, unfolded } = await elsewhere({ op: 'store', file: db.path, ...what, options }, { live, wait: patient ? null : Math.max(0, until - Date.now()) });
      usualMs = usualMs * 0.9 + result.ms * 0.1;
      // Something here still reads from this database, such as a download, so what was
      // removed is still in the write-ahead log. This process keeps trying.
      if (unfolded) db.foldLog();
      return result.answer;
    } finally {
      ready--;
      done?.();
    }
  }

  // Builds the index on the ids of readings, once a person's history is in (db.js).
  async function index(db) {
    const done = await takeTurn(db);
    try {
      if (apart(db)) await elsewhere({ op: 'index', file: db.path });
      else buildExternalIndex(db);
    } finally {
      done();
    }
  }

  return {
    admit,
    store,
    index,
    // A person was removed and their file is gone: no process keeps it open.
    forget(file) {
      for (const worker of workers) {
        worker.files.delete(file);
        tell(worker, { op: 'forget', file });
      }
    },
    // Lets the processes finish what they are on and close their databases.
    async close() {
      closed = true;
      for (const line of [jobs.live, jobs.history]) for (const job of line.splice(0)) (clearTimeout(job.timer), job.reject(busy()));
      for (const line of [queue.live, queue.history]) for (const waiting of line.splice(0)) (clearTimeout(waiting.timer), waiting.reject(busy()));
      await Promise.all(
        [...workers].map(
          (worker) =>
            new Promise((resolve) => {
              wake(worker);
              worker.child.once('exit', resolve);
              tell(worker, { op: 'close' });
            }),
        ),
      );
    },
    // For the tests.
    state: () => ({ workers: workers.size, ready, held, waiting: queue.live.length + queue.history.length, usual_ms: Math.round(usualMs), pids: [...workers].map((w) => w.child.pid) }),
  };
}
