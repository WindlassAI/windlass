#!/bin/sh
# From server/: ../scripts/locked.sh ../sandbox/harness/build.sh claude [<sandbox image>]
# WLP_HARNESS_TAG overrides the local dev tag. Print the resulting immutable image ID.
# WLP_SANDBOX_VARIANT=shots builds the agent's screenshots image, windlass-platform-<harness>-shots, on the
# screenshots sandbox image (windlass-platform-sandbox:shots unless given).
set -eu
harness=${1:?usage: build.sh claude [<sandbox image>]}
case "$harness" in
    claude|opencode|codex) ;;
    *) echo "Unknown harness: $harness" >&2; exit 2 ;;
esac
case "${WLP_SANDBOX_VARIANT:-base}" in
    base) suffix=; base=${2:-windlass-platform-sandbox:latest} ;;
    shots) suffix=-shots; base=${2:-windlass-platform-sandbox:shots} ;;
    *) echo "WLP_SANDBOX_VARIANT must be base or shots" >&2; exit 2 ;;
esac
# BuildKit's FROM needs a name. Resolve a runner's bare local ID to its Docker reference.
case "$base" in
    sha256:*) base=$(docker image inspect --format '{{if .RepoDigests}}{{index .RepoDigests 0}}{{else}}{{index .RepoTags 0}}{{end}}' "$base") ;;
esac
image="windlass-platform-$harness$suffix:${WLP_HARNESS_TAG:-dev}"
# shared/ holds what more than one image takes (wlp-acp-mcp.mjs), as the named context `shared`.
docker build --build-arg "SANDBOX_IMAGE=$base" --build-context "shared=$(dirname "$0")/shared" --tag "$image" "$(dirname "$0")/$harness" >&2
docker image inspect --format '{{.Id}}' "$image"
