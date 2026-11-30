#!/usr/bin/env bash
# Stops the stack, copies the engine volume, starts the engine and then the server, and publishes the
# archive to SELFHOST_BACKUP_DIR. offsite.sh uploads it.
job=backup
source "$(dirname -- "$0")/archive-common.sh"
source "$kit/stack-wait.sh"
step=check
collect_recipients
if (( ! ${#age_recipients[@]} )) && [[ -z $store || ${SELFHOST_BACKUP_PLAINTEXT:-} != 1 ]]; then
  die "Set SELFHOST_BACKUP_AGE_RECIPIENT or SELFHOST_BACKUP_AGE_RECIPIENTS_FILE (or SELFHOST_BACKUP_PLAINTEXT=1 for a local copy)" 2
fi
[[ -n $store ]] || die "Set SELFHOST_BACKUP_DIR; offsite.sh uploads from that directory" 2
# With a bucket configured offsite.sh prunes local copies, and only after their upload is verified.
if [[ -z ${SELFHOST_BACKUP_BUCKET:-} ]]; then
  count_setting keep_daily SELFHOST_BACKUP_KEEP 7 1
  count_setting keep_hours SELFHOST_BACKUP_KEEP_HOURS 48 0
  count_setting keep_weekly SELFHOST_BACKUP_KEEP_WEEKLY 0 0
  count_setting keep_min SELFHOST_BACKUP_KEEP_MIN 2 1
fi
if (( ${#age_recipients[@]} )); then
  prepare_age
  "$age" "${age_recipients[@]}" </dev/null >/dev/null || die "age refused the configured recipients" 2
fi
mkdir -p -- "$store"
count_setting engine_wait SELFHOST_BACKUP_ENGINE_WAIT 300 0

step=inspect
engine=$("${compose[@]}" ps -q --status running engine)
server=$("${compose[@]}" ps -q --status running server)
[[ -n $engine && -n $server ]] || die "both services must be running for this backup"
mounted=$(docker inspect -f '{{range .Mounts}}{{if eq .Destination "/var/lib/rivet"}}{{.Name}}{{end}}{{end}}' "$engine")
[[ $mounted == "$volume" ]] || die "the selected volume differs from the running engine mount"
image=$(docker inspect --format '{{.Image}}' "$engine")
name="engine-$(date -u +%Y%m%dT%H%M%S.%NZ)-$(cat /proc/sys/kernel/random/uuid).tar.gz"

# The engine starts alone and the server once the engine is ready (stack-wait.sh). The same containers restart
# directly with `docker start`. Waiting with the server stopped can deadlock: some of the engine's start-up work
# completes only once a server registers, so its readiness counts may never settle (the 2026-11-29 outage kept the
# site down 20 minutes this way). After SELFHOST_BACKUP_ENGINE_WAIT seconds (300) of a running engine that has not
# reported ready, the server starts anyway; the run still fails if the server does not become healthy.
early_server=0
start_stack() {
  docker start "$engine" >/dev/null || return 1
  if ! SELFHOST_ENGINE_SETTLE_TIMEOUT=$engine_wait engine_ready "$engine"; then
    [[ $(docker inspect -f '{{.State.Status}}' "$engine") == running ]] ||
      { echo "The engine is not running; the server stays stopped" >&2; return 1; }
    echo "The engine has not reported ready after $engine_wait s; starting the server anyway" >&2
    early_server=1
  fi
  docker start "$server" >/dev/null || return 1
  server_healthy "$server" || { echo "The server did not become healthy" >&2; return 1; }
}
restart=0
job_cleanup() {
  (( restart )) || return 0
  restart=0
  start_stack || { reason="${reason:+$reason; }the stack did not come back healthy"; return 1; }
}

stopped_at=$SECONDS
restart=1
step=stop
"${compose[@]}" stop server
"${compose[@]}" stop engine
for id in "$server" "$engine"; do
  state=$(docker inspect -f '{{.State.Status}} {{.State.ExitCode}} {{.State.OOMKilled}}' "$id")
  [[ $state == 'exited 0 false' || $state == 'exited 143 false' ]] || die "unclean stop ($state), skipping backup"
done
step=copy
docker run --rm --label com.docker.compose.project= --label com.docker.compose.service= --network none --user 0 --entrypoint tar \
  --mount "type=volume,src=$volume,dst=/source,readonly" "$image" \
  -C /source --sparse --numeric-owner -cf - . > "$work/data.tar"
copied_at=$SECONDS
step=restart
restart=0
# The copy is complete either way: publish it, then report a stack that did not come back.
unhealthy=0
start_stack || unhealthy=1
echo "Stop and volume copy took $((copied_at - stopped_at)) s, engine readiness and server start $((SECONDS - copied_at)) s" >&2

step="compress"
gzip -1 "$work/data.tar"
gzip -t "$work/data.tar.gz"
archive="$work/data.tar.gz"
if (( ${#age_recipients[@]} )); then
  step=encrypt
  "$age" "${age_recipients[@]}" -o "$archive.age" "$archive"
  rm -- "$archive"
  archive="$archive.age"
  name="$name.age"
  is_age_file "$archive" || die "the encrypted archive lacks the age header"
fi

step=publish
# Atomic publication even when the destination is on a different filesystem. The checksum lets offsite.sh
# and restore.sh detect a local copy that changed after it was written.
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
  find "$store" -maxdepth 1 -type f -name 'engine-*' -printf '%f\n' | retention_plan "$keep_hours" "$keep_daily" "$keep_weekly" "$keep_min" > "$work/drop"
  while IFS= read -r old; do
    rm -f -- "$store/$old" "$store/$old.sha256" "$store/$old.offsite"
  done < "$work/drop"
fi
(( ! unhealthy )) || { step=restart; die "the stack did not come back healthy after the copy; $name was published"; }
status_detail=$name
(( ! early_server )) || status_detail="$name (server started before the engine reported ready)"
echo "$name"
