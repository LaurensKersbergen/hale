#!/bin/sh
# Checks that an Olna server is up, for cron on any machine. Needs only sh and curl.
#   HALE_URL=https://... scripts/watch.sh                  asks /healthz: is the server answering?
#   HALE_URL=https://... OWNER_KEY=... scripts/watch.sh    also asks /api/health: does anything need attention?
# Says nothing and ends with status 0 when all is well. On a problem it prints one line and
# ends with status 1 (the server does not answer, or refuses the key) or 2 (the server
# answers and reports something that needs attention).
#   ALERT_URL=https://...    gets that line as a POST with a plain text body. The address
#                            is handed to curl on standard input, not on its command line
#   WATCH_TIMEOUT=20         seconds to wait for each answer
#   WATCH_GRACE=90           seconds to wait before asking /healthz a second time. A deploy
#                            leaves the server without an answer for a moment; that is not
#                            worth an alert. 0 reports the first failure
# The line never holds the key or a health value: /api/health reports counts and times only.
set -u

url="${HALE_URL:-}"
key="${OWNER_KEY:-}"
alert="${ALERT_URL:-}"
timeout="${WATCH_TIMEOUT:-20}"
grace="${WATCH_GRACE:-90}"

problem() {
  line="Olna at ${url:-an unknown address}: $2"
  echo "$line"
  if [ -n "$alert" ]; then
    # The address of an alert service is often a secret in itself. It goes to curl as a
    # config line on standard input, written by the shell itself, never on a command line
    # that other users of this machine could see in the process list.
    case "$alert" in
      *\"* | *\\* | *'
'*) echo "ALERT_URL holds a quote, a backslash or a line break, so the alert was not sent." >&2 ;;
      *)
        printf 'url = "%s"\n' "$alert" |
          curl --silent --show-error --max-time "$timeout" --output /dev/null \
            -H 'Content-Type: text/plain; charset=utf-8' --data-binary "$line" --config - ||
          echo "The alert could not be sent to ALERT_URL." >&2
        ;;
    esac
  fi
  exit "$1"
}

if ! command -v curl >/dev/null 2>&1; then
  problem 1 "curl is not installed on the machine that runs the check."
fi
if [ -z "$url" ]; then
  problem 1 "HALE_URL is not set, so nothing was checked."
fi
url="${url%/}"

# Answers with the HTTP status on the last line, after the body. 000 means no answer at all.
get() {
  curl --silent --max-time "$timeout" --write-out '\n%{http_code}' "$@" 2>/dev/null || true
}
status_of() { printf '%s\n' "$1" | tail -n 1; }
body_of() { printf '%s\n' "$1" | sed '$d'; }

# 1. Is the server up? A server that is being deployed answers again within a minute or two,
# so a failed answer is asked again once before it counts. While it starts it answers ok too.
healthz() {
  answer="$(get "$url/healthz")"
  status="$(status_of "$answer")"
  [ "$status" = 200 ] && case "$(body_of "$answer")" in *'"ok":true'*) true ;; *) false ;; esac
}
if ! healthz && [ "$grace" -gt 0 ] 2>/dev/null; then
  sleep "$grace"
  healthz || true
fi
case "$status" in
  200) ;;
  000 | '') problem 1 "no answer from /healthz within $timeout seconds." ;;
  *) problem 1 "/healthz answered with status $status." ;;
esac
case "$(body_of "$answer")" in
  *'"ok":true'*) ;;
  *) problem 1 "/healthz answered, but not with ok." ;;
esac

# Without a key that is all there is to ask.
[ -n "$key" ] || exit 0

# 2. Does anything need attention? /api/health is for the owner, so sign in first. The key
# and the session go to curl through files only this user can read, never on a command line
# that other users of this machine could see in the process list.
umask 077
tmp="$(mktemp -d 2>/dev/null)" || problem 1 "no temporary folder could be made for the sign-in."
trap 'rm -rf "$tmp"' EXIT
trap 'exit 1' INT TERM

case "$key" in
  *\"* | *\\*) problem 1 "OWNER_KEY holds a quote or a backslash, which this check cannot send." ;;
esac
printf '{"key":"%s"}' "$key" >"$tmp/login"

answer="$(get --cookie-jar "$tmp/cookies" -H 'Content-Type: application/json' --data-binary "@$tmp/login" "$url/api/login")"
status="$(status_of "$answer")"
case "$status" in
  200) ;;
  401) problem 1 "the server is up, but it refused OWNER_KEY." ;;
  429) problem 1 "the server is up, but it refuses sign-in attempts for now (too many wrong keys)." ;;
  000 | '') problem 1 "no answer from /api/login within $timeout seconds." ;;
  *) problem 1 "/api/login answered with status $status." ;;
esac

answer="$(get --cookie "$tmp/cookies" "$url/api/health")"
status="$(status_of "$answer")"
case "$status" in
  200) ;;
  000 | '') problem 1 "no answer from /api/health within $timeout seconds." ;;
  *) problem 1 "/api/health answered with status $status." ;;
esac

report="$(body_of "$answer")"
case "$report" in
  *'"ok":true'*) exit 0 ;;
esac

# What needs attention, as the server words it: the "problems" list of the report.
problems="$(printf '%s' "$report" | sed -n 's/.*"problems":\[\(.*\)\],"version".*/\1/p' | sed 's/","/ | /g; s/^"//; s/"$//; s/\\"/"/g')"
problem 2 "${problems:-the server reports a problem. See: node hale health}"
