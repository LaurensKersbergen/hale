# Olna for Claude Code

A plugin that adds your Olna health context to every Claude Code session, at the start and again after `/clear`, a resume and compaction, and connects Olna's read-only MCP tools.

```text
/plugin marketplace add LaurensKersbergen/hale
/plugin install olna@olna
```

Claude Code asks for two settings: the address of your Olna server and an agent key (`node hale context-key "Claude Code"`). The key is kept in Claude Code's credential store. In a terminal: `claude plugin install olna@olna --config olna_url=https://health.example.com` and then `/plugin configure olna@olna` for the key.

- **What it adds:** a `SessionStart` hook runs `scripts/olna-context`, whose output Claude Code adds to the context as a system reminder. It waits three seconds at most and adds nothing when Olna can't be reached. The MCP server `olna` gives the rest: `@olna:olna://context`, `/olna:health_check_in` and the tools.
- **No `UserPromptSubmit` hook:** adding the same document to every prompt would fill the context with copies. Once per session, and again after compaction, is enough.
- **Without the plugin's settings** the hook reads `OLNA_URL` and `OLNA_KEY` from the environment, as every other integration does.
- **Tried:** the hook, with Claude Code 2.1.327 against a local Olna server (`claude -p --plugin-dir integrations/claude-code`). `claude plugin validate` passes. The MCP server inside the plugin is configured as the documentation describes, but was not run.

Sources: [plugins](https://code.claude.com/docs/en/plugins/manifest-reference), [marketplaces](https://code.claude.com/docs/en/plugins/marketplace-reference), [hooks](https://code.claude.com/docs/en/hooks#sessionstart), [MCP in plugins](https://code.claude.com/docs/en/mcp#plugin-provided-mcp-servers), [user configuration](https://code.claude.com/docs/en/plugins/components#ask-the-user-for-configuration-values).
