# Keeping watch

Something outside the server has to notice when the server is down. `scripts/watch.sh` is that something: one shell script, free to run, on any machine that has `sh` and `curl`.

## What it checks

| With | It asks | It catches |
| --- | --- | --- |
| `HALE_URL` | `GET /healthz` | The server does not answer, answers too slowly, or answers with an error. |
| `HALE_URL` and `OWNER_KEY` | also `GET /api/health`, after signing in | The server is up but something needs attention: the disk is 85% full, a source has sent nothing for 48 hours, the last delivery of a source failed, a Fitbit connection needs a new sign-in, or a background job failed. |

`/api/health` reports counts and times only, never a health value. The line the script prints is made from that report.

With several people on one server, the key for `/api/health` is the operator's: `OWNER_KEY`, the admin's key. The admin's report covers the admin's own file, the disk and the number of people. It does not cover what happens in another person's file.

On a server started with `HOSTED=1` the report also says so while the privacy statement still has a `[DECISION: ...]` in it. The check then ends with status 2 until every decision is filled in.

## What it prints

Nothing, when all is well. One line on a problem:

```
Hale at https://hale.example.com: no answer from /healthz within 20 seconds.
Hale at https://hale.example.com: the server is up, but it refused OWNER_KEY.
Hale at https://hale.example.com: The disk is 91% full. Free up space or grow the volume before it stops accepting data.
```

| Exit status | Meaning |
| --- | --- |
| 0 | All is well. |
| 1 | The server could not be reached, answered with an error, or refused the key. |
| 2 | The server answers and reports something that needs attention. |

## Settings

All through the environment.

| Variable | Meaning |
| --- | --- |
| `HALE_URL` | The address of the server. Required. |
| `OWNER_KEY` | Optional. With it, the script also asks `/api/health`. |
| `ALERT_URL` | Optional. On a problem, the line is sent there as a `POST` with a plain text body. The script hands the address to curl on standard input, so it does not show in the process list. |
| `WATCH_TIMEOUT` | Seconds to wait for each answer. Default 20. |

`ALERT_URL` fits any service that takes a plain text `POST` and turns it into a push message or a chat message. A service that wants JSON needs a small relay in between.

## From cron

On any machine that stays on and is not the server itself: a home server, a NAS, a small virtual machine. Open the table with `crontab -e`.

```cron
# Every 5 minutes. cron mails whatever a job prints, so set MAILTO or ALERT_URL.
MAILTO=you@example.com
*/5 * * * * HALE_URL=https://hale.example.com /path/to/hale/scripts/watch.sh
```

To check `/api/health` as well, keep the key out of the crontab. Put the settings in a file only you can read:

```sh
# ~/.config/hale-watch.env    (chmod 600)
HALE_URL=https://hale.example.com
OWNER_KEY=your-owner-key
ALERT_URL=https://alerts.example.com/your-topic
```

```cron
*/15 * * * * set -a; . "$HOME/.config/hale-watch.env"; /path/to/hale/scripts/watch.sh
```

The script stays quiet when all is well, so mail arrives only on a problem. It reports again on every run for as long as the problem lasts. Pick the interval with that in mind.

Each run with a key signs in once. A wrong key counts as a failed sign-in at the server, and after eight of those within 15 minutes from one address the server refuses sign-ins for a while. So fix a wrong key before the next run rather than letting it repeat.

## From GitHub Actions

[`watch-workflow.example.yml`](watch-workflow.example.yml) runs the same script on a schedule. It is an example file and does nothing where it lies. Copy it to `.github/workflows/watch.yml` in a repository of your own to use it.

- It checks `/healthz` only, and leaves the key out on purpose. The owner key opens everything on the server, health data included. A copy of it at GitHub is one more place it can leak from, and GitHub is a company in the United States.
- GitHub sends its usual e-mail when a run fails. `ALERT_URL` works here too.
- GitHub's rules for scheduled workflows (how often they may run, how late they may start, and when GitHub switches them off) were not checked for this page. The page that holds them could not be opened. Read GitHub's documentation on the `schedule` event before you rely on this for alerts.

## What this does not replace

- The nightly backup script already asks the server how it is doing (`scripts/backup.sh`, see [security.md](../security.md)). That is once a day. This check is for the hours in between.
- The host's own health check restarts a server that stops answering (`railway.json`, the Docker image). It tells nobody.
- Neither check reads logs. For errors in the log, use what the host offers.

## How it was tested

Run against a local server on 2026-12-11, with `sh` being dash: server up without a key (status 0), with the right key (0), with a wrong key (1), without `HALE_URL` (1), server down (1), and an `ALERT_URL` that cannot be reached (the line is still printed, with a second line on standard error). Turning the server's list of problems into one line was tested on a sample report, not on a server with a real problem. `shellcheck` was not installed, so the script has not been through it.
