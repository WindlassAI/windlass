#!/usr/bin/env bash
# Fetches one application export (export.sh), verifies its checksum, decrypts and decompresses it into a tar file.
# The export is a path to a file, or a basename looked up in SELFHOST_BACKUP_DIR or the off-site bucket under the env
# file's project (SELFHOST_RESTORE_SOURCE_PROJECT selects another). Exports are always encrypted: it needs
# SELFHOST_BACKUP_AGE_IDENTITY. Used by import-drill.sh; the stack itself is only read.
#   fetch-export.sh stack.env export-path-or-basename destination.tar
job=fetch-export
# Its own lock: fetching a copy never waits for, or holds up, a backup or an export.
archive_lock=fetch-export
source "$(dirname -- "$0")/archive-common.sh"
step=check
given=${2:?usage: fetch-export.sh stack.env export-path-or-basename destination.tar}
dest=${3:?usage: fetch-export.sh stack.env export-path-or-basename destination.tar}
name=$(basename -- "$given")
export_name "$name" || die "not an export's name: $name" 2
[[ ! -e $dest ]] || die "the destination exists already" 2
source_project=${SELFHOST_RESTORE_SOURCE_PROJECT:-$project}
[[ $source_project =~ ^[a-z0-9][a-z0-9_-]*$ ]] || die "invalid SELFHOST_RESTORE_SOURCE_PROJECT" 2
: "${SELFHOST_BACKUP_AGE_IDENTITY:?set the path to the age identity file}"
[[ -f $SELFHOST_BACKUP_AGE_IDENTITY && -r $SELFHOST_BACKUP_AGE_IDENTITY ]] || die "unreadable age identity file" 2
prepare_age

step=fetch
fetched="$work/$name"
if [[ $given == */* ]]; then
  [[ -f $given ]] || die "no such export file" 2
  cp -- "$given" "$fetched"
  [[ ! -f $given.sha256 ]] || cp -- "$given.sha256" "$fetched.sha256"
elif [[ -n $store ]]; then
  from="$SELFHOST_BACKUP_DIR/$source_project/$name"
  [[ -f $from ]] || die "no export $name for $source_project in SELFHOST_BACKUP_DIR" 2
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
  [[ $(sha256_of "$fetched") == "$(cut -c1-64 "$fetched.sha256")" ]] || die "the export does not match its SHA-256 checksum file"
  echo "SHA-256 matches the checksum file" >&2
fi
is_age_file "$fetched" || die "the export lacks the age header"

step=decrypt
"$age" --decrypt -i "$SELFHOST_BACKUP_AGE_IDENTITY" -o "$work/export.tar.gz" "$fetched"
rm -f -- "$fetched"
gzip -t "$work/export.tar.gz"
step=unpack
gzip -dc "$work/export.tar.gz" > "$work/export.tar"
tar -tf "$work/export.tar" manifest.json >/dev/null 2>&1 || die "the export has no manifest"
mv -- "$work/export.tar" "$dest"
