# Olna in Claude, ChatGPT and other chat apps

Chat apps run no hooks on your computer, so nothing can put your health context in a conversation before the model looks. Three things together come close:

1. **Connect Olna** as a connector (the MCP address, then approve it in Olna). Its instructions already ask the model to start any conversation about health with the briefing and your profile.
2. **Add one line to your own instructions**, below. The model reads them in every conversation, so it calls Olna first instead of answering from memory.
3. **For a project about your health** (a training plan, a recovery), put the same line in the project's instructions.

## The text to paste

> My health data is in Olna, connected as a connector. At the start of any conversation about my health, sleep, training, food or energy, call Olna's get_longevity_briefing and get_profile before you answer, and give advice the way my profile asks. Use Olna's other tools when you need detail or a trend. Don't call Olna for anything else.

It is under 350 characters, so it fits next to what you already have. The last sentence keeps it from calling Olna in every chat.

## Where it goes

| App | Your instructions | A project | Connector |
| --- | --- | --- | --- |
| Claude (web, desktop, phone) | Settings › Your Claude › Instructions | *Set project instructions* | Customize › Connectors › Add custom connector. Added on the web or desktop, it works in the phone app too |
| ChatGPT (web, desktop, phone) | Settings › Personalization › Custom instructions (1,500 characters on Free and Go, 5,000 on other plans) | Project settings › Instructions | Plugins › + › Add custom MCP server: OpenAI lists this for Business, Enterprise and Edu, on the web only |

In Claude you can also attach the context yourself: Olna's resource `olna://context` and the prompts `health_check_in`, `plan_today`, `review_week`, `set_up_olna` and `update_my_profile` are served to every client that asks for them; how Claude's apps show them is not documented. ChatGPT documents tools and the server's instructions only.

## Let it set Olna up

Say "Set up Olna with me" in a chat with the connector on. The assistant checks that your phone sends data, asks about you, your goals and how you want advice, saves your profile and proposes targets. Setting your targets, birth year and maximum heart rate needs a permission you didn't give when you connected it: the app asks you to sign in to Olna again, and the page shows that one box. If the app doesn't, the assistant gives you a link to Olna to allow it. Later, "I started a new medicine" or "my knee is better" is enough to keep your profile current.

## Without a connector

An app that can open a link but not connect MCP can read the context from the agent link with `?context` added (`https://health.example.com/mcp/<key>?context`). The key is then part of the text you paste, kept by that app's maker: use a key that reads only the briefing and the profile (`node hale context-key <app> --areas=briefing,profile`), and revoke it when you stop.

**Not tried with Olna.** Sources: [Claude personalization](https://support.claude.com/en/articles/10185728-understanding-claude-s-personalization-features), [Claude projects](https://support.claude.com/en/articles/9519177), [Claude connectors](https://claude.com/docs/connectors/getting-started), [ChatGPT custom instructions](https://help.openai.com/en/articles/8096356), [ChatGPT projects](https://help.openai.com/en/articles/10169521), [ChatGPT MCP](https://help.openai.com/en/articles/12584461).
