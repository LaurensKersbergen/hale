import { lchownSync, lstatSync, mkdirSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';

// A host that mounts a disk as root (Railway does) forces a choice: run the whole server as
// root, or cannot write to the disk. Hale takes a third way: it starts as root, gives the
// data folder to an ordinary user, and becomes that user before it opens anything. A flaw in
// the server then has that user's rights, not root's.
//
// HALE_DROP_TO names the user: "node", or "1000:1000". Unset, or not started as root: nothing
// happens.

function lookup(to) {
  const ids = /^(\d+):(\d+)$/.exec(to);
  if (ids) return { uid: Number(ids[1]), gid: Number(ids[2]) };
  const line = readFileSync('/etc/passwd', 'utf8').split('\n').find((l) => l.split(':')[0] === to);
  if (!line) throw new Error(`HALE_DROP_TO names the user "${to}", who does not exist here.`);
  const [, , uid, gid] = line.split(':');
  return { uid: Number(uid), gid: Number(gid) };
}

// Hands a folder and what is in it to the user, touching only what is not theirs yet. A
// link is handed over as a link and never followed: this runs as root, and a link placed in
// the data folder must not be a way to give away a file somewhere else.
function give(path, uid, gid) {
  const stat = lstatSync(path);
  if (stat.uid !== uid || stat.gid !== gid) lchownSync(path, uid, gid);
  if (stat.isDirectory()) for (const name of readdirSync(path)) give(join(path, name), uid, gid);
}

// Returns { uid, gid } when the process changed user, otherwise null.
export function dropPrivileges(dataDir, to = process.env.HALE_DROP_TO) {
  if (!to || typeof process.getuid !== 'function' || process.getuid() !== 0) return null;
  const { uid, gid } = lookup(to);
  if (uid === 0) return null;
  mkdirSync(dataDir, { recursive: true });
  give(dataDir, uid, gid);
  // Groups first: after setuid the process may no longer change them.
  process.setgroups([gid]);
  process.setgid(gid);
  process.setuid(uid);
  return { uid, gid };
}

const onRailway = (env) => Boolean(env.RAILWAY_ENVIRONMENT_NAME || env.RAILWAY_ENVIRONMENT || env.RAILWAY_PROJECT_ID);

// Whether the caller's address is taken from X-Forwarded-For. TRUST_PROXY=1 says a proxy is
// in front, TRUST_PROXY=0 says there is none. Without either it is on when the server runs
// on Railway, where a proxy is always in front: otherwise every caller would share the
// proxy's address, and one stranger's wrong keys would lock everyone out.
export function trustsProxy(env = process.env) {
  if (env.TRUST_PROXY === '1') return true;
  if (env.TRUST_PROXY === '0') return false;
  return onRailway(env);
}

// True on Railway when nothing persistent is mounted for the data. Railway sets
// RAILWAY_VOLUME_MOUNT_PATH when a volume is attached; a data folder that sits on another
// disk than its parent counts as well, so a volume is never mistaken for none.
export function railwayWithoutVolume(env = process.env, dataDir) {
  if (!onRailway(env) || env.RAILWAY_VOLUME_MOUNT_PATH) return false;
  try {
    if (statSync(dataDir).dev !== statSync(dirname(dataDir)).dev) return false;
  } catch {}
  return true;
}
