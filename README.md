# Hale

Your four longevity pillars (sleep, cardio, strength and recovery) in every AI agent you use, from a server that is yours.

Hale is one small server with one database file. Measurements come in from your iPhone or any other source; every agent reads the same short briefing: where you stand on each pillar, and the one or two things to do today. There is no subscription and no company in the middle.

The name is an old English word for healthy and strong, said mostly of people who stay that way as they age.

It comes down to two links:

- **An agent link** gives an agent your pillars, read-only. Paste it into Claude, ChatGPT, Grok or your own bot.
- **A send link** lets a source deliver measurements, write-only. The iPhone app gets its own by scanning a code.

![The daily view: focus for today and the four pillars](docs/today.png)

## Set up

You need [Node.js](https://nodejs.org) 22.13 or newer. There are no dependencies, so there is no install step.

**1. Start the server**

```bash
npm start
```

It prints a sign-in link. Open it.

**2. Connect your iPhone**

The page shows a code. Open the Hale app on your iPhone, scan it, and allow access to Health. Your history arrives within a minute or two, and from then on the phone syncs by itself.

![Pairing: scan the code with the iPhone app](docs/pair.png)

**3. Give your agents the link**

Press *Create agent link* and paste the link where your agent asks for an MCP server or connector. Then ask it: "How am I doing today?"

![One link for every agent](docs/agent-link.png)

That is the whole setup. Two things decide how far it reaches:

- The iPhone app is not in the App Store yet, so for now you [build it once](#the-iphone-app) with Xcode.
- Assistants that run in the cloud can only reach a server with a public HTTPS address. [Make it reachable](#make-it-reachable) shows a free way to get one.

Want to look around first? `npm run demo` fills the server with 120 days of sample data.

### Without the web page

Everything the page does is also a command, so a script or an agent can do the whole setup and nobody has to open a browser:

```bash
node hale pair            # shows the pairing code in the terminal and waits for the iPhone
node hale agent Claude    # prints an agent link
node hale source Garmin   # prints a send link for a source that is not the iPhone
node hale status          # what is connected, and when it last synced
node hale briefing        # the same briefing your agents get
```

`node hale` lists the rest: links, revoke, targets, import, erase. Add `--json` for output a program can read. The commands talk to the server on this computer and read the owner key from its data folder; for a server elsewhere, set `HALE_URL` and `OWNER_KEY`.

## The four pillars

| Pillar | What is measured | Default target |
| --- | --- | --- |
| Sleep | duration, deep sleep, REM, regularity of bedtime | 7 hours or more per night |
| Cardio | exercise minutes, steps, and VO₂max and its trend | 150 minutes per week, 8,000 steps per day, VO₂max not declining |
| Strength | days with a strength workout | 2 per week |
| Recovery | HRV and resting heart rate against your own 60-day baseline | within your baseline |

Cardio is one pillar with three measures: the training itself, everyday movement, and the fitness they add up to. Its status is that of the measure that is furthest behind, and its advice is about that measure.

Weight, body fat and waist are stored when a source sends them and an agent can ask for them, but they are not a pillar and never appear in the briefing. Minute-by-minute heart rate, nutrition, mindfulness minutes and the rest of Apple Health are never read from your phone and never stored.

Where the targets come from:

- Sleep: 7 hours or more per night for adults (consensus of the American Academy of Sleep Medicine and the Sleep Research Society, 2015). Regularity counts separately: irregular sleep timing is associated with higher mortality independent of duration (Windred et al., *Sleep*, 2024).
- Cardio, exercise minutes: 150 to 300 minutes of moderate activity a week (WHO guideline, 2020).
- Cardio, steps: mortality risk falls until roughly 8,000 to 10,000 steps a day under 60 and 6,000 to 8,000 above (Paluch et al., *Lancet Public Health*, 2022).
- Cardio, VO₂max: cardiorespiratory fitness is one of the strongest predictors of lifespan, with no upper limit to the benefit (Mandsager et al., *JAMA Network Open*, 2018).
- Strength: muscle-strengthening activity on at least 2 days a week (WHO guideline, 2020).
- Recovery: the thresholds for HRV (10 and 20 percent below your baseline) and resting heart rate (3 and 6 beats above) are rules of thumb that flag a deviation from your own normal, not clinical limits.

You can change the targets under *Settings*, or with `node hale targets`.

## What your agent gets

A briefing looks like this (sample data):

```
Longevity briefing for Fri 2026-12-04 (last sync less than an hour ago)

FOCUS TODAY
1. Sleep: 7-night average is 6h19 against a 7h target. Lights out by 22:40 tonight to get 7h before your usual 05:55 wake-up.
2. Strength: plan 1 strength session before the week ends (3 days left incl. today); last one was 3 days ago.

PILLARS
[ATTENTION] Sleep: last night 6h34 (deep 1h19, REM 1h33); 7-night average 6h19 over 7 nights (target ≥7h); bedtime around 23:33 ±29 min
[ATTENTION] Cardio: 149 exercise min in the last 7 days (target 150/week), this week so far 90; 7-day average 7282 steps/day (target 8000), today so far 1655; VO2max 46.2 ml/kg/min (+2.2% vs two to five months ago)
[ATTENTION] Strength: 1 strength day in the last 7 days (target 2/week); last session 3 days ago
[ATTENTION] Recovery: HRV 7-day average 56 ms (-15% vs 60-day baseline 65); resting HR 55 bpm (+2 vs baseline 53)
```

The agent link serves it in two ways, so it works for agents with and without MCP:

- **As an MCP server.** Three read-only tools: `get_longevity_briefing` (the text above), `get_metrics` (daily values, or weekly and monthly averages, for trends and detailed questions) and `get_workouts`.
- **As plain text.** Anything that simply opens the link (a browser, `curl`, a scheduled script, an agent that can only fetch a web page) gets today's briefing as text.

### Every day

The briefing is written to be read once a day. If your assistant can run a prompt on a schedule, or your bot has a cron job, give it this:

> Every morning, call get_longevity_briefing and tell me in three lines at most what to do today. Skip everything that is on track.

Or open the web page: it shows the same focus and pillars.

## Where the measurements come from

- **Apple Health, through the iPhone app.** The app reads what Health holds, which includes what an Apple Watch records and what other apps write into Health. Many wearables can do that through their own app; whether yours does is a setting in that app.
- **A Health export.** *Settings › Import Health export* loads the `export.zip` from the Health app (profile picture › *Export All Health Data*). The file is unpacked in your browser; only the pillar measurements are uploaded. `node hale import export.zip` does the same from a terminal.
- **Anything else, through a send link.** Under *Connections › Other source*, or with `node hale source <name>`, you get a link that a script, an automation or another device can post measurements to:

```bash
curl -X POST https://<your-address>/ingest/<send-key> \
  -H 'Content-Type: application/json' \
  -d '{
    "samples": [
      {"metric": "steps", "start": "2026-11-27T08:00:00+01:00", "end": "2026-11-27T09:00:00+01:00", "value": 1240, "source": "Garmin"},
      {"metric": "sleep", "start": "2026-11-26T23:10:00+01:00", "end": "2026-11-27T00:40:00+01:00", "value": "deep", "source": "Oura"},
      {"metric": "hrv", "start": "2026-11-27T06:30:00+01:00", "value": 62}
    ],
    "workouts": [
      {"type": "Traditional Strength Training", "start": "2026-11-27T17:00:00+01:00", "end": "2026-11-27T17:50:00+01:00"}
    ]
  }'
```

The metrics are `sleep`, `steps`, `exercise_min`, `vo2max`, `hrv`, `resting_hr`, and optionally `weight`, `body_fat` and `waist`. The full format is in `https://<your-address>/openapi.json`, so an agent can write the script for you. The reply says what was received and warns about anything it skipped. Sending the same period again is safe.

Hale does not fetch from Garmin, Oura, Whoop or other services itself, and there is no Android app. If a device's app writes into Apple Health, the iPhone app picks it up; otherwise the send link is the way in, and you bring the script. [`docs/shortcut.md`](docs/shortcut.md) describes one for the Shortcuts app on an iPhone.

## The iPhone app

The app lives in [`ios/`](ios). It does three things: pair with your server, read the pillar measurements from Apple Health, and send what is new. iOS wakes it when Health receives new data, about once an hour, so there is nothing to remember.

Build it once on a Mac with Xcode 16 or newer:

```bash
brew install xcodegen
cd ios
xcodegen
open Hale.xcodeproj
```

To check that it compiles before you open Xcode, run `ios/build.sh`: it builds the app for the simulator without signing.

In Xcode, select the *Hale* target, choose your team under *Signing & Capabilities*, connect your iPhone and press Run. If Xcode says the bundle identifier is taken, change `dev.hale.app` to something of your own.

Good to know:

- With a free Apple ID, an app you install this way stops opening after 7 days and has to be installed again. With the paid Apple Developer Program it lasts a year, and you can share the app through TestFlight.
- If you distribute the app, set `IOS_APP_URL` on the server. The pairing screen then shows a *Get the app* link instead of build instructions.
- iOS only lets apps read Health while the phone has been unlocked, and it decides when background apps run. Opening the app always syncs immediately.
- If Xcode refuses to sign the app because of HealthKit background delivery, remove the `com.apple.developer.healthkit.background-delivery` line from `ios/project.yml` and run `xcodegen` again. The app then syncs each time you open it.
- The app keeps its token in the iOS Keychain. The token can only send data; it cannot read anything back from your server.

No Mac? [Where the measurements come from](#where-the-measurements-come-from) lists the ways in without the app.

## Make it reachable

Where the server runs decides who can reach it.

**At home.** Run it on any computer on your network. Pairing gives the phone the computer's local address, and the phone syncs whenever it is on your Wi-Fi. This is enough to try everything with a local agent, but assistants in the cloud cannot reach it.

**Everywhere, free.** Put [Tailscale Funnel](https://tailscale.com/kb/1223/funnel) in front of a computer that stays on (a Mac mini, NAS or Raspberry Pi):

```bash
npm start
tailscale funnel --bg 4319    # gives a fixed address: https://<machine>.<tailnet>.ts.net
```

Open Hale through that address and pair from there.

**At a host.** Anything that runs a Docker image with a disk works:

```bash
docker build -t hale .
docker run -d --name hale -p 4319:4319 -v hale-data:/data hale
docker exec hale cat /data/owner-key     # the key to sign in with
docker exec hale node hale status        # or skip the web page and use the commands
```

Keep `/data` on a persistent disk, and put HTTPS in front of it.

## Connecting agents

One agent link works everywhere. Create as many as you like, one per agent, so you can revoke them one by one.

| For | What to enter |
| --- | --- |
| Claude, ChatGPT and other apps with a field for an MCP address | the agent link, `https://<your-address>/mcp/<agent-key>`, with no authentication |
| Grok API, your own bots, anything that can send a header | MCP address `https://<your-address>/mcp` with `Authorization: Bearer <agent-key>` |
| Agents without MCP that can fetch a web page | the agent link; it answers with today's briefing as text |
| Agents without MCP that take an API schema, such as a custom GPT with Actions | schema `https://<your-address>/openapi.json`, Bearer authentication |

Where the field usually is. Menus move, and none of these apps has been tried against Hale:

- Claude: Settings › Connectors › Add custom connector.
- ChatGPT: Settings › Connectors, turn on developer mode, then Create.
- Grok and your own bots: add Hale as a remote MCP server in the request.

For a bot you build yourself, add Hale as a remote MCP tool in the request. The field names below come from each vendor's own Python SDK; the requests themselves have not been run against their APIs.

| API | Entry in `tools` |
| --- | --- |
| OpenAI Responses API | `{"type": "mcp", "server_label": "hale", "server_url": "https://<your-address>/mcp", "authorization": "<agent-key>", "require_approval": "never"}` |
| xAI SDK (Grok) | `mcp(server_url="https://<your-address>/mcp", server_label="hale", authorization="<agent-key>")` |

The server accepts the key with or without the word `Bearer` in front, so it does not matter which of the two a platform sends.

The REST API is the same data without MCP:

```bash
curl https://<your-address>/mcp/<agent-key>                                     # today's briefing as text
curl -H "Authorization: Bearer <agent-key>" https://<your-address>/api/briefing   # the briefing as JSON
curl -H "Authorization: Bearer <agent-key>" "https://<your-address>/api/metrics?metrics=steps,sleep_min&days=30"
curl -H "Authorization: Bearer <agent-key>" "https://<your-address>/api/workouts?days=30"
```

## Security

- **Three kinds of access.** The owner key manages everything. A send link can only write. An agent link can only read. A leaked agent link cannot change anything, and a leaked send link cannot read anything.
- **Pairing codes** are valid for ten minutes, work once, and stop working after ten wrong guesses.
- **Revoke per agent or source** under *Connections* or with `node hale revoke`, without touching the others.
- **Keys are stored hashed** (SHA-256) and shown once.
- **No third party.** Data lives in `data/hale.db` on your machine. The server has no dependencies and makes no outgoing requests.
- **The web page** uses an HttpOnly, `SameSite=Strict` cookie, refuses requests from other sites, sets a strict Content-Security-Policy and stops accepting sign-in attempts after eight wrong keys from one address, or a hundred in total, within 15 minutes. The sign-in link keeps the key in the part of the address that browsers never send to a server.
- **Delete everything** with one button under *Settings*.

What remains yours to do: use HTTPS for anything outside your home network, encrypt the disk that holds `data/`, and treat a link that contains a key like a password: whoever has an agent link can read your pillars until you revoke it, and a link you open in a browser stays in that browser's history. Whatever an agent has read falls under that agent's privacy policy.

## How the numbers are made

- The calendar day follows the time zone the measurement was taken in, not the server's. Travel and daylight saving do not shift anything.
- Steps and exercise minutes are counted by both iPhone and Watch. The app sends hourly totals that Apple Health has already merged. For raw samples (from an export or a Shortcut) one source counts at any moment: the Watch if known, otherwise the most active source.
- A night runs from 18:00 to 18:00 and belongs to the day you wake up. When more than one tracker recorded it, the night is taken from one of them, never added up: a tracker that reports sleep stages first, then the Apple Watch, then the one that recorded the most sleep. Without a wearable, "in bed" is used as an estimate.
- A workout that two apps both saved (the app of your watch and Strava, for example) is listed once: workouts that overlap for at least half of the shorter one count as one session.
- Sending the same period again is safe: measurements are replaced, never added up.
- Days the phone has not reported on are never read as days without sleep, steps or training. Averages and 7-day totals end on the day of the newest measurement, and the briefing says when that was. That also holds after importing an older export. Once the newest measurement is more than a day and a half old, the briefing gives one piece of advice: sync.
- A measurement you delete in Apple Health stays on the server. To start clean, use *Delete all health data* under *Settings* and pair the phone again; it then sends its history once more.

## Configuration

All optional.

| Variable | Default | Meaning |
| --- | --- | --- |
| `OWNER_KEY` | generated in `data/owner-key` | the key for the web page, at least 16 characters |
| `PORT` | `4319` | port |
| `DATA_DIR` | `./data` | folder with `hale.db` and `owner-key` |
| `PUBLIC_URL` | taken from the request | the address the server is reachable on from outside |
| `IOS_APP_URL` | none | where people can get the iPhone app, shown on the pairing screen |

## Development

```bash
npm test        # units, plus the server end to end over HTTP
npm run dev     # restarts on changes
```

Two more checks talk to a running server the way its clients do. Both take the server's address and the owner key:

```bash
python scripts/mcp-check.py http://localhost:4319 <owner-key>   # the official MCP client; needs: pip install "mcp>=2"
ios/Checks/run.sh http://localhost:4319 <owner-key>             # the app's pairing and sync code; needs Swift 6 and an empty server
```

On a server without data the first one also sends a step count with a send key, checks that the assistant reads it, and removes it again; a server that has data is only read. The second one builds the app's own `Connection`, `HealthReader` and `AppModel` on Linux, with Apple Health and the Keychain replaced by the in-memory stand-ins in `ios/Checks/Fakes`, and takes it through pairing, a first sync of 12,000 samples, background delivery, a locked phone, running out of background time, and being revoked.

[`.github/workflows/ci.yml`](.github/workflows/ci.yml) runs all of this on GitHub, and also builds the app with Xcode 16.4, 26.6 and 27.2.

```
server.js            entry point
hale.js              the commands: the web page's functions for a terminal or a script
src/ingest.js        reads what the app, the export and any other source send
src/aggregate.js     daily values: de-duplication, summarising nights
src/briefing.js      the four pillars, targets and today's focus
src/mcp.js           MCP server (Streamable HTTP, stateless)
src/auth.js          owner key, pairing codes, tokens
src/app.js           routes and access control
public/              the web page, the QR encoder and the export reader that runs in the browser
ios/Hale/            the iPhone app (SwiftUI, HealthKit)
ios/Checks/          runs the app's sync code without an iPhone
```

## What has and has not been verified

Verified:

- **Server**: ingest, storage, authentication, pairing, and the MCP and REST interfaces, by the automated tests. They include the two links: an agent link that speaks MCP and also answers a plain request with the briefing as text, and a send link that accepts the example from the OpenAPI schema and refuses to read. They also cover what was set up under the project's earlier name, Vitals: keys that start with `vt_` stay valid, and a data folder that holds `vitals.db` is carried over.
- **Commands**: the tests run them as separate processes against a server: pairing a phone, creating an agent link that is then read as text and over MCP, creating a send link that a source then posts to, targets, an export, erasing, and the errors. Waiting for the phone was run in a real terminal. The code drawn in the terminal is checked module by module against the QR code, but has not been scanned by a camera.
- **Web page**: the whole flow in a real browser at desktop and phone widths: setup on an empty server, creating an agent link and a send link, revoking, targets, and the export import. The pairing QR code was read back by an independent decoder.
- **Agents**: the official MCP client library (Python SDK 2.3.0) connects with the key in the link and with a Bearer header, calls all three tools, reads a step count that was sent with a send key a moment earlier, and is refused without a key, with a removed key, and with a send key. That run predates the change that lets the agent link also answer as plain text; since then the server's own tests cover it, including the stream request an MCP client opens on the same address, and the CI workflow runs the official client again once it has a repository to run in.
- **iPhone app, logic**: all of its Swift compiles with the Swift 6.0.3 and 6.4.3 compilers against stand-ins for Apple's frameworks. Its pairing and sync code was run against a live server: see `ios/Checks`.
- **iPhone app, Apple's interfaces**: every HealthKit, VisionKit and SwiftUI call the app makes was looked up in the interface files of the iOS 18.5 SDK: names, parameters, availability on iOS 17, and which calls must run on the main thread.
- **Docker**: the steps of the Dockerfile were carried out inside the `node:22-alpine` image, and the server ran there as the unprivileged user.

Not verified, because it needs hardware and accounts the development environment did not have:

- **The iPhone app has not been built with Xcode or run on an iPhone.** The compiler never saw Apple's real frameworks, only stand-ins, so a build error is still possible, and the screens have never been seen on a device. `ios/build.sh` on a Mac, or the `app-build` job in CI, is the first real build; neither has run yet.
- Whether a free Apple ID may sign an app that asks for background delivery.
- The Claude, ChatGPT and Grok apps themselves. They need a server on a public HTTPS address.
- The pairing code has not been scanned with a real camera.
- How iOS behaves around the app: the question it asks before the app may reach a server on your home network, and how much time it gives a sync in the background. The app is written for both, from Apple's documentation.
- The iPhone app and the MCP client check since the project was renamed from Vitals to Hale. The rename changed the app's folder, type names, bundle identifier and pairing link (`hale://`), and the server name the client check expects. The Swift checks and the official MCP client were last run before it; the server tests, the commands and the web page were run after it.
- `docker build` itself, and the CI workflow. Its Linux steps were run by hand with Node 22, Swift 6.4.3 and MCP client 2.3.0, the versions it uses; its Xcode step could not be.

## License

[MIT](LICENSE). Use it, change it and share it, also commercially; keep the copyright notice.
