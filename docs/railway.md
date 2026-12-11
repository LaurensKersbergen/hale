# Running Hale on Railway

One service, one volume. `railway.json` in this repository sets the build, the health check and the restart policy, so there is little to click.

## Set up

1. **New project** › *Deploy from GitHub repo* › this repository.
2. **Branch**: in the service settings, under *Source*, set the branch to `release`. Hale then deploys when you release a version, not every time something is merged. See [Releasing](#releasing).
3. **Region**: pick an EU region in the service settings, before the first deploy.
4. **Volume**: right-click the service › *Attach volume*, mount path `/data`. Without one the deploy fails and its log says why: nothing Hale stores would survive the next deploy.
5. **Variable**: `OWNER_KEY`, a random value of 32 characters or more (`node hale rotate` prints one). It is your sign-in key. A short one or a placeholder stops the start. `TRUST_PROXY` needs no setting on Railway: see [Behind Railway's proxy](#behind-railways-proxy-trust_proxy).
6. **Networking** › *Generate domain*. Hale picks the address up from `RAILWAY_PUBLIC_DOMAIN`. If you use a domain of your own, set `PUBLIC_URL` to it, for example `https://hale.example.com`. Hale needs one of the two: without a public address agents cannot sign in, and the log says so at start.
7. Open the address, sign in with `OWNER_KEY`, pair the phone.

Two things you do not have to set:

- `RAILWAY_RUN_UID`. Railway mounts a volume as root. Hale starts as root, gives `/data` to the user `node` and continues as that user, so it does not keep root's rights.
- `MASTER_KEY`. It is generated on the volume at first start. Set it as a variable only if you prefer to hold it yourself.

From your own computer, every command works against the server:

```bash
export HALE_URL=https://<your-service>.up.railway.app OWNER_KEY=<your key>
node hale status
node hale health      # version, disk, deliveries, and what needs attention
```

## Behind Railway's proxy: `TRUST_PROXY`

Railway puts a proxy in front of the service, so every request reaches Hale from the proxy's address. Wrong sign-in keys, invitation codes and pairing codes are counted per address. An address that is over its limit is refused for 15 minutes, with the right key too. Without help, everyone would share one count, and eight wrong keys from a stranger would lock you out as well.

So on Railway Hale trusts the proxy by default: it takes the caller's address from the last entry of `X-Forwarded-For`, which is the one the proxy wrote, and believes `X-Forwarded-Proto`. You do not have to set anything. `TRUST_PROXY=0` turns it off. On any other host the header is ignored unless you set `TRUST_PROXY=1`. Set that only when a proxy really is in front: on a server that is reached directly, anyone can write that header and pick a fresh address for every guess. Either way no more than a hundred wrong keys are accepted in 15 minutes in total. That total only refuses wrong keys: the right key still signs in from an address that is under its own limit.

## Releasing

Merging to `main` changes nothing that runs. A version goes live when you tag it:

```bash
npm version minor          # or patch, or major: sets the version and makes the tag
git push --follow-tags
```

The *Release* workflow tests the tag once more, builds the Docker image and starts it the way Railway does, and only then moves the `release` branch. Railway sees that branch move and deploys. `https://<your-service>.up.railway.app/healthz` says which version runs.

When a new version changes the database, Hale first puts a copy next to it as `/data/hale.db.before-upgrade`. To go back: restore that copy as `/data/hale.db` and tag the previous code as a new version. The copy needs as much room as the database, so `node hale health` warns when the disk is 85% full.

The copy is kept for 14 days and then removed by the server, because it holds everything from before the upgrade, also what a person has removed since. `node hale health` and `GET /api/health` show it (`upgrade_copy`, with the day it goes) for as long as it exists. Going back is possible in those 14 days; take the copy off the volume first if you want it longer. Deleting all health data removes the copy at once, and removing a person removes theirs.

## Keeping an eye on it

- `node hale health` shows the version, the disk, the database, each source's last delivery and any background work, and lists what needs attention. It ends with status 1 when something does, so a script can act on it. The nightly backup script runs it for you.
- `node hale runs` is the log of deliveries.
- The server's own log goes to Railway. Set `LOG_FORMAT=json` for one JSON object per line, and `ACCESS_LOG=all` to log every request (the default logs requests slower than two seconds). The log never holds keys or health values.
- A fetch that fails is tried again after 5, 15 and 45 minutes before the hourly rhythm resumes.

## Backups

Volume backups are not part of Railway's Hobby plan, so the copy has to leave Railway some other way. `scripts/backup.sh` pulls a consistent copy of the database to the computer it runs on and keeps the last thirty:

```bash
HALE_URL=https://<your-service>.up.railway.app OWNER_KEY=<your key> scripts/backup.sh ~/hale-backups
```

The script copies the database of the key it is given, so with `OWNER_KEY` that is the admin's. On a server with several people each person takes their own copy with their own key (`HALE_KEY`); there is no way to pull someone else's over the network. A copy of everyone is a copy of the volume.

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

The script also asks the server how it is doing and ends with status 2 when something needs attention, after saving the copy.

To restore: upload a copy to the volume as `/data/hale.db` (`railway volume files upload`) and redeploy.

## Replacing the keys

Variables on a host can leak. `node hale rotate` prints fresh keys and the order to put them in place: the old master key moves to `MASTER_KEY_PREVIOUS` for one start, so stored credentials are re-encrypted. Add `--tokens` to disconnect every agent and source as well.

## Limits to know

- A volume on the Hobby plan is 5 GB. Raw payloads are stored gzipped; `node hale status --json` shows how much they take (`archive.raw_bytes`). Raw storage can be turned off with `PUT /api/raw-storage {"enabled": false}`.
- A service with a volume runs as one instance, and a volume belongs to one service. That is why fetching from providers runs inside Hale and not as a separate cron service. Long work, such as counting years of heart rate again, runs in slices between requests so the server keeps answering.
- Moving away is copying one file: take a backup, start the same image anywhere with that file at `/data/hale.db`.
