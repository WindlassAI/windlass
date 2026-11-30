#!/usr/bin/env bash
# Restores an archive into a throwaway loopback stack, runs read-only checks and removes the stack again.
# The source stack's env file is only read: the drill keeps the engine origin, issuer generation, admin
# token, sealing and sign-in keys, and gives the server no outside credentials.
#   drill.sh source-stack.env archive-path-or-basename
set -euo pipefail
umask 077
kit=$(cd -- "$(dirname -- "$0")" && pwd)
source "$kit/stack-wait.sh"
source_env=${1:?usage: drill.sh source-stack.env archive-path-or-basename}
archive=${2:?usage: drill.sh source-stack.env archive-path-or-basename}
drill_project=${SELFHOST_DRILL_PROJECT:-wlp-drill}
http_port=${SELFHOST_DRILL_HTTP_PORT:-36440}
gateway_port=${SELFHOST_DRILL_GATEWAY_PORT:-36420}
max_load=${SELFHOST_DRILL_MAX_LOAD:-3}
# CPUs for the drill engine. Its start-up clean-up on a long-lived deployment needs about two; on one it may not
# finish within the engine's start period.
engine_cpus=${SELFHOST_DRILL_ENGINE_CPUS:-2}
[[ $engine_cpus =~ ^[0-9]+(\.[0-9]+)?$ ]] || { echo "SELFHOST_DRILL_ENGINE_CPUS must be a number" >&2; exit 2; }
min_users=${SELFHOST_DRILL_MIN_USERS:-1}
min_sessions=${SELFHOST_DRILL_MIN_SESSIONS:-0}
known_uid=${SELFHOST_DRILL_UID:-}
dir=${SELFHOST_DRILL_DIR:-$HOME/.cache/wlp-drill}
fail() { echo "DRILL FAIL: $*" >&2; exit 1; }

[[ $drill_project =~ ^wlp-drill(-[a-z0-9]+)*$ ]] || fail "the drill project must be named wlp-drill or wlp-drill-<suffix>"
for p in "$http_port" "$gateway_port"; do
  [[ $p =~ ^[0-9]+$ ]] && (( p > 1024 && p < 65536 )) || fail "invalid drill port $p"
  ! (exec 3<>"/dev/tcp/127.0.0.1/$p") 2>/dev/null || fail "port $p is already in use"
done
[[ $http_port != "$gateway_port" ]] || fail "the drill ports must differ"
[[ $known_uid =~ ^[A-Za-z0-9_.:@-]*$ ]] || fail "invalid SELFHOST_DRILL_UID"
[[ -z $(docker ps -aq --filter "label=com.docker.compose.project=$drill_project") ]] ||
  fail "containers of $drill_project already exist; remove them first"
# Compose prefers the shell's variables over an env file. Clear every stack setting, so only the files
# written below decide what the drill runs. The wait timeouts are read only by stack-wait.sh, never by Compose.
while IFS= read -r var; do unset "$var"; done < <(compgen -e | grep -E '^(COMPOSE_|WLP_|RIVET_|SELFHOST_)' |
  grep -vE '^SELFHOST_(DRILL|BACKUP)_|^SELFHOST_(ENGINE_SETTLE_TIMEOUT|ENGINE_READY_TIMEOUT|SERVER_HEALTH_TIMEOUT)$')

load_ok() {
  awk -v max="$max_load" '{ exit !($1 < max) }' /proc/loadavg || fail "1-minute load $(cut -d' ' -f1 /proc/loadavg) is not below $max_load"
}
load_ok

mkdir -p -- "$dir"
chmod 700 "$dir"
run=$(mktemp -d "$dir/run.XXXXXXXX")
restored=
dc=(docker compose --env-file "$run/drill.env" -f "$kit/compose.yaml" -f "$run/drill.compose.yaml")
result=FAIL
teardown() {
  local status=$?
  trap - EXIT
  if [[ -f $run/drill.env ]] && [[ -n $(docker ps -aq --filter "label=com.docker.compose.project=$drill_project") ]]; then
    "${dc[@]}" down --timeout 60 --remove-orphans >&2 || status=1
  fi
  # Only the volume this run created, and only once nothing uses it.
  if [[ $restored == "${drill_project}_restore-"* ]] && docker volume inspect "$restored" >/dev/null 2>&1; then
    docker volume rm "$restored" >/dev/null || status=1
  fi
  docker image rm "$drill_project-engine:drill" "$drill_project-server:drill" >/dev/null 2>&1 || true
  rm -rf -- "$run"
  (( status )) && result=FAIL
  echo "DRILL $result" >&2
  exit "$status"
}
trap teardown EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

# Read what must match the source from Compose's resolution of its env file; secrets go straight to files.
mapfile -t src < <(docker compose --env-file "$source_env" -f "$kit/compose.yaml" config --format json | python3 -c '
import json, os, sys
c = json.load(sys.stdin)
run, project, http_port, gateway_port = sys.argv[1:5]
engine, server = c["services"]["engine"], c["services"]["server"]
ee, se = engine["environment"], server["environment"]
def value(env, key):
    v = env.get(key) or ""
    if "\x27" in v or "\n" in v:
        sys.exit(f"unsupported character in {key}")
    return v
stack = {
    "COMPOSE_PROJECT_NAME": project,
    "SELFHOST_HTTP_PORT": http_port,
    "SELFHOST_GATEWAY_PORT": gateway_port,
    "SELFHOST_VOLUME": project + "_pending",
    "SELFHOST_RELEASE": "drill",
    "SELFHOST_ENGINE_TAG": "drill",
    "SELFHOST_SERVER_ENV_FILE": run + "/drill.server.env",
    "SELFHOST_ENGINE_ORIGIN": value(ee, "RIVET__TOPOLOGY__DATACENTERS__DEFAULT__PUBLIC_URL"),
    "SELFHOST_ISSUER_GENERATION": value(ee, "RIVET__AUTH__JWT__ISSUER_GENERATION"),
    "RIVET_ADMIN_TOKEN": value(ee, "RIVET__AUTH__ADMIN_TOKEN"),
    "RIVET_NODE_VERSION": value(se, "RIVET_NODE_VERSION"),
    "WLP_SECRET": value(se, "WLP_SECRET"),
    "WLP_SIGNIN_KEY": value(se, "WLP_SIGNIN_KEY"),
    "WLP_PUBLIC_URL": f"http://127.0.0.1:{http_port}",
    "WLP_PUBLIC_ENDPOINT": f"http://127.0.0.1:{gateway_port}",
    "WLP_DEMO": "0",
    "WLP_SANDBOX": "fake",
}
for key in ("SELFHOST_ENGINE_ORIGIN", "RIVET_ADMIN_TOKEN", "WLP_SECRET"):
    if not stack[key]:
        sys.exit(f"the source stack resolves no {key}")
# Older sealing and signing keys, so material sealed before a rotation still opens.
rings = {k: value(se, k) for k in ("WLP_SECRET_KEYS", "WLP_SIGNIN_KEYS") if se.get(k)}
def write(path, entries):
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    with os.fdopen(fd, "w") as f:
        f.writelines(f"{k}=\x27{v}\x27\n" for k, v in entries.items() if v != "")
write(run + "/drill.env", stack)
write(run + "/drill.server.env", rings)
# A source on a host directory (SELFHOST_DATA_DIR) has no engine volume.
print(c["name"], (c.get("volumes") or {}).get("engine-data", {}).get("name") or "-", engine["ports"][0]["published"],
      server["ports"][0]["published"], engine["image"], server["image"], sep="\n")
' "$run" "$drill_project" "$http_port" "$gateway_port")
[[ ${#src[@]} == 6 ]] || fail "could not read the source stack"
source_project=${src[0]} source_volume=${src[1]}
[[ $source_project != "$drill_project" ]] || fail "the source and drill projects are the same"
[[ $http_port != "${src[3]}" && $gateway_port != "${src[2]}" ]] || fail "the drill ports equal the source's"

# Lower priority than any real stack, a CPU cap, and no restarts: a failing drill stays down. The engine
# reads this checkout's engine.json, whatever the source image carries: with Rivet's default 5 s storage
# command deadline the start-up clean-up of a long-running stack's index never finishes.
grep -q '"command_timeout_ms"' "$kit/engine.json" || fail "engine.json sets no storage command_timeout_ms"
cat > "$run/drill.compose.yaml" <<YAML
services:
  engine:
    cpu_shares: 256
    cpus: $engine_cpus
    restart: "no"
    volumes: [{ type: bind, source: $(python3 -c 'import json,sys; print(json.dumps(sys.argv[1]))' "$kit/engine.json"), target: /etc/rivet/engine.json, read_only: true }]
  server: { cpu_shares: 256, cpus: 0.75, restart: "no" }
YAML
docker tag "${src[4]}" "$drill_project-engine:drill"
docker tag "${src[5]}" "$drill_project-server:drill"

echo "Restoring into a new $drill_project volume" >&2
load_ok
restored=$(SELFHOST_RESTORE_SOURCE_PROJECT=$source_project "$kit/restore.sh" "$run/drill.env" "$archive")
[[ $restored == "${drill_project}_restore-"* && $restored != "$source_volume" ]] || fail "unexpected restored volume $restored"
sed -i "s|^SELFHOST_VOLUME=.*|SELFHOST_VOLUME='$restored'|" "$run/drill.env"

# Check the resolved drill stack before anything starts: its own project and volume, loopback ports only,
# and a server environment with nothing beyond the platform's own settings.
"${dc[@]}" config --format json | python3 -c '
import json, sys
project, volume, http_port, gateway_port = sys.argv[1:5]
c = json.load(sys.stdin)
allowed = {"RIVET_ENDPOINT", "RIVET_TOKEN", "RIVET_ADMIN_TOKEN", "RIVET_NAMESPACE", "RIVET_POOL", "RIVET_NODE_VERSION",
    "WLP_TOKEN_ENDPOINT", "WLP_SECRET", "WLP_HTTP_PORT", "WLP_PUBLIC_ENDPOINT", "WLP_PUBLIC_URL", "WLP_WEB_ORIGINS",
    "WLP_MACHINES", "WLP_REQUIRE_SIGNED_RUNNER", "WLP_DEMO", "WLP_SNAPSHOTS", "WLP_SNAPSHOT_MIN_SETUP_MS", "WLP_SANDBOX",
    "WLP_SIGNIN_RUNNER", "WLP_SIGNIN_KEY", "WLP_SECRET_KEYS", "WLP_SIGNIN_KEYS"}
problems = []
if c["name"] != project: problems.append("project")
if c["volumes"]["engine-data"]["name"] != volume: problems.append("volume")
if set(c["services"]) != {"engine", "server"}: problems.append("services")
for service, port in (("engine", gateway_port), ("server", http_port)):
    ports = c["services"][service].get("ports", [])
    if [(p.get("host_ip"), str(p.get("published"))) for p in ports] != [("127.0.0.1", port)]:
        problems.append(service + " ports")
env = c["services"]["server"]["environment"]
extra = sorted(set(env) - allowed)
if extra: problems.append("server settings " + ", ".join(extra))
if env.get("WLP_SANDBOX") != "fake": problems.append("sandbox")
if problems: sys.exit("drill stack refused: " + "; ".join(problems))
' "$drill_project" "$restored" "$http_port" "$gateway_port" || fail "the drill stack did not pass its checks"

wait_guard=load_ok
echo "Starting the drill engine" >&2
"${dc[@]}" up -d --no-build engine >&2
engine=$("${dc[@]}" ps -q engine)
engine_ready "$engine" || fail "the drill engine did not become ready"
echo "Starting the drill server" >&2
"${dc[@]}" up -d --no-build server >&2
server=$("${dc[@]}" ps -q server)
server_healthy "$server" || fail "the drill server did not become healthy"
unset wait_guard

# Read-only checks.
curl -fsS --max-time 5 "http://127.0.0.1:$gateway_port/health" | python3 -c 'import json,sys; d=json.load(sys.stdin); assert d["status"]=="ok"; print("engine", d["version"], "healthy")' >&2
for path in /health /platform/connection; do
  curl -fsS --max-time 10 -o /dev/null "http://127.0.0.1:$http_port$path" || fail "server $path failed"
done
echo "server healthy and issuing gateway tokens" >&2
# Actor counts through the engine's admin API; the token is read from the drill env file, never an argument.
counts=$(python3 -c '
import json, sys, urllib.parse, urllib.request
env_file, port, uid = sys.argv[1:4]
token = next(l.split("=", 1)[1].strip().strip("\x27") for l in open(env_file) if l.startswith("RIVET_ADMIN_TOKEN="))
def actors(name):
    keys, cursor = [], None
    while True:
        query = {"namespace": "default", "name": name, "limit": "100"}
        if cursor: query["cursor"] = cursor
        request = urllib.request.Request(f"http://127.0.0.1:{port}/actors?" + urllib.parse.urlencode(query),
            headers={"authorization": "Bearer " + token})
        with urllib.request.urlopen(request, timeout=30) as response:
            body = json.load(response)
        keys += [a.get("key") for a in body.get("actors", [])]
        cursor = (body.get("pagination") or {}).get("cursor")
        if not cursor or not body.get("actors"):
            return keys
users, sessions = actors("user"), actors("agentSession")
first = uid or next((k for k in users if isinstance(k, str) and k), "")
print(len(users), len(sessions), first if (not uid or uid in users) else "")
' "$run/drill.env" "$gateway_port" "$known_uid")
read -r users sessions account <<< "$counts"
echo "actors: $users user, $sessions agentSession" >&2
(( users >= min_users )) || fail "only $users user actors (expected at least $min_users)"
(( sessions >= min_sessions )) || fail "only $sessions agentSession actors (expected at least $min_sessions)"
[[ -n ${account:-} ]] || fail "the account ${known_uid:-<first user>} is not listed"
# Wake one account and read its stored state through the server's own service credentials.
docker exec -i -w /app/server -e WLP_DRILL_UID="$account" "$server" node --import tsx --input-type=module - >&2 <<'JS' || fail "the account could not be read"
import { createClient } from "./src/client.ts";
import { ownEngineEndpoint } from "./src/config.ts";
import { serviceParams } from "./src/auth.ts";
const user = createClient({ endpoint: ownEngineEndpoint() }).user.get([process.env.WLP_DRILL_UID], { params: serviceParams() });
const generations = await user.internalSnapshotGenerations();
if (!Array.isArray(generations)) throw new Error("unexpected answer");
console.log(`account ${process.env.WLP_DRILL_UID.slice(0, 6)}... read back (${generations.length} snapshot generations)`);
process.exit(0);
JS
result=PASS
