# Fitbit

Olna fetches Fitbit data itself, once an hour. Fitbit data now lives in your Google account and is served by the Google Health API (Google switched the old Fitbit Web API off in November 2026), so you connect Olna to Google once. Google has no shared app for this: you create your own, which takes about ten minutes and costs nothing.

## Before you start

If you connected Fitbit before the rename, keep your existing Google project and redirect URI. Google may still list the connection as Hale or under the name you chose for your project.

Open the **Google Health app** on your phone and sign in with the Google account your Fitbit uses. If you still have an old Fitbit account, the app moves it to Google. Until you have done this, Google lets you give access but refuses every request for data.

## Set it up

1. **Create a project.** Go to [console.cloud.google.com](https://console.cloud.google.com), and create a new project (any name).
2. **Enable the API.** Open [the Google Health API](https://console.developers.google.com/apis/library/health.googleapis.com) in that project and choose Enable.
3. **Set up the consent screen.** Under [Audience](https://console.developers.google.com/auth/audience), choose user type External and add your own Google address as a **test user**.
4. **Set the publishing status to "In production".** On the same page. While the status is "Testing", Google ends your sign-in after 7 days and Olna stops fetching until you connect again. In production it keeps working. Google shows a warning that the app is not verified; for an app only you use, that is fine, and you click through it once when signing in.
5. **Create the OAuth client.** Under [Credentials](https://console.developers.google.com/apis/credentials), create an OAuth client ID of type **Web application**. Add this as an authorised redirect URI, with the address of your own Olna:

   ```
   https://<your-server-address>/api/providers/google-health/callback
   ```

   On your own computer that is `http://localhost:4319/api/providers/google-health/callback`.
6. **Give Olna the two values.** Set them where Olna runs (on Railway: the service's Variables) and restart:

   ```
   GOOGLE_CLIENT_ID=...
   GOOGLE_CLIENT_SECRET=...
   ```

7. **Connect.**

   ```
   node hale connect fitbit
   ```

   Open the address it prints in the browser where you are signed in to Olna (only that browser can finish the sign-in). It takes you to Google: sign in, and allow the three kinds of data (activity, health measurements, sleep). You land on a page of your own Olna that says it worked. The first fetch starts right away.

The web page does the same without a terminal: *Connections › Connect Fitbit*. It first shows what Olna reads from Google, where it is stored and how to disconnect and delete, and opens Google after you choose *Continue to Google*.

`node hale connect fitbit` builds the redirect address from the server it talks to. For an Olna on Railway, run it with `HALE_URL` set to the public address, or set `PUBLIC_URL` on the server.

## Living with it

| Command | What it does |
| --- | --- |
| `node hale providers` | Last fetch, last error, and whether it has gone quiet (nothing fetched for 48 hours) |
| `node hale fetch fitbit` | Fetch now |
| `node hale runs Fitbit` | The log of every fetch |
| `node hale disconnect fitbit` | Withdraw the access at Google and forget the account. Data already fetched stays |

## What arrives

| From Fitbit | In Olna |
| --- | --- |
| Steps, heart rate, SpO2, weight, body fat | Readings: `steps`, `heart_rate`, `spo2`, `weight`, `body_fat` |
| HRV | `hrv_rmssd`. Fitbit measures RMSSD, which cannot be compared with the SDNN in `hrv` |
| Active zone minutes | `active_zone_min`, not `exercise_min` |
| Cardio fitness | `vo2max` |
| Resting heart rate, and the day values of HRV, SpO2, breathing rate and cardio fitness | Day values Fitbit computed (`provider_daily`), kept apart from what Olna computes. For resting heart rate and HRV they fill the nights Olna has no readings of |
| A night | An event, marked not final while Google still works on it. Its stages follow once it is final, so the briefing never judges half a night |
| A workout | A workout with energy, distance and average heart rate |

The first fetch takes all of your history, except readings taken every few seconds or minutes: heart rate goes back 7 days, and steps, HRV, SpO2 and zone minutes 90 days. After that each fetch continues where the data stopped, so a watch that was offline for a few days loses nothing.

Not there yet: readiness, sleep score and stress. The Google Health API does not offer them.

## When it does not work

- **"Set GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET"**: step 6, then restart.
- **Google says `redirect_uri_mismatch`**: the redirect URI at the OAuth client (step 5) must be exactly the one `node hale connect fitbit` prints.
- **"This Google account is not linked to Google Health yet"**: open the Google Health app, sign in, finish the setup, then `node hale fetch fitbit`.
- **"Google no longer accepts the stored sign-in"**: the status was still "Testing" (step 4), or you removed Olna in your Google account. Run `node hale connect fitbit` again. Nothing is fetched twice.
- **Access blocked when signing in**: your address is not a test user (step 3).

## Several people, or a hosted service

Everything above is the setup for a server of your own. `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` are set once per server, so everyone on it connects through the same Google project, each to their own Google account and into their own database file. With test users only, Google allows at most 100 people. A service that offers Fitbit to the public needs Google's verification first: [launch/google-verification.md](launch/google-verification.md) has the steps.

The tokens are stored encrypted with the master key (`MASTER_KEY`). The names of everything Olna asks Google for are in one table at the top of `src/providers/google-health.js`.
