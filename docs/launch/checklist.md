# Launch checklist, version 3.0

For the first public launch of the hosted service and the iPhone app, for people in Europe. Three groups: what the code already does, what only the owner can do, and what to check on the day. A fourth, short group lists what was found missing while writing these pages.

This is not legal advice. A lawyer should read `docs/privacy.md` and `docs/terms.md` before launch.

## 1. Done in code

Checked by reading the code on 2026-12-11.

**Access**

- [x] Three kinds of access: manage, send only, read only (`src/app.js`, `need`).
- [x] Keys of agents and sources stored as SHA-256 hashes, shown once (`src/auth.js`).
- [x] Credentials for Google sealed with AES-256-GCM under a master key that can be replaced (`src/secrets.js`).
- [x] Pairing codes: single use, ten minutes, ten wrong guesses (`src/auth.js`).
- [x] Sign-in guard: eight wrong keys per address, a hundred in total, per 15 minutes (`src/auth.js`).
- [x] Session cookie `HttpOnly`, `SameSite=Strict`, `Secure` on HTTPS; writes from other sites refused; strict Content-Security-Policy (`src/app.js`).
- [x] A weak owner key stops a production start; the server gives up root; files are created for the service user only (`server.js`, `src/privileges.js`).
- [x] Logs hold no keys and no health values; keys in paths are masked (`src/log.js`, `src/app.js`).

**Data**

- [x] Export of everything as JSON lines, without keys or credentials (`src/archive.js`, `GET /api/export`).
- [x] A consistent backup while the server runs, with an integrity check and optional encryption (`scripts/backup.sh`).
- [x] Delete all health data in one step (`DELETE /api/data`).
- [x] A source can delete only what it delivered itself.
- [x] No outgoing requests, except to Google once Fitbit is connected (`src/providers/google-health.js`).
- [x] No analytics, no third-party scripts, one functional cookie.

**iPhone app**

- [x] Reads Apple Health only; requests no write access (`ios/Hale/HealthReader.swift`).
- [x] Sends to the paired server only; the key is in the Keychain, this device only (`ios/Hale/Connection.swift`).
- [x] Purpose strings for Health, camera and local network say what, why and where (`ios/project.yml`).
- [x] Privacy manifest: no tracking, four collected data types, UserDefaults with reason `CA92.1` (`ios/Hale/PrivacyInfo.xcprivacy`).

**Operations**

- [x] `/healthz` for the host, `/api/health` for the owner (`src/health.js`).
- [x] A monitor for cron (`scripts/watch.sh`, [monitoring.md](monitoring.md)).
- [x] A release goes live by tagging it; merging does not deploy (`docs/railway.md`).

**Documents**

- [x] Drafts: [privacy statement](../privacy.md), [terms](../terms.md), [security](../security.md), [App Store listing](app-store.md), [Google verification](google-verification.md).

## 2. Needs the owner

### 2.1 Decisions

Each one appears as `[DECISION: ...]` in the documents. Nothing here has been filled in or guessed.

**Who and where**

- [ ] Legal name of the operator, postal address, registration number.
- [ ] Contact address for privacy, for security reports, and for support.
- [ ] Data protection officer: name and contact, or "none appointed" with the reason. See 2.3.
- [ ] Address of the hosted service, and the public addresses of the privacy statement and the terms.
- [ ] The hosting company, the country and region of the server, and what the host logs and for how long.
- [ ] Whether the host encrypts the disk at rest.
- [ ] Whether any processor stores or reaches data from outside the European Economic Area, and under which safeguard.
- [ ] Any other processor (e-mail, payment), or none.
- [ ] Country of establishment, and so the data protection authority that leads.

**Rules of the service**

- [ ] What a person gives to get an account, and what an invitation keeps.
- [ ] Where in sign-up consent for health data is asked, and how it is recorded.
- [ ] The legal basis for account data, keys and logs, confirmed with the lawyer.
- [ ] Minimum age.
- [ ] When the operator may open a person's file.
- [ ] Backups: where, who can reach them, how often, how many are kept, and that they are encrypted.
- [ ] When copies made before an upgrade are removed.
- [ ] How long server and host logs are kept.
- [ ] How people are told about a breach, and about a change to the privacy statement or the terms, and how long ahead.
- [ ] Notice period before the service or an account is stopped.
- [ ] Price, how it is paid and ended, and the consumer's right to withdraw.
- [ ] Liability wording, governing law and court.
- [ ] The dates the privacy statement and the terms take effect.
- [ ] The lawyer's confirmation that Hale stays outside the medical device rules.

**Security reports**

- [ ] Private vulnerability reporting on the GitHub repository: on or off.
- [ ] How soon a report is answered and a confirmed problem fixed. Whether older versions get fixes.

**App Store**

- [ ] App name if "Hale" is taken. Bundle id on the owner's developer account.
- [ ] Secondary category, support and marketing address, copyright line, price, age rating answers, countries.
- [ ] Review server address, review account, and the review contact.
- [ ] The direct address of the account removal page.
- [ ] Trader status under the EU Digital Services Act, and the contact details to publish.
- [ ] Whether the account e-mail has to be declared in App Privacy.

**Google**

- [ ] Fitbit on the hosted service at launch: not yet, for at most 100 people, or after verification.
- [ ] The verified domain, the Google account that owns the project, the support e-mail on the consent screen.
- [ ] Budget and assessor for the yearly security assessment.
- [ ] Adding the Limited Use statement to the privacy policy.

### 2.2 Accounts to open and forms to file

| What | Where | Note |
| --- | --- | --- |
| Apple Developer Program membership | <https://developer.apple.com/programs/enroll/> | Needed to ship through the App Store and TestFlight. |
| App record, listing, App Privacy answers, review notes | <https://appstoreconnect.apple.com> | Text in [app-store.md](app-store.md). |
| HealthKit and HealthKit background delivery on the app id | <https://developer.apple.com/account> | The entitlements are in `ios/project.yml`. |
| EU Digital Services Act trader status | <https://developer.apple.com/help/app-store-connect/manage-compliance-information/manage-european-union-digital-services-act-trader-requirements/> | Apple asks at the next new submission. A trader's address, phone number and e-mail are shown on the product page in the EU. |
| Hosting account in an EU region, with a volume | [`docs/railway.md`](../railway.md) describes one host | Which host is a decision. |
| Processing agreement with the host | The host's own page for it | See 2.3. Signed or accepted before the first real person's data arrives. |
| Domain, with HTTPS, for the service, the home page and the legal pages | A registrar of your choice | Google wants the privacy policy on the same domain as the home page. |
| Mailboxes for privacy, security and support | | The addresses go into the documents. |
| Google Cloud project for production, apart from the one for testing | <https://console.cloud.google.com> | Only if Fitbit is offered on the hosted service. [google-verification.md](google-verification.md) |
| Domain ownership for Google | <https://search.google.com/search-console> | Same condition. |
| Google OAuth verification and the security assessment | Started in the Cloud console; steps in <https://developers.google.com/health/app-verification> | Same condition. Weeks, and a yearly cost. |
| A lawyer's review of the privacy statement and the terms | | Before launch. |

### 2.3 Data protection, for a small operator in the EU that handles health data

The regulation is the GDPR: <https://eur-lex.europa.eu/eli/reg/2016/679/oj>. Article numbers below refer to it.

- [ ] **Record of processing (article 30).** Required. The exception for organisations with fewer than 250 people does not apply when the processing is not occasional or includes special categories of data, and health data is one (article 30(5), article 9(1)). The record names the controller, the purposes, the kinds of people and data, who receives data, transfers outside the EU, how long data is kept, and the security measures. `docs/privacy.md` and `docs/security.md` hold most of the content. The record is an internal document; the authority can ask for it.

- [ ] **Data protection impact assessment, DPIA (article 35).** **Likely required. Do one before launch.** Why:
  - Article 35(3)(b) requires a DPIA for processing special categories of data on a large scale.
  - The Dutch authority's list of processing that always needs a DPIA has an entry for health data: large-scale processing of data about health (entry 7). It also has an entry for large-scale processing or systematic monitoring of personal data that internet-connected devices generate (entry 14). Hale takes in readings from a phone and a watch around the clock. Source: Staatscourant 2019, nr. 64418, <https://www.autoriteitpersoonsgegevens.nl/uploads/imported/stcrt-2019-64418.pdf>
  - Neither the regulation nor that list says how many people make "large scale". A service with a handful of people at launch may fall under it or not. The list also says it is not complete: processing that is not on it still needs a DPIA when it is likely to be a high risk for people (article 35(1)).
  - Hale holds very detailed health data of every person, for years, on a server the operator can read, and passes it on to AI agents at the person's request. That is reason enough to treat the risk as high and write the assessment, whatever the count.
  - A DPIA holds at least: a description of the processing and its purposes, why it is necessary and in proportion, the risks for people, and the measures against them (article 35(7)). When the risk stays high after those measures, the authority must be asked first (article 36).
  - Not checked: the authority's own web page that explains the DPIA, and its explanation of "large scale" for care providers. Both exist but could not be opened. The European guidelines on the DPIA (WP 248) were not read either.

- [ ] **Processing agreement with the host (article 28).** Required before the host stores anyone's data. Article 28(3) lists what it must hold: processing only on the controller's instructions, confidentiality of staff, security measures, rules for sub-processors, help with people's requests and with breaches and assessments, removal or return of the data at the end, and information for audits. Most hosts offer a standard agreement. Check that it names the EU region and lists the host's own sub-processors.

- [ ] **Transfers outside the EEA (articles 44 to 46).** If the host is a company from outside the EEA, or can reach the data from there, a safeguard is needed, such as an adequacy decision or the Commission's standard contractual clauses. Ask the host which one applies, and name it in the privacy statement.

- [ ] **Data protection officer (article 37).** Required when the core activity is large-scale processing of special categories of data (article 37(1)(c)). The same open question about "large scale" applies. Decide with the lawyer and write the outcome down. When one is appointed, the contact details are published and given to the authority (article 37(7)).

- [ ] **Explicit consent, and proof of it (articles 9(2)(a) and 7).** Consent for health data has to be explicit, as easy to take back as to give (article 7(3)), and the operator has to be able to show it was given. The sign-up needs a step that asks and a record that it was answered. See group 4.

- [ ] **Breach procedure (articles 33 and 34).** Who decides, within which hours, where to report, and how people are told. The authority is told within 72 hours of finding out, where feasible. Keep a register of every breach, reported or not. In the Netherlands breaches are reported to the Autoriteit Persoonsgegevens; its report form was not opened for this page. If Fitbit is offered, Google also wants to hear of a breach, see [google-verification.md](google-verification.md).

- [ ] **Requests from people (articles 12 to 22).** Answer within one month (article 12(3)). Export, removal, forgetting one source and retention are in the product. <!-- verify at release --> Decide who reads the privacy mailbox.

- [ ] **Age (article 8).** Set the minimum age with the lawyer.

- [ ] **A restore test.** Not a legal form, but the security the privacy statement promises rests on it.

## 3. Verify at release

The documents were written as if the features below exist. Other branches are adding them. Each sentence that depends on one carries `<!-- verify at release -->`. Find them with:

```sh
grep -rn "verify at release" docs SECURITY.md
```

Before the tag:

- [ ] **Several people per server, by invitation, one file per person.** A sign-in reaches only its own file. Check what an account and an invitation store, and put that in the privacy statement.
- [ ] **Removal of the account by the person.** It removes the database file, its `-wal` and `-shm` files, any `hale.db.before-upgrade` copy, the keys and the account record. Check where the button is and that the words in the documents match (*Settings › Remove account*).
- [ ] **Retention that removes old detail**, after the person confirms. Check what stays (day values?) and say so in the privacy statement. Check the label (*Settings › Keep readings for*).
- [ ] **Export by the person**, from the web page. Check the label (*Settings › Export*), and that keys and credentials are still left out.
- [ ] **Forgetting one source.** Check the label (*Connections › Forget*) and that stored payloads and log lines of that source go too.
- [ ] **Sign-in for agents through OAuth.** No key in a link. Check whether links with a key from older versions still work, and say so in `docs/security.md` if they do.
- [ ] **The key that `scripts/watch.sh` uses** for `/api/health` on a server with several people.
- [ ] **Backups with several people:** every person's file is copied, and a restore brings back one person without touching the others.
- [ ] **A review account** on the review server that is no real person's.
- [ ] `npm test` passes. `ios/build.sh` passes on a Mac. `PrivacyInfo.xcprivacy` is in *Copy Bundle Resources*. Xcode's privacy report matches [app-store.md](app-store.md).
- [ ] The app has run on a real iPhone against the hosted service. The repository says it never has.
- [ ] The Fitbit connection has run against a real Google account, if it is offered.
- [ ] `shellcheck scripts/watch.sh` is clean. It was not installed where the script was written.
- [ ] Every `[DECISION: ...]` is gone from the published pages: `grep -rn "DECISION" docs SECURITY.md` prints nothing but this checklist.
- [ ] Apple's and Google's pages cited in these documents still say the same. They were read on 2026-12-11.
- [ ] `package.json` says version 3.0.0, and `MARKETING_VERSION` in `ios/project.yml` is the version to ship.

## 4. Found missing while writing these pages

These need a change to files this work was not allowed to touch. None is done.

| What | Where | Why |
| --- | --- | --- |
| The app's first screen says it sends "the few Apple Health measurements that matter" and "Nothing else leaves this iPhone". It sends every kind the person allows. | `ios/Hale/PairView.swift`, line 21 | Apple wants the use of HealthKit to be clear in the app. A reviewer compares this text with the permission sheet. |
| The same claim on the pairing screen of the web page. | `public/app.js`, line 318 | Same reason, and the privacy statement says otherwise. |
| No link to the privacy statement inside the app. | `ios/Hale/RootView.swift` or `PairView.swift` | App Review guideline 5.1.1(i) asks for one in the app. |
| No link from the app to account removal. | `ios/Hale/RootView.swift` | Guideline 5.1.1(v), to be safe. |
| No link to the privacy statement and the terms on the web page. | `public/index.html`, `public/app.js` | People must be able to find them. Google wants the policy linked from the home page. |
| No consent step at sign-up, and no record of consent. | The sign-up of the multi-person branch | GDPR articles 9(2)(a) and 7. |
| No disclosure screen before the person is sent to Google. Fitbit can only be connected from the command line. | `public/app.js`, `src/routes/providers.js` | Google's rule for the Health API. Only if Fitbit is offered on the hosted service. |
| Removed rows stay readable in the file until SQLite reuses the space. | `src/db.js` (`PRAGMA secure_delete`), or a `VACUUM` after removal | So that "removed" in the privacy statement holds on disk as well. |
| "Delete all health data" keeps the profile (birth year, maximum heart rate), targets, keys and connections. | `src/archive.js`, `eraseData` | Fine as long as account removal takes them. The privacy statement says what stays. |
| The copy made before an upgrade is never removed by the server. | `src/db.js`, `copyBeforeUpgrade` | It holds everything from before the upgrade, also for a person who has since removed data. |
| Switching off stored payloads is an API call only. | `public/app.js`, `hale.js` | The privacy statement mentions the setting. |
| The README says in one place that a record deleted in Apple Health is removed from the server, and in another that it stays. | `README.md`, "The iPhone app" and "How the numbers are made" | One of them is wrong. The app does send the ids of deleted records. |
| The README says the server "makes no outgoing requests". It does once Fitbit is connected. | `README.md`, "Security" | Accuracy. |
| The README says the app is not in the App Store and has links for agents with a key in them. | `README.md` | To update at release. |
| `docs/data-model.md` says retention removes nothing yet, and that removing a user is removing a file by hand. | `docs/data-model.md` | To update at release. |
| `docs/fitbit.md` describes only the one-person setup. | `docs/fitbit.md` | Point to [google-verification.md](google-verification.md) for the hosted service. |
| The README does not mention `SECURITY.md`, the privacy statement, the terms or `scripts/watch.sh`. | `README.md` | So people find them. |
| `package.json` says version 2.0.0. | `package.json` | The release sets it. |
