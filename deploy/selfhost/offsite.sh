#!/usr/bin/env bash
# Uploads finished local archives (engine backups and application exports) to the off-site bucket, verifies each
# copy, applies remote retention to each kind and prunes local copies that are safely off the host. Settings come
# from the SELFHOST_BACKUP_ENV file.
job=offsite
source "$(dirname -- "$0")/archive-common.sh"
step=check
[[ -n ${SELFHOST_BACKUP_ENV:-} ]] || die "Set SELFHOST_BACKUP_ENV to the mode-600 backup settings file" 2
[[ -n $store && -d $store ]] || die "Set SELFHOST_BACKUP_DIR to the directory backup.sh publishes to" 2
count_setting keep_hours SELFHOST_BACKUP_REMOTE_KEEP_HOURS 48 0
count_setting keep_daily SELFHOST_BACKUP_REMOTE_KEEP_DAILY 14 0
count_setting keep_weekly SELFHOST_BACKUP_REMOTE_KEEP_WEEKLY 8 0
count_setting keep_min SELFHOST_BACKUP_REMOTE_KEEP_MIN 7 1
count_setting local_keep SELFHOST_BACKUP_LOCAL_KEEP 2 1
collect_recipients
if (( ${#age_recipients[@]} )); then
  prepare_age
  "$age" "${age_recipients[@]}" </dev/null >/dev/null || die "age refused the configured recipients" 2
fi
remote_setup
dest=$(remote_dir "$project")

local_archives() {
  find "$store" -maxdepth 1 -type f -printf '%f\n' | LC_ALL=C sort | while IFS= read -r n; do
    if published_name "$n"; then echo "$n"; fi
  done
}

# A plaintext local copy is encrypted into the work directory first: only age files leave the host.
upload() { # local archive name
  local name=$1 src="$store/$1" object file sha size remote_size remote_sha
  step="upload $name"
  if [[ -f $src.sha256 && $(sha256_of "$src") != "$(cut -c1-64 "$src.sha256")" ]]; then
    die "the local archive no longer matches its checksum"
  fi
  if [[ $name == *.age ]]; then
    object=$name file=$src
  else
    (( ${#age_recipients[@]} )) || die "the archive is plaintext and no age recipient is set; it stays on this host"
    object=$name.age file="$work/$name.age"
    "$age" "${age_recipients[@]}" -o "$file" "$src"
  fi
  is_age_file "$file" || die "the file lacks the age header; refusing to upload it"
  sha=$(sha256_of "$file")
  size=$(stat -c %s "$file")
  rc copyto "$file" "$dest/$object"
  step="verify $object"
  remote_size=$(rc lsjson --files-only "$dest/$object" | python3 -c 'import json,sys; l=json.load(sys.stdin); print(l[0]["Size"] if len(l)==1 else -1)')
  [[ $remote_size == "$size" ]] || die "remote size $remote_size differs from local $size"
  remote_sha=$(rc hashsum sha256 --download "$dest/$object" | cut -c1-64)
  [[ $remote_sha == "$sha" ]] || die "the downloaded copy's SHA-256 differs from the local file"
  printf '%s  %s\n' "$sha" "$object" > "$work/sidecar"
  rc copyto "$work/sidecar" "$dest/$object.sha256"
  [[ $(rc cat "$dest/$object.sha256") == "$(cat "$work/sidecar")" ]] || die "the uploaded checksum file differs"
  # The marker is what allows the local copy to be pruned.
  printf '%s\n' "object=$object" "sha256=$sha" "uploaded=$(date -u +%Y-%m-%dT%H:%M:%SZ)" > "$work/marker"
  mv -- "$work/marker" "$store/$name.offsite"
  [[ $file == "$src" ]] || rm -f -- "$file"
  uploaded=$((uploaded + 1))
}

uploaded=0
while IFS= read -r name; do
  [[ -e $store/$name.offsite ]] || upload "$name"
done < <(local_archives)

# Remote retention counts only verified copies, those with a checksum file. An upload that never got one is
# removed once it is older than the hourly window; the next run uploads it again if the local copy remains.
step=remote-retention
rc lsjson --files-only "$dest" > "$work/remote.json"
python3 -c '
import json, os, re, sys, time, datetime as dt
names = {o["Name"] for o in json.load(open(sys.argv[1]))}
hours = int(sys.argv[2])
pattern = re.compile(r"^(?:engine|export)-(\d{8}T\d{6})\.\d{9}Z-[0-9a-f-]{36}\.tar\.gz(\.age)?$")
with open(sys.argv[3], "w") as verified, open(sys.argv[4], "w") as stray:
    for name in sorted(names):
        if name.endswith(".sha256"):
            if pattern.match(name[:-7]) and name[:-7] not in names:
                stray.write(name + "\n")
            continue
        match = pattern.match(name)
        if not match:
            continue
        if name + ".sha256" in names:
            verified.write(name + "\n")
        else:
            at = dt.datetime.strptime(match[1], "%Y%m%dT%H%M%S").replace(tzinfo=dt.timezone.utc)
            now = float(os.environ.get("SELFHOST_BACKUP_RETENTION_NOW") or time.time())
            if now - at.timestamp() > hours * 3600:
                stray.write(name + "\n")
' "$work/remote.json" "$keep_hours" "$work/verified" "$work/stray"
retention_plan "$keep_hours" "$keep_daily" "$keep_weekly" "$keep_min" < "$work/verified" > "$work/drop"
kept=$(( $(wc -l < "$work/verified") - $(wc -l < "$work/drop") ))
(( kept >= keep_min || kept == $(wc -l < "$work/verified") )) || die "retention would keep only $kept copies"
deleted=0
while IFS= read -r old; do
  rc deletefile "$dest/$old"
  rc deletefile "$dest/$old.sha256"
  deleted=$((deleted + 1))
done < "$work/drop"
while IFS= read -r old; do rc deletefile "$dest/$old"; done < "$work/stray"

# Local copies: the newest of each kind stay; older ones go only once their upload was verified.
step=local-prune
pruned=0
for kind in engine export; do
  mapfile -t locals < <(local_archives | grep "^$kind-" || true)
  for (( i = 0; i < ${#locals[@]} - local_keep; i++ )); do
    old=${locals[i]}
    [[ -f $store/$old.offsite ]] || continue
    rm -f -- "$store/$old" "$store/$old.sha256" "$store/$old.offsite"
    pruned=$((pruned + 1))
  done
done
# Checksums and markers whose archive is gone.
find "$store" -maxdepth 1 -type f \( -name '*.sha256' -o -name '*.offsite' \) -printf '%f\n' | while IFS= read -r f; do
  base=${f%.*}
  if published_name "$base" && [[ ! -e $store/$base ]]; then rm -f -- "$store/$f"; fi
done

status_detail="uploaded $uploaded, remote kept $kept, remote deleted $deleted, local pruned $pruned"
echo "$status_detail" >&2
