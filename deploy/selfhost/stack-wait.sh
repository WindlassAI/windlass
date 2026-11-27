# Sourced by backup.sh and drill.sh. After a stop the engine starts alone and the server starts only once
# the engine is ready (engine-ready.sh): a server that registers during the engine's start-up clean-up can
# miss its registration window. Containers restart with `docker start`, never `compose start`, which
# refuses a server whose engine container was created before the engine had a healthcheck.
# A caller may set `wait_guard` to a command run on every poll, which can abort the wait.
stack_wait_kit=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)

# True once the engine's healthcheck reports healthy. An engine created without a healthcheck gets the
# same probe through `docker exec`. False when it is unhealthy, stops, or at the deadline.
engine_ready() { # engine container id
  local id=$1 state health
  local deadline=$((SECONDS + ${SELFHOST_ENGINE_SETTLE_TIMEOUT:-${SELFHOST_ENGINE_READY_TIMEOUT:-1500}}))
  while :; do
    ${wait_guard:-:}
    state=$(docker inspect -f '{{.State.Status}} {{if .State.Health}}{{.State.Health.Status}}{{end}}' "$id") || return 1
    [[ $state == running* ]] || { echo "The engine is not running (${state% *})" >&2; return 1; }
    health=${state#running}
    health=${health# }
    if [[ -z $health ]]; then
      docker exec -i "$id" bash -s -- "${SELFHOST_ENGINE_SETTLE_SECONDS:-120}" <"$stack_wait_kit/engine-ready.sh" >/dev/null && health=healthy
    fi
    [[ $health == healthy ]] && return 0
    if [[ $health == unhealthy ]] || (( SECONDS >= deadline )); then
      echo "The engine is not ready (${health:-no answer})" >&2
      return 1
    fi
    sleep 5
  done
}

# True once Compose's health check passes; false when the container stops or restarts, or at the deadline.
server_healthy() { # server container id
  local id=$1 state
  local deadline=$((SECONDS + ${SELFHOST_SERVER_HEALTH_TIMEOUT:-300}))
  while (( SECONDS < deadline )); do
    ${wait_guard:-:}
    state=$(docker inspect -f '{{.State.Status}} {{if .State.Health}}{{.State.Health.Status}}{{end}}' "$id")
    [[ $state != 'running healthy' ]] || return 0
    [[ $state == running* ]] || return 1
    sleep 5
  done
  return 1
}
