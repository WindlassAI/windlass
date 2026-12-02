#!/usr/bin/env bash
# Releases the checked-out commit to a running self-host stack: builds the server image (or pulls and verifies one
# that CI built from this commit, SELFHOST_RELEASE_IMAGE), takes a backup when the
# newest one is too old, then replaces only the server. The engine is replaced only when its image or its Compose
# definition changed, and then with the server stopped: the engine runs its start-up clean-up alone, and the server
# starts once the engine reports ready (engine-ready.sh). On failure the previous release is put back.
#
#   deploy/selfhost/release.sh <stack env file>
#
# Settings (environment):
#   SELFHOST_RELEASE_HISTORY_DIR      where the previous env file is kept (default: <env dir>/history)
#   SELFHOST_RELEASE_LOG_DIR          build, up and outgoing-server logs (default: <env dir>/release-logs)
#   SELFHOST_RELEASE_MIN_FREE_GB      refuse below this much free disk (default 40)
#   SELFHOST_RELEASE_BACKUP_CMD       the backup to run before a release (default: deploy/selfhost/backup.sh <env>)
#   SELFHOST_RELEASE_BACKUP_DIR       where backups land, to judge the newest one's age (default: SELFHOST_BACKUP_DIR)
#   SELFHOST_RELEASE_BACKUP_MAX_AGE_HOURS  skip the backup when one this recent exists (default 6; 0 always backs up)
#   SELFHOST_RELEASE_ENGINE_WAIT      seconds to wait for a replaced engine to report ready (default 1500)
#   SELFHOST_RELEASE_SERVER_WAIT      seconds to wait for the server to be healthy (default 300)
#   SELFHOST_RELEASE_DRY_RUN=1        print the plan and change nothing (a prebuilt image is still pulled, verified
#                                     and tagged; the running stack is left alone)
#   SELFHOST_RELEASE_IMAGE            a server image built by CI from this commit, as <name>@sha256:<digest>: it is
#                                     verified (cosign keyless, against SELFHOST_RELEASE_IMAGE_IDENTITY and this
#                                     commit), pulled and tagged <project>-server:<release> in place of a build
#   SELFHOST_RELEASE_IMAGE_IDENTITY   the signing workflow's identity (default: this repository's server-image.yml on
#                                     main)
#   SELFHOST_RELEASE_TOOLS_DIR        where the pinned cosign is cached (default: <env dir>/tools)
#   SELFHOST_RELEASE_PRUNE=0          leave old server images alone (pull-release.sh prunes after its site check);
#                                     by default a release that succeeded removes this stack's server images other
#                                     than this release's and the previous one's (prune-images.sh), and a dry run
#                                     lists them
#   SELFHOST_RELEASE_TEST_SKIP_VERIFY=1  tests only: skip the signature check of SELFHOST_RELEASE_IMAGE
set -euo pipefail

env_file=$(realpath "${1:?usage: release.sh <stack env file>}")
kit=$(cd "$(dirname "$0")" && pwd)
root=$(cd "$kit/../.." && pwd)
cd "$root"
env_dir=$(dirname "$env_file")
history=${SELFHOST_RELEASE_HISTORY_DIR:-$env_dir/history}
logs=${SELFHOST_RELEASE_LOG_DIR:-$env_dir/release-logs}
min_free=${SELFHOST_RELEASE_MIN_FREE_GB:-40}
max_age=${SELFHOST_RELEASE_BACKUP_MAX_AGE_HOURS:-6}
engine_wait=${SELFHOST_RELEASE_ENGINE_WAIT:-1500}
server_wait=${SELFHOST_RELEASE_SERVER_WAIT:-300}
dry=${SELFHOST_RELEASE_DRY_RUN:-0}
image=${SELFHOST_RELEASE_IMAGE:-}
identity=${SELFHOST_RELEASE_IMAGE_IDENTITY:-https://github.com/WindlassAI/windlass/.github/workflows/server-image.yml@refs/heads/main}
tools=${SELFHOST_RELEASE_TOOLS_DIR:-$env_dir/tools}
mkdir -p "$history" "$logs"

say() { echo "release: $*"; }
die() { echo "release FAILED: $*" >&2; exit 1; }
# Prints nothing for a name the file does not set: the checks below then say which one is missing.
setting() { grep -E "^$1=" "$env_file" | tail -1 | cut -d= -f2- || true; }
dc() { docker compose --env-file "$1" -f "$kit/compose.yaml" "${@:2}"; }

rel=$(git rev-parse --short=7 HEAD)
project=$(setting COMPOSE_PROJECT_NAME)
cur=$(setting SELFHOST_RELEASE)
node=$(setting RIVET_NODE_VERSION)
etag=$(setting SELFHOST_ENGINE_TAG)
[[ -n $project ]] || die "COMPOSE_PROJECT_NAME is not set in $env_file"
grep -q '^SELFHOST_RELEASE=' "$env_file" || die "SELFHOST_RELEASE is not set in $env_file; the release is recorded on that line"
[[ -n $etag ]] || die "SELFHOST_ENGINE_TAG is not set in $env_file; tag the engine image once and set it (README: Engine readiness)"
[[ $node =~ ^[0-9]+$ ]] || die "RIVET_NODE_VERSION is not a number in $env_file"
[[ -z $image || $image =~ ^[a-z0-9][a-z0-9._:/-]*@sha256:[0-9a-f]{64}$ ]] || die "SELFHOST_RELEASE_IMAGE must be <name>@sha256:<digest>"
docker image inspect "$project-engine:$etag" >/dev/null 2>&1 || die "no engine image $project-engine:$etag"

free=$(df --output=avail -BG "$root" | tail -1 | tr -dc 0-9)
if (( free < min_free )) && [[ $dry != 1 ]]; then
  docker builder prune -f --filter until=6h >/dev/null
  free=$(df --output=avail -BG "$root" | tail -1 | tr -dc 0-9)
fi
(( free >= min_free )) || die "only $free GB free (need $min_free)"
[[ $cur != "$rel" ]] || { say "already on $rel"; exit 0; }

# The engine is replaced only when the running container's image or Compose definition differs from what this
# release's Compose would create.
engine_changed() { # env file
  local id
  id=$(dc "$1" ps -aq engine)
  [[ -n $id ]] || return 0
  [[ $(docker inspect -f '{{.Image}}' "$id") != "$(docker image inspect -f '{{.Id}}' "$project-engine:$etag")" ]] ||
    [[ $(docker inspect -f '{{index .Config.Labels "com.docker.compose.config-hash"}}' "$id") != "$(dc "$1" config --hash engine | awk '{print $2}')" ]]
}

# The newest backup's age in hours, or a large number when there is none.
backup_age_hours() {
  local dir=${SELFHOST_RELEASE_BACKUP_DIR:-${SELFHOST_BACKUP_DIR:-}} newest
  [[ -n $dir && -d $dir ]] || { echo 999999; return; }
  newest=$(find "$dir" -maxdepth 2 -type f -name 'engine-*.tar.gz*' ! -name '*.sha256' ! -name '*.offsite' -printf '%T@\n' 2>/dev/null | sort -n | tail -1)
  [[ -n $newest ]] || { echo 999999; return; }
  echo $(( ($(date +%s) - ${newest%.*}) / 3600 ))
}

# cosign v3.1.4, verified against the release's checksums (cosign_checksums.txt) on every use.
cosign_bin() {
  local arch hash file
  case $(uname -m) in
    x86_64) arch=amd64; hash=424e2c97d0b45fd7a6b608a87f090f35633f4c23ece5f092d48bba11aaf4bbfa ;;
    aarch64) arch=arm64; hash=ade83b7aac62e131cacfe96d958948b2150cc9efec46a570a2649b8e27dedad2 ;;
    *) die "the pinned cosign needs Linux amd64 or arm64" ;;
  esac
  file="$tools/cosign-v3.1.4-linux-$arch"
  mkdir -p "$tools"
  if [[ ! -f $file ]]; then
    curl --fail --silent --show-error --location --proto '=https' --proto-redir '=https' -o "$file.part" \
      "https://github.com/sigstore/cosign/releases/download/v3.1.4/cosign-linux-$arch" || die "could not fetch cosign"
    mv "$file.part" "$file"
  fi
  echo "$hash  $file" | sha256sum --check --status || { rm -f "$file"; die "cosign checksum mismatch"; }
  chmod 755 "$file"
  echo "$file"
}

# Puts the CI-built image in place of a build: signed by the release workflow for exactly this commit, built for the
# target this stack runs, then tagged as Compose expects.
use_image() {
  local head target want label cosign
  head=$(git rev-parse HEAD)
  if [[ ${SELFHOST_RELEASE_TEST_SKIP_VERIFY:-0} == 1 ]]; then
    say "WARNING: signature check skipped (SELFHOST_RELEASE_TEST_SKIP_VERIFY, tests only)"
  else
    cosign=$(cosign_bin) || exit 1
    "$cosign" verify --certificate-identity "$identity" \
      --certificate-oidc-issuer https://token.actions.githubusercontent.com \
      --certificate-github-workflow-sha "$head" "$image" > "$logs/verify-$rel.log" 2>&1 ||
      die "signature check failed for $image, see $logs/verify-$rel.log"
    say "signature verified: $identity at $head"
  fi
  docker pull -q "$image" > "$logs/pull-$rel.log" 2>&1 || die "pull failed, see $logs/pull-$rel.log"
  label=$(docker image inspect -f '{{index .Config.Labels "org.opencontainers.image.revision"}}' "$image")
  [[ $label == "$head" ]] || die "$image was built from ${label:-an unknown commit}, not $head"
  want=$(setting SELFHOST_SERVER_TARGET || true)
  target=$(docker image inspect -f '{{index .Config.Labels "dev.windlass-platform.server-target"}}' "$image")
  [[ $target == "${want:-demo}" ]] || die "$image is the ${target:-unknown} target, this stack runs ${want:-demo}"
  docker tag "$image" "$project-server:$rel"
  say "pulled $image as $project-server:$rel"
}

next=$(mktemp "$env_dir/.release-env.XXXXXX")
trap 'rm -f "$next"' EXIT
cp -p "$env_file" "$next"
sed -i "s/^SELFHOST_RELEASE=.*/SELFHOST_RELEASE=$rel/; s/^RIVET_NODE_VERSION=.*/RIVET_NODE_VERSION=$((node + 1))/" "$next"

age=$(backup_age_hours)
backup=1
if (( max_age > 0 && age < max_age )); then backup=0; fi
if engine_changed "$next"; then plan_engine=replace; else plan_engine=keep; fi
say "$cur -> $rel (node version $((node + 1))), $free GB free, engine $etag: $plan_engine, newest backup ${age} h old: $( ((backup)) && echo 'back up first' || echo 'no new backup')"
if [[ -n $image ]]; then use_image; fi
prune=${SELFHOST_RELEASE_PRUNE:-1}
if [[ $dry == 1 ]]; then
  if [[ $prune == 1 ]]; then "$kit/prune-images.sh" "$env_file" --dry-run "$rel" "$cur" || true; fi
  say "dry run: the stack is unchanged"; exit 0
fi

if [[ -z $image ]]; then
  WLP_COMMIT=$(git rev-parse HEAD) dc "$next" build server > "$logs/build-$rel.log" 2>&1 || die "build failed, see $logs/build-$rel.log"
fi
docker image inspect "$project-server:$rel" >/dev/null || die "the build left no $project-server:$rel"

if (( backup )); then
  if [[ -n ${SELFHOST_RELEASE_BACKUP_CMD:-} ]]; then
    bash -c "$SELFHOST_RELEASE_BACKUP_CMD" > "$logs/backup-$rel.log" 2>&1 || die "backup failed, see $logs/backup-$rel.log"
  else
    "$kit/backup.sh" "$env_file" > "$logs/backup-$rel.log" 2>&1 || die "backup failed, see $logs/backup-$rel.log"
  fi
fi

# Keep the outgoing server's log: `docker logs` holds only the current container's.
server_id=$(dc "$env_file" ps -aq server)
if [[ -n $server_id ]]; then
  ( umask 077; docker logs "$server_id" > "$logs/server-$cur-$(date -u +%Y%m%dT%H%M%SZ).log" 2>&1 || true )
fi

swap() { # env file
  if engine_changed "$1"; then
    say "engine changed: the server stays stopped while the engine starts"
    dc "$1" stop server &&
      dc "$1" up -d --no-build --no-deps --wait --wait-timeout "$engine_wait" engine &&
      dc "$1" up -d --no-build --no-deps --wait --wait-timeout "$server_wait" server
  else
    dc "$1" up -d --no-build --no-deps --wait --wait-timeout "$server_wait" server
  fi
}

cp -p "$env_file" "$history/$(basename "$env_file").bak-$cur"
cp -p "$next" "$env_file"
chmod 600 "$env_file"
if ! swap "$env_file" > "$logs/up-$rel.log" 2>&1; then
  echo "release: up failed, putting $cur back" >&2
  cp -p "$history/$(basename "$env_file").bak-$cur" "$env_file"
  swap "$env_file" >> "$logs/up-$rel.log" 2>&1 || true
  die "see $logs/up-$rel.log"
fi
say "on $rel"
# The previous release ($cur, whose env file is in $history) keeps its image for a rollback.
if [[ $prune == 1 ]]; then
  "$kit/prune-images.sh" "$env_file" "$rel" "$cur" || say "WARNING: removing old server images failed"
fi
