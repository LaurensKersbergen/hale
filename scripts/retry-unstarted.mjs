// Starts the jobs of a CI run again that never got a machine, for .github/workflows/retry.yml.
//   GITHUB_TOKEN=... GITHUB_REPOSITORY=owner/name RUN_ID=123 node scripts/retry-unstarted.mjs
//   RETRIES=3     how many times at most
//   POLL_MS=30000 how long to wait between two looks at a run that is busy
// It stops as soon as a job really failed, or a newer push made the run pointless.
const { GITHUB_TOKEN, GITHUB_REPOSITORY, RUN_ID, GITHUB_API_URL = 'https://api.github.com' } = process.env;
const retries = Number(process.env.RETRIES ?? 3);
const pollMs = Number(process.env.POLL_MS ?? 30_000);
const repo = `${GITHUB_API_URL}/repos/${GITHUB_REPOSITORY}/actions`;

async function call(url, method = 'GET') {
  // A look may be asked again after a hiccup. A restart is asked once: it may have worked.
  for (let left = method === 'GET' ? 4 : 0; ; left--) {
    try {
      const res = await fetch(url, {
        method,
        headers: { Authorization: `Bearer ${GITHUB_TOKEN}`, Accept: 'application/vnd.github+json' },
        signal: AbortSignal.timeout(30_000),
      });
      if (res.ok) return method === 'GET' ? await res.json() : null;
      throw new Error(`GitHub answered ${res.status} to ${method} ${new URL(url).pathname}`);
    } catch (err) {
      if (left <= 0) throw err;
      await wait();
    }
  }
}

const wait = () => new Promise((resolve) => setTimeout(resolve, pollMs));
const neverStarted = (job) => job.conclusion === 'cancelled' && !job.runner_name && !job.steps?.length;

// Restarting an older run of a pull request would cancel the newer one: they share a
// concurrency group. A fork can use the same branch name, so the repository has to match too.
async function outdated(run) {
  if (run.event !== 'pull_request') return false;
  const query = new URLSearchParams({ event: run.event, branch: run.head_branch, per_page: '50' });
  const { workflow_runs: runs } = await call(`${repo}/workflows/${run.workflow_id}/runs?${query}`);
  return runs.some((r) => r.head_repository?.id === run.head_repository?.id && r.run_number > run.run_number);
}

async function finished() {
  for (;;) {
    const run = await call(`${repo}/runs/${RUN_ID}`);
    if (run.status === 'completed') return run;
    await wait();
  }
}

async function main() {
  let run = await finished();
  for (let n = 1; ; n++) {
    if (run.conclusion !== 'failure') return `The run ended in "${run.conclusion}". Nothing to retry.`;
    const { jobs } = await call(`${repo}/runs/${RUN_ID}/jobs?per_page=100`);
    const bad = jobs.filter((job) => !['success', 'skipped', 'neutral'].includes(job.conclusion));
    const real = bad.filter((job) => !neverStarted(job));
    if (real.length) return `Not retried, because this did run: ${real.map((job) => job.name).join('; ')}.`;
    if (!bad.length) return 'No job to retry.';
    const names = bad.map((job) => job.name).join('; ');
    if (n > retries) return `Still no machine after ${retries} retries: ${names}.`;
    if (await outdated(run)) return 'Not retried: a newer push has a run of its own.';
    console.log(`Retry ${n} of ${retries}: ${names}.`);
    const before = run.run_attempt;
    await call(`${repo}/runs/${RUN_ID}/rerun-failed-jobs`, 'POST');
    // For a moment GitHub still shows the attempt that is over.
    do {
      await wait();
      run = await finished();
    } while (run.run_attempt === before);
  }
}

console.log(await main());
