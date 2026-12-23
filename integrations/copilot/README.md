# Olna for GitHub Copilot in VS Code and Copilot CLI

1. Make a key with `node hale context-key Copilot` and put `OLNA_URL` and `OLNA_KEY` in your shell profile.
2. Copy the script: `mkdir -p ~/.olna && cp integrations/olna-context ~/.olna/ && chmod +x ~/.olna/olna-context`.
3. Copy [`olna-hooks.json`](olna-hooks.json) to `~/.copilot/hooks/`. A `sessionStart` hook returns `{"additionalContext": "..."}` (`olna-context --for copilot`).
4. Add the server from [`mcp-config.json`](mcp-config.json) to `~/.copilot/mcp-config.json`. Header values read `${OLNA_KEY}` from the environment.

Copilot sessions don't show MCP prompts or resources, so the hook is the way in. Without it, add a line to `~/.copilot/copilot-instructions.md`, as in the [chat apps guide](../chat-apps.md).

**Not tried with Olna.** VS Code can also install Claude Code plugins; whether the Claude Code plugin's hook works there as it is was not tried.

Sources: [hooks](https://code.visualstudio.com/docs/agent-customization/hooks), [hooks reference](https://docs.github.com/en/copilot/reference/hooks-reference), [MCP configuration](https://code.visualstudio.com/docs/agents/reference/mcp-configuration), [custom instructions](https://code.visualstudio.com/docs/agent-customization/custom-instructions).
