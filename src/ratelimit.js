// Limits kept in memory. They start empty after a restart, which is fine: they slow down
// guessing and runaway clients, they are not a record of anything.

// Counts wrong attempts, per client and in total. A client can change its address, so the
// total is what holds when every attempt comes from somewhere else.
export function createFailureGate({ max = 8, maxTotal = 100, windowMs = 15 * 60_000 } = {}) {
  const byClient = new Map();
  let recent = [];
  const seconds = (ms) => Math.max(1, Math.ceil(ms / 1000));

  return {
    // How many seconds this client has to wait, or 0 when it may try.
    wait(client, now = Date.now()) {
      recent = recent.filter((t) => now - t < windowMs);
      if (recent.length >= maxTotal) return seconds(recent[0] + windowMs - now);
      const f = byClient.get(client);
      if (f && f.count >= max && now - f.first < windowMs) return seconds(f.first + windowMs - now);
      return 0;
    },
    fail(client, now = Date.now()) {
      recent.push(now);
      const f = byClient.get(client);
      if (!f || now - f.first >= windowMs) byClient.set(client, { count: 1, first: now });
      else f.count++;
      if (byClient.size > 10_000) byClient.clear();
    },
    pass(client) {
      byClient.delete(client);
    },
  };
}

// Counts requests per key in a fixed window. take() answers 0 when the request may go on,
// or the number of seconds until the window ends.
export function createRateLimiter({ max, windowMs = 60_000 }) {
  const windows = new Map();
  return {
    take(key, now = Date.now()) {
      let w = windows.get(key);
      if (!w || now - w.first >= windowMs) {
        if (windows.size > 10_000) {
          for (const [k, old] of windows) if (now - old.first >= windowMs) windows.delete(k);
          if (windows.size > 10_000) windows.clear();
        }
        windows.set(key, (w = { count: 0, first: now }));
      }
      w.count++;
      return w.count > max ? Math.max(1, Math.ceil((w.first + windowMs - now) / 1000)) : 0;
    },
  };
}
