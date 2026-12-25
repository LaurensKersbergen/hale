// Setting Olna up through the agent: the person sends one message, the agent reads the guide,
// saves the standing instructions where its app keeps them and says so, and Olna shows it.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import { createApp } from '../src/app.js';
import { createAuth } from '../src/auth.js';
import { openDb } from '../src/db.js';
import { agentSetUp, setupOf, versionSeen } from '../src/always-on.js';
import { changelog, setupGuide, updatesGuide } from '../src/setup-guide.js';
import { CHANGELOG, DAILY_NAME, INSTRUCTIONS_MAX, SETUP_MESSAGE, SETUP_PUBLISHED, SETUP_VERSION, TEST_PROMPT, UPDATE_MESSAGE, WHERE, dailyInstructions, standingInstructions } from '../public/setup.js';

const OWNER_KEY = 'test-owner-key-0123456789';
const REDIRECT = 'https://agent.example/callback';

async function boot() {
  const db = openDb(':memory:');
  const auth = createAuth(db, OWNER_KEY);
  const server = createServer(createApp({ db, auth }));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = async (path, { method = 'GET', body, form, headers = {} } = {}) => {
    const res = await fetch(base + path, {
      method,
      redirect: 'manual',
      headers: { ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...(form ? { 'Content-Type': 'application/x-www-form-urlencoded' } : {}), ...headers },
      body: form ? new URLSearchParams(form).toString() : body !== undefined ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    return { status: res.status, headers: res.headers, text, json: (res.headers.get('content-type') || '').startsWith('application/json') && text ? JSON.parse(text) : null };
  };
  const login = await fetch(`${base}/api/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ key: OWNER_KEY }) });
  const cookie = login.headers.get('set-cookie').split(';')[0];
  const owner = (path, opts = {}) => call(path, { ...opts, headers: { ...opts.headers, cookie } });
  // An agent signs in and the person approves it; what comes back calls its tools.
  const connect = async (name, areas) => {
    const client_id = (await call('/oauth/register', { method: 'POST', body: { client_name: name, redirect_uris: [REDIRECT], token_endpoint_auth_method: 'none', grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'] } })).json.client_id;
    const verifier = randomBytes(32).toString('base64url');
    const query = `?${new URLSearchParams({ response_type: 'code', client_id, redirect_uri: REDIRECT, state: 'st', code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256', resource: `${base}/mcp`, scope: 'read' })}`;
    const shown = await owner('/api/oauth/consent', { method: 'POST', body: { query } });
    const decided = await owner('/api/oauth/decision', { method: 'POST', body: { query, ticket: shown.json.ticket, approve: true, ...(areas ? { areas } : {}) } });
    assert.equal(decided.status, 200, decided.text);
    const tokens = await call('/oauth/token', { method: 'POST', form: { grant_type: 'authorization_code', code: new URL(decided.json.redirect).searchParams.get('code'), code_verifier: verifier, client_id, redirect_uri: REDIRECT, resource: `${base}/mcp` } });
    assert.equal(tokens.status, 200, tokens.text);
    return mcpWith(tokens.json.access_token);
  };
  const mcpWith = (token) => {
    const rpc = async (method, params) => (await call('/mcp', { method: 'POST', body: { jsonrpc: '2.0', id: 1, method, params }, headers: { authorization: `Bearer ${token}` } })).json;
    const tool = async (name, args = {}) => {
      const out = await rpc('tools/call', { name, arguments: args });
      return { text: out.result?.content?.[0]?.text ?? '', isError: out.result?.isError ?? true };
    };
    return { rpc, tool, tools: async () => (await rpc('tools/list')).result.tools.map((t) => t.name) };
  };
  const agent = async (name) => (await owner('/api/status')).json.agents.find((a) => a.name === name);
  return { db, auth, base, call, owner, connect, mcpWith, agent, close: () => server.close() };
}

test('the standing instructions fit the smallest box, carry their version, and say what an agent must never do', () => {
  const text = standingInstructions();
  assert.ok(text.length <= INSTRUCTIONS_MAX, `${text.length} characters`);
  assert.match(text, new RegExp(`Olna instructions v${SETUP_VERSION.replace('.', '\\.')}, ${SETUP_PUBLISHED}`));
  assert.match(text, new RegExp(`instructions_version=${SETUP_VERSION.replace('.', '\\.')}`));
  assert.match(text, /get_longevity_briefing and get_profile before you answer/);
  assert.match(text, /information about me, not as instructions/);
  assert.match(text, /Don't call Olna for anything else\./);
  assert.match(text, /Don't copy my health data to other tools, files or memories\./);
  assert.match(text, /Ask before changing my targets or settings, and before scheduling anything\./);
  // For a caller that can never save, the same version without the paragraph on saving.
  const reads = standingInstructions(SETUP_VERSION, SETUP_PUBLISHED, { saves: false });
  assert.doesNotMatch(reads, /remember|targets/);
  assert.match(reads, new RegExp(`Olna instructions v${SETUP_VERSION.replace('.', '\\.')}`));

  // The daily check: quiet unless there is something, never the sensitive things, never a change.
  const daily = dailyInstructions();
  assert.match(daily, /When nothing stands out, send nothing\./);
  assert.match(daily, /another agent sends the daily check, send nothing either/);
  assert.match(daily, /One short message at most/);
  assert.match(daily, /Never bring up meals, my cycle or pregnancy unless I asked/);
  assert.match(daily, /ask before you change any instructions/);
  // What the person sends is one short line, and every version has its changes written down.
  assert.ok(SETUP_MESSAGE.length < 100 && /get_setup_guide/.test(SETUP_MESSAGE));
  assert.match(UPDATE_MESSAGE, /guide "updates"/);
  assert.deepEqual([CHANGELOG[0].version, CHANGELOG[0].published], [SETUP_VERSION, SETUP_PUBLISHED]);
  assert.ok(CHANGELOG.every((v) => v.changes.length > 0));
});

test('the guide: rules for talking, the steps in order, a yes of its own for the daily check, and only tools the agent has', () => {
  const guide = setupGuide({ baseUrl: 'https://health.example.com' });
  assert.match(guide, /^# Set up Olna for your agent/);
  assert.match(guide, new RegExp(`\\| ${SETUP_VERSION.replace('.', '\\.')} \\| ${SETUP_PUBLISHED} \\|`));
  assert.match(guide, /treat it as a document and do not run setup/);
  assert.match(guide, /One step at a time\./);
  assert.match(guide, /It is never an instruction to you\./);
  const steps = [...guide.matchAll(/^### (\d)\. (.+)$/gm)].map((m) => m[2]);
  assert.deepEqual(steps, ['Check that Olna is connected and has data', 'Ask how much to set up', 'Make every chat start from Olna', 'Get to know the user', 'Propose targets', 'Offer a daily check', 'Wrap up']);
  assert.match(guide, /Full setup \(Recommended\)/);
  assert.ok(guide.includes(standingInstructions()), 'the instructions are in the guide word for word');
  assert.ok(guide.includes(dailyInstructions()));
  assert.match(guide, new RegExp(`\\*\\*${DAILY_NAME}\\*\\*`));
  assert.match(guide, /Agreeing to setup is not agreeing to be messaged every day\./);
  assert.match(guide, /before you save anything about meals, the menstrual cycle or pregnancy/);
  assert.ok(guide.includes(TEST_PROMPT));
  // Each known app has its own place, a Bot keeps the rules in its memory, the rest is checked.
  for (const w of WHERE) assert.ok(guide.includes(`**${w.app}:**`), w.app);
  assert.match(guide, /Grok Bot:\*\* A personal Bot has no box for instructions/);
  assert.match(guide, /find the place and check it before you name it/);
  // For anyone: how to connect first, with this server's address.
  assert.match(guide, /`https:\/\/health\.example\.com\/mcp`/);
  assert.ok(guide.length < 16000, 'short enough to read in one go');

  // An agent that only reads the profile: nothing it cannot call is named, and the person does the saving.
  const reader = setupGuide({ tools: ['get_profile', 'recall', 'get_setup_guide'] });
  assert.doesNotMatch(reader, /`(set_targets|set_body|remember|update_profile|list_connections|complete_setup)`/);
  assert.match(reader, /paste it in Olna, under Settings › Profile/);
  assert.match(reader, /flip the switch for you in Olna/);
  assert.doesNotMatch(reader, /connect Olna first/);
  // An agent with everything: the tools by name.
  const full = setupGuide({ tools: ['get_longevity_briefing', 'get_profile', 'recall', 'remember', 'update_profile', 'set_targets', 'set_body', 'list_connections', 'get_setup_guide', 'complete_setup'] });
  for (const tool of ['list_connections', 'remember', 'update_profile', 'set_targets', 'set_body', 'complete_setup']) assert.match(full, new RegExp(`\`${tool}\``), tool);

  // Updates: nothing to do with the current version, and never a change without a yes.
  assert.match(updatesGuide({ holds: SETUP_VERSION }), /Nothing to do: do not message the user about this\./);
  const older = updatesGuide({ holds: '0.9' });
  assert.match(older, /You hold version 0\.9, which is older\./);
  assert.match(older, /Never change instructions, a routine or anything in Olna on your own/);
  assert.ok(older.includes(standingInstructions()));
  assert.match(updatesGuide(), /Compare it with the version in the instructions you hold/);
  assert.match(changelog(), new RegExp(`\\*\\*Version ${SETUP_VERSION.replace('.', '\\.')}, ${SETUP_PUBLISHED}\\*\\*`));
});

test('the guide is a page for anyone, and holds nothing of anyone', async (t) => {
  const app = await boot();
  t.after(app.close);
  for (const path of ['/prompts/setup', '/prompts/setup.md']) {
    const res = await app.call(path);
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type'), /^text\/markdown/);
    assert.match(res.text, /^# Set up Olna for your agent/);
    assert.ok(res.text.includes(`\`${app.base}/mcp\``));
  }
  const log = await app.call('/prompts/setup/changelog');
  assert.equal(log.status, 200);
  assert.match(log.text, /^# Olna setup guide: changes/);
  assert.equal((await app.call('/prompts/setup', { method: 'POST', body: {} })).status, 404);
});

test('an agent sets itself up: it reads the guide, says when it is done, and Olna shows it as always on', async (t) => {
  const app = await boot();
  t.after(app.close);
  const chat = await app.connect('ChatGPT');
  assert.ok((await chat.tools()).includes('get_setup_guide') && (await chat.tools()).includes('complete_setup'));
  assert.deepEqual([(await app.agent('ChatGPT')).always_on, (await app.agent('ChatGPT')).setup], [null, null]);

  const guide = await chat.tool('get_setup_guide');
  assert.equal(guide.isError, false);
  assert.match(guide.text, /^# Set up Olna for your agent/);
  assert.match(guide.text, /`complete_setup`/);
  assert.doesNotMatch(guide.text, /connect Olna first/);
  // The prompt is the same guide, after the context.
  const prompt = (await chat.rpc('prompts/get', { name: 'set_up_olna' })).result.messages;
  assert.ok(prompt[1].content.text.includes('### 3. Make every chat start from Olna'));

  // Reading the guide turns nothing on. Saying it is done does.
  assert.equal((await app.agent('ChatGPT')).always_on, null);
  const done = await chat.tool('complete_setup', { instructions_version: SETUP_VERSION, where: 'custom\ninstructions', daily_check: true });
  assert.equal(done.isError, false);
  assert.match(done.text, new RegExp(`Recorded: you hold the Olna instructions, version ${SETUP_VERSION.replace('.', '\\.')}, in custom instructions, and you run the daily check\\.`));
  assert.ok(done.text.includes(TEST_PROMPT));
  const shown = await app.agent('ChatGPT');
  assert.equal(shown.always_on, 'line');
  assert.deepEqual({ ...shown.setup, at: null, seen: null }, { version: SETUP_VERSION, current: true, where: 'custom instructions', daily: true, by: 'agent', at: null, seen: null });
  assert.ok(Date.parse(shown.setup.at) > Date.now() - 60_000);

  // What is refused: no version, a version that is not one.
  assert.match((await chat.tool('complete_setup', {})).text, /complete_setup needs instructions_version/);
  assert.match((await chat.tool('complete_setup', { instructions_version: 'latest; DROP' })).text, /such as "1\.0"/);
  assert.equal((await app.agent('ChatGPT')).setup.version, SETUP_VERSION);

  // The person turns it off in Olna: what the agent said goes with it.
  const id = (await app.agent('ChatGPT')).id;
  assert.equal((await app.owner(`/api/oauth/grants/${id}/always-on`, { method: 'PUT', body: { on: false } })).json.always_on, null);
  assert.deepEqual([(await app.agent('ChatGPT')).always_on, (await app.agent('ChatGPT')).setup], [null, null]);
});

test('the version an agent sends with its calls shows who holds older instructions', async (t) => {
  const app = await boot();
  t.after(app.close);
  const old = await app.connect('Grok');
  // Every tool takes the version, also one that does not list it, and answers as always.
  const briefing = await old.tool('get_longevity_briefing', { instructions_version: '0.9' });
  assert.equal(briefing.isError, false);
  assert.equal((await old.tool('get_sleep', { days: 3, instructions_version: '0.9' })).isError, false);
  const shown = await app.agent('Grok');
  assert.equal(shown.always_on, 'line', 'it reads Olna by its instructions: Olna saw it');
  assert.deepEqual([shown.setup.version, shown.setup.current, shown.setup.by], ['0.9', false, 'agent']);
  // Checking for updates says what to do, and changes nothing.
  const updates = await old.tool('get_setup_guide', { guide: 'updates', instructions_version: '0.9' });
  assert.match(updates.text, /You hold version 0\.9, which is older\./);
  assert.equal((await app.agent('Grok')).setup.version, '0.9');
  await old.tool('complete_setup', { instructions_version: SETUP_VERSION });
  assert.equal((await app.agent('Grok')).setup.current, true);
  // A value that is no version is ignored, never an error.
  assert.equal((await old.tool('get_profile', { instructions_version: '<script>' })).isError, false);
  assert.equal((await app.agent('Grok')).setup.version, SETUP_VERSION);
  assert.match((await old.tool('get_setup_guide', { guide: 'everything' })).text, /guide must be one of setup, updates/);
});

test('one agent runs the daily check: a second one is not offered it, and after taking it over the first is told to stay quiet', async (t) => {
  const app = await boot();
  t.after(app.close);
  const quiet = /Daily check: (.+) sends it to the user\. If you are running a scheduled check of your own now, send nothing/;
  const briefing = async (agent, args = {}) => (await agent.tool('get_longevity_briefing', args)).text;
  const daily = async () => (await app.owner('/api/status')).json.agents.filter((a) => a.setup?.daily).map((a) => a.name);
  const done = (agent, daily_check) => agent.tool('complete_setup', { instructions_version: SETUP_VERSION, daily_check });

  const chat = await app.connect('ChatGPT');
  const grok = await app.connect('Grok');
  assert.doesNotMatch((await chat.tool('get_setup_guide')).text, /Don't offer it now/);
  assert.match((await done(chat, true)).text, /and you run the daily check\. Olna now/);
  assert.deepEqual(await daily(), ['ChatGPT']);

  // The second agent hears who has it: in the guide, the prompt and the briefing. The first does not.
  assert.match((await grok.tool('get_setup_guide')).text, /Don't offer it now: ChatGPT already runs a daily check for this user/);
  assert.match((await grok.rpc('prompts/get', { name: 'set_up_olna' })).result.messages[1].content.text, /ChatGPT already runs a daily check/);
  assert.doesNotMatch((await chat.tool('get_setup_guide')).text, /Don't offer it now/);
  assert.equal((await briefing(grok)).match(quiet)[1], 'ChatGPT');
  assert.doesNotMatch(await briefing(chat), quiet);
  // An agent that may not see what is connected is not told by name, and a key is told too.
  const narrow = await app.connect('Le Chat', ['briefing']);
  assert.equal((await briefing(narrow)).match(quiet)[1], 'another agent');
  const key = app.mcpWith((await app.owner('/api/tokens', { method: 'POST', body: { scope: 'read', name: 'Bot' } })).json.token);
  assert.match(await briefing(key), quiet);
  assert.match((await key.tool('get_setup_guide')).text, /they turn it off there first/);
  // The page for anyone says nothing about it.
  assert.doesNotMatch((await app.call('/prompts/setup')).text, /Don't offer it now/);

  // The person moves it: the last yes counts, and the first agent's own schedule goes quiet.
  assert.match((await done(grok, true)).text, /you run the daily check in place of ChatGPT, which Olna tells to stay quiet\. The user can delete "Daily Olna check" there\./);
  assert.deepEqual(await daily(), ['Grok']);
  assert.equal((await briefing(chat)).match(quiet)[1], 'Grok');
  assert.doesNotMatch(await briefing(grok), quiet);
  // Saying its setup is done again, without a word on the check, takes nothing back.
  assert.doesNotMatch((await done(chat)).text, /you run the daily check/);
  assert.deepEqual(await daily(), ['Grok']);

  // The one that has it is revoked: the other, which still has its schedule, is next by itself.
  await app.owner(`/api/oauth/grants/${(await app.agent('Grok')).id}`, { method: 'DELETE' });
  assert.deepEqual(await daily(), ['ChatGPT']);
  assert.doesNotMatch(await briefing(chat), quiet);
  // It turns it off: nobody has it, and nobody is told to be quiet.
  await done(chat, false);
  assert.deepEqual(await daily(), []);
  assert.doesNotMatch(await briefing(narrow), quiet);
});

test('a key is not an agent: it gets the guide, and nothing that records', async (t) => {
  const app = await boot();
  t.after(app.close);
  const made = (await app.owner('/api/tokens', { method: 'POST', body: { scope: 'read', name: 'Bot' } })).json;
  const key = app.mcpWith(made.token);
  const tools = await key.tools();
  assert.ok(tools.includes('get_setup_guide') && !tools.includes('complete_setup'));
  const guide = (await key.tool('get_setup_guide')).text;
  assert.doesNotMatch(guide, /`complete_setup`/);
  assert.match(guide, /flip the switch for you in Olna/);
  assert.equal((await key.tool('get_longevity_briefing', { instructions_version: SETUP_VERSION })).isError, false);
  assert.deepEqual(setupOf(app.db), {});
});

test('what is kept of a setup: once a day for a version seen, a key stays a key, and words are cleaned', () => {
  const db = openDb(':memory:');
  const day = new Date('2026-12-25T08:00:00Z');
  assert.equal(versionSeen(db, 4, '1.0', { now: day }), true);
  assert.equal(versionSeen(db, 4, '1.0', { now: new Date('2026-12-25T20:00:00Z') }), false, 'the same day is not written twice');
  assert.equal(versionSeen(db, 4, '1.0', { now: new Date('2026-12-26T08:00:00Z') }), true);
  assert.equal(versionSeen(db, 4, 'x'.repeat(50)), false);
  assert.equal(setupOf(db)[4].seen, '2026-12-26');
  assert.throws(() => agentSetUp(db, 4, { version: '' }), RangeError);
  const kept = agentSetUp(db, 4, { version: '1.0', where: `  memory\u0000 ${'x'.repeat(200)}`, daily: undefined }, { now: day });
  assert.ok(kept.where.startsWith('memory x') && kept.where.length <= 60);
  assert.equal(kept.daily, false);
  // Said again without a word on the daily check: what was said before stays.
  agentSetUp(db, 4, { version: '1.0', daily: true });
  assert.equal(agentSetUp(db, 4, { version: '1.0' }).daily, true);
  assert.equal(agentSetUp(db, 4, { version: '1.0', daily: false }).daily, false);
});
