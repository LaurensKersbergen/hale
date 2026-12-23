import { createServer } from 'node:http';
import { resolve } from 'node:path';
import { loadOwnerKey } from './src/auth.js';
import { openAccounts } from './src/accounts.js';
import { createSecrets, loadMasterKeys, weakKey } from './src/secrets.js';
import { SECURITY_HEADERS, createApp, VERSION } from './src/app.js';
import { SENDS_GRACE_MS, STOP_GRACE_MS, createGate, prepareDatabases, stopServer } from './src/lifecycle.js';
import { startScheduler } from './src/scheduler.js';
import { napBackfillSteps } from './src/aggregate.js';
import { backfillSteps } from './src/intensity.js';
import { startJob } from './src/jobs.js';
import { createSends, defaultWorkers } from './src/sends.js';
import { dropPrivileges, railwayWithoutVolume, trustsProxy } from './src/privileges.js';
import * as logger from './src/log.js';

// On Railway the data folder is the attached volume, and the public address is known.
const dataDir = resolve(process.env.DATA_DIR || process.env.RAILWAY_VOLUME_MOUNT_PATH || './data');
const production = process.env.NODE_ENV === 'production';
const publicUrl = process.env.PUBLIC_URL || (process.env.RAILWAY_PUBLIC_DOMAIN ? `https://${process.env.RAILWAY_PUBLIC_DOMAIN}` : null);
const port = Number(process.env.PORT || 4319);
const host = process.env.HOST || '0.0.0.0';

// Health data and keys are readable by the service user only.
process.umask(0o077);

// Without a volume everything Hale stores is gone at the next deploy. That is not a state to
// run in quietly: the deploy fails, and the reason is the first line of its log.
if (railwayWithoutVolume(process.env, dataDir) && process.env.HALE_ALLOW_EPHEMERAL !== '1') {
  logger.error('No volume is attached to this service, so nothing Olna stores would survive the next deploy. Attach a volume mounted at /data and deploy again. To run without one anyway, set HALE_ALLOW_EPHEMERAL=1.');
  process.exit(1);
}

// Started as root (a host that mounts the disk as root): hand the data folder to an ordinary
// user and continue as that user.
const droppedTo = dropPrivileges(dataDir);

// A server on the internet does not start with a key that can be guessed.
if (production && process.env.OWNER_KEY) {
  const weak = weakKey(process.env.OWNER_KEY);
  if (weak) {
    logger.error(`OWNER_KEY is ${weak}. Set a random value of 32 characters or more: node hale rotate prints one.`);
    process.exit(1);
  }
}

const owner = loadOwnerKey(dataDir);
const secrets = createSecrets(loadMasterKeys(dataDir));
// What phones send is stored in processes of their own, so the server answers everyone else
// meanwhile. They start when the first send comes in, which is after the databases are ready.
const wanted = Number(process.env.INGEST_WORKERS || NaN);
const sends = createSends({ workers: Number.isInteger(wanted) && wanted >= 0 ? wanted : defaultWorkers() });

// The server listens before it opens anything heavy, and answers 503 with Retry-After until
// the databases are open and upgraded (src/lifecycle.js). A deploy that upgrades a large
// database then gives the phone and the agents a clear "starting" instead of no answer.
const gate = createGate({ version: VERSION, headers: SECURITY_HEADERS });
const server = createServer(gate);
server.requestTimeout = 120_000;
let accounts = null;
let scheduler = null;
let preparing = null;
let stopping = false;
const started = Date.now();

server.listen(port, host, () => {
  const local = `http://${host === '0.0.0.0' ? 'localhost' : host}:${server.address().port}`;
  logger.info(`Olna is running on ${local}`, process.env.LOG_FORMAT === 'json' ? { version: VERSION, user: droppedTo ? droppedTo.uid : process.getuid?.() } : {});
  if (process.stdout.isTTY) {
    // The key sits in the URL fragment, which browsers never send to a server.
    console.log(`\n  Open ${local}/#key=${owner.key} to sign in,\n  or stay in the terminal: node hale pair\n`);
  } else if (owner.generated) {
    // Not printed when output is captured: logs of hosted services are kept by third parties.
    console.log(`First start: an owner key was generated. Read it with:  cat ${owner.file}`);
  }
  open().catch((err) => {
    // Stopping ends the worker that opens them; that is not a failure.
    if (stopping) return;
    // A database that cannot be opened or upgraded is not served half. The host restarts the
    // server (its restart policy, docs/railway.md), and the log says why.
    logger.error(`The databases could not be opened: ${err.message}`);
    process.exit(1);
  });
});

async function open() {
  preparing = prepareDatabases({ dataDir, adminUser: process.env.HALE_USER || 'default' });
  const copies = await preparing.finished;
  preparing = null;
  if (stopping) return;
  for (const copy of copies) logger.info(`A database comes from an older version. A copy from before the upgrade is at ${copy}`);
  // Everyone on this server, each with a database of their own. The holder of the owner key
  // is the admin, and their database is the one in the data folder itself, as before.
  accounts = openAccounts({
    dataDir,
    ownerKey: owner.key,
    adminUser: process.env.HALE_USER || 'default',
    maxOpen: Number(process.env.MAX_OPEN_DATABASES) || 512,
    onRemove: (file) => sends.forget(file),
    // Runs whenever a person's database is opened.
    onOpen(db) {
      if (db.copiedTo) logger.info(`A database comes from an older version. A copy from before the upgrade is at ${db.copiedTo}`);
      const resealed = secrets.reseal(db);
      if (resealed) logger.info(`Master key replaced: ${resealed} stored credential(s) re-encrypted. MASTER_KEY_PREVIOUS can be removed now.`);
    },
  });
  const app = createApp({
    accounts,
    sends,
    secrets,
    publicUrl,
    dataDir,
    iosAppUrl: process.env.IOS_APP_URL || null,
    // Behind a proxy the caller's address is in a header. Anyone can write that header, so it
    // is only believed when the server is told a proxy is there, or runs on Railway, where one
    // always is. TRUST_PROXY=0 turns it off.
    trustProxy: trustsProxy(process.env),
    // Run as a service for other people: consent is asked of everyone, and the admin hears it
    // while the privacy statement is unfinished.
    hosted: process.env.HOSTED === '1',
  });
  gate.open(app);
  logger.info(`Olna is ready: the databases were opened in ${Date.now() - started} ms.`);

  // Without a public address the server only knows where it is from what a caller says, and
  // that is believed on this computer and the local network only.
  if (!publicUrl) logger.warn('PUBLIC_URL is not set. Agents can sign in only when they reach this server on this computer or the local network, and not through a proxy (TRUST_PROXY). On any other address, set PUBLIC_URL to the address people use, for example https://hale.example.com.');

  // Nothing is fetched for a person who is asked for consent and has not given it.
  scheduler = startScheduler({ people: accounts, secrets, sends, allowed: (user) => !app.consentNeeded(user), log: (line) => logger.warn(line) });
  // Day values that are new in this version, for readings stored before it. In slices, so the
  // server answers meanwhile. One person after the other.
  accounts.each((db, user) => Promise.all([
    startJob('day values for stored readings', backfillSteps(db), { owner: user.id, db }).finished,
    startJob('nights in stored readings', napBackfillSteps(db), { owner: user.id, db }).finished,
  ])).catch(() => {});
}

// SIGTERM is how a host stops the old version at a deploy. Requests under way get a few
// seconds to finish, the databases are closed properly, and the process ends with 0. A second
// signal (Ctrl-C twice) ends it at once.
const stop = (signal) => {
  if (stopping) process.exit(0);
  stopping = true;
  logger.info(`${signal}: stopping. Requests under way get up to ${STOP_GRACE_MS / 1000} seconds to finish.`);
  scheduler?.stop();
  preparing?.stop();
  // New requests get 503 from the gate; sends that came in before the signal are stored, in
  // the grace time. Then the processes that store sends finish the one they are on and close
  // their databases, and the server closes its own. A send is stored in one transaction, so a
  // host that cuts this short leaves it in whole or not at all, and the phone sends it again.
  const closeSends = () => Promise.race([sends.close(), new Promise((done) => setTimeout(done, SENDS_GRACE_MS).unref())]);
  stopServer({ server, gate, close: () => closeSends().then(() => accounts?.close()) })
    .catch((err) => logger.error(`Stopping went wrong: ${err.message}`))
    .finally(() => process.exit(0));
};
process.on('SIGINT', () => stop('SIGINT'));
process.on('SIGTERM', () => stop('SIGTERM'));
