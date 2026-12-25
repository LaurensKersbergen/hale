# Data model

Olna 3.0 stores a personal history of readings, workouts and events. The daily briefing is one view of that history. A source’s readings, the values it calculates and the values Olna calculates are separate, so a change in how Olna computes a result need not rewrite the original reading.

Each person has a SQLite file with schema version 4. A table added since, such as `profile`, is created when the file is opened, so an older file gets it without an upgrade. The admin’s file is `data/hale.db`. Everyone who joins gets `data/users/<folder>/hale.db`, with a folder name the server generates. The [security page](security.md) explains who can read those files.

The [hospital-to-home handover](vision.md) is a proposed use of the health memory. This schema has no way to give a relative access to just one arrangement or to record which version of a plan a care team accepted. Don’t put a discharge letter or a shared care plan in `events.details`: an approved assistant can read those details through `get_events`.

## Tables

| Table | What it holds |
| --- | --- |
| `samples` | Every reading: `metric`, `start`, `end` (epoch seconds), `tz` (UTC offset in minutes when it was taken), `day` (the local day it counts towards), `value`, `source` (name), `source_id`, `external_id` (the id the source gave it), `provider` (who delivered it; part of the key, so one provider cannot overwrite another's reading), `unit` (only when it differs from the unit of its kind), `prio` |
| `reading_counts` | How many readings `samples` holds of each kind from each source: `metric`, `source_id`, `n`. Kept up to date with every change, so the page does not have to read the whole archive; counted again when a new version first opens the database. Not in the export |
| `metric_types` | Every kind of reading: `code`, `unit`, `agg` (`sum`, `avg`, `max`, `min`, `last`), `category`, `known` (1 = built in, 0 = first seen in a payload) |
| `sources` | Who measured it: `provider` (the name of the send link or connection), `name`, `device_type`, `device_model`, `manufacturer`, `software`, `app_id` |
| `workouts` | Sessions: `start`, `end`, `type`, `strength`, `minutes`, `source_id`, `external_id`, `details` (JSON: `energy_kcal`, `distance_m`, `avg_hr`, `max_hr`, `elevation_m`, ...) |
| `events` | Anything else with a beginning and an end: a night as the provider summarised it, a meal, a cycle. `category`, `type`, `start`, `end`, `day`, `final` (0 while the provider may still add to it), `details` (JSON) |
| `daily` | Day values **Olna computed** from `samples`: the pillar metrics, the two kinds of HRV, active minutes counted from heart rate (`intensity_min`, `intensity_vigorous_min`), `sleep_nap_min` on a day with a nap, `sleep_night_min`, the night without its naps, and `sleep_core_min`, the sleep a source staged as core. `night` is 1 for a value measured during sleep (see Measured asleep) |
| `heart_minutes` | How many minutes a `day` had at each heart rate: `minutes`, JSON such as `{"62": 410, "140": 25}`. Strain and cardio load are worked out from it (see Strain and cardio load) |
| `frozen_daily` | The day values retention left behind when it removed their detail: `day`, `metric`. A value listed here is final (see Removing data) |
| `provider_daily` | Day values **a provider computed**. Never mixed with `daily` |
| `provider_scores` | Scores a provider computed (readiness, sleep score), stored as reported with their `components` |
| `priorities` | Which source counts when several measured the same thing: `metric`, `provider`, `device_type`, `device` (one of several of a type: the name of the source, with its model where two share that name, see `public/devices.js`; `*` matches anything), `rank` (lower wins). Empty means the built-in order in `registry.js` |
| `sync_runs` | One row per delivery or fetch: `provider`, `kind` (`live`, `historical`, `import`, `fetch`), `cause`, `session`, `status`, `received` (JSON counts), `deleted`, `skipped` (readings left out because their day value is frozen), `window_start`, `window_end`, `error`, `raw_id` |
| `raw` | Each payload exactly as it arrived, gzipped, stored once (`sha256`): deliveries from a phone or a send link, and fetches from Fitbit. Parsing can be redone from it. A record the source deleted later is removed from `samples`, `workouts` and `events`, and stays inside the payload it arrived in until that payload goes |
| `connections` | An account at a provider that Olna fetches from itself. `secret` is encrypted with the master key (`secrets.js`), `cursor` is JSON the fetcher owns |
| `profile` | What the person wrote for every agent they connect, one row per section: `section` (`about`, `goals`, `health`, `preferences`, `other`), `text` (plain text, at most 2,000 characters, 8,000 for all sections together; characters that do not show or that turn the direction of text are removed), `updated` (epoch seconds), `by_kind` and `by_name` (who changed it last: `owner`, `agent` or `key`, and its name then). A section that was emptied keeps its row with empty text, so the time of the last change stays known. Agents that may read the profile read it with `get_profile` and `GET /api/profile`; the person writes it, and so does an agent or key with `write:memory` (`update_profile`, `PUT /api/profile` with `sections`) |
| `profile_history` | The text a section had before an agent or key replaced it, so the person can undo that: `section`, `text`, `replaced` (epoch seconds), `by_kind`, `by_ref`, `by_name` (who replaced it). Removed after 30 days, and for a section as soon as the person writes it themselves |
| `memories` | What the person's agents saved, and what the person saved themselves (`src/memory.js`): `kind` (`fact`, which holds until it changes and belongs to a `section` of the profile, or `note`, about one `day`), `text` (one line, at most 1,000 characters), `day` (YYYY-MM-DD, the day it is about), `created`, `updated`, who saved it (`by_kind` `owner`, `agent` or `key`, `by_ref` the grant or key id, `by_name` as it was then), `supersedes` (the id of the fact it replaces), `forgotten_at` and `forgotten_by` (a soft delete). A memory counts when it is not forgotten and no memory that is not forgotten replaces it; forgetting a replacement makes the old fact count again. Forgotten memories are removed 30 days later (the hourly upkeep); the person can remove one at once. At most 2,000 |
| `memories_fts` | A full-text index of `memories.text` (SQLite FTS5, external content, kept by triggers), for `recall`. Made only where SQLite has FTS5; without it `recall` ranks in JavaScript with the same BM25 formula. Rebuilt after removing memories, so no removed word stays in the index. Not exported: it is worked out from `memories` |
| `tokens`, `settings` | Keys of agents and sources (hashed), and settings. `limited_to` is empty for a key that reads everything; for a read key made for a website it is a JSON list of what it may read (`sleep`, `workouts`, codes of kinds of readings). `areas` is empty for an agent key that reads everything, and otherwise a JSON list of the areas it may read (see Agents that signed in); a key has one or the other, never both. `writes` is empty for a key that only reads, and otherwise a JSON list of what it may write (`["memory"]`); a key for a website or a send key never has it. `key_in_link` (`on` unless set to `off`) says whether a key may be part of a link, an agent link or a send link |
| `oauth_grants` | An agent this person approved through OAuth sign-in: `client_id`, `client_name` (what the app called itself), `resource` (the MCP address its tokens are for), `scope` (`read` for everything, or the areas it may read as `read:<area> ...`, and `write:memory` when it may remember, `write:settings` when it may change the settings), `declined` (scopes the person refused or unticked for it, separated by spaces, or null: the agent is not sent to ask for them again; giving one takes it off), `created`, `last_used` |
| `access_log` | What agents and keys read: one row per MCP tool call, resource read or prompt, plain-text briefing or context, or API request with an agent key, OAuth token or website key. `at`, who (`kind` `agent` or `key`, `ref` the grant or key id, `name` as it was then), `how` (`mcp`, `rest` or `link`), `what` (the tool, the address, keys masked, or the MCP resource or prompt, such as `olna://context` or `plan_today`), `area`, `summary` (the dates and kinds asked for, never a value or the answer), `outcome` (`ok`, `refused` or `error`), `bytes` (size of the answer). A change to the memory or the profile also has `undo` (JSON with the ids it takes to undo it, such as `{"op":"remember","memory":12}`, never the text; for a change to the settings the numbers before, such as `{"op":"targets","before":{"steps":8000,...}}` or `{"op":"body","before":{"birth_year":null,"max_hr":null}}`) and `undone` (when the person undid it); the rate limit of 100 changes a day per agent counts these rows. The owner's own reads are not in it. Kept 400 days and at most 100,000 rows |
| `oauth_tokens` | The tokens of a grant: `hash` (SHA-256, never the token), `grant_id`, `kind` (`access` or `refresh`), `expires`, `spent` (when a refresh token was traded in) |

Rules that keep the numbers honest:

- **One code, one meaning, one unit.** `hrv` is SDNN in ms; RMSSD is `hrv_rmssd`. A device that measures something differently gets its own code, never a shared one.
- **Percentages are 0 to 100.**
- **Computed by Olna and computed by a provider never share a table.**
- **A provider can only delete what it delivered itself.**
- The kinds are an open list (`src/registry.js`). A HealthKit identifier or a new `snake_case` code that is not in the list is stored too, and registered with `known = 0`.

## What a source can send

`POST /ingest/<send-key>` (or `/ingest` with `Authorization: Bearer <send-key>`, the only way once links with a key in them are turned off), JSON. Every part is optional. Sending the same thing again is safe.

```json
{
  "samples": [
    { "metric": "heart_rate", "start": "2026-12-04T08:00:00+01:00", "value": 61,
      "id": "uuid-from-the-source", "source": "Apple Watch of L",
      "device": { "type": "watch", "model": "Watch7,5", "manufacturer": "Apple Inc.", "software": "27.1" },
      "app": "com.apple.health" },
    { "type": "HKQuantityTypeIdentifierOxygenSaturation", "start": "...", "value": 97, "unit": "%" },
    { "metric": "grip_strength", "start": "...", "value": 48, "unit": "kg", "agg": "max" }
  ],
  "workouts": [
    { "type": "Running", "start": "...", "end": "...", "id": "...", "energy_kcal": 412, "distance_m": 7100,
      "avg_hr": 151, "max_hr": 174, "details": { "indoor": false } }
  ],
  "events": [
    { "category": "sleep", "type": "main", "start": "...", "end": "...", "id": "...", "final": false,
      "details": { "minutes_asleep": 401 } }
  ],
  "daily":  [ { "day": "2026-12-04", "metric": "steps", "value": 10120, "source": "Charge 6" } ],
  "scores": [ { "day": "2026-12-04", "category": "readiness", "value": 71, "qualifier": "good", "components": {} } ],
  "deleted": [ "uuid-of-a-record-the-source-removed" ]
}
```

- `metric` / `type`: a code from `metric_types`, a HealthKit identifier, or a new `snake_case` code.
- `start`, `end`: ISO 8601 with offset. `end` defaults to `start`. A reading spans at most two days.
- `unit`: send values in the unit of the kind. A different unit is stored with the reading, not converted (the pillar metrics convert the common ones).
- `id`: the source's own id. Needed for `deleted` to work.
- `deleted`: removes samples, workouts and events with these ids, but only those this provider delivered.

Optional headers describe the delivery and end up in `sync_runs`: `X-Hale-Sync-Type` (`live`, `historical`, `import`, `fetch`), `X-Hale-Sync-Cause` (what started it), `X-Hale-Sync-Session` (one id for all requests of one sync).

The body may be gzipped, with `Content-Encoding: gzip`. A server that takes it says so in its answer to pairing and to every send: `Accept-Encoding: gzip`. A body is at most 32 MB, before and after unpacking.

A server that has too much to store answers `503` with `Retry-After`: the number of seconds to wait before sending the same request again. Nothing of it was stored. Sending a request twice is always safe.

The reply: `{ ok, received: { <kind>: n }, deleted?, skipped?, warnings: [], message }`. `skipped` is `{ count, from, to, reason }`: readings for day values that retention has frozen (see Removing data) are counted there and not stored; `from` and `to` are the first and last day they were for.

Two providers can send the same workout (same start and type). The one that delivered it first stays its owner: only that provider updates or deletes it, and another may only add details when the owner sent none. Forgetting the owner removes the workout even if another source also sent it; replaying that other source brings it back.

A source that stops for good says so with `DELETE /api/token` and its own key: the key stops working and the delivery log records a disconnect, so "disconnected" can be told from "gone quiet".

By default, Olna keeps deliveries from the phone and send links and fetches from Fitbit in `raw`. You can [turn this off and remove existing copies](#removing-data). A manual import doesn’t store the original file in `raw`.

## Agents that signed in

A grant's `scope` says what the agent may read. `read` is everything, now and any area added later; that is what every grant from before areas has. Otherwise it is one `read:<area>` per area, separated by spaces, for example `read:briefing read:sleep read:workouts`. The areas are `briefing`, `profile`, `sleep`, `workouts`, `readings`, `events` and `sources` (`src/permissions.js`, and the README under "What an agent may read"). The person ticks them on the consent screen, and can change them under Connections, with `node hale allow` or `PUT /api/oauth/grants/:id`. The agent's tokens carry no copy of their own: every request reads the grant, so a change counts from the next request. A grant can write two things: `write:memory`, memories and the text of the profile, and `write:settings`, the targets, birth year and maximum heart rate. A grant from before they existed has neither; on the consent screen `write:memory` is ticked for a new agent and `write:settings` never is. When the agent calls a tool that needs a scope it lacks and the person has not refused (`declined`), it is challenged to sign in again for it (step-up); the consent screen then shows only what is new and adds it to the same grant. The scope has no field for a particular question, patient representative or care task. Neither a response size limit nor the end of a chat narrows it.

`last_used` records activity on the connection. What the agent read is in `access_log` (see below).

A grant is one agent that one person approved. It lives in that person's own file, in `oauth_grants`, with its tokens as hashes in `oauth_tokens`, so removing a person or their account removes their grants with the file. An access token works for an hour and a refresh token for sixty days. A refresh token that was traded in stays in the table, marked `spent`, until its time is over: that is how a second use is noticed, and a second use deletes the grant and all its tokens. Tokens past their time are deleted when the person's grants are next touched, and a grant without a usable token goes with them. On a server with several people each token hash is also in `token_index` (see below), with its end time, so a request finds the right file; the row leaves the index when the token does. Clients that registered themselves are not a person's: they are in `oauth_clients` (`client_id`, `name`, `redirect_uris`, `created`, `approved`), in `data/system.db` when the server has several people and in `data/hale.db` otherwise. A client that is a metadata document is not stored at all; it is fetched and remembered in memory. Authorization codes are never written to disk: they live in memory for sixty seconds, as hashes.

## Several people

Who is on the server is kept apart from anyone's data, in `data/system.db`:

| Table | What it holds |
| --- | --- |
| `users` | `id` (never used twice), `slug` (the folder under `users/`), `name`, `role` (`admin` or `member`), `key_hash` (SHA-256 of a member's key; empty for the admin, whose key is `OWNER_KEY`), `created`, `removed`, `consent_at` and `consent_version` (when this person agreed to the storing of their health data, and the `Version:` line of `docs/privacy.md` at that moment), `email` (where this person is reached about their account; asked of everyone on a hosted server, optional elsewhere) |
| `passkeys` | one row for each passkey of a person: `user_id`, `credential` (the id the device gave it), `public_key` (the public half, as SPKI; the private half stays on the device), `algorithm`, `count` (the device's counter, where it keeps one), `name` (the kind of device, from the browser), `created`, `last_used`. At most ten for a person |
| `invitations` | `code_hash`, `created`, `expires` (seven days later), `used_by`, `used_at` |
| `token_index` | `hash` of an agent key, send key, pairing code or OAuth token, and the `user_id` it belongs to. It only says which file to look in; whether a key or token is valid is decided by the `tokens` and `oauth_tokens` tables in that person's own file |
| `oauth_clients` | OAuth clients that registered themselves. Known to the server, not to one person; a client gives no access until a person approves it. `address` is where it registered from (an IPv6 address as its /64), for the limit per address |
| `meta` | the secret that members' sessions are signed with. It is not made from `OWNER_KEY`, so the admin's key cannot make a member's session |

How a request finds its database: a session cookie names the person; an agent key, send key, pairing code or OAuth token is looked up in `token_index` and then checked in that person's file. The request is answered from that one file. No address takes a person's id or name to read data. The only thing the server reads from a member's file for someone else is the time of the last delivery, for the admin's list of people.

Removing a person (`DELETE /api/admin/users` by the admin, `DELETE /api/account` by the person) deletes their folder and their rows in `token_index`, and empties the name, e-mail address and key hash in `users`, and removes their rows in `passkeys`. The row itself stays so the id is not handed out again; it keeps the dates the person joined, agreed and was removed. The folder holds the database, its `-wal` and `-shm` files and any copy from before an upgrade, and all of it goes. Keys made on an install from before this version are put in `token_index` at the first start; nothing else is migrated. The same happens at every start for keys and OAuth tokens that are in a file but not in the index, which is what makes a file put back from a backup work again.

A member who lost their key gets a reset code from the admin (`POST /api/admin/users/reset`), kept as a hash in `key_resets` for 24 hours. Redeeming it (`POST /api/reset`) replaces the `key_hash` in `users` with that of a key the server makes and shows once. Sessions are signed over that hash, so the old ones end with it. Every replacement gets a row in `key_changes` (when, and `reset` or `self`), which the member sees in `/api/me`. A member changes their own key with `POST /api/account/key`. Both take `end_agents`: when true, the rows in `tokens`, `oauth_grants` and `oauth_tokens` in the member's file are removed, with their entries in `token_index`, and the answer has `ended: { keys, agents }`. It is true for a reset unless `false` is sent, and false for a member's own change unless `true` is sent.

**The limit.** This separates accounts from each other, the admin's included. It does not protect against whoever runs the server: the files in `data/` are ordinary SQLite files, readable by anyone with access to the disk or to a copy of it, and the master key next to them opens the stored provider sign-ins.

`node hale backup` copies the database of the person who asks. A backup of everyone is a copy of the data folder.

## Getting everything out

An export is for reading the history without Olna. A backup is for restoring the database. Neither file is encrypted by these commands.

- `node hale export [file] [--raw]` or `GET /api/export[?raw=1]` returns gzipped JSON lines, `{"table": ..., "row": ...}`. Keys and credentials are left out. The log of what agents read (`access_log`), the memories and the earlier texts of the profile are in it. Original deliveries are included only on request and can contain readings later deleted at the source.
- `node hale backup [file]` or `GET /api/backup`: a consistent copy of the database file. To restore, put it in the data folder as `hale.db`.
- `node hale erase --yes`: removes all health data, the raw payloads, the delivery log, the written profile, its earlier texts and the memories included; the full-text index is rebuilt empty. The copy from before an upgrade goes with it. Targets, the birth year and maximum heart rate (the setting `profile`), keys, connections and the log of what agents read stay; removing the account takes those.

## Measured asleep

`resting_hr`, `hrv`, `hrv_rmssd`, `respiratory_rate`, `spo2` and `wrist_temperature` have a day value from the night that ended on that day: the average of the readings taken while asleep in its main block, from one source. `resting_hr` is worked out from `heart_rate`, at least five readings. Awake periods, naps and the rest of the day do not count, and a night that was only recorded as time in bed is no night. Such a value has `night` = 1 in `daily`.

A day without a night keeps the average of its own readings, with `night` = 0. When there are 14 or more nights within 60 days of it, such a day is left out of tables, charts and the briefing, because a value measured awake would read as a bad night. With fewer nights every day stays, and last night has no usual range yet. Its readings are still there in a bucket of an hour or shorter. Values of nights that were stored before schema 5 are worked out once after the upgrade; frozen ones stay as they are.

## Strain and cardio load

`strain` and `cardio_load` are kinds of readings to `get_metrics` and `/api/metrics`, one value a day, and are not stored. They are worked out in `load.js` from `heart_minutes`, the resting heart rate (the average of the 60 days up to that day, 60 bpm for someone without one) and the maximum heart rate, so a new maximum or an older night counts for every day at once. Without a maximum heart rate or a birth year there are none.

`heart_minutes` is counted from the heart rate of one source a day. Between two readings at most ten minutes apart the heart rate is taken to go from the one to the other; a longer gap counts for nothing. Days from before this table existed are counted once in the background after the upgrade, the newest first. Removing old detail keeps the row and makes it final.

A minute at `x`, the share of the way from resting to maximum, is worth `x (0.64 e^(1.92x) + 0.86 e^(1.67x)) / 2` points from `x` = 0.3 up, and nothing below. `cardio_load` is the sum of a day. `strain` is `100 ln(1 + load/15) / ln(1 + full/15)`, where `full` is three hours at `x` = 0.8. A minute above the maximum counts as one at the maximum.

## Naps

`sleep_min` is all sleep that counts towards a day, a nap included; the briefing takes its 7-day average from it. `sleep_night_min` is the same without the naps: the number of last night (`night_min` in `/api/sleep`). `sleep_nap_min` tells the nap apart: blocks of sleep other than the main one that lie between 09:00 and 20:00 local time and are shorter than three hours. A day without a nap has no `sleep_nap_min` at all. A nap counts on the calendar day it was taken. Sleep that starts after 18:00 counts towards the `sleep_min` of the next day, and that has not changed: a nap between 18:00 and 20:00 is in the `sleep_nap_min` of its own day and in the `sleep_min` of the day after. `get_sleep` and `/api/sleep` show it as `nap_min`; `get_metrics` gives it when asked for by name.

`sleep_core_min` is the sleep a source staged as core (light). Sleep it did not stage (`asleep`, or only `in bed`) is in `sleep_min` and in no stage, so the stages can add up to less than the total. Like the nap it is in no default table: `/api/sleep` shows it as `core_min`, and `get_metrics` gives it when asked for by name. A night frozen before this value existed has none, and `core_min` is null there.

`/api/sleep` gives `onset` and `wake` as local clock times and `onset_at` and `wake_at` as the same moments with their date (`YYYY-MM-DD HH:MM`, local time).

## Workouts in detail

A source sends a session as a start, an end and a few totals. From the `heart_rate` readings inside that time Olna works out the average and maximum (the source's own `avg_hr` and `max_hr` count when it sent them), the minutes in the moderate zone (64 to 77% of maximum heart rate) and the vigorous zone (77% or more), and a curve of at most 60 points. The zones need a maximum heart rate (`node hale profile`); without one they are left out. Nothing of this is stored: it is worked out when asked for (`get_workouts` with `details`, `/api/workouts/detail`), so it follows the profile and the readings. `get_workouts` with `summary` and `/api/workouts/stats` add up a period per type.

## Meals and the menstrual cycle

Both are `events`. The iPhone app sends a food entry that Apple Health groups as category `meal`, with the nutrients it holds in `details` (`dietary_protein_g`, `dietary_energy_consumed_kcal`, ...; the unit is the end of the name). The nutrients also arrive as readings of their own, which is what day totals are made of; the event says which belonged to one meal. Entries of the cycle log arrive as category `menstrual_cycle`: `type` is the kind (`menstrual_flow`, `intermenstrual_bleeding`, `ovulation_test_result`, `cervical_mucus_quality`, `contraceptive`, `pregnancy`, `lactation`, `pregnancy_test_result`, `progesterone_test_result` and the four cycle deviations Apple Health reports), `details` holds the `value` as Apple Health stores it, a `label` for it, and `cycle_start` on the first day of a period. `get_events` and `/api/events` read them. `/api/events` holds at most 500 events and 256 KB of details in one answer, `get_events` what fits in a conversation. When the details would pass that, those larger than 4 KB are cut to their first 1000 characters (`{ "cut": true, "bytes": ..., "starts_with": ... }`) and after that the oldest events are left out; `capped`, `details_cut` and `note` say so. An answer that fits is never cut, so a shorter range gives the details whole.

## Finding readings by id

`samples_external` is the index on `external_id`, used to find readings a source says it removed. The ids are random, which makes this index expensive to keep up to date while years of history come in: on an archive of a million readings it took more than half of the time of a send. A new database therefore starts without it, and so does one after all health data was removed. Removals then read through the table (0.1 to 0.5 seconds for a million readings). The daily round builds the index once no history or import has come in for a day. A database that already has it keeps it.

The header of the file (`PRAGMA user_version`) holds a number made from the tables and the built-in kinds of readings of the version that prepared it. A server that finds its own number there opens the file without writing to it.

## Removing data

Every database, `system.db` included, is opened with `PRAGMA secure_delete = ON`: a removed row is overwritten with zeros in the file. After every removal the write-ahead log next to the file is folded in and emptied (`wal_checkpoint(TRUNCATE)`), so the removed rows are not left there either: after deleting all health data, forgetting a source, a retention run, a delivery that deletes records, removing stored payloads, disconnecting Fitbit, and in `system.db` after removing a person, an invitation, a reset code, a session or a key. A download that is still reading holds this up; the server tries again until the download is done, for at most ten minutes, then writes a warning to the log, and `GET /api/health` says so (`removal`, and a line in `problems`). Before an upgrade changes a database, a copy is put next to it as `hale.db.before-upgrade`, and the database records the time (`upgraded_at` in `settings`). The server removes that copy once both that time and the date on the file are 14 days old (at the daily round and whenever the database is opened), and `GET /api/health` reports it as `upgrade_copy` (`bytes`, `made`, `remove_after`) while it exists.

A stored payload keeps every record as it was sent, also one that the source deleted later (see `raw` above). `PUT /api/raw-storage` with `{ "enabled": false, "remove": true }` removes all stored payloads at once and keeps the readings; the delivery log stays, without its pointers to the payloads, and nothing can be replayed after that. *Settings › Keep original payloads › Turn off* offers the same. Without `remove` it only stops new payloads from being kept.

On an install of one person without `system.db`, the record of consent is the setting `consent` (`{ at, version }`) in that person's own file.

- `node hale retention <days> --yes` sets how long the detail is kept; `forever` keeps everything, which is the default. A number of days has to be confirmed, because what it removes does not come back: `--yes` on the command line, `"confirm": true` with `PUT /api/retention`. A number that was saved without that (by a version that removed nothing) is not acted on; `node hale retention`, `node hale health` and `retention_confirmed` in `/api/status` say so. Once a day (and at `node hale retention --apply`, or `POST /api/retention/apply`) readings, workouts, events, provider day values and scores of days older than that are removed, and delivery log rows and stored payloads that arrived longer ago. **The day values in `daily` are kept**: they are the long-term summary, and what trends are read from. `node hale health` (`retention` in its JSON) says when it last ran and what it removed. The file does not shrink; the room is used again.
  A day value whose detail a run removes is **frozen**. Freezing is per day value (a day and a metric), not per date. The table `frozen_daily` (`day`, `metric`) lists them. A frozen value can no longer be worked out, so it is never computed again, overwritten or removed: not by a late reading, a replay, a changed priority or profile, or a job that runs at the same time. A reading that a source sends for a frozen day value, or that a replay reads again, is not stored. It is counted as `skipped` in the reply, in the `skipped` column of `sync_runs`, and in `retention.skipped_records` of `node hale health` (the last 7 days, a count and not a problem). The import page says how many measurements were not stored. Active minutes that are frozen keep the heart rate zones they were counted with, also when the profile is cleared.
  Everything else behaves as if retention did not exist. An old day without a frozen value takes readings and gets its day values like any other day: history imported later, or a phone that was offline longer than the retention period, loses nothing. Workouts, events and provider values for old days are always stored. While retention is on, the next run removes that detail again and freezes the day values it gave. Setting retention to `forever` freezes nothing new; values that are already frozen stay frozen, because their detail is gone. `node hale erase --yes` removes the day values and the list of frozen ones. An install from before schema 4 is carried over once: the day values before its last run date that have no readings left are marked frozen.
- `node hale forget <provider> --yes` (`DELETE /api/sources/data` with `{ "provider": ..., "source_id"?: ... }`) removes everything one provider delivered, or one device of it: readings, workouts, events, provider values, its row in `sources`, and for a whole provider its stored payloads and delivery log. The day values those readings fed are worked out again from the other sources. Frozen day values are the exception: they may still include what the source measured and stay as they are, and the answer says how many days that is at most (`frozen_days`). The provider's connection and send link are left alone. A workout is stored once, under the provider that sent it first, so forgetting that provider removes it even when another provider sent the same session. The answer says how many workouts went (`removed.workouts`, and `workouts` as a sentence); the session comes back when the other provider sends it again.
