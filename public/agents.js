// How to connect Olna to each assistant: the steps, the commands, the config and the one-click
// link, for the address of this server. The web page (connect.js) and "node hale connect" both
// read this file, so the two always say the same. It runs in the browser and in Node, and
// builds text only: no page, no network.
//
// Each app was looked up in its maker's own documentation in December 2026 (docs). Only Claude
// Code has been tried against an Olna server (verified). Menus and formats change; when one
// does, change it here and in the README table.

// The name an app lists the server under. A person can rename it there.
export const SERVER_NAME = 'olna';

// The headings of the chooser, in order.
export const APP_GROUPS = ['Chat apps', 'Coding tools', 'Desktop apps', 'Your own code'];

// Base64 of the UTF-8 bytes, the same in the browser and in Node.
const base64 = (text) => btoa(Array.from(new TextEncoder().encode(text), (b) => String.fromCharCode(b)).join(''));
const json = (value) => JSON.stringify(value, null, 2);
// A word for a POSIX shell: as it is when it is plain, otherwise in single quotes.
const shell = (word) => (/^[\w@%+=:,./-]+$/.test(word) ? word : `'${word.replace(/'/g, `'\\''`)}'`);

// Every app, in the order the chooser lists them.
//   where    "device": the app connects from the computer it runs on, so a server on this
//            computer or the local network works. "cloud": its maker connects from their own
//            servers, which reach a public HTTPS address only. maker names them.
//   how      "one-click", "command", "settings" or "code"
//   verified tried against an Olna server
// guide(mcp) answers for one MCP address:
//   link     { label, href }: with "one-click" a link that adds the server to the app, else a
//            link to the page of the app where it is added
//   steps    what to do, in order, as sentences
//   notes    what limits it: plans, platforms
//   copy     [{ label, value }]: commands and config, each value exactly as it is pasted
//   key      true when it needs an agent key ("node hale agent <name>") instead of signing in
// connectGuide() adds context: null. That is the place for a plugin or hook that gives the
// assistant your briefing at the start of every session, where an app has one. None ships yet.
export const APPS = [
  {
    id: 'claude',
    maker: 'Anthropic',
    name: 'Claude',
    group: 'Chat apps',
    where: 'cloud',
    how: 'settings',
    verified: false,
    docs: ['https://support.claude.com/en/articles/11175166-getting-started-with-custom-connectors-using-remote-mcp', 'https://claude.com/docs/connectors/custom/add-unlisted'],
    guide: (mcp) => ({
      link: { label: 'Open Claude connectors', href: 'https://claude.ai/customize/connectors' },
      steps: [
        'On claude.ai or in Claude Desktop, open Connectors, choose Add, then Add custom connector.',
        'Paste the MCP address, choose Add, then Connect.',
        'Olna opens in your browser. Check the name and approve.',
        'Add it on the web or the desktop. It then works in the Claude phone app too.',
      ],
      notes: ['On the Free plan you can add one custom connector. On Team and Enterprise an owner adds it under Organization settings › Connectors, and then you choose Connect.'],
      copy: [{ label: 'MCP address', value: mcp }],
    }),
  },
  {
    id: 'chatgpt',
    maker: 'OpenAI',
    name: 'ChatGPT',
    group: 'Chat apps',
    where: 'cloud',
    how: 'settings',
    verified: false,
    docs: ['https://help.openai.com/en/articles/12584461', 'https://developers.openai.com/api/docs/guides/developer-mode'],
    guide: (mcp) => ({
      steps: [
        'On chatgpt.com, open Plugins, choose +, then Add custom MCP server.',
        'Name it Olna, paste the MCP address as the server URL and choose OAuth.',
        'Choose Create as a plugin, then install it.',
        'Olna opens in your browser. Check the name and approve.',
      ],
      notes: ['OpenAI lists this for Business, Enterprise and Edu, on the web only.'],
      copy: [{ label: 'MCP address', value: mcp }],
    }),
  },
  {
    id: 'grok',
    maker: 'xAI',
    name: 'Grok',
    group: 'Chat apps',
    where: 'cloud',
    how: 'settings',
    verified: false,
    docs: ['https://docs.grok.com/grok/connectors'],
    guide: (mcp) => ({
      link: { label: 'Open Grok connectors', href: 'https://grok.com/connectors' },
      steps: [
        'On grok.com, open Connectors, choose New Connector, then Custom.',
        'Paste the MCP address and finish signing in: Olna opens in your browser, where you approve.',
      ],
      notes: ['xAI does not say which sign-in methods a custom connector supports. If signing in fails, use a key instead.'],
      copy: [{ label: 'MCP address', value: mcp }],
    }),
  },
  {
    id: 'perplexity',
    maker: 'Perplexity',
    name: 'Perplexity',
    group: 'Chat apps',
    where: 'cloud',
    how: 'settings',
    verified: false,
    docs: ['https://www.perplexity.ai/help-center/en/articles/13915507-adding-custom-remote-connectors'],
    guide: (mcp) => ({
      steps: [
        'On perplexity.ai, open Plugins, choose Add custom, then Add MCP connector, and choose Remote.',
        'Name it Olna, paste the MCP address, and choose OAuth under Advanced.',
        'Olna opens in your browser. Check the name and approve.',
      ],
      copy: [{ label: 'MCP address', value: mcp }],
    }),
  },
  {
    id: 'mistral',
    maker: 'Mistral',
    name: 'Le Chat (Mistral)',
    group: 'Chat apps',
    where: 'cloud',
    how: 'settings',
    verified: false,
    docs: ['https://docs.mistral.ai/le-chat/knowledge-integrations/connectors/mcp-connectors'],
    guide: (mcp) => ({
      steps: [
        'Open Connectors, choose Add Connector, then the Custom MCP Connector tab.',
        `Name it ${SERVER_NAME}, paste the MCP address and choose Connect. Le Chat finds out by itself that it signs in with OAuth.`,
        'Olna opens in your browser. Check the name and approve.',
      ],
      copy: [{ label: 'MCP address', value: mcp }],
    }),
  },
  {
    id: 'claude-code',
    name: 'Claude Code',
    group: 'Coding tools',
    where: 'device',
    how: 'command',
    verified: true,
    docs: ['https://code.claude.com/docs/en/mcp'],
    guide: (mcp) => ({
      steps: [
        'Run the command in a terminal. With --scope user it is there in every project.',
        `In Claude Code, type /mcp, choose ${SERVER_NAME} and sign in. Olna opens in your browser, where you approve.`,
      ],
      copy: [{ label: 'Command', value: `claude mcp add --transport http ${SERVER_NAME} --scope user ${shell(mcp)}` }],
    }),
  },
  {
    id: 'codex',
    name: 'Codex',
    group: 'Coding tools',
    where: 'device',
    how: 'command',
    verified: false,
    docs: ['https://learn.chatgpt.com/docs/extend/mcp?surface=cli'],
    guide: (mcp) => ({
      steps: [
        'Run the two commands in a terminal. The second opens Olna in your browser, where you approve.',
        'The Codex CLI, the IDE extension and the ChatGPT desktop app share this setting. In the app it is Settings › MCP servers › Add server, Streamable HTTP.',
      ],
      copy: [
        { label: 'Commands', value: `codex mcp add ${SERVER_NAME} --url ${shell(mcp)}\ncodex mcp login ${SERVER_NAME}` },
        { label: 'Or in ~/.codex/config.toml', value: `[mcp_servers.${SERVER_NAME}]\nurl = ${JSON.stringify(mcp)}` },
      ],
    }),
  },
  {
    id: 'cursor',
    name: 'Cursor',
    group: 'Coding tools',
    where: 'device',
    how: 'one-click',
    verified: false,
    docs: ['https://docs.grok.com/build/agents-window/mcp/install-links', 'https://docs.grok.com/build/agents-window/mcp'],
    guide: (mcp) => ({
      link: { label: 'Add to Cursor', href: `cursor://anysphere.cursor-deeplink/mcp/install?name=${encodeURIComponent(SERVER_NAME)}&config=${encodeURIComponent(base64(JSON.stringify({ url: mcp })))}` },
      steps: [
        'Choose Add to Cursor and confirm in Cursor. Or put the block in ~/.cursor/mcp.json yourself.',
        'Cursor asks you to sign in. Olna opens in your browser, where you approve.',
      ],
      copy: [{ label: 'Or in ~/.cursor/mcp.json', value: json({ mcpServers: { [SERVER_NAME]: { url: mcp } } }) }],
    }),
  },
  {
    id: 'vscode',
    name: 'VS Code (GitHub Copilot)',
    group: 'Coding tools',
    where: 'device',
    how: 'one-click',
    verified: false,
    docs: ['https://code.visualstudio.com/api/extension-guides/ai/mcp', 'https://code.visualstudio.com/docs/agents/reference/mcp-configuration'],
    guide: (mcp) => ({
      link: { label: 'Add to VS Code', href: `vscode:mcp/install?${encodeURIComponent(JSON.stringify({ name: SERVER_NAME, type: 'http', url: mcp }))}` },
      steps: [
        'Choose Add to VS Code, check the server and install it. Or put the block in .mcp.json in your project, or in ~/.copilot/mcp-config.json for every project.',
        'VS Code opens Olna in your browser the first time it connects, where you approve.',
      ],
      copy: [{ label: 'Or in .mcp.json', value: json({ mcpServers: { [SERVER_NAME]: { type: 'http', url: mcp } } }) }],
    }),
  },
  {
    id: 'gemini',
    name: 'Gemini CLI',
    group: 'Coding tools',
    where: 'device',
    how: 'command',
    verified: false,
    docs: ['https://github.com/google-gemini/gemini-cli/blob/main/docs/tools/mcp-server.md'],
    guide: (mcp) => ({
      steps: [
        'Run the command in a terminal.',
        `In Gemini CLI, type /mcp auth ${SERVER_NAME}. Olna opens in your browser, where you approve.`,
      ],
      copy: [
        { label: 'Command', value: `gemini mcp add --transport http --scope user ${SERVER_NAME} ${shell(mcp)}` },
        { label: 'Or in ~/.gemini/settings.json', value: json({ mcpServers: { [SERVER_NAME]: { httpUrl: mcp } } }) },
      ],
    }),
  },
  {
    id: 'copilot-cli',
    name: 'GitHub Copilot CLI',
    group: 'Coding tools',
    where: 'device',
    how: 'command',
    verified: false,
    docs: ['https://docs.github.com/en/copilot/how-tos/copilot-cli/customize-copilot/add-mcp-servers'],
    guide: (mcp) => ({
      steps: [
        'Run the command in a terminal.',
        'Follow the sign-in steps when Copilot asks. Olna opens in your browser, where you approve.',
      ],
      notes: ['The Copilot coding agent on github.com cannot sign in to a server. It needs a key in a header.'],
      copy: [{ label: 'Command', value: `copilot mcp add --transport http ${SERVER_NAME} ${shell(mcp)}` }],
    }),
  },
  {
    id: 'windsurf',
    name: 'Windsurf',
    group: 'Coding tools',
    where: 'device',
    how: 'settings',
    verified: false,
    docs: ['https://docs.devin.ai/windsurf/plugins/cascade/mcp'],
    guide: (mcp) => ({
      steps: [
        'In Cascade, open the MCP settings and choose to open the MCP config file.',
        'Add the block, save, and refresh the servers. Sign in when Cascade asks: Olna opens in your browser, where you approve.',
      ],
      copy: [{ label: 'In mcp_config.json', value: json({ mcpServers: { [SERVER_NAME]: { serverUrl: mcp } } }) }],
    }),
  },
  {
    id: 'zed',
    name: 'Zed',
    group: 'Coding tools',
    where: 'device',
    how: 'settings',
    verified: false,
    docs: ['https://zed.dev/docs/ai/mcp'],
    guide: (mcp) => ({
      steps: [
        'Open Settings › AI › MCP Servers › Add Server › Add Remote Server, or add the block to your settings.json.',
        'Zed asks you to sign in. Olna opens in your browser, where you approve.',
      ],
      copy: [{ label: 'In settings.json', value: json({ context_servers: { [SERVER_NAME]: { url: mcp } } }) }],
    }),
  },
  {
    id: 'lmstudio',
    name: 'LM Studio',
    group: 'Desktop apps',
    where: 'device',
    how: 'one-click',
    verified: false,
    docs: ['https://lmstudio.ai/docs/app/mcp/deeplink', 'https://lmstudio.ai/docs/app/mcp'],
    guide: (mcp) => ({
      link: { label: 'Add to LM Studio', href: `lmstudio://add_mcp?name=${encodeURIComponent(SERVER_NAME)}&config=${encodeURIComponent(base64(JSON.stringify({ url: mcp })))}` },
      steps: [
        'Choose Add to LM Studio and confirm. Or open Program › Install › Edit mcp.json and add the block.',
        'LM Studio asks you to log in. Olna opens in your browser, where you approve. This needs LM Studio 0.4.10 or newer.',
      ],
      copy: [{ label: 'Or in mcp.json', value: json({ mcpServers: { [SERVER_NAME]: { url: mcp } } }) }],
    }),
  },
  {
    id: 'goose',
    name: 'Goose',
    group: 'Desktop apps',
    where: 'device',
    how: 'one-click',
    verified: false,
    docs: ['https://goose-docs.ai/docs/getting-started/using-extensions/'],
    guide: (mcp) => ({
      link: {
        label: 'Add to Goose',
        href: `goose://extension?${new URLSearchParams({ url: mcp, type: 'streamable_http', id: SERVER_NAME, name: 'Olna', description: 'Your health data and profile' }).toString().replace(/\+/g, '%20')}`,
      },
      steps: [
        'Choose Add to Goose and confirm. Or run goose configure, choose Add Extension, then Remote Extension (Streamable HTTP), and give it the MCP address.',
        'Goose asks you to sign in. Olna opens in your browser, where you approve.',
      ],
      copy: [{ label: 'MCP address', value: mcp }],
    }),
  },
  {
    id: 'raycast',
    name: 'Raycast',
    group: 'Desktop apps',
    where: 'device',
    how: 'settings',
    verified: false,
    docs: ['https://manual.raycast.com/ai/model-context-protocol'],
    guide: (mcp) => ({
      steps: [
        'In Raycast, run Install MCP Server. Name it Olna and paste the MCP address.',
        'Raycast asks you to sign in. Olna opens in your browser, where you approve.',
      ],
      notes: ['MCP in Raycast needs Raycast Pro.'],
      copy: [{ label: 'MCP address', value: mcp }],
    }),
  },
  {
    id: 'api',
    maker: 'the provider',
    name: 'OpenAI or xAI API',
    group: 'Your own code',
    where: 'cloud',
    how: 'code',
    verified: false,
    docs: ['https://developers.openai.com/api/docs/guides/tools-connectors-mcp', 'https://docs.grok.com/developers/tools/remote-mcp'],
    guide: (mcp) => ({
      key: true,
      steps: [
        'Make an agent key for your bot under Connections › Advanced › Agent keys, or with node hale agent <name>.',
        'Add Olna as a remote MCP tool in each request, with the key in place of <agent-key>. The provider connects from its own servers.',
      ],
      copy: [
        { label: 'OpenAI Responses API, in tools', value: JSON.stringify({ type: 'mcp', server_label: SERVER_NAME, server_url: mcp, headers: { Authorization: 'Bearer <agent-key>' }}) },
        { label: 'xAI SDK (Python)', value: `mcp(server_url=${JSON.stringify(mcp)}, server_label=${JSON.stringify(SERVER_NAME)}, authorization="<agent-key>")` },
      ],
    }),
  },
];

// What "how" means, in words, for a list.
export const HOW = { 'one-click': 'one click', command: 'a command', settings: 'in its settings', code: 'in your code' };

// The app for an id or a name as someone types it: "claude-code", "Claude Code", "vscode".
export function findApp(name) {
  const plain = (s) => String(s).toLowerCase().replace(/[^a-z0-9]/g, '');
  const want = plain(name);
  if (!want) return null;
  return APPS.find((a) => plain(a.id) === want || plain(a.name) === want) || APPS.find((a) => plain(a.name).startsWith(want)) || null;
}

// Whether the app can reach this server. An app that connects from its maker's servers needs a
// public HTTPS address; an app on the computer works with a local address too.
export function reachable(app, base, reach) {
  if (app.where === 'device') return true;
  return reach === 'public' && /^https:\/\//i.test(base);
}

// Everything needed to connect one app to the server at base (https://host, no /mcp).
export function connectGuide(app, base) {
  const mcp = `${String(base).replace(/\/+$/, '')}/mcp`;
  const g = app.guide(mcp);
  return {
    id: app.id,
    name: app.name,
    where: app.where,
    maker: app.maker || null,
    how: app.how,
    sign_in: g.key ? 'key' : 'oauth',
    verified: app.verified,
    mcp_url: mcp,
    link: g.link || null,
    steps: g.steps,
    notes: g.notes || [],
    copy: g.copy || [],
    docs: app.docs,
    context: null,
  };
}
