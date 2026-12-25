# Olna in Claude, ChatGPT and other chat apps

Chat apps run no hooks on your computer, so nothing can put your health context in a conversation before the model looks. Three things together come close:

1. **Connect Olna** as a connector (the MCP address, then approve it in Olna). Its instructions already ask the model to start any conversation about health with the briefing and your profile.
2. **Send it one message**, below. The assistant then sets itself up with you: it saves the standing instructions where its app keeps them, so every later chat calls Olna first instead of answering from memory.
3. **For a project about your health** (a training plan, a recovery), put the standing instructions in the project's instructions too.

## The message to send

> Set up Olna for me: call Olna's get_setup_guide tool and follow it.

You find it in Olna under *Connections › Agents*, the agent, *Always on*. The assistant follows [the setup guide](../README.md#the-setup-guide-for-agents): it shows you the text to paste and where (or saves it itself, where an app lets it), asks about you and your goals, proposes targets, and tells Olna when it is done. Olna then shows it as always on. A Bot that keeps its rules in its own memory, such as a Grok Bot, saves them there after one yes; each Bot is set up with the same message.

## By hand

*Do it yourself*, on the same page in Olna, shows the standing instructions to paste. They are under 1,500 characters, so they fit the smallest box, and carry a version: when Olna has a newer one, the agents list says so.

## Where it goes

| App | Your instructions | A project | Connector |
| --- | --- | --- | --- |
| Claude (web, desktop, phone) | Settings › Your Claude › Instructions | *Set project instructions* | Customize › Connectors › Add custom connector. Added on the web or desktop, it works in the phone app too |
| ChatGPT (web, desktop, phone) | Settings › Personalization › Custom instructions (1,500 characters on Free and Go, 5,000 on other plans) | Project settings › Instructions | Plugins › + › Add custom MCP server: OpenAI lists this for Business, Enterprise and Edu, on the web only |

In Claude you can also attach the context yourself: Olna's resource `olna://context` and the prompts `health_check_in`, `plan_today`, `review_week`, `set_up_olna` and `update_my_profile` are served to every client that asks for them; how Claude's apps show them is not documented. ChatGPT documents tools and the server's instructions only.

## What setting up changes

Setting your targets, birth year and maximum heart rate needs a permission you didn't give when you connected it: the app asks you to sign in to Olna again, and the page shows that one box. If the app doesn't, the assistant gives you a link to Olna to allow it. A daily check, where the app can run one, is asked separately and is never part of saying yes to setup. Later, "I started a new medicine" or "my knee is better" is enough to keep your profile current.

## Without a connector

An app that can open a link but not connect MCP can read the context from the agent link with `?context` added (`https://health.example.com/mcp/<key>?context`). The key is then part of the text you paste, kept by that app's maker: use a key that reads only the briefing and the profile (`node hale context-key <app> --areas=briefing,profile`), and revoke it when you stop.

**Not tried with Olna.** Sources: [Claude personalization](https://support.claude.com/en/articles/10185728-understanding-claude-s-personalization-features), [Claude projects](https://support.claude.com/en/articles/9519177), [Claude connectors](https://claude.com/docs/connectors/getting-started), [ChatGPT custom instructions](https://help.openai.com/en/articles/8096356), [ChatGPT projects](https://help.openai.com/en/articles/10169521), [ChatGPT MCP](https://help.openai.com/en/articles/12584461).
