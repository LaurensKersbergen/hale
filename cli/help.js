// What "node hale", "node hale help <command>" and a mistyped command answer. The full text of
// a command is written once, in the usage lines of hale.js and cli/; this file finds it there.

// Every command in a few words, in the order someone needs them. A test checks none is missing.
export const GROUPS = [
  ['How you are doing', [
    ['today', 'where you stand today, and what to do about it'],
    ['week', 'the last 7 days, day by day, next to the week before'],
    ['sleep', 'your nights'],
    ['workouts', 'your workouts; "workouts stats" adds them up'],
    ['workout', 'one workout in detail'],
    ['metrics', 'every kind of reading you have, or some of them over time'],
    ['events', 'meals, the cycle and other things you logged'],
    ['briefing', 'the briefing your agents get'],
  ]],
  ['Connect', [
    ['pair', 'connect your iPhone'],
    ['connect', 'connect an assistant, with the steps for each app'],
    ['agent', 'the address an agent signs in at, or a key for one that cannot'],
    ['source', 'a link any other source sends measurements through'],
    ['links', 'what is connected'],
    ['allow', 'change what an agent may read or write'],
    ['revoke', 'disconnect a source or an agent'],
    ['activity', 'what agents read and changed'],
    ['undo', 'undo a change an agent made'],
    ['providers', 'connected accounts, such as Fitbit'],
    ['fetch', 'fetch from a connected account now'],
    ['disconnect', 'forget a connected account'],
    ['read-key', 'a key for a website that shows some of your data'],
    ['context-key', 'a key for an agent\'s hook or plugin'],
    ['key-links', 'whether a key may be part of a link'],
  ]],
  ['What your agents know', [
    ['profile', 'what you wrote about yourself for every agent'],
    ['targets', 'your targets'],
    ['memories', 'what you and your agents saved'],
    ['forget', 'forget a memory, or everything one source sent'],
    ['restore', 'bring a forgotten memory back'],
    ['context', 'what an agent gets at the start of a session'],
  ]],
  ['Your data', [
    ['import', 'load an export from the Health app'],
    ['export', 'everything you have stored, as JSON lines'],
    ['backup', 'a copy of the database'],
    ['sources', 'the devices and apps that delivered data'],
    ['runs', 'the log of deliveries'],
    ['prefer', 'which source counts'],
    ['retention', 'how long readings are kept'],
    ['raw', 'the stored payloads'],
    ['replay', 'read the stored payloads again'],
    ['erase', 'delete all health data'],
  ]],
  ['The server', [
    ['up', 'start it in the background'],
    ['down', 'stop it'],
    ['open', 'open the web page, signed in'],
    ['doctor', 'find what is wrong, and how to fix it'],
    ['watch', 'follow what comes in and what agents read, live'],
    ['status', 'where it is and what it holds'],
    ['health', 'version, disk and deliveries; status 1 when something needs attention'],
    ['rotate', 'fresh keys'],
    ['users', 'who is on it'],
    ['invite', 'invite someone'],
    ['reset-code', 'help someone who lost their key'],
    ['remove-user', 'remove someone and their data'],
  ]],
  ['This command', [
    ['help', 'everything about one command: node hale help pair'],
    ['completion', 'the Tab key completes commands in your shell'],
    ['version', 'which version this is'],
  ]],
];

const PERIOD = ['days=30', 'from=2026-01-01 to=2026-01-31'];
const EXAMPLES = {
  today: ['today', 'today 2026-01-31'],
  week: ['week', 'week 2026-01-31'],
  sleep: ['sleep', ...PERIOD.map((p) => `sleep ${p}`)],
  workouts: ['workouts --details', ...PERIOD.map((p) => `workouts ${p}`), 'workouts stats days=90'],
  workout: ['workout', 'workout running', 'workout 2026-01-31'],
  metrics: ['metrics', 'metrics steps hrv days=30', 'metrics weight bucket=month from=2025-01-01 to=2025-12-31'],
  events: ['events', 'events meal days=7'],
  pair: ['pair', 'pair --json --wait'],
  connect: ['connect', 'connect claude-code', 'connect fitbit'],
  agent: ['agent', 'agent Claude --areas=sleep,workouts'],
  allow: ['allow a3 briefing,sleep,workouts', 'allow a3 all --write=none'],
  targets: ['targets', 'targets steps=9000 sleep_hours=7.5'],
  profile: ['profile edit', 'profile set goals "Run 10 km in May"', 'profile birth_year=1986'],
  prefer: ['prefer steps Fitbit', "prefer '*' iPhone watch", 'prefer --reset'],
  export: ['export', 'export my-health.ndjson.gz'],
  completion: ['completion zsh', 'completion bash', 'completion fish'],
};

const pad = (rows) => {
  const width = Math.max(...GROUPS.flatMap(([, list]) => list.map(([name]) => name.length)));
  return rows.map(([name, what]) => `  ${name.padEnd(width)}   ${what}`).join('\n');
};

export const overview = () => `Usage: node hale <command>

${GROUPS.map(([title, list]) => `${title}\n${pad(list)}`).join('\n\n')}

"node hale help <command>" tells everything about one, "node hale help --all" about all of them.
Add --json for output a script or an agent can read.

The server is looked for on this computer. For one elsewhere, set HALE_URL and OWNER_KEY.
On a server you joined with an invitation, set HALE_URL and HALE_KEY (your own key).`;

export const allHelp = (usage) => usage;

// The entries of the usage text that are about one command: a line that starts with its name,
// and the lines under it that are further to the right.
export function helpFor(name, usage) {
  const entries = [];
  for (const line of usage.split('\n')) {
    if (/^ {2}\S/.test(line)) entries.push([line]);
    else if (/^ {3}/.test(line) && entries.length) entries.at(-1).push(line);
  }
  const own = entries.filter(([first]) => first.trim().split(/\s/)[0] === name);
  const examples = EXAMPLES[name];
  return [own.map((lines) => lines.join('\n')).join('\n'), ...(examples ? [`For example:\n${examples.map((e) => `  node hale ${e}`).join('\n')}`] : [])].join('\n\n');
}

// How many letters have to be typed, left out or swapped to get from one word to the other.
function distance(a, b) {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
    }
  }
  return d[a.length][b.length];
}

// The command someone probably meant, or null.
export function closest(typed, names) {
  const word = String(typed).toLowerCase();
  const near = names.map((name) => ({ name, d: name === word ? 0 : distance(word, name) })).sort((x, y) => x.d - y.d)[0];
  if (near && near.d <= (word.length <= 3 ? 1 : 2)) return near.name;
  return (word.length >= 3 && names.find((name) => name.startsWith(word))) || null;
}
