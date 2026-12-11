import { createServer } from 'node:http';
import { resolve } from 'node:path';
import { dbFile, openDb } from './src/db.js';
import { createAuth, loadOwnerKey } from './src/auth.js';
import { createSecrets, loadMasterKeys, weakKey } from './src/secrets.js';
import { createApp } from './src/app.js';
import { startScheduler } from './src/scheduler.js';
import { backfillDerived } from './src/intensity.js';

// On Railway the data folder is the attached volume, and the public address is known.
const dataDir = resolve(process.env.DATA_DIR || process.env.RAILWAY_VOLUME_MOUNT_PATH || './data');
const production = process.env.NODE_ENV === 'production';
const publicUrl = process.env.PUBLIC_URL || (process.env.RAILWAY_PUBLIC_DOMAIN ? `https://${process.env.RAILWAY_PUBLIC_DOMAIN}` : null);
const port = Number(process.env.PORT || 4319);
const host = process.env.HOST || '0.0.0.0';

// Health data and keys are readable by the service user only.
process.umask(0o077);

// A server on the internet does not start with a key that can be guessed.
if (production && process.env.OWNER_KEY) {
  const weak = weakKey(process.env.OWNER_KEY);
  if (weak) {
    console.error(`OWNER_KEY is ${weak}. Set a random value of 32 characters or more: node hale rotate prints one.`);
    process.exit(1);
  }
}
if (process.env.RAILWAY_ENVIRONMENT && !process.env.RAILWAY_VOLUME_MOUNT_PATH) {
  console.error('WARNING: no volume is attached to this service. Everything Hale stores is lost at the next deploy. Attach a volume mounted at /data.');
}

const db = openDb(dbFile(dataDir, process.env.HALE_USER || 'default'));
backfillDerived(db);
const owner = loadOwnerKey(dataDir);
const secrets = createSecrets(loadMasterKeys(dataDir));
const resealed = secrets.reseal(db);
if (resealed) console.log(`Master key replaced: ${resealed} stored credential(s) re-encrypted. MASTER_KEY_PREVIOUS can be removed now.`);
const app = createApp({
  db,
  auth: createAuth(db, owner.key),
  secrets,
  publicUrl,
  iosAppUrl: process.env.IOS_APP_URL || null,
});

const scheduler = startScheduler({ db, secrets });

const server = createServer(app);
server.requestTimeout = 120_000;
server.listen(port, host, () => {
  const local = `http://${host === '0.0.0.0' ? 'localhost' : host}:${port}`;
  console.log(`Hale is running on ${local}`);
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
