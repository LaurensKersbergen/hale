import { chownSync, lstatSync, mkdirSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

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

// Hands a folder and what is in it to the user, touching only what is not theirs yet.
function give(path, uid, gid) {
  const stat = lstatSync(path);
  if (stat.uid !== uid || stat.gid !== gid) chownSync(path, uid, gid);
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
