#!/usr/bin/env bash
# Nightly backup (spec 12 §12.8, NFR-6): custom-format pg_dump the restore script understands.
# Usage: scripts/backup.sh [dir]                              an installation with compose.selfhost.yml
#        DATABASE_URL=postgres://… scripts/backup.sh [dir]    any other database
set -euo pipefail
DIR="${1:-backups}"
mkdir -p "$DIR"
STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
OUT="$DIR/pms-$STAMP.dump"
ARGS=(--format=custom --no-owner --no-privileges)
# under another name until it is whole: half a backup must not pass for one
if [ -n "${DATABASE_URL:-}" ]; then
  pg_dump "${ARGS[@]}" "$DATABASE_URL" >"$OUT.part"
else
  docker compose -f "$(dirname "$0")/../compose.selfhost.yml" exec -T postgres \
    pg_dump "${ARGS[@]}" --username pms pms >"$OUT.part"
fi
mv "$OUT.part" "$OUT"
echo "$OUT"
# keep 35 days (spec 13 §13.4), of unfinished ones too
find "$DIR" -name 'pms-*.dump*' -mtime +35 -delete
