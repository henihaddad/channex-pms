#!/usr/bin/env bash
# Restore a backup into an empty database (runbook restore-from-backup, NFR-6): all of it or nothing.
# Usage: scripts/restore.sh backups/pms-….dump                              an installation with compose.selfhost.yml
#        DATABASE_URL=postgres://… scripts/restore.sh backups/pms-….dump    any other database
# Afterwards the migrate job brings it up to the version that is installed.
set -euo pipefail
DUMP="${1:?dump file required}"
ROOT="$(dirname "$0")/.."
if [ -n "${DATABASE_URL:-}" ]; then
  tool() { "$@"; }
  TARGET=("$DATABASE_URL")
else
  tool() { docker compose -f "$ROOT/compose.selfhost.yml" exec -T postgres "$@"; }
  TARGET=(--username pms --dbname pms)
fi
tool pg_restore --list <"$DUMP" >/dev/null
{
  echo "begin;"
  # pg_restore 17 and later begin with a setting that Postgres 16 doesn't know
  tool pg_restore --no-owner --no-privileges --file - <"$DUMP" | sed '1,40{/^SET transaction_timeout = /d;}'
  # a backup carries no rights, and the server may never have heard of the role that needs them
  cat "$ROOT/packages/db/rights.sql"
  echo "commit;"
} | tool psql "${TARGET[@]}" --no-psqlrc --quiet --set ON_ERROR_STOP=1 >/dev/null
echo "restored $DUMP"
