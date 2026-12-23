// Olna for OpenCode: adds your Olna health context to the system prompt of every session.
// Copy this file to ~/.config/opencode/plugins/olna.js and set OLNA_URL and OLNA_KEY.
//
// It fetches GET $OLNA_URL/api/context with the key as a Bearer token, at most every five
// minutes, and waits for it at most three seconds. When the server is down or the key is
// wrong it adds nothing and says nothing: a session never waits on Olna or breaks because of it.
//
// Not tried in OpenCode yet. It follows the plugin documentation of December 2026: OpenCode 2
// calls setup(ctx) and its "context" hook before every model call, OpenCode 1 calls server()
// and its "experimental.chat.system.transform" hook. No imports, no dependencies.

const HEADING = '# Olna health context';
const KEEP_MS = 5 * 60 * 1000;
const WAIT_MS = 3000;

let text = null;
let fetched = 0;
let pending = null;

async function fetchContext() {
  const url = process.env.OLNA_URL;
  const key = process.env.OLNA_KEY;
  if (!url || !key || !/^https?:\/\//.test(url)) return null;
  try {
    const res = await fetch(`${url.replace(/\/+$/, '')}/api/context`, {
      headers: { authorization: `Bearer ${key}`, accept: 'text/markdown' },
      redirect: 'error',
      signal: AbortSignal.timeout(WAIT_MS),
    });
    if (!res.ok) return null;
    const body = (await res.text()).trim();
    return body.startsWith(HEADING) ? body.slice(0, 8000) : null;
  } catch {
    return null;
  }
}

// The context, fetched again when it is older than KEEP_MS. Never throws.
function context() {
  if (Date.now() - fetched > KEEP_MS && !pending) {
    pending = fetchContext().then((fresh) => {
      if (fresh) text = fresh;
      fetched = Date.now();
      pending = null;
    });
  }
  return pending ? pending.then(() => text) : Promise.resolve(text);
}

export default {
  id: 'olna',
  // OpenCode 2.
  async setup(ctx) {
    await context();
    ctx.session.hook('context', (event) => {
      context();
      if (text) event.system.push({ type: 'text', text });
    });
  },
  // OpenCode 1.
  async server() {
    return {
      'experimental.chat.system.transform': async (_input, output) => {
        const t = await context();
        if (t) output.system.push(t);
      },
    };
  },
};
