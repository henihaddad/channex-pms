#!/usr/bin/env bash
# Rehearses "Backups" of docs/install.md on a running installation (compose.selfhost.yml): an account
# made before the backup signs in after its restore. For CI or a trial machine only, because it makes
# that account and puts the backup in the place of the database.
# Usage: scripts/drill-restore.sh [http://localhost]
set -euo pipefail
cd "$(dirname "$0")/.."
URL="${1:-http://localhost}"
NAME="drill-$(date +%s)"
WHO="\"email\":\"$NAME@example.com\",\"password\":\"correct horse battery staple\""
WORK="$(mktemp -d)"
compose() { docker compose -f compose.selfhost.yml "$@"; }
api() { curl --silent --show-error --fail-with-body --max-time 30 --header 'content-type: application/json' "$URL/api/$1" "${@:2}"; }
healthy() {
  for _ in $(seq 1 150); do
    # without --location: a redirect is not an answer of the app
    if [ "$(curl --silent --output /dev/null --write-out '%{http_code}' "$URL/api/health")" = 200 ]; then return; fi
    sleep 2
  done
  compose ps --all
  compose logs --tail 200
  return 1
}

healthy
api v1/auth/signup --data "{$WHO,\"name\":\"Drill\",\"organizationName\":\"Drill\",\"slug\":\"$NAME\",\"country\":\"PT\",\"currency\":\"EUR\"}" >"$WORK/account.json"
ORG="$(sed -n 's/.*"orgId":"\([^"]*\)".*/\1/p' "$WORK/account.json")"

DUMP="$(scripts/backup.sh "$WORK")"
compose stop web worker
compose exec -T postgres psql -U pms postgres \
  -c "alter database pms rename to \"pms-before-$NAME\"" -c 'create database pms'
scripts/restore.sh "$DUMP"
compose up -d
healthy

api v1/auth/login --data "{$WHO}" --cookie-jar "$WORK/session" >/dev/null
api v1/reservations --cookie "$WORK/session" --header "x-pms-org: $ORG" >/dev/null
echo "the account made before the backup signs in after its restore"
