#!/usr/bin/env bash
# The host side of a CI deploy (README: CI deploys). Run as the stack's user, it checks out a commit of main in the
# deploy checkout and releases it with the server image CI built and signed for that commit (release.sh with
# SELFHOST_RELEASE_IMAGE). After a dry run or a failed release, the checkout goes back to the commit it was on.
#
#   deploy/selfhost/pull-release.sh --ref <commit> --image <name>@sha256:<digest> [--checkout <dir>] [--dry-run]
#
# The host's settings come from a KEY=VALUE file, WLP_DEPLOY_SETTINGS (default
# ~/.config/windlass-platform/deploy.env), mode 600 or stricter and owned by this user. It holds no secrets:
#   DEPLOY_STACK_ENV=/path/to/stack.env               required: the stack env file release.sh takes
#   DEPLOY_SITE_URL=https://example.com/              optional: printed with its HTTP status afterwards
#   SELFHOST_RELEASE_HISTORY_DIR, SELFHOST_RELEASE_LOG_DIR, SELFHOST_RELEASE_BACKUP_DIR, SELFHOST_RELEASE_BACKUP_CMD,
#   SELFHOST_RELEASE_MIN_FREE_GB, SELFHOST_RELEASE_BACKUP_MAX_AGE_HOURS, SELFHOST_RELEASE_ENGINE_WAIT,
#   SELFHOST_RELEASE_SERVER_WAIT, SELFHOST_RELEASE_IMAGE_IDENTITY, SELFHOST_RELEASE_TOOLS_DIR
#                                                      optional: passed to release.sh (its header explains them)
#
# The checkout changes under this script while it runs, so the whole file is read before anything runs.
{
set -euo pipefail

say() { echo "deploy: $*"; }
die() { echo "deploy FAILED: $*" >&2; exit "${2:-1}"; }

ref='' image='' dry=0
checkout=$(cd "$(dirname "$0")/../.." 2>/dev/null && pwd || true)
while (( $# )); do
  case $1 in
    --ref) ref=${2:-}; shift 2 ;;
    --image) image=${2:-}; shift 2 ;;
    --checkout) checkout=${2:-}; shift 2 ;;
    --dry-run) dry=1; shift ;;
    *) die "unknown argument $1" 2 ;;
  esac
done
[[ $ref =~ ^[0-9a-f]{40}$ ]] || die "--ref must be a full commit SHA" 2
[[ $image =~ ^[a-z0-9][a-z0-9._:/-]*@sha256:[0-9a-f]{64}$ ]] || die "--image must be <name>@sha256:<digest>" 2
[[ -n $checkout && -d $checkout/.git || -f $checkout/.git ]] || die "no Git checkout at ${checkout:-?}" 2

settings=${WLP_DEPLOY_SETTINGS:-$HOME/.config/windlass-platform/deploy.env}
[[ -f $settings ]] || die "no settings file at $settings (README: CI deploys)" 2
[[ $(stat -c %u "$settings") == "$(id -u)" ]] || die "$settings is not owned by $(id -un)" 2
(( ($(stat -c '0%a' "$settings") & 077) == 0 )) || die "$settings must not be readable or writable by others (chmod 600)" 2
allowed=' DEPLOY_STACK_ENV DEPLOY_SITE_URL SELFHOST_RELEASE_HISTORY_DIR SELFHOST_RELEASE_LOG_DIR SELFHOST_RELEASE_BACKUP_DIR SELFHOST_RELEASE_BACKUP_CMD SELFHOST_RELEASE_MIN_FREE_GB SELFHOST_RELEASE_BACKUP_MAX_AGE_HOURS SELFHOST_RELEASE_ENGINE_WAIT SELFHOST_RELEASE_SERVER_WAIT SELFHOST_RELEASE_IMAGE_IDENTITY SELFHOST_RELEASE_TOOLS_DIR '
DEPLOY_STACK_ENV='' DEPLOY_SITE_URL=''
while IFS= read -r line || [[ -n $line ]]; do
  [[ $line =~ ^[[:space:]]*(#|$) ]] && continue
  key=${line%%=*} value=${line#*=}
  [[ $line == *=* && $allowed == *" $key "* ]] || die "$settings: unknown setting ${key}" 2
  printf -v "$key" '%s' "$value"
  export "${key?}"
done < "$settings"
[[ -n $DEPLOY_STACK_ENV ]] || die "$settings does not set DEPLOY_STACK_ENV" 2
[[ -f $DEPLOY_STACK_ENV ]] || die "no stack env file at $DEPLOY_STACK_ENV: the stack is not set up on this host" 2

cd "$checkout"
exec 9> "$(git rev-parse --git-dir)/wlp-deploy.lock"
flock -n 9 || die "another deploy is running" 3
[[ -z $(git status --porcelain --untracked-files=no) ]] || die "the checkout at $checkout has local changes" 2

git fetch -q origin
git merge-base --is-ancestor "$ref" origin/main 2>/dev/null || die "$ref is not on origin/main" 3
before=$(git rev-parse HEAD)
say "$(git log -1 --format='%h %s' "$before") -> $(git log -1 --format='%h %s' "$ref")"
git checkout -q --detach "$ref"

status=0
SELFHOST_RELEASE_IMAGE=$image SELFHOST_RELEASE_DRY_RUN=$dry deploy/selfhost/release.sh "$DEPLOY_STACK_ENV" || status=$?
if (( dry || status )); then
  git checkout -q --detach "$before"
  say "checkout back on $(git rev-parse --short HEAD)"
fi
if [[ -n $DEPLOY_SITE_URL ]]; then
  say "site $DEPLOY_SITE_URL: $(curl -s -o /dev/null -w '%{http_code}' --max-time 20 "$DEPLOY_SITE_URL" || true)"
fi
exit "$status"
}
