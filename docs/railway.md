# Running Hale on Railway

One service, one volume. `railway.json` in this repository sets the build, the health check and the restart policy, so there is little to click.

## Set up

1. **New project** › *Deploy from GitHub repo* › this repository.
2. **Region**: pick an EU region in the service settings, before the first deploy.
3. **Volume**: right-click the service › *Attach volume*, mount path `/data`. Without a volume everything is lost at the next deploy; Hale warns about that in the log.
4. **Variables** on the service:

   | Variable | Value |
   | --- | --- |
   | `OWNER_KEY` | a random value, 32 characters or more (`node hale rotate` prints one). Your sign-in key |
   | `MASTER_KEY` | another random value. Encrypts the credentials Hale stores for providers |
   | `RAILWAY_RUN_UID` | `0`. Railway mounts volumes as root, and the image runs as a non-root user |

5. **Networking** › *Generate domain*. Hale picks the address up from `RAILWAY_PUBLIC_DOMAIN`; set `PUBLIC_URL` only for a domain of your own.
6. Open the address, sign in with `OWNER_KEY`, pair the phone.

From your own computer, every command works against the server:

```bash
export HALE_URL=https://<your-service>.up.railway.app OWNER_KEY=<your key>
node hale status
```

## Backups

Volume backups are not part of Railway's Hobby plan, so the copy has to leave Railway some other way. `scripts/backup.sh` pulls a consistent copy of the database to the computer it runs on and keeps the last thirty:

```bash
HALE_URL=https://<your-service>.up.railway.app OWNER_KEY=<your key> scripts/backup.sh ~/hale-backups
```

Set `BACKUP_PASSPHRASE` to have each copy encrypted before it is written. To run it every night on a Mac, save this as `~/Library/LaunchAgents/dev.hale.backup.plist` (with your own paths and keys) and run `launchctl load` on it:

```xml
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>dev.hale.backup</string>
  <key>ProgramArguments</key><array>
    <string>/path/to/hale/scripts/backup.sh</string><string>/Users/you/hale-backups</string>
  </array>
  <key>EnvironmentVariables</key><dict>
    <key>HALE_URL</key><string>https://your-service.up.railway.app</string>
    <key>OWNER_KEY</key><string>your key</string>
    <key>PATH</key><string>/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin</string>
  </dict>
  <key>StartCalendarInterval</key><dict><key>Hour</key><integer>3</integer><key>Minute</key><integer>30</integer></dict>
</dict></plist>
```

To restore: upload a copy to the volume as `/data/hale.db` (`railway volume files upload`) and redeploy.

## Replacing the keys

Variables on a host can leak. `node hale rotate` prints fresh keys and the order to put them in place: the old master key moves to `MASTER_KEY_PREVIOUS` for one start, so stored credentials are re-encrypted. Add `--tokens` to disconnect every agent and source as well.

## Limits to know

- A volume on the Hobby plan is 5 GB. Raw payloads are stored gzipped; `node hale status --json` shows how much they take (`archive.raw_bytes`). Raw storage can be turned off with `PUT /api/raw-storage {"enabled": false}`.
- A service with a volume runs as one instance, and a volume belongs to one service. That is why fetching from providers runs inside Hale and not as a separate cron service.
- Moving away is copying one file: take a backup, start the same image anywhere with that file at `/data/hale.db`.
