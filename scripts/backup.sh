#!/bin/sh
# Pulls a consistent copy of the Hale database to this computer and keeps the newest copies.
#   HALE_URL=https://... OWNER_KEY=... scripts/backup.sh [folder] [copies to keep]
# With BACKUP_PASSPHRASE set, each copy is encrypted (openssl, AES-256, PBKDF2) before it stays on disk:
#   openssl enc -d -aes-256-cbc -pbkdf2 -pass env:BACKUP_PASSPHRASE -in hale-....db.enc -out hale.db
set -eu

dir="${1:-$HOME/hale-backups}"
keep="${2:-30}"
here="$(cd "$(dirname "$0")/.." && pwd)"
: "${HALE_URL:?Set HALE_URL to the address of your Hale server.}"
: "${OWNER_KEY:?Set OWNER_KEY to your owner key.}"

umask 077
mkdir -p "$dir"
file="$dir/hale-$(date +%Y-%m-%d-%H%M).db"

node --disable-warning=ExperimentalWarning "$here/hale.js" backup "$file" >/dev/null

# A copy that does not open is not a backup.
node --disable-warning=ExperimentalWarning -e '
  const { DatabaseSync } = require("node:sqlite");
  const db = new DatabaseSync(process.argv[1], { readOnly: true });
  const ok = db.prepare("PRAGMA integrity_check").get().integrity_check === "ok";
  const n = db.prepare("SELECT COUNT(*) AS n FROM samples").get().n;
  if (!ok) { console.error("The copy failed its integrity check."); process.exit(1); }
  console.log(`${n} readings`);
' "$file" > "$file.check" || { rm -f "$file" "$file.check"; echo "Backup failed: the copy is not a valid database." >&2; exit 1; }
summary="$(cat "$file.check")"; rm -f "$file.check"

if [ -n "${BACKUP_PASSPHRASE:-}" ]; then
  openssl enc -aes-256-cbc -pbkdf2 -salt -pass env:BACKUP_PASSPHRASE -in "$file" -out "$file.enc"
  rm -f "$file"
  file="$file.enc"
fi

# Keep the newest copies, remove the rest.
ls -1t "$dir"/hale-*.db "$dir"/hale-*.db.enc 2>/dev/null | tail -n +"$((keep + 1))" | while IFS= read -r old; do rm -f "$old"; done

echo "Saved $file ($summary)."

# While here every night: ask the server how it is doing, and say so when something is wrong.
# The copy is made either way; a problem shows in the output and in the exit status.
if ! report="$(node --disable-warning=ExperimentalWarning "$here/hale.js" health 2>&1)"; then
  echo "$report" | sed -n '/Needs attention/,$p'
  exit 2
fi
