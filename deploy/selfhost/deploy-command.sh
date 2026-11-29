#!/usr/bin/env bash
# Prints the shell script the deploy workflow sends to the host (SSM Run Command runs it as root). It runs
# pull-release.sh as the stack's user, taking the script from the commit being deployed once that commit is known
# to be on origin/main: the deploy checkout may be on an older commit that has no pull-release.sh, or an older one.
#
#   deploy/selfhost/deploy-command.sh <user> <checkout> <commit> <name>@sha256:<digest> <true|false>
#
# check-pull-release.sh runs the same output locally.
set -euo pipefail
user=$1 checkout=$2 ref=$3 image=$4 dry=$5
[[ $user =~ ^[a-z_][a-z0-9_-]*$ ]] || { echo "bad user" >&2; exit 2; }
[[ $checkout =~ ^/[A-Za-z0-9._/-]+$ ]] || { echo "bad checkout path" >&2; exit 2; }
[[ $ref =~ ^[0-9a-f]{40}$ ]] || { echo "bad commit" >&2; exit 2; }
[[ $image =~ ^[a-z0-9][a-z0-9._:/-]*@sha256:[0-9a-f]{64}$ ]] || { echo "bad image" >&2; exit 2; }
case $dry in true) flag=' --dry-run' ;; false) flag='' ;; *) echo "bad dry-run" >&2; exit 2 ;; esac

# Every value above is checked against a pattern without quotes or spaces, so it is safe inside single quotes.
cat <<EOF
set -euo pipefail
u='$user' checkout='$checkout' ref='$ref' image='$image'
as_user() { if [ "\$(id -un)" = "\$u" ]; then "\$@"; else sudo -H -u "\$u" -- "\$@"; fi; }
as_user git -C "\$checkout" fetch -q origin
as_user git -C "\$checkout" merge-base --is-ancestor "\$ref" origin/main || { echo "deploy FAILED: \$ref is not on origin/main" >&2; exit 3; }
script=\$(as_user mktemp)
trap 'rm -f "\$script"' EXIT
as_user git -C "\$checkout" show "\$ref:deploy/selfhost/pull-release.sh" | as_user tee "\$script" > /dev/null
as_user bash "\$script" --checkout "\$checkout" --ref "\$ref" --image "\$image"$flag
EOF
