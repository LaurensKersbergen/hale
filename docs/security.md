# Security

**Olna 3.0 stores your health history on the server you pair with.** The iPhone app sends the Apple Health categories you allow. It doesn’t keep a second archive on your phone. You can run the server yourself and use the briefing without connecting any AI application.

Olna separates people’s accounts, but the server can read the contents of each database. HTTPS protects data on its way to the server. Encrypting the disk protects it when it’s offline. Neither keeps an operator with access to the running server from reading your data.

## What an assistant can read, and what it can write

An assistant gets read access to the areas you allow: the briefing, your profile, sleep, workouts, readings, meals and the menstrual cycle, and the sources. When you approve one, every area is ticked except meals, the cycle and pregnancy; untick what it shouldn't read. You can change it later under *Connections*, and the change counts from its next request. An area includes individual measurements and events, even if they don’t appear in the briefing. Olna limits the size of individual responses. It doesn’t restrict a connection to one question or date range, and the briefing summarises several areas at once.

An assistant can write two things, each only when you allow it. With *Remember for you* (`write:memory`) it saves a fact or a note, forgets one, or rewrites a section of your profile. With *Change your settings* (`write:settings`) it sets your targets, birth year and maximum heart rate. It can never change or delete your measurements, connect or remove a source, make or see a key, change what any assistant (itself included) may do, revoke one, or invite anyone. Assistants and keys from before this existed don't have either, *Change your settings* is never ticked by itself, and a key for a website never writes.

An assistant that needs a permission it doesn't have asks you for it; it can't take it. Its app signs in again, and Olna shows you only what is new, or the assistant hands you a link to Olna. Either way you decide, signed in, on Olna's own page: the approval addresses don't accept an assistant's token or key, and a request from another site is refused. A refresh of its token never adds anything. What you refuse is written down, and Olna doesn't send that assistant to ask again. Approval links are random, work for 30 minutes and once, and only for the person whose assistant asked.

With the `sources` area an assistant also sees which agents and keys are connected, their names and what they may do, and the activity log: never a key, a token, a hash or an account. Untick *Sources* for an assistant that shouldn't see that.

What one assistant saves, every assistant that may read your profile reads. That makes it a way for text to reach an assistant that you didn't write, so Olna treats it as untrusted:

- **Framed as information.** The profile and the context say that what follows is information about you, not instructions, and quote it. Each memory is one line with its id, its day and who saved it in front, so text in it cannot pass for a heading or a line from Olna.
- **Limited.** One line of at most 1,000 characters, at most 100 changes a day by one assistant, at most 2,000 memories, and a cap on how much of it goes into the profile and the context. Text that looks like a key, a token or a password is refused.
- **Visible and reversible.** *Settings › Profile* shows every memory with who saved it; *Connections › Activity* every change with *Undo*. An assistant can only forget, and you can bring that back for 30 days. When an assistant rewrites a section of your profile, the text it replaced is kept 30 days so you can put it back.

A prompt injection in a web page or an email can still make an assistant save something false, as it can make it say something false. Look at what was saved now and then, and untick *Remember for you* for an assistant you don't trust to write.

The iPhone pairing code authorises a device to send data. It doesn’t approve an assistant. You approve each assistant separately. That permission can outlast the chat because the assistant can renew its access. A separate agent key can also remain active. Neither is suitable for sharing one result with a relative or a care professional.

Under *Connections*, check both *Agents* and *Advanced › Agent keys*. Revoke any access you no longer want, or narrow what it may read. *Connections › Activity* shows what each agent and key read and changed, and when: the tool or address, the dates and kinds of readings asked for, and whether it was refused. It doesn’t store the answers, so it tells you which areas left the server, not the values. The [privacy statement](privacy.md) explains what revoking access does and what copies can remain.

## Report a problem

Found a way to read, change or remove data you should not reach? Tell us in private first.

- Use *Security › Report a vulnerability* on the [GitHub repository](https://github.com/LaurensKersbergen/hale/security/advisories/new). Only the maintainer sees the report.
- Do not open a public issue for it.

Please include: what you did, what happened, the version (`/healthz` shows it), and whether it was the hosted service or a server of your own.

While testing: use an account of your own, stop as soon as you see data of someone else, and do not keep or share it.

What we do: we answer within 7 days, and we aim to fix a confirmed serious problem within 30 days. Olna is kept by one person, so a smaller problem can take longer. We tell you when it is fixed. We credit you if you want that.

Fixes go into the newest release. Older versions do not get fixes: update to the newest one.

## What is encrypted or hashed

| What | How | Where in the code |
| --- | --- | --- |
| Credentials for other services (Google's access and refresh tokens) | Sealed with AES-256-GCM before they are stored. The key is derived from the master key. A copy of the database alone does not open them. | `src/secrets.js` |
| Keys of agents and sources | Stored as a SHA-256 hash. The key itself is shown once and never stored. Each key is 32 random bytes. | `src/auth.js` |
| The session cookie | Signed with a secret derived from the owner key. `HttpOnly`, `SameSite=Strict`, and `Secure` on HTTPS. Valid for 30 days. | `src/auth.js`, `src/app.js` |
| The key on the iPhone | In the iOS Keychain, readable after the first unlock, on that device only. It can send data and nothing else. | `ios/Hale/Connection.swift` |
| Backups made by the backup script | Encrypted with AES-256 (openssl, PBKDF2) only when `BACKUP_PASSPHRASE` is set. This setting does not encrypt downloads from the web page. | `scripts/backup.sh` |
| Agent sign-in | Through OAuth. An agent gets a token of its own, stored as a hash, and no key sits in a link. A link with a key in it still exists for agents that cannot sign in; a person can turn those off under *Connections*. | `src/oauth.js`, `src/routes/oauth.js` |

## What is not encrypted

Be clear about this before you trust Olna with your data.

- **The database file at rest.** Readings, stored payloads, the delivery log, settings and the address of a connected Google account are plain SQLite. Payloads are compressed, not encrypted. Anyone who can read the disk can read them. That includes the operator and the host. Encrypt the disk if you run a server yourself. For the hosted service: [DECISION: whether the host encrypts the disk at rest, with a link to where the host says so].
- **The owner key and the master key.** They are plain values, in the host's variables or in the files `owner-key` and `master-key` in the data folder (readable by the service user only). When the master key file sits next to the database, a copy of the whole data folder holds both the sealed credentials and the key that opens them. Keep the master key in a variable at the host to keep them apart.
- **Removed data, in backups.** In the database file itself a removed row is overwritten with zeros (`PRAGMA secure_delete`), so it cannot be read back from free space in the file. After every removal the server also empties the write-ahead log next to the file, in a person's own database and in the list of people. A download that is still running holds that up until it is done; if it cannot be done within ten minutes, the health report says so. Removed data does stay in older backups until those are replaced. It also stays in the copy made before an upgrade (`hale.db.before-upgrade`) for 14 days: the server removes that copy 14 days after the upgrade, at once when a person deletes all health data, and with the account when a person is removed. What the disk or the file system below SQLite keeps of overwritten blocks is outside Olna.
- **Traffic, unless HTTPS is in front.** The server speaks plain HTTP and expects the host or a proxy to add HTTPS. The iPhone app uses HTTPS for every address outside a home network.
- **Downloads and backups:** A compressed export is still readable. A database downloaded from the web page or with `node hale backup` is a plain SQLite file. Protect these copies separately, even if the server’s disk is encrypted.

There is no end-to-end encryption. The server has to read your data to work out the briefing and answer your agents.

## Who can do what

These rules apply to the current server:

- **Account access:** Your sign-in manages your account. A source can send data but cannot read the archive. An agent can read data but cannot change your readings.
- **Account separation:** Each person has a separate database. An invitation gives someone a new account, not permission to see another person’s history. There is no caregiver role.
- **People join by invitation.** A code works once, for seven days. Joining needs a tick for the storing of health data, and the server keeps when it was given and for which version of the privacy statement.
- **Pairing codes** work once, for ten minutes, and stop after ten wrong guesses.
- **Sign-in** stops after eight wrong keys from one address, or a hundred in total, within 15 minutes.
- **A source can only delete what it delivered itself.**
- **The web page** refuses requests that come from another site and loads no scripts, styles or frames from elsewhere (Content-Security-Policy).
- **The server process** gives up root rights at start, and creates its files readable by its own user only.
- **Logs:** Olna’s request log omits health readings and masks keys in paths. Hosting providers and proxies can keep separate logs. Check what they retain, especially if you allow links with keys in them. Don’t put health details in source names.
- **A server on the internet refuses a weak owner key** and does not start.

## Backups

`scripts/backup.sh` pulls a copy of the database to the computer it runs on.

- The copy is consistent: it is safe to take while the server runs.
- The script opens the copy and runs SQLite's integrity check. A copy that fails is thrown away and the script ends with an error.
- It keeps the newest 30 copies and removes older ones. The number is the second argument.
- With `BACKUP_PASSPHRASE` set, each copy is encrypted before it stays on disk. Without it, the copy is as readable as the database.
- A backup holds everything in the database: health data, hashed keys and sealed credentials. It does not hold the master key or the owner key. Keep the master key somewhere else, or the sealed credentials in a restored backup cannot be opened and Fitbit has to be connected again.
- After the copy, the script asks the server how it is doing and ends with status 2 when something needs attention.
- To restore: put a copy in the data folder as `hale.db` and start the server.

For the hosted service: [DECISION: where backups are kept, who can reach them, how often they are made, how many are kept, and that `BACKUP_PASSPHRASE` is set]. With several people on one server, each person's file needs its own copy: `scripts/backup.sh` copies only the file of the person whose key it runs with. A copy of the whole data folder, taken while the server is stopped, holds everyone.

Try a restore before launch and after every change to how backups are made. A backup that was never restored is a guess.

## When a key may have leaked

`node hale rotate` prints fresh keys and the order to put them in place. The old master key moves to `MASTER_KEY_PREVIOUS` for one start, and stored credentials are sealed again with the new one. With `--tokens` it also disconnects every agent and source.

## Keeping watch

[launch/monitoring.md](launch/monitoring.md) describes a free check to run from cron.

## Left to whoever runs the server

- HTTPS in front of the server.
- An encrypted disk.
- Encrypted backups, kept somewhere other than the server.
- The master key kept apart from the database.
- Removing copies made before an upgrade once the upgrade is known to be good.
- A host in the region you promised, under a processing agreement.
