# Your health context in every session

An assistant connected to Olna over MCP sees your health data only when the model decides to call a tool. These integrations give it your **health context** at the start of every session instead, before you ask anything: today's focus and pillars from the briefing, your health profile with what your assistants remembered, and how fresh the data is. It is one short document (at most 4,000 characters), the same in every app, with only what the key may read. The full archive stays one tool call away.

```bash
node hale context                     # what your agents get, as the owner sees it
node hale context-key "Claude Code"   # a key for one app, with OLNA_URL and OLNA_KEY to set
```

Without a terminal: *Connections › Agents* on the web page, then the agent and *Always on*. For an app on your computer it makes the key for that one agent (briefing and profile only) and shows the step for its app. For a chat app it gives you one message to send, and the agent sets itself up.

A key from `context-key` reads everything but meals, the cycle and pregnancy, like an assistant you approve with the boxes as they are. `--areas=briefing,profile` makes a key for the context only, without the rest of the archive. Make one key per app, so you can see each in *Connections › Activity* and revoke one without the others. Keys go in environment variables or in the app's own secret store, never in a file you commit.

| App | Always on | MCP tools | Tried with Olna |
| --- | --- | --- | --- |
| [Claude Code](claude-code/) | Plugin: a `SessionStart` hook (start, resume, `/clear`, compaction) | In the plugin | Hook: yes, Claude Code 2.1.327. MCP in the plugin: validated, not run |
| [Codex](codex/) | `SessionStart` hook in `~/.codex/hooks.json` | `config.toml`, key from `OLNA_KEY` | No |
| [Cursor](cursor/) | `sessionStart` hook in `~/.cursor/hooks.json`; a rule as fallback | `~/.cursor/mcp.json` | No |
| [Gemini CLI](gemini/) | Extension with a `SessionStart` hook and `GEMINI.md` | In the extension | No |
| [OpenCode](opencode/) | Plugin that adds the context to the system prompt | `opencode.json` | No |
| [VS Code and Copilot CLI](copilot/) | `sessionStart` hook in `~/.copilot/hooks/` | `~/.copilot/mcp-config.json` | No |
| [Claude, ChatGPT, Grok Bots and other chat apps](chat-apps.md) | Standing instructions the agent saves itself, from one message you send it | The connector | No |

Every hook runs [`olna-context`](olna-context), a POSIX shell script that needs only `curl`. It waits three seconds at most (`OLNA_TIMEOUT`), and when the server is down, the key is wrong or the answer is not an Olna context it prints nothing (or `{}` where the app expects JSON) and exits 0, so a session never waits on Olna or breaks because of it. `OLNA_DEBUG=1` says why on standard error. The key goes to `curl` on standard input, so it is not in the list of running processes.

For apps without hooks the MCP server does what it can on its own: its instructions ask the agent to read the context at the start of a conversation about health, it serves the context as the resource `olna://context` (with `olna://profile`, `olna://briefing/today` and `olna://briefing/{date}`), and it offers prompts that start from it: `health_check_in`, `plan_today` and `review_week`, and two that let the agent run Olna with you, `set_up_olna` (checks what is connected, asks about you and saves your profile, sets your targets) and `update_my_profile` (saves what changed). Which apps show resources and prompts differs: Claude Code (`@olna:olna://context`, `/olna:plan_today`), Gemini CLI and OpenCode do; Copilot sessions and ChatGPT don't.

Apps without a shell can fetch the same document over HTTPS: `GET /api/context` with the key as a Bearer token (Markdown, or JSON with `?format=json`), or the agent link with `?context` added.

**Let the agent set Olna up.** In any of these apps, send the agent "Set up Olna for me: call Olna's get_setup_guide tool and follow it", or run the `set_up_olna` prompt (`/olna:set_up_olna` in Claude Code). It follows [the setup guide](../README.md#the-setup-guide-for-agents) with you, one step at a time. With a key from `context-key` it reads and can suggest; to let it save your profile and set your targets, allow it to write: `node hale allow <id> --write=memory,settings`. An agent that signed in asks you itself when it needs that, in one click.

**Your profile goes into other apps' context.** It is quoted, introduced as information about you rather than instructions, and every line starts with `>` so nothing in it reads as a heading of the document. Still, write it as you would tell a new doctor or coach, and leave out what you don't want an assistant to see.

The formats below were checked against each maker's documentation in December 2026. They change often; if one stops working, the [issues](https://github.com/LaurensKersbergen/hale/issues) are the place to say so.
