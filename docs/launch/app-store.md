# App Store: listing, review notes and privacy answers

For the Olna iPhone app, version 3.0. Apple's pages were read on 2026-12-11. The App Review Guidelines then said "Last Updated: October 16, 2026". Read them again before you submit: <https://developer.apple.com/app-store/review/guidelines/>

Describe the personal archive available today. The [hospital-to-home handover](../vision.md) and per-question sharing are outside this release.

Every `[DECISION: ...]` is for the owner. The limits behind the listing fields are Apple's:

- Name: 2 to 30 characters. Subtitle: at most 30 characters. <https://developer.apple.com/help/app-store-connect/reference/app-information/app-information>
- Promotional text: at most 170 characters. Description: at most 4000 characters. Keywords: at most 100 bytes. Review notes: at most 4000 bytes. <https://developer.apple.com/help/app-store-connect/reference/app-information/platform-version-information>

## Listing

**Name** (4 characters)

```
Olna
```

App names on the App Store are unique, so this one may be taken. [DECISION: the app name if "Olna" is not free, for example "Olna: Your health history" (25 characters)]

**Subtitle** (26 characters)

```
Your health history for AI
```

For a listing that leads with running your own server: `Your health data, your server` (29 characters).

**Promotional text** (141 characters)

```
Keep your Apple Health history on a server you choose. Read it yourself or connect an AI assistant to ask about sleep, workouts and recovery.
```

**Description**

```
Keep your health history when you change watches or AI assistants. Olna syncs the Apple Health data you choose to a personal archive on a server you trust. You can run the open-source server yourself or use the hosted service.

WHAT THE APP DOES
Scan a code to pair your iPhone with one server. Choose what Olna can read in Apple Health. Categories include sleep, activity, workouts, heart rate, body measurements, breathing, nutrition, meals and the cycle log, including pregnancy and pregnancy tests.

The app sends your history to the paired server, newest first, then syncs new data in the background. It never writes to Apple Health. It keeps no separate archive on your phone or in iCloud. It has no ads, analytics or tracking.

WHAT YOU CAN DO ON THE SERVER
Browse your history, see which device recorded a measurement and read a daily briefing on sleep, cardio, strength and recovery. You can export your history and read it without Olna.

You don’t need an AI assistant. If you connect one, it can read individual measurements and events beyond the briefing, including sensitive categories you’ve synced. It cannot change your readings. Access can continue after a chat ends.

WHO CAN READ YOUR HISTORY
The server operator and host can read the database. Choose a server you trust. Check how an AI provider handles your data before connecting it.

Disconnect in the app stops future syncs from this phone. It doesn’t delete past readings or stop an assistant from reading them. On the server, use Connections to revoke access and Settings to delete readings or remove your member account. Olna can’t recall copies an assistant already received.

Olna is for lifestyle and well-being. It is not a medical device and gives no medical advice. Talk to a doctor before you make a medical decision.

Olna is open source (MIT). The code of the app and the server is public.

Privacy statement: [DECISION: public address of the privacy statement]
Terms of use: [DECISION: public address of the terms]
```

In 3.0, export and health data deletion are under *Settings › Data*. Members can remove their account under *Settings › Account*. The controls for signed-in assistants and separate agent keys are under *Connections › Agents* and *Connections › Advanced › Agent keys* respectively.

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
Olna syncs health and fitness data to one server chosen at pairing. The server keeps a personal archive and provides a daily briefing. It works without an AI application. The iPhone app cannot read the archive back from the server.

WHY IT USES HEALTHKIT
The app asks to read about 120 quantity types plus sleep, mindful sessions, workouts, meals and the cycle log, including pregnancy and pregnancy tests. The person chooses which types to allow in the iOS permission sheet. The archive covers more types than the briefing. The app never writes to HealthKit. It requests no share types and has no NSHealthUpdateUsageDescription.

OPTIONAL AI ACCESS
The person can separately approve an assistant or issue an agent key on the server. This gives ongoing read access to measurements and events, including cycle entries if synced. It is not limited to one question or chat. Access can be revoked per connection. The provider handles data it receives under its own privacy policy.

Olna does not sell HealthKit data or use it for advertising, marketing, data mining or training AI models. The app stores nothing in iCloud and contains no third-party SDK.

HOW TO TEST WITHOUT YOUR OWN SERVER
The app needs a server to pair with. We run one for review.
1. On a computer, open [DECISION: address of the review server].
2. Sign in with [DECISION: review account sign-in, entered in the Sign-In Information fields].
3. Choose Pair iPhone. A QR code and an 8-character code appear. A code works once and for 10 minutes. Choose Pair iPhone again for a fresh one.
4. On the iPhone, open Olna and tap "Scan pairing code". Or tap "Enter the code by hand" and type the server address and the code shown on the page.
5. Allow access in the Health permission sheet.
6. The app shows "Sending your history" and then "All set". From then on it says "Up to date". The web page on the computer now shows the data.

If the review device has no Health data, the app shows "No health data yet". To see a sync, add a value by hand in the Health app (Browse › Activity › Steps › Add Data), then tap "Sync now" in Olna.

To end: open the menu (•••) at the top right and tap Disconnect. The privacy statement and the link to remove the account and data are in the same menu. The app tells the server and deletes its key from the Keychain.

PERMISSIONS
• Health (read): the core function, see above.
• Camera: only to scan the pairing QR code. No photo or video is kept. The code can also be typed.
• The app needs local network access only for an Olna server at home. The review server does not require it.

BACKGROUND
• HealthKit background delivery wakes the app when Health has new data.
• Background fetch and background processing (BGTaskScheduler) catch up when a wake-up was missed, and send the history while the phone is idle.
In the background the app does one thing: read new Health data and send it to the paired server.

ACCOUNTS
The app creates no account and has no sign-in. People create and remove their hosted account on the web: [DECISION: direct address of the account removal page].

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

**Open question for submission:** The app requests the cycle log, including menstrual flow, ovulation and pregnancy test results, contraception, pregnancy and lactation (`Cycle.kinds` in `ios/Hale/HealthReader.swift`). It can also read basal body temperature. The permission text and pairing screen name cycle tracking and pregnancy. Confirm whether Apple requires a separate Sensitive Info declaration and a change to `PrivacyInfo.xcprivacy` before submitting. Do not mark it as absent by default.

These are the remaining categories to check:

| Data type | Why not |
| --- | --- |
| Contact Info (name, e-mail, phone, address) | The app has no form for them. The account on the hosted server has an e-mail address, used only to reach the person about their account. It is given on the web when joining, not in the app. [DECISION: confirm with Apple's definitions whether the account e-mail has to be declared for the app as well] <!-- verify at release --> |
| Location | Not read. Workout routes are not requested. |
| Identifiers (User ID, Device ID) | The app sends no advertising or device identifier. It holds a random key the server gave it at pairing. If you prefer to read that key as a User ID, declare User ID, linked, App Functionality. |
| Usage Data, Purchases, Financial Info, Contacts, User Content, Browsing and Search History | Not read and not sent. |
| Crash data, performance data | The app has no crash reporter and no analytics. |

**Tracking:** No. The app has no advertising, shares nothing with data brokers and contains no third-party SDK.

`ios/Hale/PrivacyInfo.xcprivacy` declares the same four data types. After the first archive, make Xcode's privacy report (*Product › Archive*, then *Generate Privacy Report*) and compare it with this table. <https://developer.apple.com/documentation/bundleresources/describing-data-use-in-privacy-manifests>

## The rules that apply to a HealthKit app, and where Olna stands

| Rule | Source | Where Olna stands |
| --- | --- | --- |
| Health data may not be used or given to third parties for advertising, marketing or data mining. | Guidelines 5.1.3(i) and 5.1.2(vi) | Met in code: no ads, no analytics, one destination. The operator must keep it so on the server. |
| You must disclose the specific health data you collect from the device. | Guideline 5.1.3(i) | `docs/privacy.md` lists it. The permission sheet lists each type. |
| No false data written into HealthKit. No personal health information stored in iCloud. | Guideline 5.1.3(ii) | The app never writes to HealthKit. It stores no readings on the phone. The Keychain item is marked for this device only. The app's settings hold sync progress (dates and Health's own bookmarks), no readings. |
| HealthKit is used for health and fitness purposes, and that is clear in the marketing text and in the app. | Guideline 2.5.1; <https://developer.apple.com/documentation/healthkit/protecting-user-privacy> | The listing and pairing screen describe what the app sends to the server and how the person chooses the categories. |
| Purpose strings are required and must describe the use clearly and completely. | Guideline 5.1.1(ii); the HealthKit page above | `NSHealthShareUsageDescription` in `ios/project.yml` says what is read, where it goes and why. No update string, because the app does not write. |
| Information from HealthKit may not go to a third party without the person's express permission. Even with permission, only to a third party that also provides a health or fitness service to that person. | The HealthKit page above | The app sends to one server. On the hosted service that is the developer's own server. **Open point:** from that server the person can give an AI agent read access. The person sets that up, per agent, and can end it. Whether Apple reads a general AI assistant as "a health or fitness service to the user" is not something these pages answer. Say plainly in the review notes what happens, as above. |
| HealthKit data may not be sold to advertising platforms, data brokers or information resellers. | The HealthKit page above | Not done. `docs/privacy.md` says so. |
| A privacy policy is required, linked in App Store Connect and inside the app. It must say what is collected, how it is used, how long it is kept, and how to revoke consent or ask for deletion. | Guideline 5.1.1(i); the HealthKit page above | `docs/privacy.md` covers the content, and the server shows it at `/privacy`. The app links to it from its main screen once it is paired (`ios/Hale/RootView.swift`). Before pairing the app knows no server, so *What is sent* on the first screen says in words where the statement is. |
| Ask only for data the core function needs. | Guideline 5.1.1(iii) | The app asks for about 120 types. The reason is that the product is a full personal archive, and the person chooses per type. A reviewer may ask. The review notes explain it. |
| An app that supports account creation must offer account deletion in the app. A link straight to a web page where the person can finish it is allowed. | Guideline 5.1.1(v); <https://developer.apple.com/support/offering-account-deletion-in-your-app/> | The app creates no account. The main screen of the paired app links to the settings page of the server (*Remove account and data*), where *Remove my account* is. The link was not tried on an iPhone. |
| Give App Review full access: a demo account, a working back end, and a sample QR code where one is needed. | Guideline 2.1 and "Before You Submit" | See the review notes. Pairing codes last ten minutes, so the reviewer makes one with the review account. |
| Medical apps get closer review. Remind people to check with a doctor. | Guideline 1.4.1 | Olna makes no medical claims. The description and the terms carry the reminder. |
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
- Whether "Olna" is free as an app name.
