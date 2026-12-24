import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const SCRIPT = fileURLToPath(new URL('../scripts/retry-unstarted.mjs', import.meta.url));
const passed = { name: 'Server', conclusion: 'success', runner_name: 'GitHub Actions 1', steps: [{}] };
const noMac = { name: 'iPhone app', conclusion: 'cancelled', runner_name: '', steps: [] };
const broken = { name: 'iPhone app', conclusion: 'failure', runner_name: 'GitHub Actions 2', steps: [{}] };

// A stand-in for GitHub. attempts holds the jobs of each attempt; a restart goes to the next.
async function retry(attempts, { event = 'pull_request', others = [], hiccups = 0 } = {}) {
  let at = 0;
  let stale = 0;
  let restarts = 0;
  const run = (n) => ({
    id: 7, run_number: 40, workflow_id: 3, event, head_branch: 'me/work', head_repository: { id: 1 }, status: 'completed', run_attempt: n + 1,
    conclusion: attempts[n].every((job) => job.conclusion === 'success') ? 'success' : 'failure',
  });
  const server = createServer((req, res) => {
    const { pathname } = new URL(req.url, 'http://local');
    const send = (status, body) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(body)); };
    if (req.headers.authorization !== 'Bearer t') return send(401, {});
    if (hiccups-- > 0) return send(502, {});
    if (req.method === 'POST' && pathname === '/repos/o/r/actions/runs/7/rerun-failed-jobs') {
      restarts++; at++; stale = 1;
      return send(201, {});
    }
    // Right after a restart GitHub still shows the attempt before it once.
    if (pathname === '/repos/o/r/actions/runs/7') return send(200, run(stale-- > 0 ? at - 1 : at));
    if (pathname === '/repos/o/r/actions/runs/7/jobs') return send(200, { jobs: attempts[at] });
    if (pathname === '/repos/o/r/actions/workflows/3/runs') return send(200, { workflow_runs: [run(at), ...others] });
    return send(404, {});
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const env = { PATH: process.env.PATH, GITHUB_TOKEN: 't', GITHUB_REPOSITORY: 'o/r', RUN_ID: '7', POLL_MS: '5', GITHUB_API_URL: `http://127.0.0.1:${server.address().port}` };
  const out = await new Promise((resolve) => execFile(process.execPath, [SCRIPT], { env, timeout: 20_000 }, (error, stdout) => resolve({ code: error?.code ?? 0, stdout })));
  server.close();
  return { ...out, restarts };
}

test('a job that never got a machine is started again until it has run', async () => {
  const out = await retry([[passed, noMac], [passed, noMac], [passed, passed]]);
  assert.equal(out.code, 0);
  assert.equal(out.restarts, 2);
  assert.match(out.stdout, /ended in "success"/);
});

test('retrying stops after three times', async () => {
  const out = await retry([[noMac], [noMac], [noMac], [noMac], [noMac]]);
  assert.equal(out.restarts, 3);
  assert.match(out.stdout, /Still no machine after 3 retries: iPhone app\./);
});

test('a job that ran and failed is not retried, also next to one that never started', async () => {
  assert.equal((await retry([[passed, broken], [passed]])).restarts, 0);
  assert.equal((await retry([[noMac, broken], [passed]])).restarts, 0);
  // It got its machine at the second try, and then the build was wrong.
  const later = await retry([[noMac], [broken], [passed]]);
  assert.equal(later.restarts, 1);
  assert.match(later.stdout, /Not retried, because this did run: iPhone app\./);
});

test('an older run of a pull request is left alone: a restart would cancel the newer one', async () => {
  const newer = { id: 8, run_number: 41, head_repository: { id: 1 } };
  assert.equal((await retry([[noMac], [passed]], { others: [newer] })).restarts, 0);
  // The same branch name in somebody's fork, and runs on main, are not in the way.
  assert.equal((await retry([[noMac], [passed]], { others: [{ ...newer, head_repository: { id: 2 } }] })).restarts, 1);
  assert.equal((await retry([[noMac], [passed]], { event: 'push', others: [newer] })).restarts, 1);
});

test('a hiccup at GitHub does not end the retrying', async () => {
  assert.equal((await retry([[noMac], [passed]], { hiccups: 2 })).restarts, 1);
});
