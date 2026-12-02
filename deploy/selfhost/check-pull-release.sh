#!/usr/bin/env bash
# Exercises a CI deploy's host side without AWS: runs the script deploy-command.sh prints (what SSM would run) against
# a throwaway Git origin, deploy checkout and stack env file, with a tiny stand-in server image in a local registry
# (registry:2). No stack is started: a release that goes through runs against a stand-in `docker compose` (every other
# docker command is real), to check which old server images it removes. Needs Docker with Compose and network access (it
# fetches the pinned cosign); it removes its containers, images and files afterwards.
#
#   deploy/selfhost/check-pull-release.sh
set -euo pipefail

kit=$(cd "$(dirname "$0")" && pwd)
tmp=$(mktemp -d)
id=wlp-test-$$
registry=$id-registry
images=()
cleanup() {
  docker rm -f "$registry" "$id-stopped" > /dev/null 2>&1 || true
  (( ${#images[@]} )) && docker rmi -f "${images[@]}" > /dev/null 2>&1 || true
  rm -rf "$tmp"
}
trap cleanup EXIT
pass() { echo "ok - $*"; }
fail() { echo "not ok - $*" >&2; exit 1; }
git_() { git -c user.name=check -c user.email=check@example.invalid -c init.defaultBranch=main "$@"; }

# An origin whose main has two commits, a commit off main, and a deploy checkout on the first commit.
git_ init -q --bare "$tmp/origin.git"
git_ init -q "$tmp/src"
mkdir -p "$tmp/src/deploy"
cp -r "$kit" "$tmp/src/deploy/selfhost"
git_ -C "$tmp/src" add -A
git_ -C "$tmp/src" commit -qm one
first=$(git -C "$tmp/src" rev-parse HEAD)
git_ -C "$tmp/src" commit -q --allow-empty -m two
second=$(git -C "$tmp/src" rev-parse HEAD)
git_ -C "$tmp/src" push -q "$tmp/origin.git" main
git_ -C "$tmp/src" checkout -q -b side
git_ -C "$tmp/src" commit -q --allow-empty -m side
side=$(git -C "$tmp/src" rev-parse HEAD)
git_ -C "$tmp/src" push -q "$tmp/origin.git" side
git_ clone -q "$tmp/origin.git" "$tmp/checkout"
git -C "$tmp/checkout" checkout -q --detach "$first"

docker run -d --name "$registry" -p 127.0.0.1::5000 registry:2 > /dev/null
port=$(docker port "$registry" 5000/tcp | head -1 | sed 's/.*://')
for _ in $(seq 1 50); do curl -fs "http://127.0.0.1:$port/v2/" > /dev/null && break; sleep 0.2; done

# Stand-in server images, labelled like server-image.yml's: one built from the deployed commit, one from another.
mkdir "$tmp/image"
echo stand-in > "$tmp/image/file"
push() { # name revision
  local ref="127.0.0.1:$port/windlass-platform-server:$1"
  printf 'FROM scratch\nCOPY file /file\n' | docker build -q -f - -t "$ref" \
    --label "org.opencontainers.image.revision=$2" --label dev.windlass-platform.server-target=production \
    "$tmp/image" > /dev/null
  images+=("$ref")
  docker push -q "$ref" > /dev/null
  docker image inspect -f '{{range .RepoDigests}}{{println .}}{{end}}' "$ref" | grep -m1 "^127.0.0.1:$port/"
}
good=$(push "sha-${second:0:12}" "$second")
wrong=$(push wrong "$first")
docker tag "127.0.0.1:$port/windlass-platform-server:wrong" "$id-engine:t"
images+=("$id-engine:t" "$id-server:${second:0:7}")
docker rmi -f "127.0.0.1:$port/windlass-platform-server:sha-${second:0:12}" > /dev/null

# Server images of earlier releases: "old" is the running release (the previous one once a release goes through),
# stale1 also has the registry digest reference a pull leaves, and stale2 is used by a stopped container.
stale() { # tag
  local ref="127.0.0.1:$port/windlass-platform-server:$1" dir="$tmp/image-$1"
  mkdir "$dir"
  echo "$1" > "$dir/file"
  printf 'FROM scratch\nCOPY file /file\n' | docker build -q -f - -t "$ref" "$dir" > /dev/null
  docker tag "$ref" "$id-server:$1"
  images+=("$ref" "$id-server:$1")
  if [[ $1 == stale1 ]]; then
    docker push -q "$ref" > /dev/null
    stale1_digest=$(docker image inspect -f '{{range .RepoDigests}}{{println .}}{{end}}' "$ref" | grep -m1 "^127.0.0.1:$port/")
    images+=("$stale1_digest")
  fi
  docker rmi "$ref" > /dev/null
  if [[ $1 == stale1 ]]; then docker pull -q "$stale1_digest" > /dev/null; fi
}
id_of() { docker image inspect -f '{{.Id}}' "$1"; }
stale old; stale stale1; stale stale2
old_id=$(id_of "$id-server:old") stale1_id=$(id_of "$id-server:stale1") stale2_id=$(id_of "$id-server:stale2")
docker create --name "$id-stopped" "$id-server:stale2" /file > /dev/null
engine_id=$(id_of "$id-engine:t")
exists() { docker image inspect "$1" > /dev/null 2>&1; }
all_kept() { # what
  for i in "$old_id" "$stale1_id" "$stale2_id" "$engine_id"; do exists "$i" || fail "$1 removed image $i"; done
  exists "$id-server:stale1" && exists "$stale1_digest" || fail "$1 removed a reference of stale1"
}
exists "$stale1_digest" || fail "the digest reference of stale1 is missing"

# docker compose stands in for the stack (no containers; up and stop succeed unless FAKE_UP_FAILS is set), every
# other docker command is the real one.
mkdir "$tmp/bin"
cat > "$tmp/bin/docker" <<EOF
#!/usr/bin/env bash
if [[ \$1 == compose ]]; then
  case " \$* " in
    *" config --hash "*) echo "engine stand-in" ;;
    *" up "*|*" stop "*) [[ -z \${FAKE_UP_FAILS:-} ]] ;;
  esac
  exit
fi
exec $(command -v docker) "\$@"
EOF
chmod +x "$tmp/bin/docker"

mkdir -m 700 "$tmp/live"
cat > "$tmp/live/stack.env" <<EOF
COMPOSE_PROJECT_NAME=$id
SELFHOST_RELEASE=old
RIVET_NODE_VERSION=1
SELFHOST_ENGINE_TAG=t
SELFHOST_SERVER_TARGET=production
SELFHOST_VOLUME=$id
SELFHOST_GATEWAY_PORT=1
SELFHOST_HTTP_PORT=2
RIVET_ADMIN_TOKEN=x
WLP_SECRET=x
WLP_PUBLIC_ENDPOINT=http://127.0.0.1:1
WLP_PUBLIC_URL=http://127.0.0.1:2
WLP_DEMO=1
WLP_SANDBOX=fake
EOF
cat > "$tmp/live/deploy.env" <<EOF
# A comment line
DEPLOY_STACK_ENV=$tmp/live/stack.env
DEPLOY_SITE_URL=http://127.0.0.1:$port/v2/
SELFHOST_RELEASE_HISTORY_DIR=$tmp/live/history
SELFHOST_RELEASE_LOG_DIR=$tmp/logs
SELFHOST_RELEASE_BACKUP_DIR=$tmp/backups
SELFHOST_RELEASE_MIN_FREE_GB=0
SELFHOST_RELEASE_TOOLS_DIR=$tmp/tools
SELFHOST_RELEASE_BACKUP_CMD=true
EOF
chmod 600 "$tmp/live/"*
export WLP_DEPLOY_SETTINGS=$tmp/live/deploy.env

deploy() { # commit image [extra environment...]
  local script
  script=$("$kit/deploy-command.sh" "$(id -un)" "$tmp/checkout" "$1" "$2" "${DEPLOY_DRY:-true}")
  env "${@:3}" bash -c "$script" > "$tmp/out" 2>&1
}
on_first() { [[ $(git -C "$tmp/checkout" rev-parse HEAD) == "$first" ]] || fail "the checkout did not go back to the first commit"; }

deploy "$second" "$good" SELFHOST_RELEASE_TEST_SKIP_VERIFY=1 || { cat "$tmp/out"; fail "dry run with the signed-image path"; }
cat "$tmp/out"
grep -q "release: old -> ${second:0:7}" "$tmp/out" || fail "no plan line"
grep -q "pulled $good as $id-server:${second:0:7}" "$tmp/out" || fail "no pull line"
grep -q "site http://127.0.0.1:$port/v2/: 200" "$tmp/out" || fail "no site check"
[[ $(docker image inspect -f '{{.Id}}' "$id-server:${second:0:7}") == $(docker image inspect -f '{{.Id}}' "$good") ]] ||
  fail "the release tag is not the pulled image"
grep -q '^SELFHOST_RELEASE=old$' "$tmp/live/stack.env" || fail "a dry run changed the stack env file"
grep -q "prune: would remove ${stale1_id:7:12} ($id-server:stale1)" "$tmp/out" || fail "the dry run does not list stale1"
grep -q "prune: kept ${stale2_id:7:12} ($id-server:stale2): a container uses it" "$tmp/out" || fail "the dry run does not keep stale2"
[[ $(grep -c 'prune: would remove' "$tmp/out") == 1 ]] || fail "the dry run would remove more than stale1"
all_kept "a dry run"
on_first
pass "dry run pulls the image by digest, tags it $id-server:${second:0:7}, leaves the stack and checkout as they were"

if deploy "$side" "$good" SELFHOST_RELEASE_TEST_SKIP_VERIFY=1; then fail "deployed a commit off main"; fi
grep -q 'is not on origin/main' "$tmp/out" || { cat "$tmp/out"; fail "wrong refusal for a commit off main"; }
on_first
pass "refuses a commit that is not on origin/main"

if deploy "$second" "$wrong" SELFHOST_RELEASE_TEST_SKIP_VERIFY=1; then fail "used an image built from another commit"; fi
grep -q "was built from $first, not $second" "$tmp/out" || { cat "$tmp/out"; fail "wrong refusal for another commit's image"; }
on_first
pass "refuses an image built from another commit"

sed -i '/^SELFHOST_SERVER_TARGET=/d' "$tmp/live/stack.env"
if deploy "$second" "$good" SELFHOST_RELEASE_TEST_SKIP_VERIFY=1; then fail "used a production image for a demo stack"; fi
grep -q "is the production target, this stack runs demo" "$tmp/out" || { cat "$tmp/out"; fail "wrong refusal for another target"; }
echo SELFHOST_SERVER_TARGET=production >> "$tmp/live/stack.env"
on_first
pass "refuses an image built for another target than the stack's"

if deploy "$second" "$good"; then fail "used an unsigned image"; fi
grep -q 'signature check failed' "$tmp/out" || { cat "$tmp/out"; fail "wrong refusal for an unsigned image"; }
[[ -x $(ls "$tmp/tools"/cosign-v3.1.4-linux-*) ]] || fail "the pinned cosign was not fetched"
on_first
pass "verifies signatures by default with the pinned cosign, and refuses an unsigned image"

all_kept "a refused deploy"

if DEPLOY_DRY=false deploy "$second" "$good" SELFHOST_RELEASE_TEST_SKIP_VERIFY=1 PATH="$tmp/bin:$PATH" FAKE_UP_FAILS=1; then
  fail "a release whose up failed succeeded"
fi
grep -q 'up failed, putting old back' "$tmp/out" || { cat "$tmp/out"; fail "no roll back after a failed up"; }
if grep -q 'prune:' "$tmp/out"; then fail "a failed release pruned images"; fi
grep -q '^SELFHOST_RELEASE=old$' "$tmp/live/stack.env" || fail "the failed release did not put old back"
all_kept "a failed release"
on_first
pass "a failed release puts the previous one back and removes no image"

sed -i "s|^DEPLOY_SITE_URL=.*|DEPLOY_SITE_URL=http://127.0.0.1:1/|" "$tmp/live/deploy.env"
DEPLOY_DRY=false deploy "$second" "$good" SELFHOST_RELEASE_TEST_SKIP_VERIFY=1 PATH="$tmp/bin:$PATH" ||
  { cat "$tmp/out"; fail "release with a dead site"; }
grep -q 'the site did not answer: old server images kept' "$tmp/out" || { cat "$tmp/out"; fail "no note that images were kept"; }
all_kept "a release whose site check failed"
pass "a release whose site does not answer removes no image"
sed -i "s|^DEPLOY_SITE_URL=.*|DEPLOY_SITE_URL=http://127.0.0.1:$port/v2/|" "$tmp/live/deploy.env"
sed -i 's/^SELFHOST_RELEASE=.*/SELFHOST_RELEASE=old/' "$tmp/live/stack.env"
git -C "$tmp/checkout" checkout -q --detach "$first"

DEPLOY_DRY=false deploy "$second" "$good" SELFHOST_RELEASE_TEST_SKIP_VERIFY=1 PATH="$tmp/bin:$PATH" ||
  { cat "$tmp/out"; fail "release with the stand-in compose"; }
cat "$tmp/out"
grep -q "release: on ${second:0:7}" "$tmp/out" || fail "the release did not go through"
grep -q "^SELFHOST_RELEASE=${second:0:7}$" "$tmp/live/stack.env" || fail "the stack env file does not name the release"
grep -q "prune: removed ${stale1_id:7:12} ($id-server:stale1)" "$tmp/out" || fail "no removed line for stale1"
grep -Eq 'prune: 1 old server image\(s\) removed, [0-9]+ GB free' "$tmp/out" || fail "no summary with free space"
if exists "$stale1_id"; then fail "stale1 is still there"; fi
if exists "$stale1_digest"; then fail "the digest reference of stale1 is still there"; fi
exists "$stale2_id" || fail "removed stale2, which a stopped container uses"
exists "$id-server:old" || fail "removed the previous release"
exists "$id-server:${second:0:7}" && exists "$good" || fail "removed the new release or its digest reference"
exists "$id-engine:t" || fail "removed the engine image"
pass "a release that went through removes old server images (tag and digest), keeps this one, the previous one and one a stopped container uses"

if "$kit/deploy-command.sh" ubuntu /x "$second" "127.0.0.1:1/x:latest" true > /dev/null 2>&1; then fail "accepted an image without a digest"; fi
if "$kit/deploy-command.sh" 'ubuntu;id' /x "$second" "$good" true > /dev/null 2>&1; then fail "accepted a bad user"; fi
pass "deploy-command.sh rejects malformed input"
