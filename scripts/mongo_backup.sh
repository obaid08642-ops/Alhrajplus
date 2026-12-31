#!/usr/bin/env bash
# MongoDB backup / restore for Shaary (Phase 7 ops, closure-hardened).
#
# Backup (default):
#   MONGO_URL='mongodb+srv://...' DB_NAME=<explicit-db-name> \
#     BACKUP_DIR=/var/backups/shaary scripts/mongo_backup.sh
#   -> $BACKUP_DIR/shaary-YYYYMMDD-HHMMSS-<pid>.archive.gz plus a
#      .sha256 checksum file, then prunes archives older than
#      BACKUP_RETENTION_DAYS (default 14).
#
# Restore (DESTRUCTIVE — --drop replaces collections in the target DB):
#   MONGO_URL='mongodb+srv://...' DB_NAME=targetdb RESTORE_CONFIRM=yes \
#     scripts/mongo_backup.sh restore /path/to/shaary-....archive.gz
#   Restore refuses to run without RESTORE_CONFIRM=yes. Restore into a
#   scratch/staging database first and verify counts before ever pointing
#   this at production (see docs/BACKUP-RESTORE-AR.md).
#
# Security (Phase 7 closure):
# - The connection URI is NEVER passed in argv (visible in `ps` to every
#   local user). It is written to a mode-600 mongodump/mongorestore
#   --config file inside a private temp dir and removed on exit.
# - DB_NAME is required and both dump and restore are scoped to that
#   single database (--db + --nsInclude), so a URI pointing at a shared
#   cluster can never dump or drop another tenant's database.
# - umask 077: archives, checksums and the config file are owner-only.
# Requires MongoDB Database Tools (mongodump/mongorestore) on PATH.
set -euo pipefail
umask 077

: "${MONGO_URL:?MONGO_URL is required (never hard-code it here)}"
: "${DB_NAME:?DB_NAME is required — backups/restores are scoped to one database}"
case "$DB_NAME" in
  *[!A-Za-z0-9_-]*|'')
    echo "DB_NAME contains unsupported characters" >&2
    exit 2
    ;;
esac
BACKUP_DIR="${BACKUP_DIR:-./backups}"
BACKUP_RETENTION_DAYS="${BACKUP_RETENTION_DAYS:-14}"

case "$BACKUP_RETENTION_DAYS" in
  ''|*[!0-9]*)
    echo "BACKUP_RETENTION_DAYS must be a non-negative integer" >&2
    exit 2
    ;;
esac

cmd="${1:-backup}"

# Private temp dir + tool config carrying the URI (never argv).
workdir="$(mktemp -d "${TMPDIR:-/tmp}/shaary-backup.XXXXXX")"
chmod 700 "$workdir"
config="$workdir/mongo-tools.yaml"
# YAML single-quoted scalar: escape embedded single quotes by doubling.
escaped_uri="$(printf '%s' "$MONGO_URL" | sed "s/'/''/g")"
printf "uri: '%s'\n" "$escaped_uri" > "$config"
chmod 600 "$config"
tmp_partial=""
cleanup() {
  rm -rf "$workdir"
  if [ -n "$tmp_partial" ]; then rm -f "$tmp_partial"; fi
}
trap cleanup EXIT

checksum() {
  # sha256sum (Linux) or shasum -a 256 (macOS); stores "<hash>  <name>".
  if command -v sha256sum >/dev/null; then
    (cd "$(dirname "$1")" && sha256sum "$(basename "$1")")
  elif command -v shasum >/dev/null; then
    (cd "$(dirname "$1")" && shasum -a 256 "$(basename "$1")")
  else
    echo "no sha256 tool found (sha256sum/shasum)" >&2
    return 1
  fi
}

case "$cmd" in
  backup)
    command -v mongodump >/dev/null || {
      echo "mongodump not found — install MongoDB Database Tools" >&2; exit 1; }
    mkdir -p "$BACKUP_DIR"
    chmod 700 "$BACKUP_DIR" 2>/dev/null || true
    # Unique stamp: seconds + pid, so two runs in the same second (cron
    # overlap / manual + scheduled) never overwrite each other.
    stamp="$(date -u +%Y%m%d-%H%M%S)-$$"
    archive="$BACKUP_DIR/shaary-$stamp.archive.gz"
    tmp_partial="$archive.partial"
    # Write to .partial first so a failed dump never looks like a backup.
    mongodump --config "$config" --db "$DB_NAME" \
      --nsInclude "$DB_NAME.*" --gzip --archive="$tmp_partial" --quiet
    mv "$tmp_partial" "$archive"
    tmp_partial=""
    checksum "$archive" > "$archive.sha256"
    echo "backup written: $archive ($(du -h "$archive" | cut -f1))"
    echo "checksum written: $archive.sha256"
    # Retention prune: only our own archive pattern, only in BACKUP_DIR.
    if [ "$BACKUP_RETENTION_DAYS" -gt 0 ]; then
      find "$BACKUP_DIR" -maxdepth 1 -type f \
        \( -name 'shaary-*.archive.gz' -o -name 'shaary-*.archive.gz.sha256' -o -name 'alhraj-*.archive.gz' -o -name 'alhraj-*.archive.gz.sha256' \) \
        -mtime "+$BACKUP_RETENTION_DAYS" \
        -print -delete | sed 's/^/pruned old backup: /'
    fi
    ;;
  restore)
    archive="${2:-}"
    if [ -z "$archive" ] || [ ! -f "$archive" ]; then
      echo "usage: $0 restore <archive.gz>" >&2
      exit 2
    fi
    if [ "${RESTORE_CONFIRM:-}" != "yes" ]; then
      echo "REFUSING restore: set RESTORE_CONFIRM=yes to confirm." >&2
      echo "WARNING: mongorestore --drop DELETES each collection in the" >&2
      echo "target database ($DB_NAME) before restoring it. Verify" >&2
      echo "MONGO_URL/DB_NAME point at the intended (preferably" >&2
      echo "scratch/staging) database." >&2
      exit 2
    fi
    command -v mongorestore >/dev/null || {
      echo "mongorestore not found — install MongoDB Database Tools" >&2
      exit 1; }
    if [ -f "$archive.sha256" ]; then
      expected="$(awk '{print $1}' "$archive.sha256")"
      actual="$(checksum "$archive" | awk '{print $1}')"
      if [ -z "$expected" ] || [ "$expected" != "$actual" ]; then
        echo "REFUSING restore: checksum mismatch for $archive" >&2
        exit 1
      fi
      echo "checksum verified: $archive"
    else
      echo "WARNING: no $archive.sha256 — restoring without checksum" >&2
      echo "verification (archive predates checksum support?)." >&2
    fi
    echo "WARNING: restoring $archive with --drop into database" >&2
    echo "$DB_NAME only (--nsInclude $DB_NAME.*). Existing collections" >&2
    echo "there will be replaced." >&2
    mongorestore --config "$config" --db "$DB_NAME" \
      --nsInclude "$DB_NAME.*" --gzip --archive="$archive" --drop
    echo "restore finished: $archive"
    ;;
  *)
    echo "usage: $0 [backup | restore <archive.gz>]" >&2
    exit 2
    ;;
esac
