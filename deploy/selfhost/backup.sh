#!/usr/bin/env bash
# Copies the engine's data and publishes the archive to SELFHOST_BACKUP_DIR; offsite.sh uploads it. Two modes,
# chosen by SELFHOST_BACKUP_MODE (auto, the default, takes snapshot when the data is SELFHOST_DATA_DIR on LVM and
# stop otherwise):
#   snapshot  SELFHOST_DATA_DIR is on an LVM thin LV (data-disk.sh). An atomic thin snapshot of the LV is mounted
#             read-only and archived while the engine keeps running: no container is stopped, paused or restarted.
#             Needs root or passwordless sudo for lvs, lvcreate, lvchange, lvremove, mount, umount, findmnt, mkdir,
#             rmdir and test.
#   stop      stops the server and the engine, copies the volume or directory, starts the engine and then the server.
# Both write the same archive: the root of the tar is the engine's data directory (/var/lib/rivet).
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
count_setting reserve SELFHOST_BACKUP_SNAPSHOT_RESERVE 100 0
(( reserve <= 100 )) || die "SELFHOST_BACKUP_SNAPSHOT_RESERVE is a percentage of the LV's size, at most 100" 2

# The data's mount on the host, for a directory: the filesystem holding it and the directory's path inside it.
if [[ -n $data_dir ]]; then
  [[ -d $data_dir ]] || die "SELFHOST_DATA_DIR $data_dir is not a directory"
  read -r data_source data_target data_fstype < <(findmnt -n -o SOURCE,TARGET,FSTYPE -T "$data_dir") ||
    die "no filesystem found for $data_dir"
fi
mode=${SELFHOST_BACKUP_MODE:-auto}
case $mode in
  auto)
    mode=stop
    if [[ -n $data_dir && $(lsblk -ndo TYPE -- "$data_source" 2>/dev/null) == lvm ]]; then mode=snapshot; fi ;;
  snapshot) [[ -n $data_dir ]] || die "snapshot mode needs SELFHOST_DATA_DIR on an LVM thin LV; this stack uses the volume $volume" 2 ;;
  stop) ;;
  *) die "SELFHOST_BACKUP_MODE must be auto, snapshot or stop" 2 ;;
esac
echo "Backup mode: $mode" >&2

name="engine-$(date -u +%Y%m%dT%H%M%S.%NZ)-$(cat /proc/sys/kernel/random/uuid).tar.gz"
tar_run=(docker run --rm --label com.docker.compose.project= --label com.docker.compose.service= --network none --user 0 --entrypoint tar)

if [[ $mode == snapshot ]]; then
  # Root's LVM commands would warn about the open lock descriptor; sudo closes it.
  if (( EUID == 0 )); then priv=(env LVM_SUPPRESS_FD_WARNINGS=1); else priv=(sudo -n); fi
  "${priv[@]}" true 2>/dev/null || die "snapshot mode needs root or passwordless sudo (lvcreate, lvremove, mount, umount)" 2
  [[ $data_fstype == xfs ]] || die "snapshot mode supports XFS (data-disk.sh); $data_dir is on $data_fstype" 2
  IFS='|' read -r vg lv segtype pool lv_bytes < <("${priv[@]}" lvs --noheadings --units b --nosuffix --separator '|' \
    -o vg_name,lv_name,segtype,pool_lv,lv_size -- "$data_source" | tr -d ' ') || die "lvs could not read $data_source"
  [[ $segtype == thin && -n $pool ]] ||
    die "$data_dir is on $vg/$lv, which is not a thin LV; prepare it with data-disk.sh or set SELFHOST_BACKUP_MODE=stop" 2
  if [[ $data_target == / ]]; then
    rel=${data_dir#/}
  elif [[ $data_dir == "$data_target" || $data_dir == "$data_target/"* ]]; then
    rel=${data_dir#"$data_target"}
    rel=${rel#/}
  else
    die "cannot place $data_dir inside its filesystem at $data_target; give SELFHOST_DATA_DIR without symbolic links"
  fi

  step=inspect
  # The engine need not be running, but a running one must use this directory.
  engine=$("${compose[@]}" ps -q engine)
  if [[ -n $engine ]]; then
    mounted=$(docker inspect -f '{{range .Mounts}}{{if eq .Destination "/var/lib/rivet"}}{{.Type}} {{.Source}}{{end}}{{end}}' "$engine")
    [[ $mounted == "bind $data_dir" ]] || die "the engine container mounts ${mounted:-nothing}, not SELFHOST_DATA_DIR $data_dir; recreate it first"
    image=$(docker inspect --format '{{.Image}}' "$engine")
  fi

  # Cleanup runs on every exit: no snapshot stays mounted or behind. With the per-project lock held, any snapshot
  # of this LV tagged wlp_backup was left by an earlier run that could not clean up, and goes too.
  snapdir=/run/windlass-backup/$project
  snap=
  tar_name=
  release_snapshot() { # [snapshot name]
    local target=${1:-$snap} ok=0 i
    [[ -z $tar_name ]] || docker rm -f "$tar_name" >/dev/null 2>&1 || true
    if "${priv[@]}" findmnt -n --mountpoint "$snapdir" >/dev/null 2>&1; then
      for i in 1 2 3 4 5; do
        "${priv[@]}" umount -- "$snapdir" && break
        sleep 2
      done
      if "${priv[@]}" findmnt -n --mountpoint "$snapdir" >/dev/null 2>&1; then
        # Detached, so nothing new can reach it; the LV then stays until its last user closes it.
        "${priv[@]}" umount -l -- "$snapdir" || true
        echo "The snapshot mount at $snapdir was busy and was detached lazily" >&2
        ok=1
      fi
    fi
    "${priv[@]}" rmdir -- "$snapdir" 2>/dev/null || true
    if [[ -n $target ]] && "${priv[@]}" lvs -- "$vg/$target" >/dev/null 2>&1; then
      "${priv[@]}" lvremove -qq -y -- "$vg/$target" || { echo "Could not remove the snapshot $vg/$target" >&2; ok=1; }
    fi
    return "$ok"
  }
  job_cleanup() {
    [[ -n $snap ]] || return 0
    release_snapshot || { reason="${reason:+$reason; }the snapshot $vg/$snap was not fully removed"; return 1; }
    snap=
  }
  while IFS='|' read -r stale origin tags; do
    stale=${stale//[[:space:]]/}
    if [[ $origin == "$lv" && ,$tags, == *,wlp_backup,* ]]; then
      echo "Removing the snapshot $vg/$stale left by an earlier run" >&2
      release_snapshot "$stale" || die "could not remove the earlier snapshot $vg/$stale"
    fi
  done < <("${priv[@]}" lvs --noheadings --separator '|' -o lv_name,origin,lv_tags -- "$vg")

  # Pool room. The snapshot shares all its blocks with the LV, and pool space goes only to blocks the engine
  # overwrites or adds while the snapshot exists: at most the LV's size. A full pool stops the engine's writes, so
  # the run refuses unless SELFHOST_BACKUP_SNAPSHOT_RESERVE percent (100) of the LV's size is free in the pool.
  # Metadata is held below half, since the snapshot's mappings can grow it up to twofold.
  IFS='|' read -r pool_bytes data_pct meta_pct < <("${priv[@]}" lvs --noheadings --units b --nosuffix --separator '|' \
    -o lv_size,data_percent,metadata_percent -- "$vg/$pool" | tr -d ' ') || die "lvs could not read the pool $vg/$pool"
  room=$(awk -v size="$pool_bytes" -v used="$data_pct" -v lv="$lv_bytes" -v reserve="$reserve" -v meta="$meta_pct" '
    BEGIN { free = size * (100 - used) / 100; need = lv * reserve / 100
      printf "%.0f %.0f %s\n", free, need, (free >= need && meta < 50) ? "ok" : "short" }')
  read -r free_bytes need_bytes verdict <<< "$room"
  [[ $verdict == ok ]] || die "the thin pool $vg/$pool lacks room for a snapshot: $(numfmt --to=iec "$free_bytes") free (data ${data_pct}% used, metadata ${meta_pct}%), $(numfmt --to=iec "$need_bytes") needed (SELFHOST_BACKUP_SNAPSHOT_RESERVE=$reserve% of the LV, metadata below 50%)"

  step=snapshot
  # LVM holds the LV's I/O for the instant it takes the snapshot; the engine keeps running. A thin snapshot is
  # created with activation skipped, so it is never activated at boot.
  snap="${lv}_backup_$(date -u +%Y%m%dT%H%M%SZ)"
  snap_at=$SECONDS
  "${priv[@]}" lvcreate -qq --snapshot --addtag wlp_backup -n "$snap" -- "$vg/$lv" || die "lvcreate could not snapshot $vg/$lv"
  "${priv[@]}" lvchange -qq -ay -K -- "$vg/$snap" || die "could not activate the snapshot $vg/$snap"
  "${priv[@]}" mkdir -p -m 700 -- "$snapdir"
  # The snapshot is the LV at one instant, as after a power cut: XFS's log holds metadata changes not yet written in
  # place (the kernel logs "Starting recovery" on these mounts). Mounting `ro,nouuid` on the writable snapshot lets
  # XFS replay that log into the snapshot itself (copy-on-write, so the replay never writes to the engine's LV), then
  # serves a consistent filesystem read-only. `nouuid` because the snapshot carries the mounted LV's UUID.
  # `norecovery` would skip the replay and could show files and directories as they were before their last logged
  # changes, a torn copy; it is never used.
  "${priv[@]}" mount -t xfs -o ro,nouuid -- "/dev/$vg/$snap" "$snapdir" || die "could not mount the snapshot $vg/$snap"
  [[ -z $rel ]] || "${priv[@]}" test -d "$snapdir/$rel" || die "the snapshot has no $rel directory"

  step=copy
  tar_name="$project-backup-$(cat /proc/sys/kernel/random/uuid)"
  "${tar_run[@]}" --name "$tar_name" --mount "type=bind,src=$snapdir${rel:+/$rel},dst=/source,readonly" "$image" \
    -C /source --sparse --numeric-owner -cf - . > "$work/data.tar"
  tar_name=
  step=release
  job_cleanup
  echo "Snapshot taken and archived in $((SECONDS - snap_at)) s, with the engine running" >&2
  detail="snapshot mode"
else
  step=inspect
  engine=$("${compose[@]}" ps -q --status running engine)
  server=$("${compose[@]}" ps -q --status running server)
  [[ -n $engine && -n $server ]] || die "both services must be running for this backup"
  if [[ -n $volume ]]; then
    source_mount="type=volume,src=$volume,dst=/source,readonly" expected="volume $volume"
    format='{{range .Mounts}}{{if eq .Destination "/var/lib/rivet"}}{{.Type}} {{.Name}}{{end}}{{end}}'
  else
    source_mount="type=bind,src=$data_dir,dst=/source,readonly" expected="bind $data_dir"
    format='{{range .Mounts}}{{if eq .Destination "/var/lib/rivet"}}{{.Type}} {{.Source}}{{end}}{{end}}'
  fi
  [[ $(docker inspect -f "$format" "$engine") == "$expected" ]] || die "the selected engine data differs from the running engine mount"
  image=$(docker inspect --format '{{.Image}}' "$engine")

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
  "${tar_run[@]}" --mount "$source_mount" "$image" -C /source --sparse --numeric-owner -cf - . > "$work/data.tar"
  copied_at=$SECONDS
  step=restart
  restart=0
  # The copy is complete either way: publish it, then report a stack that did not come back.
  unhealthy=0
  start_stack || unhealthy=1
  echo "Stop and copy took $((copied_at - stopped_at)) s, engine readiness and server start $((SECONDS - copied_at)) s" >&2
  detail="stop mode"
  (( ! early_server )) || detail="stop mode; server started before the engine reported ready"
fi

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
if [[ $mode == stop ]] && (( unhealthy )); then
  step=restart
  die "the stack did not come back healthy after the copy; $name was published"
fi
status_detail="$name ($detail)"
echo "$name"
