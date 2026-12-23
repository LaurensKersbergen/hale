# Olna for Gemini CLI

[`olna/`](olna/) is a Gemini CLI extension: the MCP server, a `SessionStart` hook that adds your health context, and `GEMINI.md`, which Gemini loads in every session.

```bash
git clone https://github.com/LaurensKersbergen/hale
gemini extensions install ./hale/integrations/gemini/olna
```

Gemini asks for the two settings, the address of your Olna server and an agent key (`node hale context-key Gemini`); the key is kept in the system keychain. Change them with `gemini extensions config olna`. Extensions don't see your shell's environment, so the settings are how the hook and the MCP server get them. Gemini installs an extension from the root of a repository only, hence the clone; `gemini extensions link` works too.

The hook prints `{"hookSpecificOutput":{"hookEventName":"SessionStart","additionalContext":"..."}}` (`olna-context --for gemini`), which Gemini makes the first turn of the session, at start, resume and `/clear`. It does not run again after compression. MCP prompts are slash commands (`/plan_today`) and resources can be mentioned with `@`.

**Not tried with Olna.** Unverified: that `${OLNA_KEY}` in the MCP headers resolves from a setting kept in the keychain.

Sources: [extensions](https://geminicli.com/docs/extensions/reference/), [hooks](https://geminicli.com/docs/hooks/reference/), [MCP servers](https://geminicli.com/docs/tools/mcp-server/).
