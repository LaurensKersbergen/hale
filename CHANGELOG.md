# Changes

What you can do with each version of Olna, newest first. The history of the repository has no version 2.1, so there is no section for it.

## Unreleased

- **Sign in with a passkey.** A new member is offered *Create a passkey* in place of a key to save: after that, signing in is one press and a fingerprint, a face or the screen lock of the device. The key stays as the other way in, and *Settings › Account* lists your passkeys, adds one on another device and removes one. It takes a page served over HTTPS. Lost every passkey? The admin's reset code works as for a lost key.
- **An e-mail address for the account.** Joining asks where you can be reached about your account. A hosted server asks everyone; on a server of your own it is optional. You change it under *Settings › Account*. The admin sees it under *Settings › People* and can copy every address at once. It is removed with the account.
- For developers: `GET /api/signin`, `POST /api/passkey/options`, `POST /api/passkey/login`, `GET`/`POST /api/passkeys`, `POST /api/passkeys/options`, `DELETE /api/passkeys/:id`, `PUT /api/account/email`; `email` in `POST /api/join` and in `/api/admin/users`; `email` and `passkeys` in `/api/me`; `POST /api/account/key` and `DELETE /api/account` take `passkey` in place of `key`.
- **The iPhone app is up to date in a moment** (from its next build). Once the last two weeks of everything are on your server it says *Up to date*, and adds older history underneath: "Adding older history · back to September 2025". Opening the app no longer means waiting for years of heart rate. Older history is read several windows of time at once and arrives about three times as fast. *Sync now* works while it is added, and new data in Health goes first.
- The iPhone app no longer loses the background time iOS gives for long work when another sync was running at that moment, and opening the app starts one sync instead of two.
- **Your agent sets itself up.** Press the agent, then *Always on*, and copy one message for it: "Set up Olna for me". The agent then walks you through it in the chat, one question at a time: it saves the instructions that make it read Olna first, asks about you and your goals, suggests targets, and can offer a daily check that only speaks up when something is worth your attention. Olna sees when it is done and shows the agent as always on. The same message works in any app, Bots that keep their rules in memory included. *Do it yourself* still gives you the text to paste.
- **Each agent wears its own logo.** ChatGPT, Claude, Grok, Grok Bot, Gemini, Perplexity, Le Chat, Copilot, Cursor and the other apps of the connect guide are drawn with their own mark in *Connections › Agents*, on the approval screen and on the always-on pages. Dot wears the ChatGPT mark until it has one of its own. An app Olna does not know gets the first letter of its name.
- **Olna tells you when an agent holds older instructions.** The instructions have a version. An agent sends it along when it reads Olna, and the agents list says "older instructions" with one message to send it.
- **Connecting an agent is one thing at a time.** *Connect agent* starts with a list of apps, each with its logo and how much work it is ("One click", "One command"). Choosing one shows the steps for that app alone. The page waits while you do them, and when the app signs in it says "Cursor is connected" by itself, with the one message to send it next. An app that cannot reach your server yet says so, with the way to fix it, instead of a warning for everyone. The first setup uses the same pages.
- Waiting for an app shows a small spinner instead of a pulsing dot.
- **Waiting for an app no longer goes on without a word.** When Cursor, or any other app, has not signed in after half a minute, the page offers *Having trouble?* with what to check for that app, and a button where one helps. After five minutes it stops and says nothing came, with *Check again*. The line between Olna and the app moves while Olna listens. Coming back to the page checks by itself.
- `/api/status` has `setup` for each agent: the version of the instructions it holds, and whether that is the newest.
- For assistants: the tools `get_setup_guide` and `complete_setup`, an optional `instructions_version` on every tool, and the guide for anyone at `/prompts/setup` (changes at `/prompts/setup/changelog`). The `set_up_olna` prompt is the same guide.

## 3.8

- **Switch device in one action.** *Sources › Switch device*: choose the watch, band or ring you wear now and the first day you used it. It counts first for everything it measures, your charts show the day, and your usual ranges for heart rate, HRV, breathing, blood oxygen and temperature start again from that day, so a new device is not read as a change in you. Nothing is deleted, and *Undo* or *Remove* takes it back. Your assistants are told why a range is missing.
- **A second agent starts like the first.** When you approve another agent, the screen says "The same as ChatGPT" in one line, with *Change* for the boxes. Meals, the cycle, pregnancy and changing your settings are never carried over.
- **Your agents, one line each.** *Connections › Agents* is a short list. Press an agent to see what it can read, what it read lately, whether it is always on, and to revoke it, all in one sheet with a way back.
- **Always on is a few presses per agent.** Press the agent, then *Always on*. For a chat app: copy the text, paste it there, say you did. For an app on your computer: turn it on and paste the key it shows you once. Turning it off or revoking the agent ends the key. No terminal.
- **The approval screen is shorter.** It names the app that asks, says what it may read, and has the one warning that matters above *Refuse* and *Approve*.
- **Links, boxes and switches are black.** They were blue; colour is now left to the clover and to what is measured. In dark mode they are near white.
- **The iPhone app is calmer** (from its next build). Pairing and syncing are one screen, with the clover, one line and one button.
- `/api/status` has `switches`, and `always_on` for each agent. New: `GET`, `POST` and `PUT /api/switches`, and `PUT /api/oauth/grants/<number>/always-on`.

## 3.7.3

- **100% strain is now an exceptional day.** It takes about three hours of hard effort; it used to take one, so anyone who trains a lot passed it every week. A hard hour is about 70%, and you can still go past 100%. Your past days and your target move to the new scale too, so they are lower than you remember. Cardio load stays the same.
- *Today* writes the target for strain in brackets: "81% (target 41–61%)".
- A good night now always raises the target for strain a little. Rounding it to the nearest 5 could hide that.

## 3.7.2

- **Olna has a new icon: a clover in four colours.** One lobe for each pillar Olna covers today: sleep, cardio, strength and recovery. You see it in the browser tab, on the sign-in and pairing screens, beside the name in the web app and, from the next build of the iPhone app, on your home screen. It replaces the pulse line.

## 3.7.1

- **Connecting Fitbit looks like the rest of Olna and speaks plainly.** The page you land on after Google shows at a glance whether it worked, and always has a button to go on. If something is left to do on your phone, it says so instead of "Fitbit is connected".
- The Fitbit part of *Connections*, and the text you read before you go to Google, are in everyday words. Right after connecting it says that your history is on its way; it used to say *Quiet*.
- `/api/providers` gives a connection a `problem`: `reconnect`, `not_linked`, `failed` or nothing. When connecting from the browser fails, the technical reason is in the log of the server.

## 3.7

- **Strain: how hard today was for your heart, and what it can take.** *Today* shows it in percent with a target for the day. The target follows what you did in the last two weeks, how you recovered last night and your cardio load. Every minute of heart rate counts, workout or not.
- **Cardio load: the last 7 days against the last 6 weeks.** Olna advises easier days when it is well above what you are used to, also when you are short of exercise minutes. You find its chart under *Data*.
- **Sleep needed tonight.** Your target, plus part of the sleep you missed this week, plus a little after a heavy day, with the time for lights out. It is on *Today* and in the briefing. The advice for lights out now also allows for the time you are usually awake at night.
- Strain and cardio load need your birth year or maximum heart rate, under *Settings*. Days you already have are worked out once, in the background, after the first start of this version.
- Assistants and other apps read them as `strain` and `cardio_load`, and in the briefing. A headline can have a `target_range`.
- `node hale today` shows where you stand and what to do about it, written for a person. `node hale week` puts the last seven days in a table, next to the week before and your targets. `node hale workout` shows one session with its pace, energy and heart rate.
- `node hale doctor` checks the server, your key, its address, your data and your assistants, and says how to fix what is wrong. A script gets status 1 and, with `--json`, each check.
- `node hale up` starts the server in the background, waits until it answers and says what to do next. `node hale down` stops it, and `node hale open` opens the page signed in.
- `node hale watch` follows what comes in and what agents read or change, as it happens.
- `node hale` now shows every command in a few words, and `node hale help pair` everything about one. `node hale help --all` is the full text it used to print. A mistyped command is answered with the one you probably meant, and `--version` with the version.
- `node hale completion zsh` (or `bash`, `fish`) lets the Tab key complete the commands.
- The commands work from any folder, not only the one the server runs in.

## 3.6

- **Recovery is judged each morning, from last night.** HRV and resting heart rate are now measured while you sleep, and held against your own usual range: what was normal for you in the 60 days before. Until now a 7-day average was held against a baseline, so one bad night showed up days late. *Recovery* and *Sleep* lead with last night, with the last 7 days next to it.
- Your resting heart rate can differ from the one in Apple Health, which works it out over the whole day. Olna averages your heart rate while you are asleep. Without sleep data it uses the value from your watch, as before.
- A usual range needs 14 nights. Until then *Recovery* shows last night without a verdict, and days measured awake stay in the charts.
- Breathing rate, blood oxygen and wrist temperature are measured during sleep too. Nights you already have are worked out again once, in the background, after the first start of this version.
- **The same number everywhere.** Each kind of reading has one name, one unit, one rounding and one headline number, and the page, your assistants and other apps all give that one, with what it covers: last night, the last 7 days, or the latest value. `list_metrics` and `/api/metric-types` have it as `headline`, with `text` ready to show. Weekly targets are held against the last 7 days everywhere.
- `/api/sleep` and `get_sleep` have `night_min`: the sleep of the night, without naps. A headline can have the period `night`, and gives your usual range as `usual`.
- Weight, body fat and lean mass show a trend line through the daily ups and downs.
- You can write a profile for your assistants under *Settings › Profile*: who you are, your goals, conditions, injuries and medication, how you want advice, and anything else. Every assistant you connect reads the same text with `get_profile`, together with your targets and, if you entered them, your birth year and maximum heart rate. Assistants are asked to read it with the briefing and to follow how you want advice. Only you can change it.
- `node hale profile edit` opens the profile in your editor, one heading per section. `node hale profile set goals "..."` changes one section, and `-` reads it from standard input. `node hale profile` shows it, with the birth year and maximum heart rate as before.
- An app with a read key reads the profile at `/api/profile`. That address used to be for you alone; it now also answers read keys, and you still change it only when signed in. A key for a website reads no profile, and gets no MCP, as before.
- *Delete all health data* and `node hale erase --yes` remove the profile you wrote. Your targets, birth year and maximum heart rate stay. An export includes the profile.
- When you approve an assistant you choose what it may read: the briefing, your profile, sleep, workouts, readings, meals and the cycle, and sources. Meals, the cycle and pregnancy are off unless you tick them. Assistants you approved before keep reading everything.
- Change what an assistant or agent key may read under *Connections* (*Access*, next to *Revoke*), with `node hale allow <id> sleep,workouts`, or through the API. It counts from its next request.
- `node hale agent <name> --areas=sleep,workouts` makes a key that reads only those.
- An assistant only sees the tools it may use, and is told plainly when it asks for something you didn't allow.
- *Connections › Activity* shows what each assistant and key read and when, without the answers. So do `node hale activity` and `GET /api/activity`. The log is kept 400 days and is in your export.
- Your assistants get your **health context** at the start of every session, before you ask: today's focus and pillars, the profile you wrote and how fresh the data is, in one short document of at most 4,000 characters, with only what each may read. `node hale context` shows it.
- Plugins, hooks and extensions in `integrations/` put it there: a Claude Code plugin (`/plugin marketplace add LaurensKersbergen/hale`), and hooks or plugins for Codex, Cursor, Gemini CLI, OpenCode and Copilot. For Claude, ChatGPT and other chat apps, one line in your instructions.
- `node hale context-key <name>` makes a key for one app's hook or plugin and prints `OLNA_URL` and `OLNA_KEY` to set.
- `GET /api/context` gives the context as Markdown, or as JSON with `?format=json`, to a key that may read the briefing or the profile. The agent link gives it with `?context` added; without it, it still gives the briefing.
- Over MCP the context is the resource `olna://context`, next to `olna://profile`, `olna://briefing/today` and `olna://briefing/{date}`, and three prompts start from it: `health_check_in`, `plan_today` and `review_week`. An assistant is offered those it may read, and each read is in the activity log.
- *Connect an agent* has a folded *Always on* list with the way in for each app.
- Your assistants can **remember** for you. Tell one about a new medicine, an injury or a goal, and it saves it in Olna; every assistant you connect knows it from then on. A fact holds until it changes, and a new one replaces the old; a note is about one day and comes back with what Olna measured that day. Over MCP: `remember`, `forget`, `update_profile` and `recall`, which searches by words, kind, section and days, best match and newest first.
- When you approve an assistant, *Remember for you* is a box of its own, ticked for a new one. Untick it and it only reads. Assistants and keys you approved before don't get it: give it with *Connections › Access*, `node hale allow <id> --write=memory`, or `"writes": ["memory"]` in the API. A key for a website never writes. The OAuth scope is `write:memory`.
- Your profile builds itself: what you wrote, the facts your assistants saved for each section with their date and who saved them, the notes of the last 30 days, and a few lines **from your data** (your usual sleep, resting heart rate and HRV against the months before, VO2max, weight, training, devices), worked out without a language model. It is capped and introduced as information about you, not instructions.
- You see and undo everything an assistant saved. *Settings › Profile* lists every memory with who saved it, with *Forget*, *Restore* and *Delete*. *Connections › Activity* shows each change with *Undo*. `node hale memories [words]`, `node hale forget <id>`, `node hale restore <id>` and `node hale undo <activity id>` do the same from the terminal. What is forgotten is removed for good after 30 days.
- Olna refuses a memory that looks like a key or a password, is longer than 1,000 characters or more than one line, and more than 100 changes by one assistant in a day. It keeps at most 2,000 memories.
- Apps without MCP use `GET` and `POST /api/memories`, `DELETE /api/memories/<id>`, `POST /api/memories/<id>/restore` and `PUT /api/profile`; the OpenAPI document has them. Memories are in your export and go with *Delete all health data* and with your account.
- **Let your agent set Olna up.** Ask a connected assistant to *set up Olna*, or use the new `set_up_olna` prompt: it checks what is connected, asks about you, your goals and how you want advice, saves your profile, and proposes and sets your targets. `update_my_profile` saves what changed. Both are offered to an assistant that may read your profile, and name only the tools it has.
- Assistants can set your targets (`set_targets`) and your birth year and maximum heart rate (`set_body`) with a new permission, *Change your settings* (`write:settings`). It is never ticked by itself. Every change is in *Connections › Activity* with *Undo*, and counts toward the 100 changes a day.
- With the `sources` area an assistant also gets `list_connections` (what sends data and when, which agents and keys read it and what each may do; names and dates, never a key) and `get_activity` (the activity log).
- An assistant that needs a permission it doesn't have asks you for it. Its app signs you in to Olna again, and the page shows only what is new, with what it may already do: one click, and it stays one assistant under *Connections*. Over MCP this is the step-up of the authorization specification: `403` with `WWW-Authenticate: Bearer error="insufficient_scope"`. An app that doesn't sign in again, and a key, give you a link to Olna instead, where you allow it or say no. Olna remembers what you refused and doesn't ask again; you can still allow it under *Connections › Access*.
- No assistant can make keys, connect or remove sources, change what itself or another assistant may do, invite anyone or delete data.
- You can read your data from a terminal: `node hale sleep`, `workouts`, `workouts stats`, `metrics steps hrv` and `events` print what an assistant gets, for the period you ask for. The read addresses of the API answer the same text with `format=text`.
- `node hale pair` now waits until the first data from your phone is stored and says how much came in. A script can wait too, with `--wait`, and reads the progress as JSON lines with `--json --wait`.
- `node hale agent --json` without a name answers with the MCP address and no longer creates a key.
- *Today* and *Data* open at once in a large archive. With three million readings the page kept the server busy for nearly five seconds every time it looked for something new, and nobody else got an answer meanwhile; now that takes a few milliseconds. The first start of this version counts your readings once, about a second for every million.
- The page opens faster on a slow connection: a first visit takes about a third less time, and coming back loads 17 KB where it was 301. Files and answers go over the line compressed, for apps and assistants too, and a file your browser already has is not sent again.
- An open page asks one small question every 20 seconds, whether anything changed, and loads your data again only when it did. It also looks at once when you come back to it.
- *Connect agent* has *Steps for your app*: choose Claude, ChatGPT, Claude Code, Codex, Cursor, VS Code, Gemini CLI or one of ten others, and the page shows what to do, with your address already in the command or config. Cursor, VS Code, LM Studio and Goose have a button that adds Olna in one click. The MCP address is still the first thing on the screen.
- When your server has no public HTTPS address, the page says which apps can still reach it (those on your computer) and which need [Make it reachable](README.md#make-it-reachable) first.
- `node hale connect` lists the apps, and `node hale connect cursor` (or any other) prints the steps, command, config or one-click link for this server. `--json` gives the same to a script. `node hale connect fitbit` still connects Fitbit.
- `GET /mcp/server-card` describes the server to anyone before signing in, as an MCP Server Card: its name, version and MCP address. It holds nothing of anyone.
- `server.json` describes Olna for the official MCP Registry, with your own address as a template. It is not listed yet; a workflow that the owner starts by hand publishes it.
- The README has a table of every app with how it connects and whether it has been tried. Only Claude Code has been tried with Olna so far.
- A deploy no longer looks like a failure on your iPhone. When the server cannot be reached for a moment, the app keeps what it has not sent, tries again after 30 seconds, 2 minutes and 10 minutes, and says nothing. Only when the server has been away for more than 15 minutes does it say so, and that your data is kept. Other refusals are shown as before.
- The server answers within a fraction of a second of starting, also when a new version has to upgrade a large database first. Until it is ready it says "starting" with a time to try again (`503` with `Retry-After`), and an agent gets an MCP error it can read, instead of no answer.
- On `SIGTERM` the server takes no new requests, finishes the ones under way for up to 8 seconds (a send that was coming in is stored), lets the processes that store sends finish and close, closes its databases and stops.
- On Railway, set *Draining time* to 10 seconds; Railway gives none by default. Railway no longer reads `railway.json` for a new service, so [railway.md](docs/railway.md) lists the settings to make by hand, and what the phone and agents see during a deploy.
- `scripts/watch.sh` asks a second time, after 90 seconds, before it reports that the server is down, so a deploy does not set off an alert. This repository runs it every 15 minutes once you set the variable `HALE_URL` ([monitoring](docs/launch/monitoring.md)).

## 3.5

- The first sync from your iPhone is much faster. 100,000 readings over a 10 Mbit/s upload took 38 seconds and now take 4, and a ninth of the data goes over the line. The app reads the next part of your history while earlier parts are still being sent, three at a time, and gzips them.
- The screen stays on while your history is being sent, so the phone no longer locks itself halfway and stops. A request that gets lost, or that finds the server restarting, is sent again instead of ending the sync.
- The server stores a large send about 1.7 times as fast.
- Many people can send at the same time. Sends are stored next to the server instead of in it, so opening the page or asking your assistant no longer waits for someone else's history, and what is new today goes ahead of it. 1,000 phones that started at once, with 15,000 readings each, were done in 50 seconds on a Mac with 10 processors.
- A server with too much to do says when to come back, and the app does, instead of ending the sync with an error.
- In an archive with a million readings, storing more history takes less than half of the time it did. This goes for a new archive, and for one you emptied; an archive you already have keeps working as it is.
- For whoever runs a server: `INGEST_WORKERS` sets how many processes store sends, `MAX_OPEN_DATABASES` is now 512, and `scripts/measure-load.mjs` measures what a computer can take. See the [README](README.md#several-people-on-one-server).
- A send to `/ingest` may be gzipped, from any source: see the [data model](docs/data-model.md). Update the server and the app in either order: an app sends plain JSON to a server that does not say it takes gzip.

## 3.4

- *Data* has one chart for each kind of reading, with the range that is usual for you behind it, or your average. Steps and other day totals are bars; heart rate, HRV and weight are lines. Point at a day, drag, or use the arrow keys to read it.
- Sleep has a chart: when you fell asleep and woke up, each night. It used to show an error.
- *Today* is quieter: each pillar is a number with your target and its last month, and opens its chart. The tags such as "Needs attention" are gone; *Focus* says what to do. Recovery shows your resting heart rate when that is what moved.
- The list of values under a chart is now there for screen readers only.
- Tiles, buttons and dialogs have a new look and move more smoothly, in light and dark. With reduced motion on, nothing moves.

## 3.3.1

- Heart rates in the workouts an assistant reads are whole beats, and distance and energy have at most one decimal, also when a watch sends a dozen.
- `get_sources` lists each device once, with the hardware seen under its name and the last to deliver first. The Health app gives the same watch a new id now and then, and each used to be listed. *Sources*, `/api/sources` and `node hale sources` still show them all.

## 3.3

For an assistant that reads your data over MCP:

- It gets the period it asks for, or an error that says what to change. `get_workouts` and `get_events` take `from` and `to` like the other tools. They used to ignore them, so a question about a week in November was answered with the last two weeks. An argument a tool does not know, a number of days it cannot read, and a briefing for a day that has yet to come are refused.
- An answer fits in a conversation: at most about 48,000 characters. A longer one is cut, says so, and says how to go on.
- Trends over years of heart rate work by day, week and month, and are faster. More than 400,000 readings used to be refused.
- Answers explain themselves: the units are always there, a week or month says whether it is a total or an average, stages of sleep have their names, and "no data" says whether there is any at another time.
- Assistants that speak the newest version of MCP, 2026-07-28, are served in it. Older ones connect as before. A version the server does not know is refused with the ones it does.
- Another website cannot use your signed-in browser to read through the MCP address.

## 3.2

- A website or an app that shows a few kinds of data can have a read key for just those: `node hale read-key Website sleep,workouts,hrv,resting_hr`. It reads them through `/api/metrics`, `/api/sleep` and `/api/workouts` and gets `403` everywhere else, MCP and the briefing included. *Connections* shows what each such key may read, and `node hale status` lists it under Readers.
- Sign-in, joining and pairing each ask one thing. Sign in is one field; joining with a code, a lost key and where the owner key is kept are behind *No key?*. An invitation link asks only for a name. Pairing leads with the code, with help one tap away.

## 3.1

Olna (formerly Hale) has a new name. The mark and app icon stay the same. Keep your existing server address, data folder, pairing links and `node hale` commands.

For an app or a website that reads your archive with a read key:

- `/api/workouts` takes `from` and `to`, like the other read endpoints, and with `details=true` gives each session its start and end, the source, what it sent (distance, energy, average and maximum heart rate) and what the heart rate readings inside it show. Without `details` the answer is what it was.
- `/api/sleep` gives `onset_at` and `wake_at` next to `onset` and `wake`: the same moments with their date, so you can tell a night that began before midnight from one that began after it.
- A send of more than about 120,000 items is stored. It used to fail and store nothing, although the limit is 200,000. The iPhone app sends 10,000 at a time and was never affected.
- Listing the kinds of data and syncs that remove many records are faster on a large archive.
- Core (light) sleep is a day value of its own, `sleep_core_min`, and `/api/sleep` shows it as `core_min`. The nights already stored get it once, in the background, after the upgrade. A night whose readings retention removed before this version keeps no core value: `core_min` is empty there, not zero.

## 3.0

The first version meant for a service that other people join.

- You can read the privacy statement, the terms and the security page on the server itself, at `/privacy`, `/terms` and `/security`. They are linked at the foot of every page, on the sign-in and join screens, and where you approve an agent. A page that is not finished says "Draft: not final".
- When you join a server, the screen says what will be stored and asks you to tick a box for your health data. Nobody joins without it. The server keeps when you agreed and to which version of the privacy statement, and *Settings › Session* shows it. You take your consent back by removing your account.
- If you were on a shared server before this version, you are asked the same once, after signing in. Until you agree, the server stores, fetches and shows nothing for you: your phone and your agents are told why, and the phone keeps its data and sends it once you have agreed. You can still export, back up, remove your data and remove your account. If you run Hale for yourself alone, nothing changes. If you are the admin, you are asked as soon as a second person joins.
- Before you connect Fitbit, the page tells you what Hale reads from Google, where it is stored, and how to disconnect and delete. It goes to Google only after you choose *Continue to Google*.
- You can remove everything one source delivered from the web page: *Sources › Forget*.
- What you remove is overwritten in the database file, not only marked as free space, and the log file next to it is emptied after every removal. That holds for the list of people as well: a removed name or key is in no file afterwards. The copy the server makes before an upgrade is removed 14 days after the upgrade, at once when you delete all health data, and with your account.
- A record you delete in Apple Health leaves your readings at the next sync. The original payload it arrived in still holds it. When you turn *Keep original payloads* off, you can now remove the payloads stored so far as well.
- The iPhone app and the pairing screen say plainly what the app sends: every kind of data you allow on the Health permission screen, and they name meals, the cycle log and pregnancy next to sleep and workouts. The paired app links to the privacy statement of your server and to the page where you remove your account.
- If you run a service for others, set `HOSTED=1`. Everyone is then asked for consent. Nobody can join while the privacy statement is missing or still has open decisions, and `node hale health` tells you so.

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
