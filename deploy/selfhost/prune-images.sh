#!/usr/bin/env bash
# Removes this stack's old server images after a successful release (release.sh and pull-release.sh run it): every
# image tagged <project>-server:<tag> except the releases named on the command line (the one now running and the
# previous one, kept for rollback). For each image it removes the <project>-server tags and the registry digest
# references the pull left (<name>@sha256:...), so the image itself goes. It keeps an image that a container uses,
# running or stopped, or that carries a tag outside <project>-server (another stack's). It never touches engine
# images or volumes. --dry-run prints what it would remove.
#
#   deploy/selfhost/prune-images.sh <stack env file> [--dry-run] <release to keep>...
set -euo pipefail

env_file=${1:?usage: prune-images.sh <stack env file> [--dry-run] <release to keep>...}
shift
dry=0
if [[ ${1:-} == --dry-run ]]; then dry=1; shift; fi
(( $# )) || { echo "prune: name at least one release to keep" >&2; exit 2; }
project=$(grep -E '^COMPOSE_PROJECT_NAME=' "$env_file" | tail -1 | cut -d= -f2- || true)
[[ -n $project ]] || { echo "prune: COMPOSE_PROJECT_NAME is not set in $env_file" >&2; exit 2; }
repo=$project-server
say() { echo "prune: $*"; }

declare -A keep=() used=()
for rel in "$@"; do
  [[ -n $rel ]] || continue
  id=$(docker image inspect -f '{{.Id}}' "$repo:$rel" 2>/dev/null) && keep[$id]=$rel
done
while read -r cid; do
  [[ -n $cid ]] && used[$(docker inspect -f '{{.Image}}' "$cid" 2>/dev/null || echo none)]=1
done < <(docker ps -aq --no-trunc)

removed=0
while read -r id; do
  [[ -n $id && -z ${keep[$id]:-} ]] || continue
  # The containerd image store lists a digest reference among RepoTags too: those count as digests here.
  refs=$(docker image inspect -f '{{range .RepoTags}}{{println .}}{{end}}{{range .RepoDigests}}{{println .}}{{end}}' "$id")
  mapfile -t tags < <(grep -v -e '^$' -e '@' <<< "$refs" | sort -u || true)
  mapfile -t digests < <(grep '@' <<< "$refs" | sort -u || true)
  label="${id#sha256:}"; label="${label:0:12} (${tags[*]})"
  if [[ -n ${used[$id]:-} ]]; then say "kept $label: a container uses it"; continue; fi
  if printf '%s\n' "${tags[@]}" | grep -qv "^$repo:"; then say "kept $label: tagged outside $repo"; continue; fi
  if (( dry )); then say "would remove $label"; continue; fi
  for ref in "${tags[@]}" "${digests[@]}"; do
    docker rmi "$ref" > /dev/null 2>&1 || true
  done
  if docker image inspect "$id" > /dev/null 2>&1; then say "could not remove $label"; continue; fi
  say "removed $label"
  removed=$((removed + 1))
done < <(docker image ls --no-trunc --format '{{.ID}}' "$repo" | sort -u)

(( dry )) || say "$removed old server image(s) removed, $(df --output=avail -BG "$(dirname "$0")" | tail -1 | tr -dc 0-9) GB free"
