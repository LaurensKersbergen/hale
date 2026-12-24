// What gives an assistant your health context at the start of every session, per app: a
// plugin, a hook or a line in its instructions (integrations/ in the repository). Keyed by the
// app ids of the connect guide, so each entry can fill that app's context slot there.
//   how       one line: what does it, and when
//   install   the first step, as it is typed or where it is done
//   href      the instructions for that app
//   verified  tried against an Olna server
// It builds text and elements only: no network.
import { h } from './ui.js';
import { more } from './core.js';

const REPO = 'https://github.com/LaurensKersbergen/hale/tree/main/integrations';

export const ALWAYS_ON = {
  'claude-code': {
    name: 'Claude Code',
    how: 'A plugin adds your context at the start of every session, and after /clear and compaction.',
    install: '/plugin marketplace add LaurensKersbergen/hale, then /plugin install olna@olna',
    href: `${REPO}/claude-code`,
    verified: true,
  },
  codex: { name: 'Codex', how: 'A SessionStart hook adds your context to every session.', install: 'Add the hook to ~/.codex/hooks.json', href: `${REPO}/codex`, verified: false },
  cursor: { name: 'Cursor', how: 'A sessionStart hook adds your context to every chat.', install: 'Add the hook to ~/.cursor/hooks.json', href: `${REPO}/cursor`, verified: false },
  gemini: { name: 'Gemini CLI', how: 'An extension adds your context to every session.', install: 'gemini extensions install ./hale/integrations/gemini/olna', href: `${REPO}/gemini`, verified: false },
  opencode: { name: 'OpenCode', how: 'A plugin adds your context to the system prompt.', install: 'Copy olna.js to ~/.config/opencode/plugins/', href: `${REPO}/opencode`, verified: false },
  vscode: { name: 'VS Code (Copilot)', how: 'A sessionStart hook adds your context to every session.', install: 'Add the hook to ~/.copilot/hooks/', href: `${REPO}/copilot`, verified: false },
  'copilot-cli': { name: 'Copilot CLI', how: 'A sessionStart hook adds your context to every session.', install: 'Add the hook to ~/.copilot/hooks/', href: `${REPO}/copilot`, verified: false },
  claude: { name: 'Claude', how: 'One line in your instructions makes Claude read Olna first in conversations about health.', install: 'Settings › Your Claude › Instructions', href: `${REPO}/chat-apps.md`, verified: false },
  chatgpt: { name: 'ChatGPT', how: 'One line in your custom instructions makes ChatGPT read Olna first in conversations about health.', install: 'Settings › Personalization › Custom instructions', href: `${REPO}/chat-apps.md`, verified: false },
};

// "Always on", folded: one line per app, each with a link to its steps.
export function alwaysOnPanel() {
  return more(
    'Always on',
    h('p', { cls: 'hint' }, 'Give an assistant your briefing and profile at the start of every session, before you ask. Make a key for it with node hale context-key <app>.'),
    h('ul', { cls: 'plain' }, Object.values(ALWAYS_ON).map((a) => h('li', {}, h('strong', {}, `${a.name}: `), `${a.how} `, h('a', { href: a.href, target: '_blank', rel: 'noopener' }, `Set up ${a.name}`)))),
  );
}
