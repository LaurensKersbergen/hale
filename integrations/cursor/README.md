# Olna for Cursor

1. Make a key with `node hale context-key Cursor` and put `OLNA_URL` and `OLNA_KEY` in your shell profile. An app opened from the Dock may not see them; start Cursor from a terminal once to check.
2. Copy the script: `mkdir -p ~/.cursor/hooks && cp integrations/olna-context ~/.cursor/hooks/ && chmod +x ~/.cursor/hooks/olna-context`.
3. Add the `sessionStart` hook from [`hooks.json`](hooks.json) to `~/.cursor/hooks.json`. User hooks run from `~/.cursor/`, so the path in it is relative to that folder.
4. Add the server from [`mcp.json`](mcp.json) to `~/.cursor/mcp.json`. It reads the address and key with `${env:...}`.
5. Optional: copy [`rules/olna.mdc`](rules/olna.mdc) to `.cursor/rules/` in a project where you talk about your health. It is always applied and asks the agent to read the context or call the briefing first.

A `sessionStart` hook returns `{"additional_context": "..."}`, which Cursor adds to the conversation's first system context. `olna-context --for cursor` prints exactly that, or `{}`.

**Not tried with Olna.** Cursor documents `sessionStart` as fire-and-forget: the first message may go out before the context arrives. Hooks don't run in cloud agents. Cursor also runs Claude Code hooks from `~/.claude/settings.json`; the Claude Code plugin's hook is not there, so you don't get the context twice.

Sources: [hooks](https://cursor.com/docs/agent/hooks), [rules](https://cursor.com/docs/context/rules), [MCP](https://cursor.com/docs/context/mcp). In December 2026 these redirect to docs.grok.com/build/agents-window.
