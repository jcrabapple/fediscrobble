#!/usr/bin/env bash
set -euo pipefail

# Ensure backup directories (0700) and snapshots (0600) are owner-only, since
# fediscrobble.db contains encrypted OAuth tokens and session hashes.
umask 077

APP_DIR="${FEDISCROBBLE_APP_DIR:-$HOME/projects/fediscrobble}"
DB="${FEDISCROBBLE_DB:-$APP_DIR/data/fediscrobble.db}"
DEST="${FEDISCROBBLE_BACKUP_DIR:-$HOME/backups/fediscrobble}"

MODE="${1:-nightly}"
RAW_TAG="${2:-}"

usage() {
	cat >&2 <<EOF
Usage: $(basename "$0") [nightly|predeploy] [tag]

Modes:
  nightly    Create a nightly snapshot (prefix: fediscrobble, keeps newest \${FEDISCROBBLE_BACKUP_KEEP_NIGHTLY:-14})
  predeploy  Create a pre-deploy snapshot (prefix: predeploy, keeps newest \${FEDISCROBBLE_BACKUP_KEEP_PREDEPLOY:-10})
EOF
}

case "$MODE" in
	nightly)
		PREFIX="fediscrobble"
		KEEP="${FEDISCROBBLE_BACKUP_KEEP_NIGHTLY:-14}"
		;;
	predeploy)
		PREFIX="predeploy"
		KEEP="${FEDISCROBBLE_BACKUP_KEEP_PREDEPLOY:-10}"
		;;
	*)
		echo "ERROR: Unknown backup mode: $MODE" >&2
		usage
		exit 2
		;;
esac

if ! [[ "$KEEP" =~ ^[0-9]+$ ]] || (( KEEP < 1 )); then
	echo "ERROR: Invalid retention count '$KEEP' (must be a positive integer)" >&2
	exit 2
fi

if ! command -v sqlite3 >/dev/null 2>&1; then
	echo "ERROR: sqlite3 is required but not found in PATH" >&2
	exit 1
fi

if [[ ! -f "$DB" ]]; then
	echo "ERROR: SQLite database not found at $DB" >&2
	exit 3
fi

SAFE_TAG="$(printf '%s' "$RAW_TAG" | tr -cd 'A-Za-z0-9._-')"
TS="$(date -u +%Y%m%dT%H%M%SZ)"

mkdir -p "$DEST"
chmod 700 "$DEST"

if [[ -n "$SAFE_TAG" ]]; then
	OUT="$DEST/${PREFIX}-${TS}-${SAFE_TAG}.db"
else
	OUT="$DEST/${PREFIX}-${TS}.db"
fi

# Online WAL-safe backup with a 10s busy timeout to tolerate concurrent writes
if ! sqlite3 "$DB" ".timeout 10000" ".backup '$OUT'"; then
	rm -f -- "$OUT"
	echo "ERROR: SQLite backup failed for $DB" >&2
	exit 1
fi
chmod 600 "$OUT"

# Verify snapshot integrity before accepting it
if ! CHECK="$(sqlite3 -init /dev/null -batch -noheader -list "$OUT" 'PRAGMA quick_check;' 2>&1)" || [[ "$CHECK" != "ok" ]]; then
	mv -f "$OUT" "${OUT}.bad"
	echo "ERROR: SQLite quick_check failed for $OUT (renamed to ${OUT}.bad): $CHECK" >&2
	exit 4
fi

# Prune older snapshots for this prefix beyond $KEEP (newest kept)
mapfile -t SNAPSHOTS < <(
	find -H "$DEST" -maxdepth 1 -type f -name "${PREFIX}-*.db" -printf '%T@ %p\n' \
		| sort -rn \
		| cut -d' ' -f2-
)

if (( ${#SNAPSHOTS[@]} > KEEP )); then
	for old in "${SNAPSHOTS[@]:KEEP}"; do
		rm -f -- "$old"
	done
fi

SIZE="$(stat -c '%s' "$OUT")"
echo "$OUT ($SIZE bytes)"
