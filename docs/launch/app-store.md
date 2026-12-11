# App Store: listing, review notes and privacy answers

For the Hale iPhone app, version 3.0. Apple's pages were read on 2026-12-11. The App Review Guidelines then said "Last Updated: October 16, 2026". Read them again before you submit: <https://developer.apple.com/app-store/review/guidelines/>

Every `[DECISION: ...]` is for the owner. The limits behind the listing fields are Apple's:

- Name: 2 to 30 characters. Subtitle: at most 30 characters. <https://developer.apple.com/help/app-store-connect/reference/app-information/app-information>
- Promotional text: at most 170 characters. Description: at most 4000 characters. Keywords: at most 100 bytes. Review notes: at most 4000 bytes. <https://developer.apple.com/help/app-store-connect/reference/app-information/platform-version-information>

## Listing

**Name** (4 characters)

```
Hale
```

App names on the App Store are unique, so this one may be taken. [DECISION: the app name if "Hale" is not free, for example "Hale: Health Data for Agents" (28 characters)]

**Subtitle** (30 characters)

```
Your health data for AI agents
```

For a listing that leads with running your own server: `Your health data, your server` (29 characters).

**Promotional text** (146 characters)

```
Hale sends what Apple Health holds to a Hale server: the hosted one, or one you run yourself. There you and the AI agents you connect can read it.
```

**Description**

```
Hale reads your health and fitness data from Apple Health and sends it to a Hale server. From that server, you and the AI agents you choose can read it.

You pick the server. Use the hosted Hale service, or run the open-source Hale server yourself, at home or at a host you trust.

WHAT THE APP DOES
• Pairs with a Hale server by scanning a code.
• Reads the kinds of data you allow in Apple Health: sleep, activity, workouts, heart, body measurements, breathing, nutrition and more.
• Sends new data by itself, about once an hour, when your iPhone has been unlocked.
• Sends your history once, newest first.

WHAT THE APP DOES NOT DO
• It never writes to Apple Health.
• It sends your data to the server you paired with, and nowhere else.
• It has no ads, no analytics and no tracking.
• It keeps no copy of your health data on the phone and stores nothing in iCloud.

WHAT YOU GET ON THE SERVER
• A daily briefing on four pillars: sleep, cardio, strength and recovery, against targets you can change.
• An archive of everything the app sent, with the device that measured it.
• Access for AI agents, read-only, that you can end per agent.
• An export of everything in one file, and removal of everything when you want.

YOU STAY IN CHARGE
• iOS asks which kinds of data Hale may read. You can change that at any time in Settings › Health › Data Access & Devices.
• Disconnect in the app stops all sending.
• The key the app holds can only send. It cannot read anything back from the server.

Hale is for lifestyle and well-being. It is not a medical device and gives no medical advice. Talk to a doctor before you make a medical decision.

Hale is open source (MIT). The code of the app and the server is public.

Privacy statement: [DECISION: public address of the privacy statement]
Terms of use: [DECISION: public address of the terms]
```

The lines about export, removal and access per agent describe the server as it is in version 3.0: *Settings › Export everything*, *Settings › Remove my account* and *Delete all health data*, and *Connections › Revoke* per agent.

**Keywords** (99 bytes)

```
health data,export,sync,own server,self-hosted,mcp,ai agent,sleep,hrv,vo2max,steps,workouts,archive
```

No brand names of other products are in the keywords, as guideline 2.3.7 asks.

**Other fields**

| Field | Value |
| --- | --- |
| Primary category | Health & Fitness |
| Secondary category | [DECISION: secondary category, or none] |
| Privacy Policy URL (required) | [DECISION: public address of the privacy statement] |
| Support URL | [DECISION: support address] |
| Marketing URL | [DECISION: marketing address, or none] |
| Copyright | [DECISION: copyright line] |
| Price | [DECISION: price of the app; the server's price is a separate decision] |
| Age rating | [DECISION: fill in Apple's age rating questions] |
| Availability | [DECISION: countries; the launch is aimed at Europe] |
| Bundle id | `dev.hale.app` in `ios/project.yml`. [DECISION: the bundle id registered to the owner's developer account] |

## Review notes

Paste this into *App Review Information › Notes*, with the decisions filled in.

```
WHAT HALE DOES
Hale is a sync app for health and fitness data. It reads Apple Health (read only) and sends the data to one Hale server that the user pairs it with. On that server the user sees a daily health briefing and can give their own AI assistants read access. The app has no other function.

WHY IT USES HEALTHKIT
HealthKit is the app's core function. The app asks to read about 120 quantity types plus sleep, mindful sessions and workouts. The user chooses which of them to allow in the iOS permission sheet. The server is a personal archive of the user's own health data, which is why the list is wide. The app never writes to HealthKit: it requests no share types and has no NSHealthUpdateUsageDescription.

HealthKit data is used only to show the user their own data and to give it to tools the user connects. It is not used for advertising, marketing or data mining, and it is not sold. Nothing is stored in iCloud. The app contains no third-party SDK.

HOW TO TEST WITHOUT YOUR OWN SERVER
The app needs a server to pair with. We run one for review.
1. On a computer, open [DECISION: address of the review server].
2. Sign in with [DECISION: review account sign-in, entered in the Sign-In Information fields].
3. Choose Pair iPhone. A QR code and an 8-character code appear. A code works once and for 10 minutes. Choose Pair iPhone again for a fresh one.
4. On the iPhone, open Hale and tap "Scan pairing code". Or tap "Enter the code by hand" and type the server address and the code shown on the page.
5. Allow access in the Health permission sheet.
6. The app shows "Sending your history" and then "Up to date". The web page on the computer now shows the data.

If the review device has no Health data, the app shows "Health shared no data". To see a sync, add a value by hand in the Health app (Browse › Activity › Steps › Add Data), then tap "Sync now" in Hale.

To end: tap Disconnect in the app. The app tells the server and deletes its key from the Keychain.

PERMISSIONS
• Health (read): the core function, see above.
• Camera: only to scan the pairing QR code. No photo or video is kept. The code can also be typed.
• Local network: only when the user runs a Hale server at home. Not needed for the review server.

BACKGROUND
• HealthKit background delivery wakes the app when Health has new data.
• Background fetch and background processing (BGTaskScheduler) catch up when a wake-up was missed, and send the history while the phone is idle.
In the background the app does one thing: read new Health data and send it to the paired server.

ACCOUNTS
The app creates no account and has no sign-in. An account on the hosted server is made on the web. It is removed there by the user: [DECISION: direct address of the account removal page].

CONTACT
[DECISION: name, phone and e-mail of the review contact]
```

The review server needs an account that is not a real person's. <!-- verify at release --> Keep the server up during review: guideline 2.1 asks for a working back end and demo account details.

## App Privacy answers

Derived from the code: `ios/Hale/HealthReader.swift` (what is read), `ios/Hale/Connection.swift` (what is sent, and where), `ios/Hale/AppModel.swift` (what is kept on the phone). Apple's definitions: <https://developer.apple.com/app-store/app-privacy-details/>

These answers are for the hosted service. There the operator of the server is the developer of the app, so data the app sends counts as collected: it leaves the device and stays readable for longer than one request. For a server someone runs for themselves the developer receives nothing. One listing covers both, so answer for the wider case.

**Do you or your third-party partners collect data from this app?** Yes.

| Data type | Collected | Linked to the person | Used for tracking | Purpose |
| --- | --- | --- | --- | --- |
| Health & Fitness › Health | Yes | Yes | No | App Functionality |
| Health & Fitness › Fitness | Yes | Yes | No | App Functionality |
| Diagnostics › Other Diagnostic Data | Yes | Yes | No | App Functionality |
| Other Data › Other Data Types | Yes | Yes | No | App Functionality |

Why each one:

- **Health and Fitness.** Every reading the person allows, with sleep, mindful minutes and workouts. Linked, because it is stored under the person's account.
- **Other Diagnostic Data.** With each upload the app says what made it sync (new data in Health, the app being opened, a background task, the phone being unlocked, the network coming back), whether it is history or new data, and one id per sync. The server keeps this in its delivery log to trace a gap in the data.
- **Other Data Types.** With each reading: the name of the device or app that measured it, its model, maker, software version and app id, as Apple Health reports them. At pairing: the name of the iPhone. This is a judgement call. It is declared because a device name can hold a first name.

Not collected by the app:

| Data type | Why not |
| --- | --- |
| Contact Info (name, e-mail, phone, address) | The app has no form for them. If the account on the hosted server needs an e-mail address, that is given on the web, not in the app. [DECISION: confirm with Apple's definitions whether the account e-mail has to be declared for the app as well] <!-- verify at release --> |
| Location | Not read. Workout routes are not requested. |
| Sensitive Info | **Open point, found on 2026-12-11: this row was wrong.** The app does request the cycle log: menstrual flow, ovulation and pregnancy test results, contraceptive, pregnancy and lactation (`Cycle.kinds` in `ios/Hale/HealthReader.swift`), and basal body temperature as a reading. Sexual activity and clinical records are not requested. Apple names pregnancy in its list for Sensitive Info, so check this answer against Apple's definitions before filling in App Privacy, and check the four collected data types in `PrivacyInfo.xcprivacy` with it. The purpose string in `ios/project.yml` does not name the cycle log either. |
| Identifiers (User ID, Device ID) | The app sends no advertising or device identifier. It holds a random key the server gave it at pairing. If you prefer to read that key as a User ID, declare User ID, linked, App Functionality. |
| Usage Data, Purchases, Financial Info, Contacts, User Content, Browsing and Search History | Not read and not sent. |
| Crash data, performance data | The app has no crash reporter and no analytics. |

**Tracking:** No. The app has no advertising, shares nothing with data brokers and contains no third-party SDK.

`ios/Hale/PrivacyInfo.xcprivacy` declares the same four data types. After the first archive, make Xcode's privacy report (*Product › Archive*, then *Generate Privacy Report*) and compare it with this table. <https://developer.apple.com/documentation/bundleresources/describing-data-use-in-privacy-manifests>

## The rules that apply to a HealthKit app, and where Hale stands

| Rule | Source | Where Hale stands |
| --- | --- | --- |
| Health data may not be used or given to third parties for advertising, marketing or data mining. | Guidelines 5.1.3(i) and 5.1.2(vi) | Met in code: no ads, no analytics, one destination. The operator must keep it so on the server. |
| You must disclose the specific health data you collect from the device. | Guideline 5.1.3(i) | `docs/privacy.md` lists it. The permission sheet lists each type. |
| No false data written into HealthKit. No personal health information stored in iCloud. | Guideline 5.1.3(ii) | The app never writes to HealthKit. It stores no readings on the phone. The Keychain item is marked for this device only. The app's settings hold sync progress (dates and Health's own bookmarks), no readings. |
| HealthKit is used for health and fitness purposes, and that is clear in the marketing text and in the app. | Guideline 2.5.1; <https://developer.apple.com/documentation/healthkit/protecting-user-privacy> | The description above says so. **Open point:** the first screen of the app says it sends "the few Apple Health measurements that matter". It sends every kind the person allows. That text must change before review. |
| Purpose strings are required and must describe the use clearly and completely. | Guideline 5.1.1(ii); the HealthKit page above | `NSHealthShareUsageDescription` in `ios/project.yml` says what is read, where it goes and why. No update string, because the app does not write. |
| Information from HealthKit may not go to a third party without the person's express permission. Even with permission, only to a third party that also provides a health or fitness service to that person. | The HealthKit page above | The app sends to one server. On the hosted service that is the developer's own server. **Open point:** from that server the person can give an AI agent read access. The person sets that up, per agent, and can end it. Whether Apple reads a general AI assistant as "a health or fitness service to the user" is not something these pages answer. Say plainly in the review notes what happens, as above. |
| HealthKit data may not be sold to advertising platforms, data brokers or information resellers. | The HealthKit page above | Not done. `docs/privacy.md` says so. |
| A privacy policy is required, linked in App Store Connect and inside the app. It must say what is collected, how it is used, how long it is kept, and how to revoke consent or ask for deletion. | Guideline 5.1.1(i); the HealthKit page above | `docs/privacy.md` covers the content, and the server shows it at `/privacy`. The app links to it from its main screen once it is paired (`ios/Hale/RootView.swift`). Before pairing the app knows no server, so the first screen says in words where the statement is. |
| Ask only for data the core function needs. | Guideline 5.1.1(iii) | The app asks for about 120 types. The reason is that the product is a full personal archive, and the person chooses per type. A reviewer may ask. The review notes explain it. |
| An app that supports account creation must offer account deletion in the app. A link straight to a web page where the person can finish it is allowed. | Guideline 5.1.1(v); <https://developer.apple.com/support/offering-account-deletion-in-your-app/> | The app creates no account. The main screen of the paired app links to the settings page of the server (*Remove account and data*), where *Remove my account* is. The link was not tried on an iPhone. |
| Give App Review full access: a demo account, a working back end, and a sample QR code where one is needed. | Guideline 2.1 and "Before You Submit" | See the review notes. Pairing codes last ten minutes, so the reviewer makes one with the review account. |
| Medical apps get closer review. Remind people to check with a doctor. | Guideline 1.4.1 | Hale makes no medical claims. The description and the terms carry the reminder. |
| Describe required-reason API use in a privacy manifest. | <https://developer.apple.com/documentation/bundleresources/describing-use-of-required-reason-api> | Declared: UserDefaults, reason `CA92.1`. No other category is used in the code. |
| Declare your trader status under the EU Digital Services Act. A trader's address, phone number and e-mail are shown on the product page in the EU. | <https://developer.apple.com/help/app-store-connect/manage-compliance-information/manage-european-union-digital-services-act-trader-requirements/> | [DECISION: trader or not, and the contact details to publish] |

Apple also points HealthKit developers to the Apple Developer Program License Agreement: <https://developer.apple.com/support/terms/apple-developer-program-license-agreement/>. Its HealthKit section was not read for this page. Read it before you submit.

## What changed in the app for this release, and what was not checked

Changed, without touching Swift code:

- `ios/Hale/PrivacyInfo.xcprivacy`: the collected data types above were added. It already declared UserDefaults with `CA92.1`.
- `ios/project.yml`: the three purpose strings say more exactly what is read, why, and where it goes.

Not checked, because no Mac was at hand:

- The app was not compiled or run after these changes. They are a property list and a YAML file; both parse.
- Whether XcodeGen copies `PrivacyInfo.xcprivacy` into the app. `project.yml` lists no resources: it takes everything in `ios/Hale`. After `xcodegen`, look for the file under *Build Phases › Copy Bundle Resources*.
- The exact names of the data type values in the manifest (`NSPrivacyCollectedDataTypeHealth`, `...Fitness`, `...OtherDataTypes`, `...OtherDiagnosticData`). Apple's page that lists them did not load. They follow the pattern in Apple's technote TN3184. Xcode shows the allowed values in its editor, and the privacy report shows whether they were understood. <https://developer.apple.com/documentation/technotes/tn3184-adding-data-collection-details-to-your-privacy-manifest>
- The text of reason `CA92.1`. Apple's page with the reason texts did not load. The code appears with the UserDefaults category in Apple's own example in TN3183. <https://developer.apple.com/documentation/technotes/tn3183-adding-required-reason-api-entries-to-your-privacy-manifest>
- Whether "Hale" is free as an app name.
