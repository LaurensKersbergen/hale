// One writer at a time for each database file. SQLite lets one connection write and makes the
// others wait, and a wait inside SQLite stops the whole process. With sends stored in
// processes of their own (sends.js) the server would then stand still for everyone while one person's
// data goes in. So whoever is about to write waits here first, without holding anything up.
//
// Never take a turn while holding one for the same database: it would wait for itself.
const lines = new Map();
// Every database in memory has the same path and is a database of its own.
const keyOf = (db) => (!db.path || db.path === ':memory:' ? db : db.path);

// Resolves with a function that ends the turn. Turns are given in the order they were asked
// for; first goes in front of who is waiting. With maxWaitMs it resolves with null when the turn did not come in time.
export function takeTurn(db, { maxWaitMs = null, first = false } = {}) {
  const key = keyOf(db);
  const pass = () => {
    let ended = false;
    return () => {
      if (ended) return;
      ended = true;
      const next = lines.get(key).shift();
      if (next) next();
      else lines.delete(key);
    };
  };
  const line = lines.get(key);
  if (!line) {
    lines.set(key, []);
    return Promise.resolve(pass());
  }
  return new Promise((resolve) => {
    let timer = null;
    const start = () => {
      clearTimeout(timer);
      resolve(pass());
    };
    if (first) line.unshift(start);
    else line.push(start);
    if (maxWaitMs != null) {
      timer = setTimeout(() => {
        line.splice(line.indexOf(start), 1);
        resolve(null);
      }, maxWaitMs);
    }
  });
}
