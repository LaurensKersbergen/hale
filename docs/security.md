# Security

How to report a problem, what Hale protects and how, and what it leaves to whoever runs the server. Written from the code of version 3.0.

## Report a problem

Found a way to read, change or remove data you should not reach? Tell us in private first.

- Write to [DECISION: security contact address].
- Or use *Security › Report a vulnerability* on the GitHub repository, if the owner has turned on private reporting there. [DECISION: turn on private vulnerability reporting for the repository, or leave it off and remove this line]
- Do not open a public issue for it.

Please include: what you did, what happened, the version (`/healthz` shows it), and whether it was the hosted service or a server of your own.

While testing: use an account of your own, stop as soon as you see data of someone else, and do not keep or share it.

What we do: [DECISION: how soon a report is answered, and how soon a confirmed problem is fixed]. We tell you when it is fixed. We credit you if you want that.

Fixes go into the newest release. [DECISION: whether older versions get fixes]

## What is encrypted or hashed

| What | How | Where in the code |
| --- | --- | --- |
| Credentials for other services (Google's access and refresh tokens) | Sealed with AES-256-GCM before they are stored. The key is derived from the master key. A copy of the database alone does not open them. | `src/secrets.js` |
| Keys of agents and sources | Stored as a SHA-256 hash. The key itself is shown once and never stored. Each key is 32 random bytes. | `src/auth.js` |
| The session cookie | Signed with a secret derived from the owner key. `HttpOnly`, `SameSite=Strict`, and `Secure` on HTTPS. Valid for 30 days. | `src/auth.js`, `src/app.js` |
| The key on the iPhone | In the iOS Keychain, readable after the first unlock, on that device only. It can send data and nothing else. | `ios/Hale/Connection.swift` |
| Backups | Encrypted with AES-256 (openssl, PBKDF2) only when `BACKUP_PASSPHRASE` is set. | `scripts/backup.sh` |
| Agent sign-in | Through OAuth. An agent gets a token of its own, stored as a hash, and no key sits in a link. A link with a key in it still exists for agents that cannot sign in; a person can turn those off under *Connections*. | `src/oauth.js`, `src/routes/oauth.js` |

## What is not encrypted

Be clear about this before you trust Hale with your data.

- **The database file at rest.** Readings, stored payloads, the delivery log, settings and the address of a connected Google account are plain SQLite. Payloads are compressed, not encrypted. Anyone who can read the disk can read them. That includes the operator and the host. Encrypt the disk if you run a server yourself. For the hosted service: [DECISION: whether the host encrypts the disk at rest, with a link to where the host says so].
- **The owner key and the master key.** They are plain values, in the host's variables or in the files `owner-key` and `master-key` in the data folder (readable by the service user only). When the master key file sits next to the database, a copy of the whole data folder holds both the sealed credentials and the key that opens them. Keep the master key in a variable at the host to keep them apart.
- **Removed data, in backups.** In the database file itself a removed row is overwritten with zeros (`PRAGMA secure_delete`), so it cannot be read back from free space in the file. After every removal the server also empties the write-ahead log next to the file, in a person's own database and in the list of people. A download that is still running holds that up until it is done; if it cannot be done within ten minutes, the health report says so. Removed data does stay in older backups until those are replaced. It also stays in the copy made before an upgrade (`hale.db.before-upgrade`) for 14 days: the server removes that copy 14 days after the upgrade, at once when a person deletes all health data, and with the account when a person is removed. What the disk or the file system below SQLite keeps of overwritten blocks is outside Hale.
- **Traffic, unless HTTPS is in front.** The server speaks plain HTTP and expects the host or a proxy to add HTTPS. The iPhone app uses HTTPS for every address outside a home network.
- **Backups without a passphrase.**

There is no end-to-end encryption. The server has to read your data to work out the briefing and answer your agents.

## Who can do what

- **Three kinds of access.** A person's own sign-in manages everything in their account. A source can only send. An agent can only read. A leaked agent access cannot change anything, and a leaked send key cannot read anything.
- **One file per person.** Each person on a server has a database file of their own, and a sign-in reaches only that file.
- **People join by invitation.** A code works once, for seven days. Joining needs a tick for the storing of health data, and the server keeps when it was given and for which version of the privacy statement.
- **Pairing codes** work once, for ten minutes, and stop after ten wrong guesses.
- **Sign-in** stops after eight wrong keys from one address, or a hundred in total, within 15 minutes.
- **A source can only delete what it delivered itself.**
- **The web page** refuses requests that come from another site and loads no scripts, styles or frames from elsewhere (Content-Security-Policy).
- **The server process** gives up root rights at start, and creates its files readable by its own user only.
- **Logs** hold counts, names and durations. Keys in a path are masked. No health value is logged.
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
