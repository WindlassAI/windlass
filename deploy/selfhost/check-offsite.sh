#!/usr/bin/env bash
# Offline check of offsite.sh and restore.sh against a loopback S3 stand-in (rclone serve s3) with throwaway
# age keys. No stack is started; everything lives in a temporary directory that is removed at the end.
#   check-offsite.sh [archive.tar.gz]
# Give a copy of a real archive to exercise a full-size upload; a small generated one is used otherwise.
# SELFHOST_TOOLS_CACHE may name a directory holding the pinned age and rclone downloads.
# With SELFHOST_CHECK_ENGINE_IMAGE set to a local engine image, restore.sh also extracts into a scratch volume.
set -euo pipefail
umask 077
kit=$(cd -- "$(dirname -- "$0")" && pwd)
sample=${1:-}
tmp=$(mktemp -d "${TMPDIR:-/tmp}/wlp-offsite-check.XXXXXXXX")
server_pid=
cleanup() {
  [[ -z $server_pid ]] || kill "$server_pid" 2>/dev/null || true
  docker image rm wlp-offsite-check-engine:check >/dev/null 2>&1 || true
  rm -rf -- "$tmp"
}
trap cleanup EXIT
failures=0
fail() { echo "FAIL $*" >&2; failures=$((failures + 1)); }
ok() { echo "ok   $*" >&2; }

stack_env() { # directory project
  mkdir -p "$1"
  printf '%s\n' "COMPOSE_PROJECT_NAME=$2" SELFHOST_HTTP_PORT=1 SELFHOST_GATEWAY_PORT=2 "SELFHOST_VOLUME=$2_none" \
    SELFHOST_RELEASE=check SELFHOST_ENGINE_TAG=check RIVET_ADMIN_TOKEN=x WLP_SECRET=x WLP_PUBLIC_URL=http://127.0.0.1:1 \
    WLP_PUBLIC_ENDPOINT=http://127.0.0.1:2 WLP_DEMO=0 WLP_SANDBOX=fake > "$1/stack.env"
}
stack_env "$tmp/stack" wlp-offsite-check
stack_env "$tmp/retention" wlp-offsite-retention
for d in stack retention; do
  mkdir -p "$tmp/$d/tools"
  if [[ -n ${SELFHOST_TOOLS_CACHE:-} ]]; then cp -- "$SELFHOST_TOOLS_CACHE"/{age-v1.3.2-*,rclone-v1.75.2-*} "$tmp/$d/tools/" 2>/dev/null || true; fi
done

# The pinned tools, through the scripts' own download and checksum code.
mkdir -p "$tmp/bin"
(
  job=check
  source "$kit/archive-common.sh" "$tmp/stack/stack.env"
  prepare_rclone
  prepare_age
  cp -- "$rclone" "$age" "$tmp/bin/"
  tar -xzf "$tmp/stack/tools"/age-v1.3.2-*.tar.gz -C "$tmp/bin" --strip-components 1 age/age-keygen
)
cp -- "$tmp/stack/tools"/* "$tmp/retention/tools/" 2>/dev/null || true
age=$tmp/bin/age rclone=$tmp/bin/rclone

mkdir -p "$tmp/keys"
"$tmp/bin/age-keygen" -o "$tmp/keys/owner.key" 2>/dev/null
"$tmp/bin/age-keygen" -o "$tmp/keys/escrow.key" 2>/dev/null
for k in owner escrow; do "$tmp/bin/age-keygen" -y "$tmp/keys/$k.key"; done > "$tmp/keys/recipients.txt"

port=$(python3 -c 'import socket; s=socket.socket(); s.bind(("127.0.0.1",0)); print(s.getsockname()[1])')
key_id=$(openssl rand -hex 10) secret=$(openssl rand -hex 20)
mkdir -p "$tmp/s3/backups"
"$rclone" --config "" serve s3 --addr "127.0.0.1:$port" --auth-key "$key_id,$secret" "$tmp/s3" 2>"$tmp/s3.log" &
server_pid=$!
for _ in $(seq 50); do curl -s -o /dev/null "http://127.0.0.1:$port/" && break; sleep 0.2; done
bucket="$tmp/s3/backups"
# A plain client of the stand-in, for seeding and downloading. Objects are read back from its directory.
s3c() {
  RCLONE_CONFIG_S_TYPE=s3 RCLONE_CONFIG_S_PROVIDER=Rclone RCLONE_CONFIG_S_ENDPOINT="http://127.0.0.1:$port" \
    RCLONE_CONFIG_S_ACCESS_KEY_ID=$key_id RCLONE_CONFIG_S_SECRET_ACCESS_KEY=$secret "$rclone" --config "" -q "$@"
}

settings() { # file mode [extra lines]
  printf '%s\n' "SELFHOST_BACKUP_ENDPOINT=http://127.0.0.1:$port" SELFHOST_BACKUP_PROVIDER=Rclone \
    SELFHOST_BACKUP_BUCKET=backups SELFHOST_BACKUP_PREFIX=engine "SELFHOST_BACKUP_ACCESS_KEY_ID=$key_id" \
    "SELFHOST_BACKUP_SECRET_ACCESS_KEY='$secret'" "SELFHOST_BACKUP_DIR=$tmp/local" "${@:3}" > "$1"
  chmod "$2" "$1"
}
settings "$tmp/backup.env" 600 "SELFHOST_BACKUP_AGE_RECIPIENTS_FILE=$tmp/keys/recipients.txt"
settings "$tmp/norecipient.env" 600
settings "$tmp/open.env" 644 "SELFHOST_BACKUP_AGE_RECIPIENTS_FILE=$tmp/keys/recipients.txt"
cp "$tmp/keys/recipients.txt" "$tmp/keys/leaky.txt"
grep AGE-SECRET-KEY "$tmp/keys/owner.key" >> "$tmp/keys/leaky.txt"
settings "$tmp/leaky.env" 600 "SELFHOST_BACKUP_AGE_RECIPIENTS_FILE=$tmp/keys/leaky.txt"
offsite() { SELFHOST_BACKUP_ENV=$1 "$kit/offsite.sh" "${2:-$tmp/stack/stack.env}"; }
store="$tmp/local/wlp-offsite-check"
remote="$bucket/engine/wlp-offsite-check"
status="$tmp/stack/wlp-offsite-check.offsite.status"
field() { sed -n "s/^$1=//p" "$status"; }

stamp() { date -u -d "$1" +%Y%m%dT%H%M%S.000000000Z; }
fresh_name() { echo "engine-$(stamp "$1")-$(cat /proc/sys/kernel/random/uuid).tar.gz"; }
mkdir -p "$store"
if [[ -n $sample ]]; then
  cp -- "$sample" "$tmp/sample.tar.gz"
else
  head -c 2000000 /dev/urandom > "$tmp/blob"
  tar -czf "$tmp/sample.tar.gz" -C "$tmp" blob
fi
entries=$(tar -tzf "$tmp/sample.tar.gz" | wc -l)
plain=$(fresh_name '-3 hours')
cp "$tmp/sample.tar.gz" "$store/$plain"

# Refusals.
if out=$(offsite "$tmp/open.env" 2>&1); then fail "a group-readable settings file was accepted"; else [[ $out == *"mode 600"* ]] && ok "settings file readable by others refused" || fail "unexpected refusal: $out"; fi
if out=$(offsite "$tmp/leaky.env" 2>&1); then fail "a recipients file with a private key was accepted"; else [[ $out == *"private key"* ]] && ok "private key in recipients file refused" || fail "unexpected refusal: $out"; fi
if out=$(offsite "$tmp/norecipient.env" 2>&1); then fail "a plaintext archive was uploaded without a recipient"; else
  [[ $out == *"stays on this host"* && $(find "$bucket" -type f | wc -l) == 0 ]] && ok "plaintext without a recipient stays local" || fail "plaintext refusal: $out"
  [[ $(field result) == error && $(field last_error) == *"upload $plain"* && -z $(field last_success) ]] && ok "failure recorded in the status file" || fail "status after failure: $(cat "$status")"
fi

# Upload: one plaintext copy encrypted on the way, one archive already encrypted (with a local checksum).
sealed=$(fresh_name '-2 hours').age
"$age" -R "$tmp/keys/recipients.txt" -o "$store/$sealed" "$tmp/sample.tar.gz"
printf '%s  %s\n' "$(sha256sum < "$store/$sealed" | cut -c1-64)" "$sealed" > "$store/$sealed.sha256"
# An application export (export.sh) published beside them, always encrypted.
exported="export-$(stamp '-90 minutes')-$(cat /proc/sys/kernel/random/uuid).tar.gz.age"
"$age" -R "$tmp/keys/recipients.txt" -o "$store/$exported" "$tmp/sample.tar.gz"
printf '%s  %s\n' "$(sha256sum < "$store/$exported" | cut -c1-64)" "$exported" > "$store/$exported.sha256"
if offsite "$tmp/backup.env" 2>"$tmp/out"; then ok "upload run: $(tail -n 1 "$tmp/out")"; else fail "upload run: $(cat "$tmp/out")"; fi
for object in "$plain.age" "$sealed" "$exported"; do
  f="$remote/$object"
  [[ -f $f && -f $f.sha256 ]] || { fail "$object or its checksum is missing remotely"; continue; }
  cmp --silent --bytes=21 "$f" <(printf %s age-encryption.org/v1) || fail "$object is not age-encrypted remotely"
  [[ $(cut -c1-64 "$f.sha256") == "$(sha256sum < "$f" | cut -c1-64)" ]] || fail "$object checksum file differs"
done
[[ -z $(find "$bucket" -name '*.gz') ]] && ok "only encrypted objects were uploaded" || fail "a plaintext object reached the bucket"
[[ -f $store/$plain.offsite && -f $store/$sealed.offsite && -f $store/$exported.offsite ]] && ok "local copies, the export too, marked as verified off-site" || fail "upload markers missing"
[[ $(field result) == ok && -n $(field last_success) && $(field last_error) == *"upload $plain"* ]] && ok "success recorded, last error kept" || fail "status after success: $(cat "$status")"
if offsite "$tmp/backup.env" 2>"$tmp/out" && [[ $(tail -n 1 "$tmp/out") == "uploaded 0,"* ]]; then ok "a second run uploads nothing"; else fail "second run: $(cat "$tmp/out")"; fi

# Download, verify, decrypt with either key, and read the archive.
mkdir -p "$tmp/down"
for object in "$plain.age" "$sealed"; do
  s3c copy "s:backups/engine/wlp-offsite-check/" "$tmp/down/" --include "$object*"
  [[ $(cut -c1-64 "$tmp/down/$object.sha256") == "$(sha256sum < "$tmp/down/$object" | cut -c1-64)" ]] || fail "$object downloaded checksum"
  for k in owner escrow; do
    "$age" -d -i "$tmp/keys/$k.key" -o "$tmp/down/$k.tar.gz" "$tmp/down/$object"
    if gzip -t "$tmp/down/$k.tar.gz" && cmp --silent "$tmp/down/$k.tar.gz" "$tmp/sample.tar.gz" &&
      [[ $(tar -tzf "$tmp/down/$k.tar.gz" | wc -l) == "$entries" ]]; then
      ok "$object decrypts with the $k key to the original ($entries entries)"
    else fail "$object with the $k key"; fi
    rm -f -- "$tmp/down/$k.tar.gz"
  done
done
# restore.sh refuses an object that does not match its checksum file, before creating a volume.
cp "$tmp/down/$sealed" "$tmp/down/tampered" && printf 'x' | dd of="$tmp/down/tampered" bs=1 seek=100 conv=notrunc status=none
mkdir -p "$tmp/t" && mv "$tmp/down/tampered" "$tmp/t/$sealed" && cp "$tmp/down/$sealed.sha256" "$tmp/t/"
if out=$(SELFHOST_BACKUP_AGE_IDENTITY=$tmp/keys/owner.key "$kit/restore.sh" "$tmp/stack/stack.env" "$tmp/t/$sealed" 2>&1); then
  fail "restore accepted a changed archive"
else [[ $out == *"does not match its SHA-256"* ]] && ok "restore refuses an archive that differs from its checksum" || fail "tamper refusal: $out"; fi
if [[ -n ${SELFHOST_CHECK_ENGINE_IMAGE:-} ]]; then
  docker tag "$SELFHOST_CHECK_ENGINE_IMAGE" wlp-offsite-check-engine:check
  grep -v '^SELFHOST_BACKUP_DIR=' "$tmp/backup.env" > "$tmp/remote-only.env"
  for how in bucket file; do
    if [[ $how == bucket ]]; then arg=$sealed; else arg="$tmp/down/$sealed"; fi
    if volume=$(SELFHOST_BACKUP_ENV=$tmp/remote-only.env SELFHOST_BACKUP_AGE_IDENTITY=$tmp/keys/escrow.key \
      "$kit/restore.sh" "$tmp/stack/stack.env" "$arg" 2>"$tmp/out"); then
      n=$(docker run --rm --network none --entrypoint find -v "$volume:/r:ro" wlp-offsite-check-engine:check /r -mindepth 1 | wc -l)
      docker volume rm "$volume" >/dev/null
      [[ $n == $((entries - 1)) || $n == "$entries" ]] && ok "restore from the $how into a scratch volume: $n entries" || fail "restore from the $how: $n entries, expected $entries"
    else fail "restore from the $how: $(cat "$tmp/out")"; fi
  done
fi

# Local pruning: the two newest copies stay, older ones go once their upload is verified.
older=$(fresh_name '-30 hours').age oldest=$(fresh_name '-50 hours').age
for n in "$older" "$oldest"; do cp "$remote/$sealed" "$store/$n"; done
if offsite "$tmp/backup.env" 2>"$tmp/out"; then ok "prune run: $(tail -n 1 "$tmp/out")"; else fail "prune run: $(cat "$tmp/out")"; fi
[[ $(find "$store" -name 'engine-*' ! -name '*.sha256' ! -name '*.offsite' | wc -l) == 2 && -f $store/$sealed && -f $store/$plain && ! -e $store/$older && ! -e $store/$older.offsite ]] &&
  ok "newest two kept locally, older verified copies pruned" || fail "local pruning: $(ls "$store")"
[[ -f $store/$exported ]] && ok "an export does not take an engine archive's local slot, nor the reverse" || fail "local pruning removed the export"
[[ -f $remote/$older && -f $remote/$oldest ]] && ok "pruned copies remain off-site" || fail "pruned copies missing remotely"
# A failed upload never removes a local copy.
newest=$(fresh_name '-1 hours').age
cp "$remote/$sealed" "$store/$newest"
settings "$tmp/badkey.env" 600 "SELFHOST_BACKUP_AGE_RECIPIENTS_FILE=$tmp/keys/recipients.txt"
sed -i "s/^SELFHOST_BACKUP_SECRET_ACCESS_KEY=.*/SELFHOST_BACKUP_SECRET_ACCESS_KEY=wrong/" "$tmp/badkey.env"
before=$(ls "$store")
if offsite "$tmp/badkey.env" 2>"$tmp/out"; then fail "upload with a wrong secret succeeded"; else
  [[ $(ls "$store") == "$before" ]] && ok "failed upload left local copies alone: $(tail -n 1 "$tmp/out")" || fail "local copies changed after a failed upload"
  [[ $(tail -n 1 "$tmp/out") != *wrong* && $(tail -n 1 "$tmp/out") != *"$secret"* ]] || fail "the failure line shows a secret"
fi

# Remote retention on fake dated names with a fixed clock: Sunday 2026-03-15 12:00 UTC.
# Seeded through S3, since the stand-in caches its directory listings.
rdir="$bucket/engine/wlp-offsite-retention" seed="$tmp/seed/wlp-offsite-retention"
mkdir -p "$seed" "$tmp/local/wlp-offsite-retention" "$tmp/seed/other-project"
fake() { # time [unverified]
  local n
  n="engine-$(date -u -d "$1" +%Y%m%dT%H%M%S).000000000Z-00000000-0000-4000-8000-$(date -u -d "$1" +00%y%m%d%H%M).tar.gz.age"
  printf 'age-encryption.org/v1\n' > "$seed/$n"
  [[ -n ${2:-} ]] || echo "x  $n" > "$seed/$n.sha256"
  echo "$n"
}
declare -A expect=()
for t in '2026-03-15 11:00' '2026-03-15 08:59' '2026-03-14 21:30' '2026-03-14 21:21' '2026-03-13 13:00'; do expect[$(fake "$t")]=1; done
# 49 h old and not its day's newest, but among the 7 newest: the floor keeps it.
expect[$(fake '2026-03-13 11:00')]=1
for d in $(seq 0 70); do
  day=$(date -u -d "2026-03-12 - $d days" +%F)
  daily=$(fake "$day 21:30")
  fake "$day 21:21" >/dev/null
  if [[ $day > 2026-03-01 ]] || [[ $day == 2026-03-01 || $day == 2026-02-22 || $day == 2026-02-15 || $day == 2026-02-08 || $day == 2026-02-01 || $day == 2026-01-25 ]]; then expect[$daily]=1; fi
done
# Exports, one a night for 30 nights: kept by the same tiers, in slots of their own.
for d in $(seq 0 29); do
  n="export-$(date -u -d "2026-03-15 - $d days" +%Y%m%d)T031000.000000000Z-00000000-0000-4000-8000-$(printf '%012d' "$d").tar.gz.age"
  printf 'age-encryption.org/v1\n' > "$seed/$n"
  echo "x  $n" > "$seed/$n.sha256"
done
export_on() { printf 'export-%sT031000.000000000Z-00000000-0000-4000-8000-%012d.tar.gz.age' "$(date -u -d "2026-03-15 - $1 days" +%Y%m%d)" "$1"; }
recent_unverified=$(fake '2026-03-15 11:30' unverified)
old_unverified=$(fake '2026-03-10 21:40' unverified)
echo x > "$seed/engine-20260301T000000.000000000Z-00000000-0000-4000-8000-999999999999.tar.gz.age.sha256"
echo keep > "$seed/notes.txt"
echo keep > "$tmp/seed/other-project/engine-20200101T000000.000000000Z-00000000-0000-4000-8000-000000000001.tar.gz.age"
s3c copy "$tmp/seed" s:backups/engine
SELFHOST_BACKUP_RETENTION_NOW=$(date -u -d '2026-03-15 12:00' +%s) offsite "$tmp/backup.env" "$tmp/retention/stack.env" 2>"$tmp/out" && ok "retention run: $(tail -n 1 "$tmp/out")" || fail "retention run: $(cat "$tmp/out")"
mapfile -t left < <(find "$rdir" -name 'engine-*.tar.gz.age' -printf '%f\n' | sort)
kept_verified=0 wrong=0
for n in "${left[@]}"; do
  if [[ $n == "$recent_unverified" ]]; then continue; fi
  if [[ -n ${expect[$n]:-} && -f $rdir/$n.sha256 ]]; then kept_verified=$((kept_verified + 1)); else wrong=$((wrong + 1)); echo "  unexpected: $n" >&2; fi
done
(( kept_verified == ${#expect[@]} && wrong == 0 )) && ok "48 h + 14 daily + 8 weekly kept exactly ${#expect[@]} verified copies; pre-deploy copies did not take daily slots" ||
  fail "retention kept $kept_verified of ${#expect[@]} expected, $wrong unexpected"
[[ -f $rdir/$recent_unverified && ! -e $rdir/$old_unverified ]] && ok "unverified uploads: recent kept, old removed" || fail "unverified upload handling"
[[ ! -e $rdir/engine-20260301T000000.000000000Z-00000000-0000-4000-8000-999999999999.tar.gz.age.sha256 ]] && ok "orphan checksum removed" || fail "orphan checksum left"
# Exports: the 14 newest nights (Mar 15 back to Mar 2), then the newest of each older ISO week up to 8 weeks in all
# (Sundays Mar 1, Feb 22 and Feb 15: 17 in all); Feb 18, a Wednesday, is in a week whose Sunday export is newer.
exports_left=$(find "$rdir" -name 'export-*.tar.gz.age' | wc -l)
[[ -f $rdir/$(export_on 0) && -f $rdir/$(export_on 13) && -f $rdir/$(export_on 21) && -f $rdir/$(export_on 14) && ! -e $rdir/$(export_on 25) && $exports_left == 17 ]] &&
  ok "exports kept by their own tiers: $exports_left of 30" || fail "export retention kept $exports_left: $(find "$rdir" -name 'export-*.tar.gz.age' -printf '%f\n' | sort | tr '\n' ' ')"
[[ -f $rdir/notes.txt && -n $(ls "$bucket/engine/other-project") ]] && ok "other objects and projects untouched" || fail "retention touched unrelated objects"
# The floor: with every window set to zero, the newest copies still stay.
SELFHOST_BACKUP_REMOTE_KEEP_HOURS=0 SELFHOST_BACKUP_REMOTE_KEEP_DAILY=0 SELFHOST_BACKUP_REMOTE_KEEP_WEEKLY=0 SELFHOST_BACKUP_REMOTE_KEEP_MIN=3 \
  SELFHOST_BACKUP_RETENTION_NOW=$(date -u -d '2026-03-15 12:00' +%s) offsite "$tmp/backup.env" "$tmp/retention/stack.env" 2>"$tmp/out" || fail "floor run: $(cat "$tmp/out")"
[[ $(find "$rdir" -name 'engine-*.tar.gz.age.sha256' | wc -l) == 3 && -f $rdir/$(printf '%s\n' "${!expect[@]}" | sort | tail -n 1) ]] && ok "minimum count keeps the newest 3" || fail "floor: $(find "$rdir" -name 'engine-*.sha256' | wc -l) left"
[[ $(find "$rdir" -name 'export-*.tar.gz.age.sha256' | wc -l) == 3 && -f $rdir/$(export_on 0) ]] && ok "the floor holds for exports on their own" || fail "export floor: $(find "$rdir" -name 'export-*.sha256' | wc -l) left"

(( failures == 0 )) || { echo "$failures check(s) failed" >&2; exit 1; }
echo "PASS offsite upload, verification, retention and download checks" >&2
