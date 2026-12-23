# Olna for OpenCode

1. Make a key with `node hale context-key OpenCode` and put `OLNA_URL` and `OLNA_KEY` in your shell profile.
2. Copy [`olna.js`](olna.js) to `~/.config/opencode/plugins/`. It adds your health context to the system prompt of every session, fetched at most every five minutes and waited for at most three seconds.
3. Add the server from [`opencode.json`](opencode.json) to `~/.config/opencode/opencode.json`. `"oauth": false` makes OpenCode send the key instead of signing in.

OpenCode also adds a server's MCP instructions to the system prompt, lists prompts as commands (`/olna:plan_today`) and gives the agent tools to read resources.

**Not tried with OpenCode.** The plugin follows the documented plugin interfaces of OpenCode 2 (`setup` and the `context` hook) and OpenCode 1 (`experimental.chat.system.transform`), without the helper package. OpenCode 2 came out in December 2026 and its plugin interface may still move. An `instructions` URL in `opencode.json` can't carry a key, so it can't fetch the context.

Sources: [plugins](https://opencode.ai/docs/plugins/), [server plugins](https://opencode.ai/docs/build/plugins/server/), [MCP servers](https://opencode.ai/docs/mcp-servers/), [instructions](https://opencode.ai/docs/instructions/).
