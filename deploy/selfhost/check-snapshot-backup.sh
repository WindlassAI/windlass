#!/usr/bin/env bash
# Local-only check of snapshot backups: a thin pool on a loop device over a sparse file (data-disk.sh, with a
# throwaway fstab), a throwaway engine on it, backups taken while the engine runs, and the archives checked and
# restored. Needs Linux, passwordless sudo, LVM (with thin-provisioning-tools), xfsprogs, Docker and an expendable age
# keypair. It never touches a real disk, /etc/fstab or another project's containers, and removes everything it made.
#   SELFHOST_CHECK_ENGINE_IMAGE=<engine image> SELFHOST_BACKUP_AGE_RECIPIENT=age1... \
#   SELFHOST_BACKUP_AGE_IDENTITY=<identity file> deploy/selfhost/check-snapshot-backup.sh
set -euo pipefail
umask 077
kit=$(cd -- "$(dirname -- "$0")" && pwd)
: "${SELFHOST_CHECK_ENGINE_IMAGE:?name the engine image to run}" "${SELFHOST_BACKUP_AGE_RECIPIENT:?}" "${SELFHOST_BACKUP_AGE_IDENTITY:?}"
project=${SELFHOST_CHECK_PROJECT:-wlp-snapcheck}
port=${SELFHOST_CHECK_GATEWAY_PORT:-36520}
[[ $project =~ ^wlp-snapcheck(-[a-z0-9]+)*$ ]] || { echo "the project must be wlp-snapcheck or wlp-snapcheck-<suffix>" >&2; exit 2; }
vg=${project//-/_}_vg
sudo -n true || { echo "needs passwordless sudo" >&2; exit 2; }
docker image inspect "$SELFHOST_CHECK_ENGINE_IMAGE" >/dev/null
[[ -z $(docker ps -aq --filter "label=com.docker.compose.project=$project") ]] || { echo "containers of $project exist; remove them first" >&2; exit 2; }
! sudo -n vgs "$vg" >/dev/null 2>&1 || { echo "volume group $vg exists; remove it first" >&2; exit 2; }
! (exec 3<>"/dev/tcp/127.0.0.1/$port") 2>/dev/null || { echo "port $port is in use" >&2; exit 2; }
# Compose prefers the shell's variables over an env file: only the file written below decides the stack.
while IFS= read -r var; do unset "$var"; done < <(compgen -e | grep -E '^(COMPOSE_|WLP_|RIVET_|SELFHOST_)' |
  grep -vE '^SELFHOST_(BACKUP|CHECK)_')

cache=$HOME/.cache/wlp-snapcheck
mkdir -p -- "$cache/tools"
work=$(mktemp -d "$cache/run.XXXXXXXX")
mnt=$work/engine-disk
stack=$work/stack.env
dc=(docker compose --env-file "$stack" -f "$kit/compose.yaml" -f "$work/check.compose.yaml")
loops=()
failures=0
fail() { echo "FAIL $*" >&2; failures=$((failures + 1)); }
teardown() {
  local status=$?
  trap - EXIT
  if [[ -f $stack ]] && [[ -n $(docker ps -aq --filter "label=com.docker.compose.project=$project") ]]; then
    "${dc[@]}" down --timeout 30 >/dev/null 2>&1 || status=1
  fi
  docker volume ls -q --filter "label=com.docker.compose.project=$project" --filter label=wlp.restore |
    xargs -r docker volume rm >/dev/null || status=1
  docker image rm "$project-engine:check" >/dev/null 2>&1 || true
  while read -r target; do sudo -n umount -l -- "$target" || status=1; done < <(findmnt -rn -o TARGET | grep -E "^($work/|/run/windlass-backup/$project$)" || true)
  sudo -n rmdir -- "/run/windlass-backup/$project" 2>/dev/null || true
  if sudo -n vgs "$vg" >/dev/null 2>&1; then sudo -n vgremove -qq -f -- "$vg" || status=1; fi
  for loop in "${loops[@]}"; do
    sudo -n pvremove -qq -- "$loop" 2>/dev/null || true
    sudo -n losetup -d "$loop" || status=1
  done
  [[ ! -d $mnt ]] || sudo -n chattr -i "$mnt" || true
  sudo -n rm -rf -- "$work"
  (( status == 0 && failures == 0 )) || echo "check-snapshot-backup FAILED" >&2
  exit "$status"
}
trap teardown EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

new_loop() { # size
  local file
  file=$(mktemp "$work/disk.XXXXXXXX")
  truncate -s "$1" -- "$file"
  loops+=("$(sudo -n losetup --find --show -- "$file")")
}
disk() { sudo -n env SELFHOST_DATA_VG="$vg" SELFHOST_DATA_FSTAB="$work/fstab" "$kit/data-disk.sh" "$@"; }

# The disk: refusals, a dry run that changes nothing, then the layout, and a second run that changes nothing.
: > "$work/fstab"
new_loop 20G; disk_dev=${loops[0]}
new_loop 64M; other=${loops[1]}
sudo -n mkfs.ext4 -q -- "$other"
if disk "$other" "$mnt" >/dev/null 2>&1; then fail "data-disk accepted a device with a filesystem"; fi
if disk "$disk_dev" / >/dev/null 2>&1; then fail "data-disk accepted / as the mountpoint"; fi
if disk "$disk_dev" "$mnt" 4G >/dev/null 2>&1; then fail "data-disk accepted an LV too small for the engine"; fi
plan=$(disk --dry-run "$disk_dev" "$mnt" 15G)
[[ $plan == *'more than half the pool'* ]] || fail "no warning for an LV larger than half the pool: $plan"
plan=$(disk --dry-run "$disk_dev" "$mnt")
[[ $plan == *"would run: lvcreate"* && $plan == *"would append to $work/fstab"* ]] || fail "dry run did not print the plan: $plan"
[[ $(sudo -n wipefs --noheadings --output TYPE -- "$disk_dev") == "" && ! -s $work/fstab ]] || fail "the dry run changed something"
disk "$disk_dev" "$mnt" > "$work/disk.out" || { cat "$work/disk.out" >&2; exit 1; }
! grep -q 'warning' "$work/disk.out" || fail "warnings for the default layout: $(cat "$work/disk.out")"
again=$(disk "$disk_dev" "$mnt") || fail "a second data-disk run failed"
[[ $again == *"already part of this layout (vg)"* && $(grep -c " $mnt " "$work/fstab") == 1 ]] || fail "the second run was not a no-op: $again"
[[ $(findmnt -n -o FSTYPE --mountpoint "$mnt") == xfs ]] || fail "the LV is not mounted"
[[ $(sudo -n stat -c '%u:%g %a' -- "$mnt/data") == '1000:1000 700' ]] || fail "data directory ownership"
if disk "${loops[0]}" "$work/elsewhere" >/dev/null 2>&1; then fail "data-disk accepted a second mountpoint for the LV"; fi

# A throwaway engine on the directory.
token=$(openssl rand -hex 24)
printf '%s\n' "COMPOSE_PROJECT_NAME=$project" "SELFHOST_DATA_DIR=$mnt/data" SELFHOST_ENGINE_TAG=check \
  "SELFHOST_GATEWAY_PORT=$port" "SELFHOST_HTTP_PORT=$((port + 1))" "RIVET_ADMIN_TOKEN=$token" \
  "WLP_PUBLIC_ENDPOINT=http://127.0.0.1:$port" "WLP_PUBLIC_URL=http://127.0.0.1:$((port + 1))" \
  "WLP_SECRET=$(openssl rand -hex 32)" WLP_DEMO=1 WLP_SANDBOX=fake > "$stack"
ln -s -- "$cache/tools" "$work/tools"
# Lower priority than any real stack, and no restarts.
printf '%s\n' 'services:' '  engine: { cpu_shares: 256, cpus: 1, restart: "no" }' > "$work/check.compose.yaml"
docker tag "$SELFHOST_CHECK_ENGINE_IMAGE" "$project-engine:check"
"${dc[@]}" up -d --no-build --no-deps --wait --wait-timeout 300 engine >/dev/null 2>&1 || { "${dc[@]}" logs engine >&2; exit 1; }
engine=$("${dc[@]}" ps -q engine)
started() { docker inspect -f '{{.State.Status}} {{.State.Paused}} {{.State.StartedAt}} {{.RestartCount}}' "$engine"; }
before=$(started)
[[ $before == 'running false '* ]] || fail "engine not running: $before"

# Refusals before anything is touched: a volume stack asked for snapshot mode, both settings at once.
sed "s|^SELFHOST_DATA_DIR=.*|SELFHOST_VOLUME=${project}_none|" "$stack" > "$work/volume.env"
if out=$(SELFHOST_BACKUP_DIR=$work/backups SELFHOST_BACKUP_MODE=snapshot "$kit/backup.sh" "$work/volume.env" 2>&1) || [[ $out != *"snapshot mode needs SELFHOST_DATA_DIR"* ]]; then
  fail "snapshot mode on a volume was not refused: $out"
fi
{ cat "$stack"; echo "SELFHOST_VOLUME=${project}_none"; } > "$work/both.env"
if out=$(SELFHOST_BACKUP_DIR=$work/backups "$kit/backup.sh" "$work/both.env" 2>&1) || [[ $out != *"not both"* ]]; then
  fail "both SELFHOST_VOLUME and SELFHOST_DATA_DIR were accepted: $out"
fi

# Pool room: grow the LV to the whole pool, as the README describes, so less than its size is free in the pool.
# A file outside the engine's directory must stay out of the archive.
pool_bytes=$(sudo -n lvs --noheadings --units b --nosuffix -o lv_size -- "$vg/engine_pool" | tr -d ' ')
sudo -n lvextend -qq -L "${pool_bytes}b" -- "$vg/engine"
sudo -n xfs_growfs "$mnt" >/dev/null
sudo -n dd if=/dev/zero of="$mnt/fill" bs=1M count=8 conv=fsync status=none
if out=$(SELFHOST_BACKUP_DIR=$work/backups "$kit/backup.sh" "$stack" 2>&1) || [[ $out != *"lacks room for a snapshot"* ]]; then
  fail "a short pool was not refused: $out"
fi
[[ -z $(sudo -n lvs --noheadings -o lv_name -S lv_tags=wlp_backup -- "$vg") ]] || fail "a refused run left a snapshot"

# A snapshot left mounted by an interrupted run goes at the next run.
sudo -n lvcreate -qq --snapshot --addtag wlp_backup -n engine_backup_stale -- "$vg/engine"
sudo -n lvchange -qq -ay -K -- "$vg/engine_backup_stale"
sudo -n mkdir -p -- "/run/windlass-backup/$project"
sudo -n mount -t xfs -o ro,nouuid -- "/dev/$vg/engine_backup_stale" "/run/windlass-backup/$project"

# The backup, while the engine runs, with half the LV as the reserve.
archive=$(SELFHOST_BACKUP_DIR=$work/backups SELFHOST_BACKUP_SNAPSHOT_RESERVE=50 "$kit/backup.sh" "$stack" 2> "$work/backup.err") ||
  { cat "$work/backup.err" >&2; exit 1; }
cat "$work/backup.err" >&2
grep -q 'Backup mode: snapshot' "$work/backup.err" || fail "auto mode did not pick snapshot"
grep -q 'left by an earlier run' "$work/backup.err" || fail "the stale snapshot was not reported"
[[ $(started) == "$before" ]] || fail "the engine was stopped, paused or restarted: $before -> $(started)"
[[ -z $(sudo -n lvs --noheadings -o lv_name -S lv_tags=wlp_backup -- "$vg") ]] || fail "a snapshot was left behind"
! findmnt -rn -o TARGET | grep -q "^/run/windlass-backup/$project$" || fail "a snapshot is still mounted"
grep -qx "last_success_detail=$archive (snapshot mode)" "$work/$project.backup.status" || fail "status detail lacks the mode"

# An interrupted run: TERM while the snapshot is mounted. The trap unmounts and removes it.
SELFHOST_BACKUP_DIR=$work/backups SELFHOST_BACKUP_SNAPSHOT_RESERVE=50 "$kit/backup.sh" "$stack" >/dev/null 2> "$work/interrupted.err" &
pid=$!
for _ in $(seq 300); do
  ! findmnt -rn -o TARGET | grep -qx "/run/windlass-backup/$project" || break
  kill -0 "$pid" 2>/dev/null || break
  sleep 0.1
done
kill -TERM "$pid" 2>/dev/null || true
code=0
wait "$pid" || code=$?
if (( code == 143 )); then
  [[ -z $(sudo -n lvs --noheadings -o lv_name -S lv_tags=wlp_backup -- "$vg") ]] || fail "the interrupted run left a snapshot"
  ! findmnt -rn -o TARGET | grep -qx "/run/windlass-backup/$project" || fail "the interrupted run left the snapshot mounted"
  grep -q '^last_error=.*terminated' "$work/$project.backup.status" || fail "the interrupted run was not recorded"
  interrupted="interrupted run cleaned up"
else
  interrupted="interrupted run finished before the signal (exit $code)"
fi
[[ $(started) == "$before" ]] || fail "the engine was stopped, paused or restarted: $before -> $(started)"

# The archive: an age file with a matching checksum, a tar rooted at the data directory, and restorable.
file=$work/backups/$project/$archive
[[ $archive == *.tar.gz.age ]] || fail "missing .age suffix"
cmp --silent --bytes=21 "$file" <(printf %s age-encryption.org/v1) || fail "missing age header"
[[ $(cut -c1-64 "$file.sha256") == "$(sha256sum < "$file" | cut -c1-64)" ]] || fail "checksum file does not match"
age_bundle=$(find "$cache/tools" -name 'age-v*-linux-*.tar.gz' | head -n 1)
tar -xzf "$age_bundle" -C "$work" age/age
"$work/age/age" --decrypt -i "$SELFHOST_BACKUP_AGE_IDENTITY" "$file" | tar -tzf - > "$work/listing"
top=$(grep -Eo '^\./[^/]*' "$work/listing" | sort -u | paste -sd' ' -)
[[ $(head -n 1 "$work/listing") == ./ && $top == *'./log'* && $top == *'./objects'* && $top != *'./data'* ]] ||
  fail "unexpected top-level entries: $(head -n 1 "$work/listing") $top"
! grep -q '^\./fill$' "$work/listing" || fail "the archive holds files from outside the data directory"
restored=$("$kit/restore.sh" "$stack" "$file" 2>/dev/null) || fail "restore.sh could not load the archive"
if [[ -n ${restored:-} ]]; then
  restored_top=$(docker run --rm --network none --user 0 --entrypoint ls -v "$restored:/r:ro" "$project-engine:check" -A /r | paste -sd' ' -)
  [[ " $restored_top " == *' log '* && " $restored_top " == *' objects '* ]] || fail "restored volume holds: $restored_top"
  # An engine must start on the snapshot's copy, the state after a power cut. This also moves the stack from the
  # directory to a volume, as a rollback does.
  "${dc[@]}" down --timeout 60 >/dev/null 2>&1
  sed -i "s|^SELFHOST_DATA_DIR=.*|SELFHOST_VOLUME=$restored|" "$stack"
  "${dc[@]}" up -d --no-build --no-deps --wait --wait-timeout 300 engine >/dev/null 2>&1 ||
    { "${dc[@]}" logs --tail 20 engine >&2; fail "the engine did not become healthy on the restored archive"; }
fi
(( failures == 0 )) || exit 1
echo "PASS disk layout and refusals, snapshot backup with the engine running ($top), room check, stale snapshot removed, $interrupted, engine healthy on the restored archive" >&2
