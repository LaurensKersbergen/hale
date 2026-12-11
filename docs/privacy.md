# Privacy statement

**This is a draft, not legal advice. A lawyer should read it before launch.** Every `[DECISION: ...]` is a fact only the owner of the service can fill in. Nothing in square brackets has been decided yet.

Last changed: [DECISION: date this statement takes effect]

Version: draft-2

This statement covers the hosted Hale service at [DECISION: address of the hosted service] and the Hale iPhone app when it is paired with that service.

Hale is open source. If you run Hale on a server of your own, you are the only one who holds your data. This statement then does not apply, and we receive nothing.

## Who is responsible

The controller under the General Data Protection Regulation (GDPR) is:

- [DECISION: legal name of the operator]
- [DECISION: postal address]
- [DECISION: registration number, for example at the chamber of commerce]
- Contact for privacy questions and requests: [DECISION: contact address]
- Data protection officer: [DECISION: name and contact of the data protection officer, or "none appointed" with the reason]

"We" in this statement means that operator.

## In short

- Hale stores the health data you send it, so that you and the AI agents you choose can read it.
- Health data is a special category of personal data (GDPR article 9). We only store it with your explicit consent, and you can take that consent back at any time.
- We do not sell your data. We do not use it for advertising. There is no analytics and no tracking in the service or the app.
- Your data sits in a database file of your own on the server.
- We run the server, so we are technically able to read that file. The section "Who can read your data" says when we do.
- You can take everything out, and you can remove everything, from inside the product.

## What we store

This list was made from the code of version 3.0. It names what the server keeps, not what it might keep.

### Health data

| What | Detail |
| --- | --- |
| Readings from Apple Health | What the iPhone app sends, limited to the kinds you allow in iOS. The app can ask for about 120 kinds of measurements, plus sleep, mindful minutes, workouts, meals and the cycle log. That includes activity, heart, body measurements, breathing, walking and running, hearing, and nutrition. It also includes kinds that say a lot about a person, when your Health app holds them: blood glucose, blood pressure, insulin delivery, inhaler use, atrial fibrillation burden, basal body temperature, blood alcohol, alcoholic drinks and falls. The cycle log is what Apple Health files under cycle tracking: menstrual flow, bleeding between periods, ovulation and progesterone test results, cervical mucus, contraceptive, pregnancy, pregnancy test results, lactation, and the notices about irregular, infrequent or prolonged periods. |
| What the app does not ask for | Clinical records, sexual activity records, medications, symptoms, ECG recordings, and the route of a workout. Cycle tracking, pregnancy and basal body temperature are asked for, as the row above says. |
| With each reading | The time, the time zone offset it was taken in, the unit, the id Apple Health gave it, and what measured it: the name of the device or app, its model, maker, software version and app id. A device name can hold a first name, such as "Anna's Apple Watch". |
| Readings from Fitbit, only when you connect it | Fetched from your Google account through the Google Health API: steps, heart rate, SpO2, weight, body fat, HRV, active zone minutes, cardio fitness, resting heart rate, breathing rate, sleep and workouts. Each fetch is also kept in its original form, as the row *The payload as it arrived* says. |
| Readings from another source | Whatever a script or device of yours posts with a send link. |
| Day values | Totals and averages per day that Hale works out from your readings, and day values and scores that a provider worked out itself. |
| The payload as it arrived | Each delivery from the app or a send link, and each fetch from Fitbit, is also kept in its original form, compressed, so it can be read again later. A file you upload by hand is not copied. A payload holds every record in it as it was sent. A record you delete at the source later is removed from your readings, but it stays inside the stored payload until that payload goes. A payload goes when the period under *Settings › How long to keep readings* has passed, when you forget its source, or when you delete all health data. To remove the stored payloads now and keep your readings: *Settings › Keep original payloads › Turn off*, and choose to remove the payloads stored so far. Turning it off without that only stops new payloads from being kept. |
| The delivery log | One line per delivery or fetch: which source delivered, when, what started it (for example new data on the phone, or the app being opened), how many records, and an error if it failed. |

### Settings and account

| What | Detail |
| --- | --- |
| Your account | [DECISION: what a person gives to get an account, for example an e-mail address, and what the invitation keeps] In version 3.0 the server itself keeps: the name you choose, a hash of your key, when you joined, and when you agreed to the storing of your health data and to which version of this statement. It asks for no e-mail address. An invitation keeps a hash of its code, when it was made, when it ends, and who used it and when. |
| Profile | Your birth year and maximum heart rate, only if you enter them. Hale uses them to count active minutes from heart rate. |
| Targets and choices | Your targets per pillar, which source counts first, how long readings are kept, and whether payloads are kept. |
| Links and keys | For each agent and each source: the name you gave it, when it was made and when it was last used. Keys are stored as a hash, not as the key itself. |
| Fitbit connection | The e-mail address of the Google account, what you allowed, and Google's access and refresh tokens. The tokens are encrypted before they are stored. |

### Technical data

| What | Detail |
| --- | --- |
| Cookies | Two, both set by the server itself and both needed for the page to work. `hale_session` keeps you signed in on the web page for 30 days, or until you sign out. `hale_connect` is set only when you connect Fitbit: it ties the sign-in at Google to the browser that started it, holds a random value, lasts 10 minutes at most, and is removed when the sign-in is done or refused. Scripts on the page cannot read either one. There are no other cookies. |
| Server log | The server writes counts, names of sources and durations. By default it logs only requests that take more than two seconds: method, the first part of the path, status and time. The code never writes a key or a health value to the log, and it masks keys in paths. |
| Network addresses | After a wrong sign-in the server remembers the address it came from for 15 minutes, in memory only, to stop guessing. It is not written to disk. The host may keep its own request logs with network addresses: [DECISION: what the host logs and for how long]. |

### On your iPhone

The app keeps the address of the server and its own key in the iOS Keychain, on that device only. The key can only send data. It cannot read anything back. The app also keeps its sync progress in its own settings. It keeps no copy of your health data, and it stores nothing in iCloud.

### What we do not collect

No analytics. No advertising identifiers. No third-party scripts on the web page: the page is set up so the browser refuses to load anything from another site. No location. No contacts.

## Why we store it, and on what basis

We store your data for one purpose: to keep it for you and show it to you and to the agents and tools you connect.

- **Health data:** your explicit consent (GDPR article 9(2)(a), with article 6(1)(a)). You give it when you create your account and again in iOS when you choose what the app may read. [DECISION: where in sign-up the consent is asked and how it is recorded] In version 3.0 the join screen asks for it with a box that is not ticked for you, and the server refuses to make an account without it. The server stores the moment you agreed and the version of this statement. Someone who had an account before consent was asked is asked once, after signing in. Until they agree the server stores nothing new for them, fetches nothing for them, and shows nothing to them or to their agents; a phone that sends is refused and keeps its data. They can still take their data out, remove it, and remove their account. The hosted service lets nobody join while this statement is a draft with open decisions.
- **Account, keys, logs and the sign-in guard:** [DECISION: basis to confirm with the lawyer, for example performance of the agreement with you (article 6(1)(b)) and our legitimate interest in keeping the service secure (article 6(1)(f))]

You can take back your consent at any time. It is as easy as giving it: remove your account under *Settings*. Taking it back does not undo what happened before.

Hale works out a daily briefing from your data: where you stand against your own targets, and one or two suggestions. No person at our side is involved, and it has no legal effect on you. We make no decisions about you.

The service is for people of [DECISION: minimum age, to set with the lawyer; GDPR article 8 sets 16 for consent to an online service unless national law sets a lower age] and older.

## Where it is stored

- Host: [DECISION: name of the hosting company]
- Country and region of the server: [DECISION: country of hosting]
- Each person has their own database file on that server. No health data is shared between files. The list of people (name, hash of the key, dates, record of consent) is kept in a separate file.
- Backups: [DECISION: where backups are kept, by whom, and whether they are encrypted]

The database file is not encrypted by Hale itself. [DECISION: whether the host encrypts the disk at rest] See [security.md](security.md).

## How long it is kept

- **Health data:** until you remove it. You can set a period under *Settings › How long to keep readings*, from 30 days up. Hale then removes the detail older than that, once a day: readings, workouts, events, stored payloads and the delivery log. The day values stay. It asks you to confirm before it removes anything.
- **Account, settings and keys:** until you remove your account. One line stays in the list of people after that, without your name or key: a number, and the dates you joined, agreed and left. It is there so the number is not given to someone else.
- **Backups:** a removed reading or account stays in older backups until those are replaced. That takes at most [DECISION: how long backups are kept; the backup script keeps the last 30 copies unless set otherwise].
- **A copy made before an upgrade:** when a new version changes the database, Hale first puts a copy of the file next to it. The server removes that copy by itself after 14 days. It removes it at once when you delete all health data, and with everything else when you remove your account. [DECISION: when the operator removes these copies]
- **Server and host logs:** [DECISION: how long logs are kept]

## Who can read your data

- **You**, when signed in.
- **Agents you connect.** An agent gets read-only access. It signs in through a consent screen, so no key sits in a link. For an agent that cannot sign in you can make a link with a key in it instead. Such a key shows up in the request logs of the host. You can turn those links off under *Connections*. You can end the access of one agent without touching the others.
- **Sources you connect.** A source, such as the iPhone app, can only send. It cannot read.
- **Other people on the same server cannot.** Each person signs in to their own file.
- **We can, technically.** We run the server, and the files on its disk are readable for whoever runs it. Hale does not encrypt them with a key only you hold. We open a person's file only [DECISION: the cases in which the operator may open a person's file, for example at that person's request for support, or when the law requires it].
- **The host can, technically**, for the same reason. The host works for us under a processing agreement and may not use the data for anything else.

We do not sell your data. We do not share it with advertisers or data brokers. We do not use it to train models.

## Other parties

| Party | When | What they get |
| --- | --- | --- |
| [DECISION: host] | Always | Stores the server's disk and carries its traffic, as our processor under an agreement (GDPR article 28). |
| Google | Only when you connect Fitbit | Hale asks Google for your Fitbit data, once an hour. Hale sends Google no health data. Google sees that our server asks, and from which address. Google's own privacy policy covers what Google holds. When you disconnect, Hale asks Google to withdraw the access and removes the stored tokens. You can also remove Hale in your Google account. |
| Apple | When you use the iPhone app | The app comes through the App Store. The app reads Apple Health on your phone and sends to our server only. We send Apple nothing. |
| The AI agents you connect | Only when you connect one | You choose the agent. It then reads what it asks for, and what it has read falls under that provider's privacy policy, not this one. These providers are not our processors. |
| [DECISION: any other processor, for example for e-mail or payment, or "none"] | | |

**Outside the European Economic Area:** [DECISION: whether the host or any other processor stores or reaches the data from outside the EEA, and under which safeguard, for example an adequacy decision or standard contractual clauses]. Google and the AI providers you choose may process data outside the EEA under their own terms.

## Your rights, and where to use them

| Right | How, in Hale |
| --- | --- |
| See and take out your data (articles 15 and 20) | *Settings › Export everything* gives you your health data, the delivery log and your settings as one file of JSON lines, readable without Hale. Tick *Include the original payloads* to get those as well. Keys and credentials are left out. Your name and the record of your consent are not in the file; the page shows both under *Settings › Session*. |
| Remove everything (article 17) | *Settings › Remove my account* removes your database file, your keys and your account. It asks for your key once more. Removed rows are overwritten in the file, not only marked as free, and the log file the database keeps next to it is emptied after a removal. |
| Remove only the health data | *Settings › Delete all health data* removes every reading, the stored payloads and the delivery log. It keeps your account, the record of your consent, targets, profile and connections. |
| Remove what one source sent | *Sources*, then *Forget* next to the source. |
| Limit how long data is kept | *Settings › How long to keep readings*. |
| Correct something (article 16) | Hale shows what your devices measured and has no editor for readings. Correct or delete it at the source. A reading you delete in Apple Health is removed from your readings on the server at the next sync, when it was sent as a single reading. The stored payload it arrived in still holds it: the row *The payload as it arrived* above says until when, and how to remove the payloads now. You can change your profile and targets under *Settings*. For anything else, write to us. |
| Stop an agent or a source | *Connections › Revoke*. On the iPhone: *Disconnect*. |
| Take back consent (article 7(3)) | Remove your account. To stop new data only, disconnect your sources. |
| Restrict or object (articles 18 and 21) | Write to [DECISION: contact address]. |

We answer a request within one month (GDPR article 12(3)).

You can complain to a data protection authority: the one where you live, where you work, or where you think the rules were broken (GDPR article 77). Ours is [DECISION: the authority of the country the operator is established in; in the Netherlands that is the Autoriteit Persoonsgegevens].

## Security

[security.md](security.md) says what is encrypted and what is not, how backups are made, and how to report a problem.

## If something goes wrong

If your data is lost, changed or seen by someone who should not see it:

- We report it to the data protection authority without undue delay, within 72 hours of finding out where that is feasible, unless the breach is unlikely to put anyone at risk (GDPR article 33).
- We tell you without undue delay when the breach is likely to be a high risk for you (GDPR article 34). We do that by [DECISION: how people are told, for example by e-mail to the account address].
- We keep a record of every breach.

## Changes

We put a new date at the top when this statement changes. [DECISION: how people are told about a change that matters, and how long before it takes effect]

## The law this refers to

Regulation (EU) 2016/679, the General Data Protection Regulation: <https://eur-lex.europa.eu/eli/reg/2016/679/oj>
