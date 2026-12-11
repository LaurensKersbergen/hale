# Changes

What you can do with each version of Hale, newest first. The history of the repository has no version 2.1, so there is no section for it.

## 3.0

The first version meant for a service that other people join.

- You can read the privacy statement, the terms and the security page on the server itself, at `/privacy`, `/terms` and `/security`. They are linked at the foot of every page, on the sign-in and join screens, and where you approve an agent. A page that is not finished says "Draft: not final".
- When you join a server, the screen says what will be stored and asks you to tick a box for your health data. Nobody joins without it. The server keeps when you agreed and to which version of the privacy statement, and *Settings › Session* shows it. You take your consent back by removing your account.
- If you were on a shared server before this version, you are asked the same once, after signing in. If you run Hale for yourself alone, nothing changes.
- Before you connect Fitbit, the page tells you what Hale reads from Google, where it is stored, and how to disconnect and delete. It goes to Google only after you choose *Continue to Google*.
- You can remove everything one source delivered from the web page: *Sources › Forget*.
- What you remove is overwritten in the database file, not only marked as free space. The copy the server makes before an upgrade is removed after 14 days, at once when you delete all health data, and with your account.
- The iPhone app and the pairing screen say plainly what the app sends: every kind of data you allow on the Health permission screen. The paired app links to the privacy statement of your server and to the page where you remove your account.
- If you run a service for others, set `HOSTED=1`. Everyone is then asked for consent, and `node hale health` tells you while the privacy statement still has open decisions.

## 2.5

- You can connect an agent by giving it the plain MCP address of your server. It sends you to the web page, you sign in and approve it, and no key sits in a link.
- You see every agent that signed in under *Connections*, with when it connected and when it last read, and you can revoke each one on its own.
- A link with a key in it still works for agents that cannot sign in. You can turn those links off.
- If you lose your key, the admin gives you a reset code that works once, for 24 hours. You trade it for a new key yourself; the admin never sees a key. Your page shows every time your key was replaced, so it cannot happen unseen. You can also change your key yourself.

## 2.4

- Several people can use one server. Each has a database file of their own, and nobody can read another person's data through the web page, an agent or a command.
- The admin invites someone with a code that works once, for seven days. The invited person picks a name and gets a key of their own.
- A member has everything the admin has for themselves: pairing a phone, agents, send links, Fitbit, targets, retention, export and backup.
- A member can remove their own account and everything stored for them. The admin can remove a person.

## 2.3

- You can set how long readings are kept. Older detail is then removed once a day, after you confirm; the day values stay, so trends keep working.
- A workout shows its average and maximum heart rate, the minutes in the moderate and vigorous zone, and a heart rate curve.
- Naps are told apart from the night.
- Meals and the cycle log from Apple Health arrive as events, and your agent can ask for them.
- You can forget everything one source delivered with `node hale forget`.

## 2.2

- The web page shows what only the command line showed before: your sources and deliveries, charts of your data with a table of the same values, which source counts first, your profile, export and backup, Fitbit, and how the server is doing.
- A bar on every page says what needs attention, such as a source that went quiet.

## 2.0

- Hale keeps everything a source sends, of any kind, with the device that measured it. The briefing reads a few of those kinds; the rest is there when you want it.
- The iPhone app sends everything you allow from Apple Health, newest first, and keeps sending by itself.
- You can import a whole Apple Health export, and connect Fitbit through the Google Health API.
- Your agent can ask for any kind of reading, sleep, workouts and sources, next to the daily briefing.
- You choose which source counts when two measured the same thing.
- The four pillars work with any device: Hale counts active minutes from heart rate when your device does not, and follows the kind of HRV your device measures.
- You can take everything out with `node hale export` and `node hale backup`, and delete it with `node hale erase`.
- For running it as a service: a release goes live by tagging it, the server gives up root, a database is copied before an upgrade changes it, and `node hale health` says how the server is doing.
