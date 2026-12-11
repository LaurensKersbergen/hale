# Syncing with the Shortcuts app

The iPhone app in [`ios/`](../ios) is the easy way to sync. This page is for when you cannot build it. A shortcut does the same job, but you have to put it together by hand, and it has not been run on a real iPhone.

## 1. Get a send link

In Hale, open *Connections › Other source*, name it "Shortcut" and copy the send link. Or run `node hale source Shortcut`. The link can only send data.

If you turned off *Allow links with a key in them* (or ran `node hale key-links off`), a send link answers `403`. Hale then shows an address and an `Authorization` header instead of a link. In the shortcut, set the address of *Get Contents of URL* to `https://<your-address>/ingest`, without the key, and add a header under *Headers*: name `Authorization`, value `Bearer <your send key>`. A shortcut built before you turned the setting off needs the same change. The iPhone app already sends its key this way.

## 2. Build the shortcut

1. For each measurement, add the action *Find Health Samples* with the filter *Start Date is in the last 3 days*.
2. End with *Get Contents of URL*: method `POST`, address: your send link, request body JSON.
3. In the request body, add text fields per measurement following the table. As the value, pick that measurement's samples with the property *Value*, *Start Date* or *End Date*. Set the date format to ISO 8601 including time if you can. If you skip that, the server also reads the default format, but only to the minute and without a time zone; the reply then contains a warning.

| Measurement in Health | Field: value | Field: start | Field: end |
| --- | --- | --- | --- |
| Steps | `steps` | `steps_start` | `steps_end` |
| Exercise Minutes | `exercise_min` | `exercise_min_start` | `exercise_min_end` |
| Sleep | `sleep` | `sleep_start` | `sleep_end` |
| Resting Heart Rate | `resting_hr` | `resting_hr_start` | |
| Heart Rate Variability | `hrv` | `hrv_start` | |
| VO₂ max | `vo2max` | `vo2max_start` | |
| Weight | `weight` | `weight_start` | |
| Body Fat Percentage | `body_fat` | `body_fat_start` | |

Skip what you do not track. Optional: `steps_source` and `exercise_min_source` with the property *Source* make the de-duplication of iPhone and Watch steps more accurate, `waist` and `waist_start` add your waist, and `weight_unit` with `lb` if you weigh in pounds.

## 3. Run it automatically

- Automation › *App* › choose your agent's app › *Is Opened* › *Run Immediately* › your shortcut. Your data is then fresh at the moment you ask your agent something. The iPhone only releases Health data while it is unlocked, which is why this trigger works better than a fixed time.
- Strength training: Automation › *Apple Watch Workout* › Strength Training › *Ends* › *Get Contents of URL* with the same address and one text field `workout` with the value `strength`. Shortcuts cannot read workouts; this records each strength session when you finish it.

Sending the same days again is safe: measurements are replaced, not added up. If something is wrong, the server's reply says which field it could not read.
