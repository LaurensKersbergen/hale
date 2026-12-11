import { createServer } from 'node:http';
import { resolve } from 'node:path';
import { dbFile, openDb } from './src/db.js';
import { createAuth, loadOwnerKey } from './src/auth.js';
import { createSecrets, loadMasterKeys, weakKey } from './src/secrets.js';
import { createApp, VERSION } from './src/app.js';
import { startScheduler } from './src/scheduler.js';
import { backfillSteps } from './src/intensity.js';
import { startJob } from './src/jobs.js';
import { dropPrivileges } from './src/privileges.js';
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
if (process.env.RAILWAY_ENVIRONMENT && !process.env.RAILWAY_VOLUME_MOUNT_PATH && process.env.HALE_ALLOW_EPHEMERAL !== '1') {
  logger.error('No volume is attached to this service, so nothing Hale stores would survive the next deploy. Attach a volume mounted at /data and deploy again. To run without one anyway, set HALE_ALLOW_EPHEMERAL=1.');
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

const db = openDb(dbFile(dataDir, process.env.HALE_USER || 'default'));
if (db.copiedTo) logger.info(`This database comes from an older version. A copy from before the upgrade is at ${db.copiedTo}`);
const owner = loadOwnerKey(dataDir);
const secrets = createSecrets(loadMasterKeys(dataDir));
const resealed = secrets.reseal(db);
if (resealed) logger.info(`Master key replaced: ${resealed} stored credential(s) re-encrypted. MASTER_KEY_PREVIOUS can be removed now.`);
const app = createApp({
  db,
  auth: createAuth(db, owner.key),
  secrets,
  publicUrl,
  dataDir,
  iosAppUrl: process.env.IOS_APP_URL || null,
});

const scheduler = startScheduler({ db, secrets, log: (line) => logger.warn(line) });
// Day values that are new in this version, for readings stored before it. In slices, so the
// server answers its health check meanwhile.
startJob('day values for stored readings', backfillSteps(db));

const server = createServer(app);
server.requestTimeout = 120_000;
server.listen(port, host, () => {
  const local = `http://${host === '0.0.0.0' ? 'localhost' : host}:${port}`;
  logger.info(`Hale is running on ${local}`, process.env.LOG_FORMAT === 'json' ? { version: VERSION, user: droppedTo ? droppedTo.uid : process.getuid?.() } : {});
  if (process.stdout.isTTY) {
    // The key sits in the URL fragment, which browsers never send to a server.
    console.log(`\n  Open ${local}/#key=${owner.key} to sign in,\n  or stay in the terminal: node hale pair\n`);
  } else if (owner.generated) {
    // Not printed when output is captured: logs of hosted services are kept by third parties.
    console.log(`First start: an owner key was generated. Read it with:  cat ${owner.file}`);
  }
});

const stop = () => {
  scheduler.stop();
  server.close(() => {
    db.close();
    process.exit(0);
  });
  setTimeout(() => process.exit(0), 3000).unref();
};
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
