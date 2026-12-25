# Launch checklist, version 3.0

Sections 1 to 4 cover the first European launch of the hosted personal archive and iPhone app. They do not cover clinical records, delegated access or care coordination. Those have [separate release requirements](#before-we-use-real-care-data).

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
- [x] The server contacts Google for Fitbit and can fetch an agent’s public client metadata during sign-in (`src/providers/google-health.js`, `src/client-metadata.js`). It returns health data to authorised agents when they request it.
- [x] The web page has no analytics or third-party scripts. The server sets `hale_session` for sign-in and `hale_connect` when connecting Fitbit.
- [x] Removed rows are overwritten in the file (`PRAGMA secure_delete`, `src/db.js`). Every removal also empties the write-ahead log, in a person's database and in `system.db`, which has `secure_delete` too.
- [x] The copy made before an upgrade is removed after 14 days, at once when all health data is deleted, and with the account. `/api/health` reports it while it exists (`src/db.js`, `src/health.js`).
- [x] Deleting the data of one source has a button: *Sources › Delete data* (`public/views.js`).
- [x] You can turn off *Keep original payloads* under *Settings › Data › Advanced*.

**Consent and the papers**

- [x] The join screen explains what is stored, links to the privacy statement and terms, and requires an explicit tick for health data. The server records when the person agreed and to which version of the statement (`src/accounts.js`, `POST /api/join`). `GET /api/me` reports it and *Settings › Account* shows it.
- [x] The version is the line `Version:` in `docs/privacy.md`. Change it when the statement changes. People who agreed to an older version are not asked again by the code.
- [x] On a server with more than one person or with `HOSTED=1`, the server blocks new deliveries, provider fetches and agent reads for anyone who hasn’t agreed. They can still export, revoke access or remove their data (`src/app.js`, `test/launch.test.js`).
- [x] Taking consent back is removing the account, and the screens say so.
- [x] `/privacy`, `/terms` and `/security` are served by the server from `docs/`, through a renderer that never passes a tag from the file on (`src/legal.js`, `src/markdown.js`). Linked at the foot of the page, on the sign-in and join screens and where an agent is approved.
- [x] A page with a `[DECISION` in it says "Draft: not final". With `HOSTED=1`, the server blocks new joins and alerts the admin through `/api/health` while the privacy statement is missing or has open decisions.
- [x] Before Google: *Connections › Connect Fitbit* shows what Olna reads, where it is stored and how to disconnect and delete, and goes on only after *Continue to Google* (`public/views.js`).

**iPhone app**

- [x] Reads Apple Health only; requests no write access (`ios/Hale/HealthReader.swift`).
- [x] Sends to the paired server only; the key is in the Keychain, this device only (`ios/Hale/Connection.swift`).
- [x] Purpose strings for Health, camera and local network say what, why and where (`ios/project.yml`).
- [x] Privacy manifest: no tracking, four collected data types, UserDefaults with reason `CA92.1` (`ios/Hale/PrivacyInfo.xcprivacy`).
- [x] The first screen says that the person chooses which health data is sent, and *What is sent* on it says it in full: every kind the person allows on the Health permission screen (`ios/Hale/PairView.swift`). The pairing screen of the web page says the same.
- [x] The paired app links to the server's `/privacy` and to its settings page for account removal (`ios/Hale/RootView.swift`). Written without a compiler at hand: build it on a Mac and tap both links before submitting.

**Operations**

- [x] `/healthz` for the host, `/api/health` for the owner (`src/health.js`).
- [x] A monitor for cron (`scripts/watch.sh`, [monitoring.md](monitoring.md)), and a scheduled GitHub workflow that runs it once `HALE_URL` is set as a repository variable.
- [x] A deploy is a short, clear gap: the server answers within a fraction of a second of starting, `503` with `Retry-After` until it is ready, stops cleanly on `SIGTERM`, and the phone keeps its data and tries again (`src/lifecycle.js`, [railway.md](../railway.md#deploys-the-moment-without-an-answer)).
- [ ] On Railway, *Draining time* is set to 10 seconds and the health check to `/healthz` by hand: Railway does not read `railway.json` for a new service.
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
- [ ] The lawyer's confirmation that Olna stays outside the medical device rules.

**Security reports**

- [ ] Private vulnerability reporting on the GitHub repository: on or off.
- [ ] How soon a report is answered and a confirmed problem fixed. Whether older versions get fixes.

**App Store**

- [ ] App name if "Olna" is taken. Bundle id on the owner's developer account.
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
  - The Dutch authority's list of processing that always needs a DPIA has an entry for health data: large-scale processing of data about health (entry 7). It also has an entry for large-scale processing or systematic monitoring of personal data that internet-connected devices generate (entry 14). Olna takes in readings from a phone and a watch around the clock. Source: Staatscourant 2019, nr. 64418, <https://www.autoriteitpersoonsgegevens.nl/uploads/imported/stcrt-2019-64418.pdf>
  - Neither the regulation nor that list says how many people make "large scale". A service with a handful of people at launch may fall under it or not. The list also says it is not complete: processing that is not on it still needs a DPIA when it is likely to be a high risk for people (article 35(1)).
  - Olna holds very detailed health data of every person, for years, on a server the operator can read, and passes it on to AI agents at the person's request. That is reason enough to treat the risk as high and write the assessment, whatever the count.
  - A DPIA holds at least: a description of the processing and its purposes, why it is necessary and in proportion, the risks for people, and the measures against them (article 35(7)). When the risk stays high after those measures, the authority must be asked first (article 36).
  - Not checked: the authority's own web page that explains the DPIA, and its explanation of "large scale" for care providers. Both exist but could not be opened. The European guidelines on the DPIA (WP 248) were not read either.

- [ ] **Processing agreement with the host (article 28).** Required before the host stores anyone's data. Article 28(3) lists what it must hold: processing only on the controller's instructions, confidentiality of staff, security measures, rules for sub-processors, help with people's requests and with breaches and assessments, removal or return of the data at the end, and information for audits. Most hosts offer a standard agreement. Check that it names the EU region and lists the host's own sub-processors.

- [ ] **Transfers outside the EEA (articles 44 to 46).** If the host is a company from outside the EEA, or can reach the data from there, a safeguard is needed, such as an adequacy decision or the Commission's standard contractual clauses. Ask the host which one applies, and name it in the privacy statement.

- [ ] **Data protection officer (article 37).** Required when the core activity is large-scale processing of special categories of data (article 37(1)(c)). The same open question about "large scale" applies. Decide with the lawyer and write the outcome down. When one is appointed, the contact details are published and given to the authority (article 37(7)).

- [ ] **Explicit consent, and proof of it (articles 9(2)(a) and 7).** Consent for health data has to be explicit, as easy to take back as to give (article 7(3)), and the operator has to be able to show it was given. The sign-up needs a step that asks and a record that it was answered. See group 4.

- [ ] **Breach procedure (articles 33 and 34).** Who decides, within which hours, where to report, and how people are told. The authority is told within 72 hours of finding out, where feasible. Keep a register of every breach, reported or not. In the Netherlands breaches are reported to the Autoriteit Persoonsgegevens; its report form was not opened for this page. If Fitbit is offered, Google also wants to hear of a breach, see [google-verification.md](google-verification.md).

- [ ] **Requests from people (articles 12 to 22).** Answer within one month (article 12(3)). Export, removal, deleting the data of one source and retention are in the product. Decide who reads the privacy mailbox.

- [ ] **Age (article 8).** Set the minimum age with the lawyer.

- [ ] **A restore test.** Not a legal form, but the security the privacy statement promises rests on it.

## 3. Verify at release

Checked against the code of version 3.0 on 2026-12-11. The sentences that were verified lost their `<!-- verify at release -->` marker; sentences that were wrong were corrected. Find what is left with:

```sh
grep -rn "verify at release" docs SECURITY.md
```

Checked, and the documents now say what the code does:

- [x] **Several people per server, by invitation, one file per person.** A sign-in reaches only its own file. The privacy statement lists what an account and an invitation store.
- [x] **Account removal:** *Settings › Account › Remove my account* removes the member’s keys and folder, including the database, its `-wal` and `-shm` files and any `hale.db.before-upgrade` copy. One row without a name or key stays in the list of people.
- [x] **Retention:** *Settings › Data › Advanced › How long to keep readings* removes older detail after confirmation. Olna keeps the daily summaries it calculated.
- [x] **Export:** *Settings › Data › Export everything* leaves out keys and credentials. Members can see their name and consent record under *Settings › Account*.
- [x] **Deleting the data of one source**: *Sources › Delete data*. Stored payloads and log lines of that provider go too.
- [x] **Sign-in for agents through OAuth.** No key in a link. Links with a key still work, as the older way, until the person turns them off under *Connections*; `docs/security.md` and the privacy statement say so.
- [x] **The key that `scripts/watch.sh` uses** is `OWNER_KEY`, the admin's.
- [x] `package.json` and `VERSION` say 3.0.0.

Still to do before the tag:

- [ ] **Agent approval:** Check that the approval screen names sensitive events such as cycle entries and pregnancy tests, explains that access continues across chats and shows where to revoke it. The current screen lists readings, sleep, workouts and sources but doesn’t spell out these limits.
- [ ] **Existing accounts:** Check which version of the privacy statement each person agreed to. Decide with counsel which changes require notice or fresh consent, and complete those steps before changing how we use the data. Updating the statement alone doesn’t ask anyone to agree again.
- [ ] **Copies outside Olna:** Verify HTTPS, disk and backup encryption, and what the host and any proxy log. Confirm that requests, exports and backups match the [privacy statement](../privacy.md). Don’t describe the server as device-only or end-to-end encrypted.
- [ ] **Backups with several people.** `scripts/backup.sh` copies only the file of the person whose key it runs with. Every person's file needs a copy; a copy of the whole data folder holds everyone. Try a restore of one person.
- [ ] **A review account** on the review server that is no real person's. The marker in [app-store.md](app-store.md) stays until it exists.
- [ ] **Whether the account e-mail has to be declared in App Privacy.** A hosted server asks everyone who joins for an e-mail address, on the web, to reach them about their account; the app itself has no form for it. The marker in [app-store.md](app-store.md) stays with the decision next to it.
- [ ] `npm test` passes. `ios/build.sh` passes on a Mac: the Swift changes of 3.0 (`PairView.swift`, `RootView.swift`) were written without a compiler. `PrivacyInfo.xcprivacy` is in *Copy Bundle Resources*. Xcode's privacy report matches [app-store.md](app-store.md).
- [ ] The app has run on a real iPhone against the hosted service. The repository says it never has. Tap *Privacy statement* and *Remove account and data* there.
- [ ] The Fitbit connection has run against a real Google account, if it is offered.
- [ ] `shellcheck scripts/watch.sh` is clean. It was not installed where the script was written.
- [ ] Every `[DECISION: ...]` is gone from the published pages: `grep -rn "DECISION" docs SECURITY.md` prints nothing but this checklist. Until then `/privacy`, `/terms` and `/security` say "Draft: not final".
- [ ] The decision "when the operator removes copies made before an upgrade" in the privacy statement is answered by the code now (14 days). Remove the marker or write a shorter period there.
- [ ] `HOSTED=1` is set on the hosted service, and the `Version:` line in `docs/privacy.md` is the one to launch with.
- [ ] Apple's and Google's pages cited in these documents still say the same. They were read on 2026-12-11.
- [ ] `MARKETING_VERSION` in `ios/project.yml` is the version to ship.

## 4. Found missing while writing these pages

Each row was checked against the code on 2026-12-11. What is done has moved to "Done in code" above.

| What | State |
| --- | --- |
| The app's first screen said it sends "the few Apple Health measurements that matter". | Done: `ios/Hale/PairView.swift`. |
| The same claim on the pairing screen of the web page. | Done: `public/app.js`. |
| No link to the privacy statement inside the app. | Done for the paired app: `ios/Hale/RootView.swift`. Before pairing the app knows no server, so *What is sent* on the first screen says where the statement is. |
| No link from the app to account removal. | Done: the same screen opens the settings page of the server. Not compiled here. |
| No link to the privacy statement and the terms on the web page. | Done: foot of the page, sign-in, join, and where an agent is approved. |
| No consent step at sign-up, and no record of consent. | Done. |
| No disclosure screen before the person is sent to Google. | Done on the web page. The Fitbit panel was there already. The link that `node hale connect fitbit` prints still goes to Google without it. |
| Removed rows stay readable in the file until SQLite reuses the space. | Done: `PRAGMA secure_delete`. Deleting 400,000 readings took 0.4 seconds with it and 0.05 without; storing them took the same time. |
| "Delete all health data" keeps the profile, targets, keys and connections. | No change. Account removal takes them, and the privacy statement and `docs/data-model.md` say what stays. Since then the profile a person writes for their agents (conditions, medication) is health data and goes with the readings; the birth year and maximum heart rate stay. |
| The copy made before an upgrade is never removed by the server. | Done: 14 days. |
| Switching off stored payloads is an API call only. | Was done already: *Settings › Keep original payloads*. The privacy statement said otherwise and is corrected. |
| The README contradicts itself about records deleted in Apple Health. | Fixed. Single records are removed at the next sync; hourly totals (steps, energy, distance) follow only for the last three days. |
| The README says the server "makes no outgoing requests". | Fixed: none until a provider or an agent with a metadata document is connected. |
| The README says the app is not in the App Store. | Left: still true until the owner ships it. Then set `IOS_APP_URL` and change that sentence. |
| `docs/data-model.md` on retention and removing a person. | Was up to date already. The record of consent, `secure_delete` and the copy from before an upgrade are added. |
| `docs/fitbit.md` describes only the one-person setup. | Done: a section for several people and a hosted service, pointing to [google-verification.md](google-verification.md). |
| The README does not mention `SECURITY.md`, the privacy statement, the terms or `scripts/watch.sh`. | Done. |
| `package.json` says version 2.0.0. | Done: 3.0.0, with `VERSION` and `CHANGELOG.md`. |

Not built, and worth knowing:

- The app requests cycle tracking and pregnancy data. The purpose string, pairing screen and listing now name them. Confirm Apple’s Sensitive Info classification and the privacy manifest before submission, as described in [the App Store notes](app-store.md).
- When the `Version:` line changes, people who agreed before are not asked again. `GET /api/me` shows both versions, so it can be seen who agreed to which.
- A deletion in Apple Health of steps, energy or distance older than three days does not reach the server.

## Before we use real care data

These are requirements for the [health memory and hospital-to-home handover](../vision.md), not features of 3.0. Use fictional records until all checks pass. The privacy requirements apply to the whole memory, from sleep readings to discharge letters. Repeat the checks for every AI application and every way to share data.

### What leaves the device

Test with two fictional patients, each with a different discharge date. Give one a relative who is helping with transport and an existing 3.0 archive.

- [ ] **Storage:** The patient’s copy stays encrypted on their device with keys they control. Neither Olna nor the host holds a central copy of the record or can decrypt it. Check temporary files, backups and recovery as well as the main store. An offline device never causes a fallback to a server copy.
- [ ] **Moving from 3.0:** Let the patient decide which readings to bring over. Show what remains on the old server and how to remove it. Confirm that no existing assistant, key or sync connection can read the new memory. Moving the readings must never send care records back to the old server.
- [ ] **Approval:** Connecting an AI app reveals no health data. For each question, show the named recipient, purpose, exact fields and time range on the patient’s device. Nothing leaves until they approve. Any pairing code works once and expires within five minutes. Pairing alone grants no access to the record.
- [ ] **Minimum disclosure:** Ask whether Thursday’s pickup is confirmed. Only the approved answer leaves the device. The app gets no discharge letter, diagnosis, unrelated readings or facts about the other patient. A request for more information needs fresh approval.
- [ ] **Expiry:** End access as soon as the question is answered, the conversation closes, the patient revokes access or a short fixed timeout passes, whichever happens first. Verify this after a lost connection too. No background reads, automatic renewals or access through existing agent keys are allowed.
- [ ] **Delivery:** Encrypt each exchange end to end to the approved recipient and isolate each device’s session. A relay must not read, store, cache or log health data. Check error reports, analytics, notifications and backups for the same information. A visit time or the name of a care team can itself reveal something private.
- [ ] **Accountability:** The patient can review an encrypted history on their device of who received which fields, for what purpose and when. Show how to revoke, export and delete, including what happens to backups. Explain the recipient’s retention, training and deletion rules before sharing. Do not use health data for ads, resale or model training. Verify the same limits with processors and participating AI providers.

### Who takes the next step

Move the discharge from Friday to Thursday after the home care team has confirmed Friday. Check the whole handover, including the case where nobody answers.

- [ ] **Repeatable checks:** Build fictional European handovers with care professionals. For each case, agree which facts are missing, which instructions conflict, who has accepted responsibility and what each person may see. Run these cases on every model or product change. Block release if Olna treats an outdated agreement as current, invents a confirmation, misses a required follow-up or reveals information to the wrong person.
- [ ] **Separate permissions:** Verify each participant’s identity and authority. The patient or their authorised representative can invite a relative for pickup only, set an end date and revoke access. The relative can decline. Verify that the relative sees only the pickup details and loses access when permission expires, even if the care team still needs access. Professional access has its own purpose, legal basis and limits.
- [ ] **Human confirmation:** Friday’s agreement stays on Friday. Only affected arrangements need a new confirmation. An AI suggestion, a delivered message and silence never count as acceptance or completion. The team records the actual visit separately. The patient can see the source and time of each update.
- [ ] **Follow-up:** The teams agree in advance who will call, by when and through which existing channel if information is missing, stale or conflicting. Try the handover without an AI app, a smartphone or a participating relative. A failed sync must never leave a family responsible by default or imply that discharge is safe.
- [ ] **Review:** The care partners and privacy lead document who is responsible for each exchange, update the impact assessment and agree on retention, access and incident handling. Review the intended use, Dutch care obligations, provider agreements and privacy notices with counsel. Do not reuse consent for storing fitness readings as permission to coordinate care.
