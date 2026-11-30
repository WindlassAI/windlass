#!/usr/bin/env bash
# Imports an application export (export.sh) into a throwaway loopback stack with an empty engine, verifies it and
# removes the stack again. The source stack's env file is only read: the drill keeps the engine origin, issuer
# generation, admin token, sealing and sign-in keys (the sealing ring must hold every key id the export lists), and
# gives the server no outside credentials. Nothing is released: every restored actor stays held, so none of them acts.
#   import-drill.sh source-stack.env export-path-or-basename
set -euo pipefail
umask 077
kit=$(cd -- "$(dirname -- "$0")" && pwd)
source "$kit/stack-wait.sh"
source_env=${1:?usage: import-drill.sh source-stack.env export-path-or-basename}
archive=${2:?usage: import-drill.sh source-stack.env export-path-or-basename}
drill_project=${SELFHOST_DRILL_PROJECT:-wlp-drill-import}
http_port=${SELFHOST_DRILL_HTTP_PORT:-36441}
gateway_port=${SELFHOST_DRILL_GATEWAY_PORT:-36421}
max_load=${SELFHOST_DRILL_MAX_LOAD:-3}
engine_cpus=${SELFHOST_DRILL_ENGINE_CPUS:-1}
[[ $engine_cpus =~ ^[0-9]+(\.[0-9]+)?$ ]] || { echo "SELFHOST_DRILL_ENGINE_CPUS must be a number" >&2; exit 2; }
known_uid=${SELFHOST_DRILL_UID:-}
allow_incomplete=${SELFHOST_IMPORT_DRILL_ALLOW_INCOMPLETE:-0}
dir=${SELFHOST_DRILL_DIR:-$HOME/.cache/wlp-drill}
fail() { echo "IMPORT DRILL FAIL: $*" >&2; exit 1; }

[[ $drill_project =~ ^wlp-drill(-[a-z0-9]+)*$ ]] || fail "the drill project must be named wlp-drill or wlp-drill-<suffix>"
for p in "$http_port" "$gateway_port"; do
  [[ $p =~ ^[0-9]+$ ]] && (( p > 1024 && p < 65536 )) || fail "invalid drill port $p"
  ! (exec 3<>"/dev/tcp/127.0.0.1/$p") 2>/dev/null || fail "port $p is already in use"
done
[[ $http_port != "$gateway_port" ]] || fail "the drill ports must differ"
[[ $known_uid =~ ^[A-Za-z0-9_.:@-]*$ ]] || fail "invalid SELFHOST_DRILL_UID"
[[ $allow_incomplete == 0 || $allow_incomplete == 1 ]] || fail "SELFHOST_IMPORT_DRILL_ALLOW_INCOMPLETE must be 0 or 1"
[[ -z $(docker ps -aq --filter "label=com.docker.compose.project=$drill_project") ]] ||
  fail "containers of $drill_project already exist; remove them first"
# Compose prefers the shell's variables over an env file. Clear every stack setting, so only the files
# written below decide what the drill runs. The wait timeouts are read only by stack-wait.sh, never by Compose.
while IFS= read -r var; do unset "$var"; done < <(compgen -e | grep -E '^(COMPOSE_|WLP_|RIVET_|SELFHOST_)' |
  grep -vE '^SELFHOST_(DRILL|BACKUP|RESTORE|IMPORT_DRILL)_|^SELFHOST_(ENGINE_SETTLE_TIMEOUT|ENGINE_READY_TIMEOUT|SERVER_HEALTH_TIMEOUT)$')

load_ok() {
  awk -v max="$max_load" '{ exit !($1 < max) }' /proc/loadavg || fail "1-minute load $(cut -d' ' -f1 /proc/loadavg) is not below $max_load"
}
load_ok

mkdir -p -- "$dir"
chmod 700 "$dir"
run=$(mktemp -d "$dir/import.XXXXXXXX")
volume=
dc=(docker compose --env-file "$run/drill.env" -f "$kit/compose.yaml" -f "$run/drill.compose.yaml")
result=FAIL
teardown() {
  local status=$?
  trap - EXIT
  if [[ -f $run/drill.env ]] && [[ -n $(docker ps -aq --filter "label=com.docker.compose.project=$drill_project") ]]; then
    "${dc[@]}" down --timeout 60 --remove-orphans >&2 || status=1
  fi
  # Only the volume this run created, and only once nothing uses it.
  if [[ $volume == "${drill_project}_import-"* ]] && docker volume inspect "$volume" >/dev/null 2>&1; then
    docker volume rm "$volume" >/dev/null || status=1
  fi
  docker image rm "$drill_project-engine:drill" "$drill_project-server:drill" >/dev/null 2>&1 || true
  rm -rf -- "$run"
  (( status )) && result=FAIL
  echo "IMPORT DRILL $result" >&2
  exit "$status"
}
trap teardown EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

echo "Fetching and decrypting the export" >&2
"$kit/fetch-export.sh" "$source_env" "$archive" "$run/export.tar" || fail "the export could not be fetched"
tar -xOf "$run/export.tar" manifest.json > "$run/manifest.json" || fail "the export has no manifest"
python3 -c '
import json, sys
m = json.load(open(sys.argv[1]))
actors = sum(t["instances"] for t in m["actorTypes"].values())
rows = sum(t["rows"] for t in m["actorTypes"].values())
print("export %s: %d actors, %d rows, %s, %d sealing key ids" % (m["exportId"], actors, rows,
    "complete" if m.get("complete") else "partial", len(m["sealing"]["keyIds"])), file=sys.stderr)
' "$run/manifest.json" || fail "the manifest could not be read"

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
# Older sealing and signing keys: the import refuses an export whose key ids the ring lacks.
rings = {k: value(se, k) for k in ("WLP_SECRET_KEYS", "WLP_SIGNIN_KEYS") if se.get(k)}
def write(path, entries):
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    with os.fdopen(fd, "w") as f:
        f.writelines(f"{k}=\x27{v}\x27\n" for k, v in entries.items() if v != "")
write(run + "/drill.env", stack)
write(run + "/drill.server.env", rings)
print(c["name"], engine["ports"][0]["published"], server["ports"][0]["published"], engine["image"], server["image"], sep="\n")
' "$run" "$drill_project" "$http_port" "$gateway_port")
[[ ${#src[@]} == 5 ]] || fail "could not read the source stack"
source_project=${src[0]}
[[ $source_project != "$drill_project" ]] || fail "the source and drill projects are the same"
[[ $http_port != "${src[2]}" && $gateway_port != "${src[1]}" ]] || fail "the drill ports equal the source's"

# An empty engine: the import goes only into one. The name is generated here; an existing volume is never used.
nonce=$(cat /proc/sys/kernel/random/uuid)
volume="${drill_project}_import-$nonce"
! docker volume inspect "$volume" >/dev/null 2>&1 || fail "volume $volume exists already"
docker volume create --label "com.docker.compose.project=$drill_project" --label com.docker.compose.volume=engine-data \
  --label "wlp.import-drill=$nonce" "$volume" >/dev/null
sed -i "s|^SELFHOST_VOLUME=.*|SELFHOST_VOLUME='$volume'|" "$run/drill.env"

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
docker tag "${src[3]}" "$drill_project-engine:drill"
docker tag "${src[4]}" "$drill_project-server:drill"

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
' "$drill_project" "$volume" "$http_port" "$gateway_port" || fail "the drill stack did not pass its checks"

wait_guard=load_ok
echo "Starting the drill engine on an empty volume" >&2
"${dc[@]}" up -d --no-build engine >&2
engine=$("${dc[@]}" ps -q engine)
engine_ready "$engine" || fail "the drill engine did not become ready"
echo "Starting the drill server" >&2
"${dc[@]}" up -d --no-build server >&2
server=$("${dc[@]}" ps -q server)
server_healthy "$server" || fail "the drill server did not become healthy"
unset wait_guard
curl -fsS --max-time 10 -o /dev/null "http://127.0.0.1:$http_port/health" || fail "server /health failed"

echo "Importing" >&2
load_ok
import_args=(--tar)
(( allow_incomplete )) && import_args+=(--allow-incomplete)
started=$SECONDS
# The tar goes in over stdin; the report comes back as the last line of stdout, progress over stderr. Niced, and
# without --release: every restored actor stays held.
status=0
docker exec -i -w /app/server "$server" nice -n 10 node --import tsx src/import.ts "${import_args[@]}" \
  < "$run/export.tar" > "$run/import.out" || status=$?
tail -n 1 "$run/import.out" > "$run/report.json"
python3 -c '
import json, sys
r = json.load(open(sys.argv[1]))
a = r["actors"]
print("import %s in %s s: %d actors imported, %d mismatched, %d failed, %d rows, %d orphan index rows left out" % (
    r["exportId"], sys.argv[2], a["imported"], a["mismatched"], a["failed"], r["rows"], len(r["orphans"])), file=sys.stderr)
for t, n in sorted(r["byType"].items()):
    print("  %-18s %6d actors %9d rows" % (t, n["actors"], n["rows"]), file=sys.stderr)
for p in r["problems"][:20]:
    print("  problem: %s %s: %s: %s" % (p["type"], "/".join(p["key"])[:24], p["outcome"], p.get("detail", "")[:300]), file=sys.stderr)
sys.exit(0 if r["pass"] else 1)
' "$run/report.json" "$((SECONDS - started))" || fail "the import did not read every actor back as written"
(( status == 0 )) || fail "the import exited with $status"

# Actor counts through the engine's admin API against the manifest; the token is read from the drill env file.
account=$(python3 -c '
import json, sys, urllib.parse, urllib.request
env_file, port, manifest, uid = sys.argv[1:5]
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
        keys += [a.get("key") for a in body.get("actors", []) if not a.get("destroy_ts")]
        cursor = (body.get("pagination") or {}).get("cursor")
        if not cursor or not body.get("actors"):
            return keys
m = json.load(open(manifest))
short = []
for name, totals in sorted(m["actorTypes"].items()):
    got = len(actors(name))
    if got != totals["instances"]:
        short.append("%s %d/%d" % (name, got, totals["instances"]))
if short:
    sys.exit("actor counts differ from the manifest: " + ", ".join(short))
users = actors("user")
print("actor counts match the manifest", file=sys.stderr)
print(uid or next((k for k in users if isinstance(k, str) and k), ""))
' "$run/drill.env" "$gateway_port" "$run/manifest.json" "$known_uid") || fail "the restored actors do not match the export"
if [[ -n $account ]]; then
  # One account read back through the server's own service credentials, and still held.
  docker exec -i -w /app/server -e WLP_DRILL_UID="$account" "$server" node --import tsx --input-type=module - >&2 <<'JS' || fail "the account could not be read"
import { createClient } from "./src/client.ts";
import { ownEngineEndpoint } from "./src/config.ts";
import { IMPORT_SUBJECT, serviceParams } from "./src/auth.ts";
import { issueServiceToken } from "./src/tokens.ts";
const client = createClient({ endpoint: ownEngineEndpoint() });
const uid = process.env.WLP_DRILL_UID;
const generations = await client.user.get([uid], { params: serviceParams() }).internalSnapshotGenerations();
if (!Array.isArray(generations)) throw new Error("unexpected answer");
const status = await client.user.get([uid], { params: { token: issueServiceToken(IMPORT_SUBJECT) } }).internalImportStatus();
if (!status.held) throw new Error("the account is not held");
console.log(`account ${uid.slice(0, 6)}... read back and held for ${status.held.exportId}`);
process.exit(0);
JS
fi
result=PASS
