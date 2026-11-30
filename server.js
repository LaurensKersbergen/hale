import { createServer } from 'node:http';
import { join, resolve } from 'node:path';
import { openDb } from './src/db.js';
import { createAuth, loadOwnerKey } from './src/auth.js';
import { createApp } from './src/app.js';

const dataDir = resolve(process.env.DATA_DIR || './data');
const port = Number(process.env.PORT || 4319);
const host = process.env.HOST || '0.0.0.0';

// Health data and keys are readable by the service user only.
process.umask(0o077);

const db = openDb(join(dataDir, 'vitals.db'));
const owner = loadOwnerKey(dataDir);
const app = createApp({
  db,
  auth: createAuth(db, owner.key),
  publicUrl: process.env.PUBLIC_URL || null,
  iosAppUrl: process.env.IOS_APP_URL || null,
});

const server = createServer(app);
server.requestTimeout = 120_000;
server.listen(port, host, () => {
  const local = `http://${host === '0.0.0.0' ? 'localhost' : host}:${port}`;
  console.log(`Vitals is running on ${local}`);
  if (process.stdout.isTTY) {
    // The key sits in the URL fragment, which browsers never send to a server.
    console.log(`\n  Open ${local}/#key=${owner.key} to sign in,\n  or stay in the terminal: node vitals pair\n`);
  } else if (owner.generated) {
    // Not printed when output is captured: logs of hosted services are kept by third parties.
    console.log(`First start: an owner key was generated. Read it with:  cat ${owner.file}`);
  }
});

const stop = () => {
  server.close(() => {
    db.close();
    process.exit(0);
  });
  setTimeout(() => process.exit(0), 3000).unref();
};
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
