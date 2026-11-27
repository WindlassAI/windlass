#!/usr/bin/env bash
# Loads an archive into a newly generated volume of the env file's project and prints the volume name.
# The archive is a path to a file, or a basename looked up in SELFHOST_BACKUP_DIR or the off-site bucket under
# SELFHOST_RESTORE_SOURCE_PROJECT (default: the env file's own project).
job=restore
source "$(dirname -- "$0")/archive-common.sh"
step=check
given=${2:?usage: restore.sh stack.env archive-path-or-basename}
name=$(basename -- "$given")
archive_name "$name" || die "invalid archive name" 2
source_project=${SELFHOST_RESTORE_SOURCE_PROJECT:-$project}
[[ $source_project =~ ^[a-z0-9][a-z0-9_-]*$ ]] || die "invalid SELFHOST_RESTORE_SOURCE_PROJECT" 2
if [[ $name == *.age ]]; then
  : "${SELFHOST_BACKUP_AGE_IDENTITY:?set the path to the age identity file}"
  [[ -f $SELFHOST_BACKUP_AGE_IDENTITY && -r $SELFHOST_BACKUP_AGE_IDENTITY ]] || die "unreadable age identity file" 2
  prepare_age
fi

step=fetch
fetched="$work/$name"
if [[ $given == */* ]]; then
  [[ -f $given ]] || die "no such archive file" 2
  cp -- "$given" "$fetched"
  [[ ! -f $given.sha256 ]] || cp -- "$given.sha256" "$fetched.sha256"
elif [[ -n $store ]]; then
  from="$SELFHOST_BACKUP_DIR/$source_project/$name"
  [[ -f $from ]] || die "no archive $name for $source_project in SELFHOST_BACKUP_DIR" 2
  cp -- "$from" "$fetched"
  [[ ! -f $from.sha256 ]] || cp -- "$from.sha256" "$fetched.sha256"
else
  remote_setup
  # Only verified uploads have a checksum file, so it is required here.
  rc copyto "$(remote_dir "$source_project")/$name.sha256" "$fetched.sha256"
  rc copyto "$(remote_dir "$source_project")/$name" "$fetched"
fi
if [[ -f $fetched.sha256 ]]; then
  step=verify
  [[ $(sha256_of "$fetched") == "$(cut -c1-64 "$fetched.sha256")" ]] || die "the archive does not match its SHA-256 checksum file"
  echo "SHA-256 matches the checksum file" >&2
fi
if [[ $name == *.age ]]; then
  step=decrypt
  "$age" --decrypt -i "$SELFHOST_BACKUP_AGE_IDENTITY" -o "$work/data.tar.gz" "$fetched"
else
  mv -- "$fetched" "$work/data.tar.gz"
fi
rm -f -- "$fetched"
gzip -t "$work/data.tar.gz"

step=extract
# The volume name is generated here; an existing volume is never a restore target.
nonce=$(cat /proc/sys/kernel/random/uuid)
restored="${project}_restore-$nonce"
! docker volume inspect "$restored" >/dev/null 2>&1 || exit 1
docker volume create --label "com.docker.compose.project=$project" --label com.docker.compose.volume=engine-data \
  --label "wlp.restore=$nonce" "$restored" >/dev/null
[[ $(docker volume inspect -f '{{index .Labels "wlp.restore"}}' "$restored") == "$nonce" ]] || exit 1
complete=0
job_cleanup() {
  if (( ! complete )); then docker volume rm "$restored" >&2; fi
}
docker run --rm --label com.docker.compose.project= --label com.docker.compose.service= -i --network none --read-only --user 0 --entrypoint tar \
  --mount "type=volume,src=$restored,dst=/restore,volume-nocopy" "$image" \
  -C /restore --numeric-owner -xzf - < "$work/data.tar.gz"
complete=1
echo "$restored"
