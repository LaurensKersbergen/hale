# Google: what is needed before Fitbit works for more than test users

Olna reads Fitbit data through the Google Health API. This page says what Google asks before an app that uses that API may serve the public. Google's pages were read on 2026-12-11. Each claim has its source. The last section lists what could not be confirmed.

## Why this matters for the hosted service only

- **A server you run for yourself** uses a Google Cloud project of your own, with yourself as the only user. [`docs/fitbit.md`](../fitbit.md) describes that. Google lists personal use among the cases that do not need restricted-scope verification. <https://developers.google.com/identity/protocols/oauth2/production-readiness/restricted-scope-verification>
- **The hosted service** has one OAuth client, the operator's, and every person who connects Fitbit signs in through it. That is a public app in Google's terms, and the rules below apply.

## What Olna asks Google for

From `src/providers/google-health.js`:

| Scope | Why |
| --- | --- |
| `openid`, `email` | To show which Google account is connected. |
| `https://www.googleapis.com/auth/googlehealth.activity_and_fitness.readonly` | Steps, active zone minutes, workouts, cardio fitness. |
| `https://www.googleapis.com/auth/googlehealth.health_metrics_and_measurements.readonly` | Heart rate, HRV, SpO2, breathing rate, weight, body fat. |
| `https://www.googleapis.com/auth/googlehealth.sleep.readonly` | Sleep. |

All read-only. Olna writes nothing to Google.

## What Google says

**1. Without verification, an app is limited to 100 users.**
Google's page for this API says most Google Health API scopes are restricted, that an app must be verified before it is available to the public, and that an app that is not verified is limited to 100 users. The limit holds in testing and in production. <https://developers.google.com/health/app-verification> and <https://developers.google.com/health/setup>

**2. While the project is in "Testing", each user must be added by hand, and sign-ins end after 7 days.**
Test users are added by e-mail address on the *Audience* page. In testing, refresh tokens expire after 7 days. <https://developers.google.com/health/setup>

**3. Verification has two parts.** <https://developers.google.com/health/app-verification>

- *OAuth app verification.* Google's Trust and Safety team checks who you are, which scopes you ask for and why. Each scope needs its own specific reason. Vague or copied reasons cause delays.
- *A security assessment, every year.* Apps with restricted scopes must pass an assessment under the Cloud Application Security Assessment (CASA) framework, done by an outside assessor. The assessor confirms that the app handles user data securely and can delete it on request. Google tells you when to start. The developer pays the assessor. Google's page gives 500 to 4,500 US dollars, depending on the app, and two to three weeks for a tier 2 app or four to six weeks for a tier 3 app. The assessment is repeated at least every 12 months. <https://developers.google.com/identity/protocols/oauth2/production-readiness/restricted-scope-verification>

**4. What you hand in for verification.** <https://developers.google.com/identity/protocols/oauth2/production-readiness/brand-verification> and <https://developers.google.com/identity/protocols/oauth2/production-readiness/restricted-scope-verification>

| Item | What Google asks |
| --- | --- |
| Home page | Public, not behind a sign-in. It describes what the app does and links to the privacy policy. A store listing does not count. |
| Privacy policy | On the same domain as the home page, visible to users, and linked on the OAuth consent screen. It must say how the app accesses, uses, stores and shares Google user data. What you do with the data must stay within what the policy says. |
| Authorised domains | The domains of the home page, the privacy policy, the terms and the redirect address. You prove you own them in Google Search Console, with a Google account that is Owner or Editor of the Cloud project. |
| App name, logo, support e-mail | They must show truthfully who the app is. |
| Demo video | On YouTube, set to Unlisted. It shows the sign-in with Google in English, the consent screen with the app's name, the browser's address bar with the OAuth client id, and what the app does with each sensitive and restricted scope. |
| A reason per scope | See part 3. |

Brand verification usually takes two to three working days. The review of restricted scopes can take several weeks.

**5. A disclosure inside the product, before the consent screen.** <https://developers.google.com/health/app-verification> and <https://developers.google.com/health/policies/health-api-developer-user-data-policy>

It must be in the product itself, shown in normal use and not tucked into a menu, a privacy policy or the terms. It says which data is accessed and how it is used and shared. It comes right before the request for consent, and consent takes a clear action such as pressing a button. Google suggests the form: "{App name} collects health and fitness data to enable {feature}, {feature}, and {feature}."

**6. The Google Health API data policy.** <https://developers.google.com/health/policies/health-api-developer-user-data-policy>

| Rule | Where Olna stands |
| --- | --- |
| Use the data only for features the person sees. No selling, no transfer to advertisers or data brokers, no use for ads, no use for credit decisions. | Met in code. `docs/privacy.md` says so. |
| Transfers to others only to provide those features with the person's consent, for security, or because the law requires it. | Agents read through access the person sets up per agent. Say this in the scope reasons and show it in the video. |
| People at the operator may read a person's data only with that person's explicit consent, for security, or because the law requires it. | A decision in `docs/privacy.md`: when the operator may open a person's file. It must fit this rule. |
| The privacy policy names who receives data, how it is stored and secured, and what happens to it when an account is removed. It carries a statement that the use of the data follows Google's Limited Use requirements. | `docs/privacy.md` covers the first part. [DECISION: add the Limited Use statement to the published privacy policy once Fitbit is offered on the hosted service] |
| Help text that tells people how to manage and delete their data. Honour requests to delete. | Removal of the account (*Settings › Remove my account*) and of one source (*Sources › Delete data*) are in the product. The screen before Google says both. |
| Encrypt user data at rest and in transit. Encrypt OAuth tokens at rest. | Tokens: yes, sealed with AES-256-GCM. Transit: yes, with HTTPS in front. **Data at rest: Olna does not encrypt the database file itself.** This rule can only be met by an encrypted disk at the host. See `docs/security.md`. Expect the assessor to ask. |
| Report a known or suspected breach to Google promptly, and before any public statement. | Add to the breach procedure. The page gives the address security@google.com. |
| Not for use with a product that may be a medical device, when the device uses the data for its regulated function. Not for safety-critical use. | `docs/terms.md` says Olna is not a medical device. |

The general policy for all Google APIs applies as well. <https://developers.google.com/terms/api-services-user-data-policy>

**7. Good practice Google asks for.** <https://developers.google.com/health/setup> and <https://developers.google.com/health/developer-checklist>

- Separate Google Cloud projects for development and production. Do not test in the production project.
- A new restricted or sensitive scope must be verified before the production app asks for it.
- If you expect more than 10,000 sign-ins in 24 hours, ask for a higher limit ahead of time.
- After verification, publish the app as "In production" to lift the 100-user limit.

## What the owner has to decide

[DECISION: Fitbit on the hosted service at launch. The choices are:
(a) launch without Fitbit on the hosted service, and add it after verification;
(b) offer it to at most 100 people while verification runs, knowing they see Google's warning that the app is not verified;
(c) wait with the launch until verification and the security assessment are done.]

For (b) and (c):

- [DECISION: the domain for the home page, the privacy policy and the redirect address]
- [DECISION: the Google account that owns the production Cloud project and the domain in Search Console]
- [DECISION: budget for the yearly security assessment, and which assessor]
- [DECISION: support e-mail shown on the consent screen]

## What the code still needs for a public Fitbit connection

- A disclosure step before the person is sent to Google, as in part 5. Done on the web page: *Connections › Connect Fitbit* first shows what Olna reads, where it is stored and how to disconnect and delete, and goes to Google only after *Continue to Google*. Its wording follows the scopes in `src/providers/google-health.js`. Not covered: the link that `node hale connect fitbit` prints goes to Google without that screen. On the hosted service, tell people to connect from the web page.
- The redirect address `https://<address>/api/providers/google-health/callback` on the verified domain.
- Encryption at rest, through the host's disk.
- `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` are set once per server, so all people on a hosted server share the operator's client. That is what makes verification necessary.

The Fitbit code has never been run against Google's servers. The repository says so in `README.md` and at the top of `src/providers/google-health.js`. Run it against a real account in a test project before asking Google to verify anything.

## Not confirmed

- **Which of Olna's three health scopes Google classes as restricted, and which as sensitive.** Google's page says "most" Health API scopes are restricted. The list of scopes does not label them. The Cloud console shows the class of each scope when you add it. <https://developers.google.com/health/scopes>
- **Which CASA tier applies to Olna**, and so which cost and duration. Google's page names tiers 2 and 3 without saying how an app is placed.
- **How the 100 users are counted** (ever connected, or connected now), and whether the limit resets.
- **Whether an encrypted disk at the host satisfies "encrypt user data at rest"** in the assessor's eyes.
- **Whether read access for AI agents fits Google's transfer rule.** The policy allows a transfer that provides a feature the person asked for. A general AI assistant is not named anywhere in it. Raise it in the verification request; do not assume.
- Google's "Health API Developer Terms & Conditions" and its "User Data and Health Research Policy" were not read. They are linked from <https://developers.google.com/health/setup>.
- A thread in Google's help forum asks whether a one-person app needs CASA. The page did not load, so its answer is not used here.
