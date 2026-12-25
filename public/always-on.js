// "Always on": what gives an assistant your health context at the start of every chat, before
// you ask. Per app it is one of two things (src/always-on.js keeps which, per agent):
//   line  a chat app keeps the standing instructions (setup.js), which make it read Olna first.
//         It saves them itself when you send it the setup message, or you paste them
//   key   an app on your computer runs a plugin or a hook (integrations/ in the repository)
//         that fetches the context with a key of its own
// Keyed by the app ids of the connect guide (agents.js).
//   where     for a line: where in the app it is pasted
//   run       for a key: what is typed in the app to install the plugin, when that is all
//   how       for a key: one line on what does it, and when
//   href      the steps for that app
//   verified  tried against an Olna server
// It holds text only: no page, no network.

const REPO = 'https://github.com/LaurensKersbergen/hale/tree/main/integrations';

// The line for a chat app's instructions. The last sentence keeps it from calling Olna in
// every chat. The same text is in integrations/chat-apps.md.
export const LINE = "My health data is in Olna, connected as a connector. At the start of any conversation about my health, sleep, training, food or energy, call Olna's get_longevity_briefing and get_profile before you answer, and give advice the way my profile asks. Use Olna's other tools when you need detail or a trend. Don't call Olna for anything else.";

export const ALWAYS_ON = {
  'claude-code': {
    name: 'Claude Code',
    kind: 'key',
    how: 'A plugin adds your context at the start of every session, and after /clear and compaction.',
    run: '/plugin marketplace add LaurensKersbergen/hale\n/plugin install olna@olna',
    href: `${REPO}/claude-code`,
    verified: true,
  },
  codex: { name: 'Codex', kind: 'key', how: 'A SessionStart hook adds your context to every session.', href: `${REPO}/codex`, verified: false },
  cursor: { name: 'Cursor', kind: 'key', how: 'A sessionStart hook adds your context to every chat.', href: `${REPO}/cursor`, verified: false },
  gemini: { name: 'Gemini CLI', kind: 'key', how: 'An extension adds your context to every session.', href: `${REPO}/gemini`, verified: false },
  opencode: { name: 'OpenCode', kind: 'key', how: 'A plugin adds your context to the system prompt.', href: `${REPO}/opencode`, verified: false },
  vscode: { name: 'VS Code (Copilot)', kind: 'key', how: 'A sessionStart hook adds your context to every session.', href: `${REPO}/copilot`, verified: false },
  'copilot-cli': { name: 'Copilot CLI', kind: 'key', how: 'A sessionStart hook adds your context to every session.', href: `${REPO}/copilot`, verified: false },
  claude: { name: 'Claude', kind: 'line', where: 'Settings › Your Claude › Instructions', href: `${REPO}/chat-apps.md`, verified: false },
  chatgpt: { name: 'ChatGPT', kind: 'line', where: 'Settings › Personalization › Custom instructions', href: `${REPO}/chat-apps.md`, verified: false },
};

// Names apps give themselves when they sign in, most particular first: "Claude Code" is not "Claude".
const NAMED = [
  [/claude[\s-]*code/i, 'claude-code'],
  [/codex/i, 'codex'],
  [/cursor/i, 'cursor'],
  [/gemini/i, 'gemini'],
  [/opencode/i, 'opencode'],
  [/copilot[\s-]*cli/i, 'copilot-cli'],
  [/visual studio code|vs ?code|copilot/i, 'vscode'],
  [/chatgpt|openai/i, 'chatgpt'],
  [/claude|anthropic/i, 'claude'],
];

// How it is done for the app an agent signed in as. An app that is not known here is a chat
// app with instructions of its own somewhere in its settings: nearly all are.
export function alwaysOnFor(name) {
  const id = NAMED.find(([pattern]) => pattern.test(String(name)))?.[1];
  return id ? { id, ...ALWAYS_ON[id] } : { id: null, name: String(name), kind: 'line', where: 'its settings, where you write your own instructions', href: `${REPO}/chat-apps.md`, verified: false };
}
