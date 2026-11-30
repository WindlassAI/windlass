#!/usr/bin/env bash
# The application-level export: reads every actor's state through the running server (server/src/export.ts, run
# with `docker exec` in the server container), compresses and age-encrypts it, and publishes it to
# SELFHOST_BACKUP_DIR beside the engine archives. offsite.sh uploads it and keeps it by the same tiers.
#
#   deploy/selfhost/export.sh <stack env file>
#
# The stack keeps running: unlike backup.sh nothing is stopped, and each actor is read consistently on its own (not
# across actors). Reading an asleep actor wakes it. Encryption is not optional: an export holds prompts, timelines and
# emails in clear (only secrets are sealed). Settings (SELFHOST_BACKUP_ENV or the environment):
#   SELFHOST_BACKUP_DIR, SELFHOST_BACKUP_AGE_RECIPIENT / SELFHOST_BACKUP_AGE_RECIPIENTS_FILE   as for backup.sh
#   SELFHOST_BACKUP_EXPORT_MAX_MINUTES   stop starting actors after this (default 60); the export is then partial
#   SELFHOST_BACKUP_EXPORT_CONCURRENCY   actors read at once, 1 or 2 (default 1)
#   SELFHOST_BACKUP_EXPORT_PAUSE_MS      pause between pages and between actors (default 50)
#   SELFHOST_BACKUP_KEEP*                local retention when no bucket is configured, as for backup.sh
job=export
archive_lock=export
source "$(dirname -- "$0")/archive-common.sh"
step=check
collect_recipients
(( ${#age_recipients[@]} )) ||
  die "Set SELFHOST_BACKUP_AGE_RECIPIENT or SELFHOST_BACKUP_AGE_RECIPIENTS_FILE: exports are always encrypted" 2
[[ -n $store ]] || die "Set SELFHOST_BACKUP_DIR; offsite.sh uploads from that directory" 2
if [[ -z ${SELFHOST_BACKUP_BUCKET:-} ]]; then
  count_setting keep_daily SELFHOST_BACKUP_KEEP 7 1
  count_setting keep_hours SELFHOST_BACKUP_KEEP_HOURS 48 0
  count_setting keep_weekly SELFHOST_BACKUP_KEEP_WEEKLY 0 0
  count_setting keep_min SELFHOST_BACKUP_KEEP_MIN 2 1
fi
count_setting max_minutes SELFHOST_BACKUP_EXPORT_MAX_MINUTES 60 1
count_setting concurrency SELFHOST_BACKUP_EXPORT_CONCURRENCY 1 1
(( concurrency <= 2 )) || die "SELFHOST_BACKUP_EXPORT_CONCURRENCY must be 1 or 2" 2
count_setting pause_ms SELFHOST_BACKUP_EXPORT_PAUSE_MS 50 0
prepare_age
"$age" "${age_recipients[@]}" </dev/null >/dev/null || die "age refused the configured recipients" 2
mkdir -p -- "$store"

step=inspect
server=$("${compose[@]}" ps -q --status running server)
[[ -n $server ]] || die "the server must be running for an export"
name="export-$(date -u +%Y%m%dT%H%M%S.%NZ)-$(cat /proc/sys/kernel/random/uuid).tar.gz.age"

step=read
started=$SECONDS
# The tar stream comes over stdout; the export's progress lines over stderr. Niced, so the server's own work comes first.
docker exec -w /app/server "$server" nice -n 10 node --import tsx src/export.ts --tar \
  --concurrency "$concurrency" --pause-ms "$pause_ms" --max-minutes "$max_minutes" > "$work/export.tar" ||
  die "the export run failed"
tar -xOf "$work/export.tar" manifest.json > "$work/manifest.json" 2>/dev/null || die "the export has no manifest"
summary=$(python3 -c '
import json, sys
m = json.load(open(sys.argv[1]))
actors = sum(t["instances"] for t in m["actorTypes"].values())
rows = sum(t["rows"] for t in m["actorTypes"].values())
state = "complete" if m["complete"] else "partial, stopped in " + m["stoppedAt"]["type"]
print("%s: %d actors, %d rows, %d problems, %s, %d sealing key ids" % (m["exportId"], actors, rows, m["errors"], state, len(m["sealing"]["keyIds"])))
' "$work/manifest.json") || die "the manifest could not be read"
echo "Export read in $((SECONDS - started)) s: $summary" >&2

step=compress
nice -n 10 gzip -1 "$work/export.tar"
gzip -t "$work/export.tar.gz"
step=encrypt
nice -n 10 "$age" "${age_recipients[@]}" -o "$work/export.tar.gz.age" "$work/export.tar.gz"
rm -- "$work/export.tar.gz"
archive="$work/export.tar.gz.age"
is_age_file "$archive" || die "the encrypted export lacks the age header"

step=publish
# Behind backup.sh and offsite.sh for the moment it takes, so offsite.sh never sees half of it.
exec 8>"$root/$project.archive.lock"
flock -w 3600 8 || die "the archive lock stayed busy for an hour"
publish() { # source, published name
  local partial
  partial=$(mktemp "$store/.incoming.XXXXXXXX")
  if ! cp "$1" "$partial" || ! mv "$partial" "$store/$2"; then rm -f -- "$partial"; die "could not publish $2"; fi
}
printf '%s  %s\n' "$(sha256_of "$archive")" "$name" > "$work/sum"
publish "$archive" "$name"
publish "$work/sum" "$name.sha256"

if [[ -z ${SELFHOST_BACKUP_BUCKET:-} ]]; then
  step=retention
  find "$store" -maxdepth 1 -type f -name 'export-*' -printf '%f\n' |
    retention_plan "$keep_hours" "$keep_daily" "$keep_weekly" "$keep_min" > "$work/drop"
  while IFS= read -r old; do
    rm -f -- "$store/$old" "$store/$old.sha256" "$store/$old.offsite"
  done < "$work/drop"
fi
flock -u 8
status_detail="$name ($summary)"
echo "$name"
