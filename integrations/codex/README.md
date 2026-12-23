# Olna for Codex

1. Make a key with `node hale context-key Codex` and put `OLNA_URL` and `OLNA_KEY` in your shell profile.
2. Copy the script: `mkdir -p ~/.olna && cp integrations/olna-context ~/.olna/ && chmod +x ~/.olna/olna-context`.
3. Add the `SessionStart` hook from [`hooks.json`](hooks.json) to `~/.codex/hooks.json`, then review and trust it with `/hooks` (Codex skips hooks you haven't trusted).
4. Add the MCP server from [`config.toml`](config.toml) to `~/.codex/config.toml`, with your server's address. Codex sends `OLNA_KEY` as the Bearer token (`bearer_token_env_var`). Or: `codex mcp add olna --url https://health.example.com/mcp --bearer-token-env-var OLNA_KEY`.
5. Optional: add [`AGENTS.md`](AGENTS.md) to `~/.codex/AGENTS.md`, for sessions where the hook did not run.

Codex adds plain text a `SessionStart` hook prints as context, at start, resume, `/clear` and after compaction, up to about 2,500 tokens; the context is well under that.

**Not tried with Olna.** Unverified: whether Codex passes your shell's environment to hooks (the script needs `OLNA_URL` and `OLNA_KEY`), and whether a sandbox blocks `curl`. Codex plugins can bundle hooks only when installed by hand in the desktop app, so there is no Codex plugin yet.

Sources: [hooks](https://learn.chatgpt.com/docs/hooks), [AGENTS.md](https://learn.chatgpt.com/docs/agent-configuration/agents-md), [MCP](https://learn.chatgpt.com/docs/extend/mcp), [plugins](https://learn.chatgpt.com/docs/plugins) (formerly developers.openai.com/codex).
