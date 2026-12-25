# Privacy statement

**This is a draft, not legal advice. A lawyer should read it before launch.** Every `[DECISION: ...]` is a fact only the owner of the service can fill in. Nothing in square brackets has been decided yet.

Last changed: [DECISION: date this statement takes effect]

Version: draft-5

This statement covers version 3.0 of the hosted Olna service at [DECISION: address of the hosted service] and the Olna iPhone app when it is paired with that service. It covers your personal health and fitness archive. Olna does not connect to hospital records, give relatives access to your account or coordinate care.

If you run the open-source server yourself, this statement does not apply. The software does not send a copy of your archive to us. Your hosting and backup providers may still be able to read it, and the AI applications you connect receive the data they request.

## Who is responsible

The controller under the General Data Protection Regulation (GDPR) is:

- [DECISION: legal name of the operator]
- [DECISION: postal address]
- [DECISION: registration number, for example at the chamber of commerce]
- Contact for privacy questions and requests: [DECISION: contact address]
- Data protection officer: [DECISION: name and contact of the data protection officer, or "none appointed" with the reason]

"We" in this statement means that operator.

## In short

You can keep your history and read your daily briefing without connecting an AI application. These decisions are separate:

- **What you send:** You choose the categories the iPhone app can read in Apple Health. Connecting Fitbit and importing a file are separate ways to add data. The permissions you give the iPhone app don’t limit what a file import can contain.
- **Where it stays:** Your data leaves the phone. We store it in a separate database file for you on the server. Olna does not encrypt that file itself. We and the host can technically read it.
- **Which applications can read it:** You approve each AI assistant separately. Approval gives ongoing read access to more than the daily briefing. Closing a chat does not end that access.
- **What you keep:** You can export your history, limit how long we keep detailed readings, delete health data or remove your account. Those actions have different effects, explained below.

Health data is a special category of personal data (GDPR article 9). We only store it with your explicit consent. We do not sell it, use it for advertising or train AI models on it. Neither the service nor the app uses analytics or tracking.

## Before you connect an AI assistant

When you approve an assistant, you choose what it may read: the briefing, your profile, sleep, workouts, other readings, meals and the menstrual cycle, and where the data came from. Meals, the cycle and pregnancy are left out unless you tick them. Within an area it can request individual entries, for example single heart rate readings, or pregnancy test results if you allowed the cycle and have synced them. It can read older data and new data as it arrives. It cannot change your readings. A separate box, *Remember for you*, ticked for a new assistant, lets it save facts and notes you tell it and rewrite your profile; every assistant that may read your profile then reads those too. Untick it if you want the assistant only to read. Olna doesn’t ask you to approve each question and has no setting to share only one date range. The briefing summarises several areas, such as sleep and activity, in a few lines.

Olna sends results when the assistant requests them. It doesn’t send the whole database when you connect. The provider can keep the results under its own terms. Check how it handles chat history, model training, human review and deletion before you connect. If you don’t want it to receive an area already in your archive, untick it, or don’t connect the assistant.

You can review and end access under *Connections*. For an assistant that signed in, choose *Agents › Manage*, then the assistant, then *Revoke*. *What it can read*, on the same page, changes what it may read. For a key, choose *Advanced › Agent keys › Revoke*, or *Access* next to it to change what it may read. *Connections › Activity* lists what each assistant and key read and changed, and when: the tool or address, the dates and kinds of data asked for, and whether Olna refused. It doesn’t keep the answers themselves. A change to what Olna remembers can be undone there. Revoke each connection or key separately. Revocation stops future reads through that connection. To remove a copy the provider already holds, contact the provider.

## What we store

This list was made from the code of version 3.0. It names what the server keeps, not what it might keep.

### Health data

| What | Detail |
| --- | --- |
| Readings from Apple Health | What the iPhone app sends, limited to the kinds you allow in iOS. The app can ask for about 120 kinds of measurements, plus sleep, mindful minutes, workouts, meals and the cycle log. That includes activity, heart, body measurements, breathing, walking and running, hearing, and nutrition. It also includes kinds that say a lot about a person, when your Health app holds them: blood glucose, blood pressure, insulin delivery, inhaler use, atrial fibrillation burden, basal body temperature, blood alcohol, alcoholic drinks and falls. The cycle log is what Apple Health files under cycle tracking: menstrual flow, bleeding between periods, ovulation and progesterone test results, cervical mucus, contraceptive, pregnancy, pregnancy test results, lactation, and the notices about irregular, infrequent or prolonged periods. |
| What the app does not ask for | Clinical records, sexual activity records, medications, symptoms, ECG recordings, and the route of a workout. Cycle tracking, pregnancy and basal body temperature are asked for, as the row above says. |
| With each reading | The time, the time zone offset it was taken in, the unit, the id Apple Health gave it, and what measured it: the name of the device or app, its model, maker, software version and app id. A device name can hold a first name, such as "Anna's Apple Watch". |
| Readings from Fitbit, only when you connect it | Fetched from your Google account through the Google Health API: steps, heart rate, SpO2, weight, body fat, HRV, active zone minutes, cardio fitness, resting heart rate, breathing rate, sleep and workouts. Each fetch is also kept in its original form, as the row *The payload as it arrived* says. |
| Manual imports | The supported readings and workouts from the Apple Health export you select. Your browser unpacks the file and sends the records to the server. It does not upload the original archive. |
| Readings from another source | Whatever a script or device of yours posts with a send link. |
| Day values | Totals and averages per day that Olna works out from your readings, and day values and scores that a provider worked out itself. |
| The payload as it arrived | Each delivery from the app or a send link, and each fetch from Fitbit, is also kept in its original form by default. Olna compresses these copies so it can process them again later. A manual import doesn’t keep a copy of the file. |
| The delivery log | One line per delivery or fetch: which source delivered, when, what started it (for example new data on the phone, or the app being opened), how many records, and an error if it failed. |

**When a source reports a deletion:** A record you delete at the source later is removed from your readings, but it stays inside the stored payload until that payload goes. If you set a retention period, Olna counts it from the day the payload arrived. Deleting the data of the source or all health data also removes those payloads from the archive.

You’ll find the payload controls under *Data › Advanced* in Settings. To remove the stored payloads now and keep your readings: *Settings › Keep original payloads › Turn off*, and choose to remove the payloads stored so far. Turning it off without that last step only stops Olna from keeping new payloads.

### Settings and account

| What | Detail |
| --- | --- |
| Your account | The name you choose and your e-mail address. The address is used only to reach you about your account and this service: a problem with your data, a change to this statement, a breach. It is not used for advertising and is not shared. You can change it under Settings › Account. The server also keeps a hash of your key, when you joined, and when you agreed to the storing of your health data and to which version of this statement. If you sign in with a passkey, it keeps the public half of that passkey, a name for the device it was made on, and when it was made and last used. The private half never leaves your device, and no fingerprint or face is sent to us. Removing your account removes the address and the passkeys. An invitation keeps a hash of its code, when it was made, when it ends, and who used it and when. |
| Profile | Your birth year and maximum heart rate, only if you enter them. Olna uses them to work out active minutes, strain and cardio load from heart rate. What you write under *Settings › Profile*, only if you write it: about you, your goals, conditions, injuries and medication, and how you want advice. The assistants you connect can read all of the profile, the birth year and maximum heart rate included. |
| Memories | What assistants you allowed to remember saved about you, and what you saved yourself: a fact or a note in one line, the day it is about, when it was saved, which assistant or key saved it (its name then), which fact it replaces, and when and by whom it was forgotten. When an assistant rewrites a section of your profile, the text it replaced is kept so you can undo it. *Settings › Profile* lists every memory. A forgotten memory, and replaced profile text, is removed for good 30 days later; you can remove a memory at once. Writing a section yourself removes the earlier texts of that section. |
| Targets and choices | Your targets per pillar, which source counts first, how long readings are kept, and whether payloads are kept. |
| Links, keys and approvals | For each agent or source we keep its name, when it connected and when it last used the connection. For an agent that signs in, we also record its application ID, the address it can read from and the permission you gave it, including the areas it may read. For each read by an agent or key we record when, which agent or key, the tool or address, the dates and kinds of data asked for, whether it was refused, and the size of the answer, not the answer. For a change to what Olna remembers we also record the numbers it takes to undo it, not the text; for a change to your targets, birth year or maximum heart rate, the numbers they had before. For an agent that signs in we also record which permissions you refused, so it isn't sent to ask again. We keep that log for 400 days. We store hashes of agent and source keys and of access and refresh tokens. |
| Fitbit connection | The e-mail address of the Google account, what you allowed, and Google's access and refresh tokens. The tokens are encrypted before they are stored. |

### Technical data

| What | Detail |
| --- | --- |
| Cookies | Two, both set by the server itself and both needed for the page to work. `hale_session` keeps you signed in on the web page for 30 days, or until you sign out. `hale_connect` is set only when you connect Fitbit: it ties the sign-in at Google to the browser that started it, holds a random value, lasts 10 minutes at most, and is removed when the sign-in is done or refused. Scripts on the page cannot read either one. There are no other cookies. |
| Server log | The server writes counts, names of sources and durations. By default it logs only requests that take more than two seconds: method, the first part of the path, status and time. Olna’s request log omits readings and masks keys in paths. Don’t include health details in a source name. |
| Network addresses | After a wrong sign-in the server remembers the address it came from for 15 minutes in memory to limit repeated attempts. The host may keep its own request logs with network addresses: [DECISION: what the host logs and for how long]. |
| Application registration | When an AI application registers with the server, we keep its name, ID, return addresses, registration time, approval status and the network address it registered from (a network prefix for IPv6). This registration is separate from your personal permission. Revoking your permission does not remove the application’s registration. |

### On your iPhone

The app keeps the address of the server and its own key in the iOS Keychain, on that device only. The key can only send data. It cannot read anything back. The app also keeps its sync progress in its own settings. It keeps no copy of your health data, and it stores nothing in iCloud.

### What we do not collect

The iPhone app doesn’t request your location, workout routes, contacts or advertising identifier. The web page doesn’t load third-party scripts. If you send data through your own script, check what it includes, especially if you keep original deliveries.

## Why we store it, and on what basis

We store your history to show it to you, calculate your briefing and answer requests from the applications you connect. We also keep the account and technical records needed to run the service.

- **Health data:** We rely on your explicit consent (GDPR articles 6(1)(a) and 9(2)(a)). [DECISION: where in sign-up the consent is asked and how it is recorded] The join screen requires you to tick an empty box. We record when you agreed and the version of this statement. Choosing categories in Apple Health and approving an assistant are separate decisions.
- **Account, keys, logs and the sign-in guard:** [DECISION: basis to confirm with the lawyer, for example performance of the agreement with you (article 6(1)(b)) and our legitimate interest in keeping the service secure (article 6(1)(f))]

If you already have an account but have never given consent, the hosted service asks when you sign in. Until you agree, Olna blocks new deliveries, provider fetches and access by assistants. You can still export or remove data and close your account. The hosted service refuses new registrations while this statement has open decisions.

You can withdraw consent by choosing *Settings › Account › Remove my account*. Deleting readings or disconnecting an assistant does not withdraw consent to store health data. Withdrawing consent does not undo earlier processing or recall copies you already shared.

Olna works out a daily briefing from your data: where you stand against your own targets, and one or two suggestions. No person at our side is involved, and it has no legal effect on you. We make no decisions about you.

The service is for people of [DECISION: minimum age, to set with the lawyer; GDPR article 8 sets 16 for consent to an online service unless national law sets a lower age] and older.

## Where it is stored

We keep your archive and your account details in separate files:

- Host: [DECISION: name of the hosting company]
- Country and region of the server: [DECISION: country of hosting]
- Each person has their own database file on that server. No health data is shared between files. The list of people (name, hash of the key, dates, record of consent) is kept in a separate file.
- Backups: [DECISION: where backups are kept, by whom, and whether they are encrypted]

Olna does not encrypt the database file itself. [DECISION: whether the host encrypts the disk at rest] The [security page](security.md) explains what disk encryption protects.

## How long it is kept

Removing a reading from the archive doesn’t remove it from an older backup. Here’s how long each copy can stay:

- **Health data:** By default we keep it until you remove it. Under *Settings › Data › Advanced* you can turn off *Keep original payloads* and set *How long to keep readings* to 30 days or more. After you confirm a period, Olna removes older detail once a day. Daily summaries calculated by Olna stay, even when the individual readings behind them are gone.
- **Account, settings and keys:** We keep these until you remove your account. A record without your name or key stays in the list of people. It holds your account number and the dates you joined, agreed and left. This prevents us from giving that number to someone else.
- **Backups:** A removed reading or account stays in older backups until we replace them. That takes at most [DECISION: how long backups are kept; the backup script keeps the last 30 copies unless set otherwise].
- **A copy made before an upgrade:** When a new version changes the database, Olna first puts a copy of the file next to it. The server removes that copy after 14 days or as soon as you delete all health data or remove your account. [DECISION: when the operator removes these copies]
- **Server and host logs:** [DECISION: how long logs are kept]

## Who can read your data

Access depends on who connects and how:

- **You:** Your sign-in opens your own archive. Other members cannot see it with their sign-ins. An invitation creates a separate account, not access to somebody else’s history.
- **Assistants that sign in:** You approve the application in Olna. Its access token lasts one hour, but it can renew access without asking you again. A refresh token lasts 60 days and each renewal issues a new pair.
- **Assistants with a key:** An agent key continues to work until revoked. Anyone with a copy can use it. A key in a link can appear in browser history and hosting logs. You can turn off links with keys under *Connections › Advanced*. Revoke the key itself to end access.
- **Sources:** A source such as the iPhone app can send data but cannot read your archive back.
- **Our team:** We run the server. Olna does not encrypt files with a key only you hold. We open a person’s file only [DECISION: the cases in which the operator may open a person's file, for example at that person's request for support, or when the law requires it].
- **The host:** The host can technically read the files. It works for us under a processing agreement and may not use the data for anything else.

We do not share your data with advertisers or data brokers.

## Other parties

| Party | When | What they get |
| --- | --- | --- |
| [DECISION: host] | Always | Stores the server's disk and carries its traffic, as our processor under an agreement (GDPR article 28). |
| Google | Only when you connect Fitbit | Olna asks Google for your Fitbit data, once an hour. Olna sends Google no health data. Google sees that our server asks, and from which address. Google's own privacy policy covers what Google holds. When you disconnect, Olna asks Google to withdraw the access and removes the stored tokens. You can also remove Olna in your Google account. |
| Apple | When you use the iPhone app | The app comes through the App Store. The app reads Apple Health on your phone and sends to our server only. We send Apple nothing. |
| AI applications | During sign-in and when an authorised app asks for data | Olna may contact the app’s site for its public sign-in details. That request contains no health readings. The results an approved app requests go to its provider under that provider’s privacy policy. These providers are not our processors. |
| [DECISION: any other processor, for example for e-mail or payment, or "none"] | | |

**Outside the European Economic Area:** [DECISION: whether the host or any other processor stores or reaches the data from outside the EEA, and under which safeguard, for example an adequacy decision or standard contractual clauses]. Google and the AI providers you choose may process data outside the EEA under their own terms.

## Your rights, and where to use them

| Right | How, in Olna |
| --- | --- |
| See and take out your data (articles 15 and 20) | *Settings › Data › Export everything* gives you your health data, your profile and memories, the delivery log and your settings as one file of JSON lines, readable without Olna. Under *Advanced*, tick *Export with the original payloads* to include those too. We leave out keys and credentials. As a member, you can find your name and consent record separately under *Settings › Account*. Protect the downloaded file. Compression does not encrypt it. |
| Remove your account (article 17) | *Settings › Account › Remove my account* removes your database file, your keys and your account. It asks for your key once more. The limited registration record and older backups described above can remain. |
| Remove only the health data | *Settings › Data › Delete all health data* removes the readings, daily summaries, stored payloads, delivery log, the profile you wrote and everything Olna remembered. It keeps your account, consent, targets, birth year and maximum heart rate, and connections. Disconnect your sources first if you want to stop new data arriving. |
| Remove what one source sent | Open the source under *Sources* and choose *Delete data*. Daily summaries whose underlying readings have already expired can still include that source. The connection stays active until you disconnect it. |
| Limit how long data is kept | Choose *Settings › Data › Advanced › How long to keep readings*. |
| Correct something (article 16) | Correct or delete a reading at the source. The iPhone app sends deletions of individual readings at the next sync. For hourly totals such as steps, energy and distance, it resends recent days only. Older changes and changes to a file you imported do not sync. Original deliveries can still contain the old value, as explained under *Health data*. You can change your profile and targets, and forget what an assistant saved, under *Settings*. For anything else, write to us. |
| Stop an agent or a source | Open *Connections*, find the assistant, key or device and choose *Revoke*. On the iPhone, choose *Disconnect*. This does not delete past readings. |
| Take back consent (article 7(3)) | Remove your account. To stop new data only, disconnect your sources. To stop an app reading your data, revoke its access. |
| Restrict or object (articles 18 and 21) | Write to [DECISION: contact address]. |

We answer a request within one month (GDPR article 12(3)).

You can complain to a data protection authority: the one where you live, where you work, or where you think the rules were broken (GDPR article 77). Ours is [DECISION: the authority of the country the operator is established in; in the Netherlands that is the Autoriteit Persoonsgegevens].

## Security

The [security page](security.md) explains what is encrypted and what is not, how backups are made and how to report a problem.

## If something goes wrong

If your data is lost, changed or seen by someone who should not see it:

- We report it to the data protection authority without undue delay, within 72 hours of finding out where that is feasible, unless the breach is unlikely to put anyone at risk (GDPR article 33).
- We tell you without undue delay when the breach is likely to be a high risk for you (GDPR article 34). We do that by [DECISION: how people are told, for example by e-mail to the account address].
- We keep a record of every breach.

## Changes

We put a new date at the top when this statement changes. [DECISION: how people are told about a change that matters, and how long before it takes effect]

## The law this refers to

Regulation (EU) 2016/679, the General Data Protection Regulation: <https://eur-lex.europa.eu/eli/reg/2016/679/oj>
