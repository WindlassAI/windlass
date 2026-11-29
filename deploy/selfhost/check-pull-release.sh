#!/usr/bin/env bash
# Exercises a CI deploy's host side without AWS: runs the script deploy-command.sh prints (what SSM would run) against
# a throwaway Git origin, deploy checkout and stack env file, with a tiny stand-in server image in a local registry
# (registry:2). Every release is a dry run, so no stack is started. Needs Docker with Compose and network access (it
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
  docker rm -f "$registry" > /dev/null 2>&1 || true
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
EOF
chmod 600 "$tmp/live/"*
export WLP_DEPLOY_SETTINGS=$tmp/live/deploy.env

deploy() { # commit image [extra environment...]
  local script
  script=$("$kit/deploy-command.sh" "$(id -un)" "$tmp/checkout" "$1" "$2" true)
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

if "$kit/deploy-command.sh" ubuntu /x "$second" "127.0.0.1:1/x:latest" true > /dev/null 2>&1; then fail "accepted an image without a digest"; fi
if "$kit/deploy-command.sh" 'ubuntu;id' /x "$second" "$good" true > /dev/null 2>&1; then fail "accepted a bad user"; fi
pass "deploy-command.sh rejects malformed input"
