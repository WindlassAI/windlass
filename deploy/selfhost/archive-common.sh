# Shared by backup.sh, export.sh, offsite.sh and restore.sh. Archives are named by time, so names sort chronologically.
# The caller sets `job` before sourcing; backup, export and offsite runs leave a status file for alerting. export.sh
# also sets `archive_lock=export`: an export reads the running stack for up to an hour and must not hold up a backup.
set -euo pipefail
umask 077
kit=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
job=${job:-archive}
step=start
reason=

# Settings may come from a private file, so credentials never appear on a command line.
load_backup_env() {
  local file=$1 line key value mode
  [[ -f $file && ! -L $file ]] || { echo "Backup settings file not found: $file" >&2; return 2; }
  read -r mode < <(stat -c '%u %a' -- "$file")
  [[ ${mode%% *} == "$(id -u)" ]] && (( (8#${mode##* } & 8#077) == 0 )) || {
    echo "Backup settings file must be owned by $(id -un) and readable by no one else (mode 600)" >&2
    return 2
  }
  while IFS= read -r line || [[ -n $line ]]; do
    [[ $line =~ ^[[:space:]]*(#|$) ]] && continue
    # Only backup settings, so the file cannot redirect Compose or the stack.
    [[ $line =~ ^(export[[:space:]]+)?(SELFHOST_BACKUP_[A-Z0-9_]+)=(.*)$ ]] || {
      echo "Backup settings file: only SELFHOST_BACKUP_*=value lines are accepted" >&2
      return 2
    }
    key=${BASH_REMATCH[2]} value=${BASH_REMATCH[3]}
    if [[ $value =~ ^\'(.*)\'$ || $value =~ ^\"(.*)\"$ ]]; then value=${BASH_REMATCH[1]}; fi
    export "$key=$value"
  done < "$file"
}
if [[ -n ${SELFHOST_BACKUP_ENV:-} ]]; then load_backup_env "$SELFHOST_BACKUP_ENV"; fi

compose=(docker compose --env-file "${1:?stack env file required}" -f "$kit/compose.yaml")
# Project names, image tags, the engine's data and the gateway port all come from Compose's resolution of the env
# file. The data is either a Docker volume (SELFHOST_VOLUME: `volume` is set) or a host directory (SELFHOST_DATA_DIR:
# `data_dir` is set).
mapfile -t stack < <("${compose[@]}" config --format json | python3 -c '
import sys,json
c=json.load(sys.stdin)
engine=c["services"]["engine"]
data=[v for v in engine.get("volumes", []) if v.get("target") == "/var/lib/rivet"]
volume=data_dir=""
if len(data) == 1 and data[0]["type"] == "volume":
    volume=c["volumes"][data[0]["source"]]["name"]
elif len(data) == 1 and data[0]["type"] == "bind":
    data_dir=data[0]["source"]
else:
    sys.exit("the engine has no single data mount at /var/lib/rivet")
print(c["name"], engine["image"], volume, data_dir, engine["ports"][0]["published"], sep="\n")')
[[ ${#stack[@]} == 5 ]] || exit 1
project=${stack[0]} image=${stack[1]} volume=${stack[2]} data_dir=${stack[3]} gateway_port=${stack[4]}
# Locks, the tool cache and temporary files live beside the stack env file, as private as it is.
root=$(cd -- "$(dirname -- "$1")" && pwd)
status_file=
if [[ $job == backup || $job == offsite || $job == export ]]; then
  status_dir=${SELFHOST_BACKUP_STATUS_DIR:-$root}
  mkdir -p -- "$status_dir"
  status_file="$status_dir/$project.$job.status"
fi
status_detail=

# One machine-readable file per job: the last success survives a failure and the reverse.
write_status() {
  [[ -n $status_file ]] || return 0
  local now previous success detail error error_at
  now=$(date -u +%Y-%m-%dT%H:%M:%SZ)
  previous() { sed -n "s/^$1=//p" "$status_file" 2>/dev/null | head -n 1; }
  success=$(previous last_success) detail=$(previous last_success_detail)
  error=$(previous last_error) error_at=$(previous last_error_at)
  if (( $1 == 0 )); then
    success=$now detail=$status_detail result=ok
  else
    error="$step: ${reason:-exit $1}" error_at=$now result=error
  fi
  printf '%s\n' "job=$job" "project=$project" "result=$result" "last_run=$now" "last_success=$success" \
    "last_success_detail=$detail" "last_error=${error//$'\n'/ }" "last_error_at=$error_at" > "$status_file.tmp"
  mv -- "$status_file.tmp" "$status_file"
}

# Every exit runs the job's cleanup, prints one line on failure and records the outcome.
finish() {
  local status=$?
  trap - EXIT
  if declare -F job_cleanup >/dev/null && ! job_cleanup; then
    (( status )) || status=1
    reason=${reason:-cleanup failed}
  fi
  rm -rf -- "${work:-}"
  if (( status )); then echo "$job FAILED for $project at $step: ${reason:-exit $status}" >&2; fi
  write_status "$status" || echo "Could not write $status_file" >&2
  exit "$status"
}
die() { reason=$1; exit "${2:-1}"; }
trap finish EXIT
trap 'reason=interrupted; exit 130' INT
trap 'reason=terminated; exit 143' TERM

# Compose mounts SELFHOST_DATA_DIR when both are set; refuse that, so a restore that edits SELFHOST_VOLUME cannot be
# silently ignored. Compose reads the shell's value before the env file's.
if [[ -n $data_dir ]]; then
  configured_volume=${SELFHOST_VOLUME-$(sed -n 's/^[[:space:]]*SELFHOST_VOLUME=//p' "$1" | tail -n 1)}
  [[ -z $configured_volume || $configured_volume == "''" || $configured_volume == '""' ]] ||
    die "set either SELFHOST_VOLUME or SELFHOST_DATA_DIR in the stack env file, not both" 2
fi

mkdir -p "$root"
exec 9>"$root/$project.${archive_lock:-archive}.lock"
flock -n 9 || die "another archive operation is active for $project"
work=$(mktemp -d "$root/archive.XXXXXXXX")

store=
if [[ -n ${SELFHOST_BACKUP_DIR:-} ]]; then store="$SELFHOST_BACKUP_DIR/$project"; fi

# Accept only archive basenames generated here. The timestamp sorts chronologically. Engine archives (backup.sh) are
# what restore.sh takes; application exports (export.sh) are published beside them and uploaded with them.
archive_name() {
  [[ $1 =~ ^engine-[0-9]{8}T[0-9]{6}\.[0-9]{9}Z-[0-9a-f-]{36}\.tar\.gz(\.age)?$ ]]
}
export_name() {
  [[ $1 =~ ^export-[0-9]{8}T[0-9]{6}\.[0-9]{9}Z-[0-9a-f-]{36}\.tar\.gz\.age$ ]]
}
published_name() { archive_name "$1" || export_name "$1"; }

is_age_file() { cmp --silent --bytes=21 "$1" <(printf %s age-encryption.org/v1); }

sha256_of() { sha256sum < "$1" | cut -c1-64; }

# Reads archive names on stdin and prints those the policy drops: everything newer than `hours` stays,
# plus the newest archive of each of the latest `daily` UTC days and `weekly` ISO weeks that have one,
# and never fewer than the `minimum` newest. Extra archives on one day (pre-deploy copies) share its slot.
# Engine archives and exports are each kept by the policy on their own: one kind never takes the other's slots.
retention_plan() {
  python3 -c '
import datetime as dt, os, re, sys, time
hours, daily, weekly, minimum = map(int, sys.argv[1:5])
pattern = re.compile(r"^(engine|export)-(\d{8}T\d{6})\.\d{9}Z-[0-9a-f-]{36}\.tar\.gz(\.age)?$")
kinds = {}
for line in sys.stdin:
    name = line.rstrip("\n")
    match = pattern.match(name)
    if match:
        at = dt.datetime.strptime(match[2], "%Y%m%dT%H%M%S").replace(tzinfo=dt.timezone.utc)
        kinds.setdefault(match[1], []).append((at, name))
# A fixed clock for the offline check only.
now = float(os.environ.get("SELFHOST_BACKUP_RETENTION_NOW") or time.time())
for found in kinds.values():
    found.sort(reverse=True)
    keep = {name for _, name in found[:minimum]}
    days, weeks = set(), set()
    for at, name in found:
        if now - at.timestamp() <= hours * 3600:
            keep.add(name)
        if at.date() not in days and len(days) < daily:
            days.add(at.date())
            keep.add(name)
        week = at.isocalendar()[:2]
        if week not in weeks and len(weeks) < weekly:
            weeks.add(week)
            keep.add(name)
    for _, name in found:
        if name not in keep:
            print(name)
' "$@"
}

count_setting() { # output-variable setting default minimum
  local value=${!2:-$3}
  [[ $value =~ ^[0-9]+$ ]] && (( value >= $4 )) || die "$2 must be a whole number of at least $4" 2
  printf -v "$1" '%s' "$value"
}

# Download once into the cache, verify the pinned SHA-256 on every use.
fetch_pinned() { # url bundle-name sha256
  local cache="$root/tools" bundle
  mkdir -p -- "$cache"
  bundle="$cache/$2"
  if [[ ! -f $bundle ]]; then
    curl --fail --silent --show-error --location --proto '=https' --proto-redir '=https' "$1" -o "$work/$2"
    echo "$3  $work/$2" | sha256sum --check --status || { echo "$2 checksum mismatch" >&2; return 1; }
    mv -- "$work/$2" "$bundle"
  fi
  echo "$3  $bundle" | sha256sum --check --status || { echo "$2 checksum mismatch" >&2; return 1; }
  pinned=$bundle
}

prepare_age() {
  local arch hash
  case $(uname -m) in
    x86_64) arch=amd64; hash=cbe24006683f8eb669266162894b9a522a1af52f2665fbc63a4bb032ed26ac10 ;;
    aarch64) arch=arm64; hash=6b8dc4333c53a5a57c9e5834e3a48f92605d7154014cd07269ff3327db5d37f4 ;;
    *) echo "The pinned age release requires Linux amd64 or arm64" >&2; return 1 ;;
  esac
  fetch_pinned "https://github.com/FiloSottile/age/releases/download/v1.3.2/age-v1.3.2-linux-$arch.tar.gz" \
    "age-v1.3.2-linux-$arch.tar.gz" "$hash"
  tar -xzf "$pinned" -C "$work" age/age
  age="$work/age/age"
}

# Hashes from the release's PGP-signed SHA256SUMS (key FBF737ECE9F8AB18604BD2AC93935E02FF3B54FA).
prepare_rclone() {
  local arch hash
  case $(uname -m) in
    x86_64) arch=amd64; hash=349ac8fba6ff65d6247043f1750cdcb518ec5d500ef91463a10d37c0ccdf3702 ;;
    aarch64) arch=arm64; hash=7e1e8d69654941b7b7df84ee74c5f7fb09cce7d5496947fb7bf16b55ff427d10 ;;
    *) echo "The pinned rclone release requires Linux amd64 or arm64" >&2; return 1 ;;
  esac
  fetch_pinned "https://github.com/rclone/rclone/releases/download/v1.75.2/rclone-v1.75.2-linux-$arch.zip" \
    "rclone-v1.75.2-linux-$arch.zip" "$hash"
  python3 -c '
import shutil, sys, zipfile
with zipfile.ZipFile(sys.argv[1]) as z, z.open(sys.argv[2]) as src, open(sys.argv[3], "wb") as dst:
    shutil.copyfileobj(src, dst)' "$pinned" "rclone-v1.75.2-linux-$arch/rclone" "$work/rclone"
  chmod 700 "$work/rclone"
  rclone="$work/rclone"
}

# The owner's key and an optional second one: a single public key, a file of public keys, or both.
age_recipients=()
collect_recipients() {
  local one=${SELFHOST_BACKUP_AGE_RECIPIENT:-} file=${SELFHOST_BACKUP_AGE_RECIPIENTS_FILE:-}
  if [[ -n $one ]]; then
    [[ $one != AGE-SECRET-KEY-* ]] || die "SELFHOST_BACKUP_AGE_RECIPIENT holds a private key; give this host only the public age1... key" 2
    age_recipients+=(-r "$one")
  fi
  if [[ -n $file ]]; then
    [[ -f $file && -r $file ]] || die "Unreadable SELFHOST_BACKUP_AGE_RECIPIENTS_FILE" 2
    ! grep -q AGE-SECRET-KEY "$file" || die "The recipients file holds a private key; keep only public keys on this host" 2
    age_recipients+=(-R "$file")
  fi
}

# The off-site bucket through rclone, configured from the environment only: no rclone config file is read.
remote_setup() {
  : "${SELFHOST_BACKUP_BUCKET:?required}" "${SELFHOST_BACKUP_ENDPOINT:?required}"
  : "${SELFHOST_BACKUP_ACCESS_KEY_ID:?required}" "${SELFHOST_BACKUP_SECRET_ACCESS_KEY:?required}"
  prefix=${SELFHOST_BACKUP_PREFIX:-}
  [[ -z $prefix || $prefix =~ ^[A-Za-z0-9._-]+(/[A-Za-z0-9._-]+)*$ ]] || die "SELFHOST_BACKUP_PREFIX must be a relative path without a trailing slash" 2
  prepare_rclone
  export RCLONE_CONFIG_WLPOFFSITE_TYPE=s3
  export RCLONE_CONFIG_WLPOFFSITE_PROVIDER=${SELFHOST_BACKUP_PROVIDER:-Cloudflare}
  export RCLONE_CONFIG_WLPOFFSITE_ENDPOINT=$SELFHOST_BACKUP_ENDPOINT
  export RCLONE_CONFIG_WLPOFFSITE_REGION=${SELFHOST_BACKUP_REGION:-auto}
  export RCLONE_CONFIG_WLPOFFSITE_ACCESS_KEY_ID=$SELFHOST_BACKUP_ACCESS_KEY_ID
  export RCLONE_CONFIG_WLPOFFSITE_SECRET_ACCESS_KEY=$SELFHOST_BACKUP_SECRET_ACCESS_KEY
  export RCLONE_CONFIG_WLPOFFSITE_ENV_AUTH=false
  # A bucket-scoped token cannot create or inspect buckets.
  export RCLONE_CONFIG_WLPOFFSITE_NO_CHECK_BUCKET=true
}
remote_dir() { printf 'wlpoffsite:%s/%s%s' "$SELFHOST_BACKUP_BUCKET" "${prefix:+$prefix/}" "$1"; }
# Single-part uploads up to 4 GiB, so the object's ETag is its MD5 and rclone checks it.
rc() { "$rclone" --config "" -q --stats 0 --retries 3 --low-level-retries 10 --s3-upload-cutoff 4Gi "$@"; }
