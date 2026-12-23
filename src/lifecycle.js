// Starting and stopping without leaving a caller hanging or a database half done.
//
// A host with a disk attached cannot run the old and the new version side by side: on Railway
// the old one stops before the new one may mount the volume, so every deploy has a gap in
// which the phone and the agents get no answer from Olna. This file keeps Olna's own part of
// that gap short, and makes it a clear answer instead of no answer:
//
// - At start the server listens first, and opens the databases after, in a worker thread. An
//   upgrade of a large file (a copy, a new index) then no longer keeps it from answering.
//   Until every database is open and upgraded, /healthz says the server is starting and every
//   other request is answered with 503 and Retry-After. Nothing is read from or written to a
//   database before its upgrade is done.
// - On SIGTERM it takes no new connections, gives the requests under way a few seconds to
//   finish, closes the databases (which folds the write-ahead log into the file) and exits.
//   Whatever is cut off was not stored, and the phone sends it again: it only moves on once
//   the server has answered that a send is stored.
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import { dbFile, openDb } from './db.js';

// Seconds a caller is asked to wait before it tries again. A start without an upgrade takes
// well under a second; one with an upgrade of a large database takes tens of seconds.
export const RETRY_AFTER = 5;
// How long the requests under way may take to finish after SIGTERM. Railway gives a service
// RAILWAY_DEPLOYMENT_DRAINING_SECONDS before it kills it (railway.json sets 10), so this is
// a little less than that.
export const STOP_GRACE_MS = 8000;
// After that the processes that store sends get this long to finish the send they are on and
// close their databases. Both together stay inside the 10 seconds of draining Railway is set
// to give (docs/railway.md), so nothing is cut off by the host.
export const SENDS_GRACE_MS = 1500;

const MCP_PATH = /^\/mcp(?:\/[^/]+)?\/?$/;
const MAX_PEEK = 64 * 1024;

// The id of a JSON-RPC request, read from a body that may be cut short or not be JSON at all.
function readId(req) {
  return new Promise((resolve) => {
    const chunks = [];
    let size = 0;
    const done = () => {
      try {
        const msg = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        resolve(msg && !Array.isArray(msg) && (typeof msg.id === 'string' || typeof msg.id === 'number') ? msg.id : null);
      } catch {
        resolve(null);
      }
    };
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_PEEK) {
        req.removeAllListeners('data');
        req.resume();
        resolve(null);
      } else chunks.push(chunk);
    });
    req.on('end', done);
    req.on('error', () => resolve(null));
  });
}

// The answer while the server cannot serve: state is 'starting' or 'stopping'.
export async function unavailable(req, res, { state, version, headers = {} }) {
  const path = new URL(req.url, 'http://local').pathname;
  const send = (status, body, extra = {}) => {
    res.writeHead(status, { ...headers, 'Cache-Control': 'no-store', 'Content-Type': 'application/json; charset=utf-8', ...extra });
    res.end(JSON.stringify(body));
  };
  // The host's health check. A server that is starting is up: it answers, and is about to
  // serve. One that is stopping is not, and says so.
  if (req.method === 'GET' && path === '/healthz') {
    return state === 'starting' ? send(200, { ok: true, version, starting: true }) : send(503, { ok: false, version, stopping: true }, { Connection: 'close' });
  }
  const message = state === 'starting' ? `Olna is starting. Try again in ${RETRY_AFTER} seconds.` : `Olna is restarting. Try again in ${RETRY_AFTER} seconds.`;
  // A new connection for the next try: through a proxy it may well reach the new server.
  const wait = { 'Retry-After': String(RETRY_AFTER), Connection: 'close' };
  // An agent's MCP client reads JSON-RPC: it gets an error for its own request, which says
  // when to try again, instead of a body it cannot place.
  if (req.method === 'POST' && MCP_PATH.test(path)) {
    const id = await readId(req);
    return send(503, { jsonrpc: '2.0', id, error: { code: -32000, message, data: { retry_after: RETRY_AFTER } } }, wait);
  }
  send(503, { ok: false, error: message, retry_after: RETRY_AFTER }, wait);
}

// Hands every request to the app once it is there, and answers 503 until then and while
// stopping. Requests that were handed to the app finish there, also after stopping() is called.
export function createGate({ version, headers = {} }) {
  let app = null;
  let state = 'starting';
  const gate = (req, res) => (state === 'ready' ? app(req, res) : unavailable(req, res, { state, version, headers }));
  gate.open = (handler) => {
    app = handler;
    if (state === 'starting') state = 'ready';
  };
  gate.stopping = () => {
    state = 'stopping';
  };
  gate.state = () => state;
  return gate;
}

// The database files in a data folder: the admin's, and one per person under users/.
function databaseFiles(dataDir, adminUser) {
  const files = [dbFile(dataDir, adminUser)];
  let names = [];
  try {
    names = readdirSync(join(dataDir, 'users'));
  } catch {}
  for (const name of names) {
    const file = join(dataDir, 'users', name, 'hale.db');
    if (!files.includes(file) && existsSync(file)) files.push(file);
  }
  return files;
}

// Opens every database once, in a worker thread, so that an upgrade runs while the server
// already answers. When it is done the files are at the current version, and opening them
// again on the main thread is quick. Answers { finished, stop }: finished resolves to the
// copies made before an upgrade, and stop() ends the worker when the server stops first.
// SQLite keeps a file whole when the thread is ended halfway, and the next start starts over.
export function prepareDatabases({ dataDir, adminUser = 'default' }) {
  const worker = new Worker(new URL(import.meta.url), { workerData: { task: 'prepare', dataDir, adminUser } });
  const finished = new Promise((resolve, reject) => {
    worker.once('message', (msg) => (msg.error ? reject(new Error(msg.error)) : resolve(msg.copies)));
    worker.once('error', reject);
    worker.once('exit', (code) => reject(new Error(`The databases were not opened: the worker stopped (${code}).`)));
  });
  return { finished, stop: () => worker.terminate() };
}

if (!isMainThread && workerData?.task === 'prepare') {
  try {
    const copies = [];
    for (const file of databaseFiles(workerData.dataDir, workerData.adminUser)) {
      const db = openDb(file);
      if (db.copiedTo) copies.push(db.copiedTo);
      db.close();
    }
    parentPort.postMessage({ copies });
  } catch (err) {
    parentPort.postMessage({ error: err.message });
  }
}

// Stops the server: no new connections, the requests under way get graceMs to finish, then
// whatever is left is cut off and close() runs (closing the databases). Answers when done.
export async function stopServer({ server, gate, close, graceMs = STOP_GRACE_MS }) {
  gate.stopping();
  // Takes no new connections, and closes the ones that wait idle between two requests.
  const closed = new Promise((resolve) => server.close(resolve));
  // A connection that finishes its request while this waits is idle from then on, and goes.
  const idle = setInterval(() => server.closeIdleConnections(), 50);
  let timer;
  await Promise.race([closed, new Promise((resolve) => (timer = setTimeout(resolve, graceMs)))]);
  clearInterval(idle);
  clearTimeout(timer);
  server.closeAllConnections();
  await close();
}
