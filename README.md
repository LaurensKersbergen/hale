# Vitals

Your Apple Health data in your own AI agents (Claude, ChatGPT, Grok, your own bots), without a subscription and without a company in the middle.

Vitals is one small server with one database file, plus a tiny iPhone app. The phone sends measurements to your server; your agents read them over MCP or a plain HTTP API. It deliberately keeps only what matters for the proven pillars of a long, healthy life, and turns that into one or two things to do today.

![The daily view: focus for today and the seven pillars](docs/today.png)

## Set up

You need [Node.js](https://nodejs.org) 22.13 or newer. There are no dependencies, so there is no install step.

**1. Start the server**

```bash
npm start
```

It prints a sign-in link. Open it.

**2. Pair your iPhone**

The page shows a code. Open the Vitals app on your iPhone, tap *Scan pairing code*, and allow access to Health. Your history arrives within a minute or two, and from then on the phone syncs by itself.

![Pairing: scan the code with the iPhone app](docs/pair.png)

**3. Connect your agent**

Pick Claude, ChatGPT or Grok, press *Create key*, and paste the link into the assistant. Then ask it: "How am I doing today?"

That is the whole setup. Two things decide how far it reaches:

- The iPhone app is not in the App Store yet, so for now you [build it once](#the-iphone-app) with Xcode.
- Assistants that run in the cloud can only reach a server with a public HTTPS address. [Make it reachable](#make-it-reachable) shows a free way to get one.

Want to look around first? `npm run demo` fills the server with 120 days of sample data.

### Without the web page

Everything the page does is also a command, so a script or an agent can do the whole setup and nobody has to open a browser:

```bash
node vitals pair          # shows the pairing code in the terminal and waits for the iPhone
node vitals key Claude    # prints the link and the key for an agent
node vitals status        # what is connected, and when the phone last synced
node vitals briefing      # the same briefing your agents get
```

`node vitals` lists the rest: keys, revoke, targets, import, erase. Add `--json` for output a program can read. The commands talk to the server on this computer and read the owner key from its data folder; for a server elsewhere, set `VITALS_URL` and `OWNER_KEY`.

## What your agent gets

Three read-only tools:

- `get_longevity_briefing`: where you stand on each pillar against your target, and the one or two actions that pay off most today.
- `get_metrics`: daily values, or weekly and monthly averages, for trends and detailed questions.
- `get_workouts`: your workouts.

A briefing looks like this (sample data):

```
Longevity briefing for Fri 2026-11-27 (last sync less than an hour ago)

FOCUS TODAY
1. Sleep: 7-night average is 6h19 against a 7h target. Lights out by 22:40 tonight to get 7h before your usual 05:55 wake-up.
2. Strength: plan 1 strength session before the week ends (3 days left incl. today); last one was 3 days ago.

PILLARS
[ATTENTION] Sleep: last night 6h34 (deep 1h19, REM 1h33); 7-night average 6h19 over 7 nights (target ≥7h); bedtime around 23:33 ±29 min
[ATTENTION] Daily movement: 7-day average 7282 steps/day (target 8000); today so far 3070
[ATTENTION] Aerobic exercise: 149 exercise min in the last 7 days (target 150/week); this week so far 90 min
[ATTENTION] Strength training: 1 strength day in the last 7 days (target 2/week); last session 3 days ago
[OK] Cardiorespiratory fitness: VO2max 46.2 ml/kg/min; 30-day average 45.9 vs 44.9 two to five months ago (+2.2%)
[ATTENTION] Recovery: HRV 7-day average 56 ms (-15% vs 60-day baseline 65); resting HR 55 bpm (+2 vs baseline 53)
[INFO] Body composition: weight 78.0 kg (-0.3 kg vs about 4 weeks ago); body fat 17.4% (2026-11-23)
```

### Every day

The briefing is written to be read once a day. If your assistant can run a prompt on a schedule, or your bot has a cron job, give it this:

> Every morning, call get_longevity_briefing and tell me in three lines at most what to do today. Skip everything that is on track.

Or open the web page: it shows the same focus and pillars.

## The pillars

| Pillar | What is measured | Default target |
| --- | --- | --- |
| Sleep | duration, deep sleep, REM, regularity of bedtime | 7 hours or more per night |
| Daily movement | steps | 8,000 per day |
| Aerobic exercise | Apple exercise minutes | 150 per week |
| Strength training | days with a strength workout | 2 per week |
| Cardiorespiratory fitness | VO₂max and its trend | not declining |
| Recovery | HRV and resting heart rate against your own 60-day baseline | within your baseline |
| Body composition | weight, body fat, waist | trend only, no verdict |

Minute-by-minute heart rate, nutrition, mindfulness minutes and the rest of Apple Health are never read from your phone and never stored.

Where the targets come from:

- Sleep: 7 hours or more per night for adults (consensus of the American Academy of Sleep Medicine and the Sleep Research Society, 2015). Regularity counts separately: irregular sleep timing is associated with higher mortality independent of duration (Windred et al., *Sleep*, 2024).
- Steps: mortality risk falls until roughly 8,000 to 10,000 steps a day under 60 and 6,000 to 8,000 above (Paluch et al., *Lancet Public Health*, 2022).
- Aerobic exercise and strength: 150 to 300 minutes of moderate activity a week and muscle-strengthening activity on at least 2 days (WHO guideline, 2020).
- Fitness: cardiorespiratory fitness is one of the strongest predictors of lifespan, with no upper limit to the benefit (Mandsager et al., *JAMA Network Open*, 2018).
- Recovery: the thresholds for HRV (10 and 20 percent below your baseline) and resting heart rate (3 and 6 beats above) are rules of thumb that flag a deviation from your own normal, not clinical limits.

You can change the targets under *Settings*.

## The iPhone app

The app lives in [`ios/`](ios). It does three things: pair with your server, read the pillar measurements from Apple Health, and send what is new. iOS wakes it when Health receives new data, about once an hour, so there is nothing to remember.

Build it once on a Mac with Xcode 16 or newer:

```bash
brew install xcodegen
cd ios
xcodegen
open Vitals.xcodeproj
```

To check that it compiles before you open Xcode, run `ios/build.sh`: it builds the app for the simulator without signing.

In Xcode, select the *Vitals* target, choose your team under *Signing & Capabilities*, connect your iPhone and press Run. If Xcode says the bundle identifier is taken, change `dev.vitals.app` to something of your own.

Good to know:

- With a free Apple ID, an app you install this way stops opening after 7 days and has to be installed again. With the paid Apple Developer Program it lasts a year, and you can share the app through TestFlight.
- If you distribute the app, set `IOS_APP_URL` on the server. The pairing screen then shows a *Get the app* link instead of build instructions.
- iOS only lets apps read Health while the phone has been unlocked, and it decides when background apps run. Opening the app always syncs immediately.
- If Xcode refuses to sign the app because of HealthKit background delivery, remove the `com.apple.developer.healthkit.background-delivery` line from `ios/project.yml` and run `xcodegen` again. The app then syncs each time you open it.
- The app keeps its token in the iOS Keychain. The token can only send data; it cannot read anything back from your server.

No Mac? Two ways to get data in without the app:

- *Settings › Import Health export* loads the `export.zip` from the Health app (profile picture › *Export All Health Data*). The file is unpacked in your browser; only the pillar measurements are uploaded. `node vitals import export.zip` does the same from a terminal.
- [`docs/shortcut.md`](docs/shortcut.md) describes a sync with the Shortcuts app. It works, but it takes some patience to build.

## Make it reachable

Where the server runs decides who can reach it.

**At home.** Run it on any computer on your network. Pairing gives the phone the computer's local address, and the phone syncs whenever it is on your Wi-Fi. This is enough to try everything with a local agent, but assistants in the cloud cannot reach it.

**Everywhere, free.** Put [Tailscale Funnel](https://tailscale.com/kb/1223/funnel) in front of a computer that stays on (a Mac mini, NAS or Raspberry Pi):

```bash
npm start
tailscale funnel --bg 4319    # gives a fixed address: https://<machine>.<tailnet>.ts.net
```

Open Vitals through that address and pair from there.

**At a host.** Anything that runs a Docker image with a disk works:

```bash
docker build -t vitals .
docker run -d --name vitals -p 4319:4319 -v vitals-data:/data vitals
docker exec vitals cat /data/owner-key    # the key to sign in with
docker exec vitals node vitals status     # or skip the web page and use the commands
```

Keep `/data` on a persistent disk, and put HTTPS in front of it.

## Connecting agents

The *Connect agent* dialog fills these in for you.

| For | What to enter |
| --- | --- |
| Claude, ChatGPT and other apps with a field for an MCP address | `https://<your-address>/mcp/<agent-key>`, no authentication |
| Grok API, your own bots, anything that can send a header | MCP address `https://<your-address>/mcp` with `Authorization: Bearer <agent-key>` |
| Agents without MCP, such as a custom GPT with Actions | schema `https://<your-address>/openapi.json`, Bearer authentication |

For a bot you build yourself, add Vitals as a remote MCP tool in the request. The field names below come from each vendor's own Python SDK; the requests themselves have not been run against their APIs.

| API | Entry in `tools` |
| --- | --- |
| OpenAI Responses API | `{"type": "mcp", "server_label": "vitals", "server_url": "https://<your-address>/mcp", "authorization": "<agent-key>", "require_approval": "never"}` |
| xAI SDK (Grok) | `mcp(server_url="https://<your-address>/mcp", server_label="vitals", authorization="<agent-key>")` |

The server accepts the key with or without the word `Bearer` in front, so it does not matter which of the two a platform sends.

The REST API is the same data without MCP:

```bash
curl -H "Authorization: Bearer <agent-key>" https://<your-address>/api/briefing
curl -H "Authorization: Bearer <agent-key>" "https://<your-address>/api/metrics?metrics=steps,sleep_min&days=30"
curl -H "Authorization: Bearer <agent-key>" "https://<your-address>/api/workouts?days=30"
```

## Security

- **Three kinds of access.** The owner key manages everything. The phone's token can only write. Agent keys can only read. A leaked agent key cannot change anything, and a leaked phone token cannot read anything.
- **Pairing codes** are valid for ten minutes, work once, and stop working after ten wrong guesses.
- **Revoke per agent or phone** under *Connections*, without touching the others.
- **Keys are stored hashed** (SHA-256) and shown once.
- **No third party.** Data lives in `data/vitals.db` on your machine. The server has no dependencies and makes no outgoing requests.
- **The web page** uses an HttpOnly, `SameSite=Strict` cookie, refuses requests from other sites, sets a strict Content-Security-Policy and stops accepting sign-in attempts after eight wrong keys from one address, or a hundred in total, within 15 minutes. The sign-in link keeps the key in the part of the address that browsers never send to a server.
- **Delete everything** with one button under *Settings*.

What remains yours to do: use HTTPS for anything outside your home network, encrypt the disk that holds `data/`, and treat an MCP link that contains a key like a password. Whatever an agent has read falls under that agent's privacy policy.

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
| `DATA_DIR` | `./data` | folder with `vitals.db` and `owner-key` |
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

On a server without data the first one also sends a step count with a phone token, checks that the assistant reads it, and removes it again; a server that has data is only read. The second one builds the app's own `Connection`, `HealthReader` and `AppModel` on Linux, with Apple Health and the Keychain replaced by the in-memory stand-ins in `ios/Checks/Fakes`, and takes it through pairing, a first sync of 12,000 samples, background delivery, a locked phone, running out of background time, and being revoked.

[`.github/workflows/ci.yml`](.github/workflows/ci.yml) runs all of this on GitHub, and also builds the app with Xcode 16.4, 26.6 and 27.2.

```
server.js            entry point
vitals.js            the commands: the web page's functions for a terminal or a script
src/ingest.js        reads what the app, the export and a Shortcut send
src/aggregate.js     daily values: de-duplication, summarising nights
src/briefing.js      pillars, targets and today's focus
src/mcp.js           MCP server (Streamable HTTP, stateless)
src/auth.js          owner key, pairing codes, tokens
src/app.js           routes and access control
public/              the web page, the QR encoder and the export reader that runs in the browser
ios/Vitals/          the iPhone app (SwiftUI, HealthKit)
ios/Checks/          runs the app's sync code without an iPhone
```

## What has and has not been verified

Verified:

- **Server**: ingest, storage, authentication, pairing, and the MCP and REST interfaces, by the automated tests.
- **Commands**: the tests run them as separate processes against a server: pairing a phone, creating a key that an agent then reads with, targets, an export, erasing, and the errors. Waiting for the phone was run in a real terminal. The code drawn in the terminal is checked module by module against the QR code, but has not been scanned by a camera.
- **Web page**: the whole flow in a real browser at desktop and phone widths, including the export import. The pairing QR code was read back by an independent decoder.
- **Agents**: the official MCP client library (Python SDK 2.3.0) connects with the key in the link and with a Bearer header, calls all three tools, reads a step count that was sent with a phone's token a moment earlier, and is refused without a key, with a removed key, and with a phone's token.
- **iPhone app, logic**: all of its Swift compiles with the Swift 6.0.3 and 6.4.3 compilers against stand-ins for Apple's frameworks. Its pairing and sync code was run against a live server: see `ios/Checks`.
- **iPhone app, Apple's interfaces**: every HealthKit, VisionKit and SwiftUI call the app makes was looked up in the interface files of the iOS 18.5 SDK: names, parameters, availability on iOS 17, and which calls must run on the main thread.
- **Docker**: the steps of the Dockerfile were carried out inside the `node:22-alpine` image, and the server ran there as the unprivileged user.

Not verified, because it needs hardware and accounts the development environment did not have:

- **The iPhone app has not been built with Xcode or run on an iPhone.** The compiler never saw Apple's real frameworks, only stand-ins, so a build error is still possible, and the screens have never been seen on a device. `ios/build.sh` on a Mac, or the `app-build` job in CI, is the first real build; neither has run yet.
- Whether a free Apple ID may sign an app that asks for background delivery.
- The Claude, ChatGPT and Grok apps themselves. They need a server on a public HTTPS address.
- The pairing code has not been scanned with a real camera.
- How iOS behaves around the app: the question it asks before the app may reach a server on your home network, and how much time it gives a sync in the background. The app is written for both, from Apple's documentation.
- `docker build` itself, and the CI workflow. Its Linux steps were run by hand with Node 22, Swift 6.4.3 and MCP client 2.3.0, the versions it uses; its Xcode step could not be.

## License

[MIT](LICENSE). Use it, change it and share it, also commercially; keep the copyright notice.
