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
const app = createApp({ db, auth: createAuth(db, owner.key), publicUrl: process.env.PUBLIC_URL || null });

const server = createServer(app);
server.requestTimeout = 120_000;
server.listen(port, host, () => {
  console.log(`Vitals is running on http://${host === '0.0.0.0' ? 'localhost' : host}:${port}`);
  if (owner.generated) {
    // The key itself is never printed: logs of hosted services are kept by third parties.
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
