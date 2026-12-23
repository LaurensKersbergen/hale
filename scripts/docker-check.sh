#!/bin/sh
# Builds the image and starts it the way a host does: as root, with a disk that belongs to
# root mounted at /data. Checks that the server comes up, runs as an ordinary user, owns its
# data, stops cleanly on SIGTERM, and refuses a weak owner key.
#   scripts/docker-check.sh
set -eu
here="$(cd "$(dirname "$0")/.." && pwd)"
image="hale-check:$$"
name="hale-check-$$"
volume="hale-check-$$"
key="check-owner-key-Zk3v9QmT7xLp2RwN8sYb"

cleanup() { docker rm -f "$name" >/dev/null 2>&1 || true; docker volume rm "$volume" >/dev/null 2>&1 || true; docker rmi "$image" >/dev/null 2>&1 || true; }
trap cleanup EXIT

docker build -q -t "$image" "$here" >/dev/null
docker volume create "$volume" >/dev/null
docker run -d --name "$name" -e OWNER_KEY="$key" -v "$volume:/data" "$image" >/dev/null

i=0
# Up first ("starting": it answers while it opens the databases), then ready.
until docker exec "$name" node -e "fetch('http://127.0.0.1:4319/healthz').then(r=>r.json()).then(j=>process.exit(j.ok&&!j.starting?0:1),()=>process.exit(1))" 2>/dev/null; do
  i=$((i + 1))
  if [ "$i" -gt 30 ]; then echo "FAIL  the server did not come up"; docker logs "$name"; exit 1; fi
  sleep 1
done
echo "  ok    the image builds and the server answers its health check"

user="$(docker exec "$name" sh -c 'stat -c %U /proc/1')"
[ "$user" = "node" ] || { echo "FAIL  the server runs as $user, not as node"; exit 1; }
echo "  ok    started as root, it runs as the user node"

owner="$(docker exec "$name" stat -c %U /data /data/hale.db | sort -u)"
[ "$owner" = "node" ] || { echo "FAIL  /data belongs to: $owner"; exit 1; }
echo "  ok    the disk a host mounted as root now belongs to node"

docker exec -e OWNER_KEY="$key" "$name" node hale.js health >/dev/null || { echo "FAIL  node hale health reports a problem on a fresh server"; exit 1; }
echo "  ok    the commands work inside the container"

# Stopped the way a host stops it at a deploy: SIGTERM, then a clean end within the grace time.
docker stop --time 10 "$name" >/dev/null
code="$(docker inspect --format '{{.State.ExitCode}}' "$name")"
[ "$code" = 0 ] || { echo "FAIL  after SIGTERM the server ended with $code, not 0"; docker logs "$name"; exit 1; }
docker logs "$name" 2>&1 | grep -q 'SIGTERM: stopping' || { echo "FAIL  the server did not see SIGTERM"; docker logs "$name"; exit 1; }
echo "  ok    on SIGTERM it closes its databases and ends with 0"

if docker run --rm -e OWNER_KEY=changeme-changeme-changeme "$image" >/dev/null 2>&1; then echo "FAIL  a placeholder owner key was accepted"; exit 1; fi
echo "  ok    a weak owner key stops the start"
echo "ALL CHECKS PASSED"
