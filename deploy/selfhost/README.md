# Windlass on one Linux host

The server serves the built web app and platform HTTP routes. A separate Rivet engine (3.1.2-rc.9; the server, web app and runner use the RivetKit 3.1.1 SDK) runs the actor gateway, scheduler and durable actor storage. The server opens an outbound node connection over the private Compose network. Staging uses demo sign-in, fake sandboxes and a runner stand-in for the load test.

The arm64 staging run includes per-probe timings and a restore of the measured timeline. [Validation results](VALIDATION.md)

To run a published release, with no checkout and nothing built on the host, follow [Self-hosting from a release](../../docs/self-hosting.md). This guide runs the stack from a checkout and is the reference for operating either.

## Bring up staging

Use Docker Engine, Compose v2.24 or later, Bash, Git and OpenSSL. Run these commands from the repository root.

```sh
deploy/selfhost/init-env.sh staging
stack=.data/selfhost/staging.env
dc() { docker compose --env-file "$stack" -f deploy/selfhost/compose.yaml "$@"; }
dc up -d --build --wait --wait-timeout 180
dc ps
curl -fsS http://127.0.0.1:16440/health
curl -fsS http://127.0.0.1:16440/ | head -c 80
```

The initializer creates a private, git-ignored, mode-600 file and refuses to overwrite it. Keep a protected copy of the env file with the corresponding release. New live stacks generate independent signing and sealing secrets. Staging and legacy stacks use the signing secret for sealing when WLP_SIGNIN_KEY is unset. Engine archives contain actor data and engine signing keys. Restrict access to both.

| Stack | Compose project | HTTP and web | Actor gateway | Initial volume |
|---|---|---|---|---|
| Staging | `wlp-staging` | `127.0.0.1:16440` | `127.0.0.1:16420` | `wlp-staging_engine-data` |
| Live | `wlp-live` | `127.0.0.1:26440` | `127.0.0.1:26420` | `wlp-live_engine-data` |

The two projects have separate networks, image tags, volumes and credentials. Each engine uses one leader and one writer to its volume. The volume contains both `log/` and `objects/`. The local filesystem object store supplies the cluster metadata and cold data. At first start the server waits for the admin API, creates the default namespace and pool if absent, then starts the registry. Readiness checks both the node's health and the server's ability to issue browser tokens.

### Engine readiness

The engine answers `/health` within seconds of starting. After every start, though, the first command that touches its active-envoy index (an actor alarm, or the server's node registration) first runs a one-time clean-up of that index. A server that registers during the clean-up misses the SDK's fixed 30 s registration window and exits, and every failed registration makes the index, and the next clean-up, larger. Commands that wait on the clean-up are cancelled by their callers or hit the storage command deadline, and the engine counts both on its metrics port (6430, inside the container only).

The engine's healthcheck, [`engine-ready.sh`](engine-ready.sh), reports healthy once `/health` answers and those counts have stopped moving: for 15 s after a list-active-envoys command (`list-active-envoy-states` from 3.1.2-rc.9) has completed, which proves the clean-up finished; for 30 s while no actor or index command has run at all, as on a new install; and otherwise for `SELFHOST_ENGINE_SETTLE_SECONDS` (default 120). An engine whose clean-up never finished paused its count for at most 17 s in 20 minutes ([drill](VALIDATION.md#engine-readiness-drill-28-november-2026)). From then on it only asks `/health`, for the life of the engine process. The server waits for a healthy engine. The healthcheck's start period is 20 minutes, so give `--wait-timeout` up to 1,500 s whenever the engine starts on existing data.

[`engine.json`](engine.json) raises `storage.command_timeout_ms` to 10 minutes. With the default 5 s deadline, each step of a large index's clean-up is cut off and the clean-up starts over, indefinitely, so the engine never reports healthy and the server never starts. The cost is that a stuck storage command can hold its caller for up to 10 minutes. It also raises `pegboard.node_socket_queue_capacity` to 512.

[`engine.Dockerfile`](engine.Dockerfile) installs the static engine binary of 3.1.2-rc.9 rather than the SDK's 3.1.1: its start-up index clean-up is budgeted and resumable, where 3.1.1's could loop and keep a restarted server from registering.

The engine image is tagged `SELFHOST_ENGINE_TAG` (default `3.1.1`, a label only: the binary is whatever `engine.Dockerfile` installs), apart from the server's `SELFHOST_RELEASE`, so a server release leaves the running engine and its index alone. `dc up --build` rebuilds the engine under the same tag, and Compose replaces the engine only when the image or its service definition changed.

The check reads the engine's counts by the metric names of Rivet 3.1.1 and 3.1.2-rc.9. Absent series read as zero, which would pass for an idle engine, so `engine-ready.sh` reports any other engine release as not ready. When moving to another release, confirm the names in its `/metrics` output and add the release to the `validated` list in the script.

### Routing and a future live stack

For a locally managed named tunnel, copy [the ingress example](tunnel.example.yml) to the tunnel service's config, set its UUID and mode-600 root-owned credential file, then substitute your two hostnames and the loopback ports for the selected stack. For a remotely managed tunnel, enter the equivalent ordered ingress rules in its remote configuration. The example uses staging ports. Live uses 26440 for web and 26420 for the engine. Keep the final `http_status:404` rule and preserve WebSocket upgrades. Keep token-bearing discovery responses uncached and exclude gateway URLs, query strings and WebSocket protocols from access logs. For `/signin`, record the path alone at every proxy. Omit full request URI, query, Referer and request-body fields from edge log exports. The example sets cloudflared to fatal-only logging because even upstream request errors can include the full destination URL. Apply that level to remotely managed connectors too. If this tunnel is the only path to the web listener and overwrites the client address, set `WLP_CLIENT_IP_HEADER=cf-connecting-ip` for per-client login limits. The engine's private Compose address serves node registration, bootstrap and token minting.

With RivetKit 3.1.1, browser and runner handles address actors by name and key. The gateway resolves the key in the query string. Login POSTs go to `/platform/login/{start,finish,demo}` on the web host. Browsers call `/gateway/{user,userGitlab,agentSession}/action/<action>` and subscribe at `/gateway/{user,userGitlab,agentSession}/connect`. An actor the web app newly opens (`ACTOR` in the web client) needs adding to both groups of the tunnel's path rule; a web test checks the example against that list. Runners upgrade `/gateway/machine/websocket/control` and `/gateway/agentSession/websocket/runner`. The rule also lets `/metadata` through, which a RivetKit client asks first unless metadata lookup is off; the web app turns it off when `/platform/connection` names the gateway, and the runner always does. Leave the engine REST API private, including `/actors`, `/namespaces`, `/pools`, `/nodes`, `/envoys/connect` and `/auth/tokens`. [Gateway URL builder](https://github.com/rivet-dev/rivet/blob/v3.1.1/rivetkit-typescript/packages/rivetkit/src/engine-client/actor-websocket-client.ts) · [Action transport](https://github.com/rivet-dev/rivet/blob/v3.1.1/rivetkit-typescript/packages/rivetkit/src/client/actor-handle.ts) · [Socket paths](https://github.com/rivet-dev/rivet/blob/v3.1.1/rivetkit-typescript/packages/rivetkit/src/common/actor-router-consts.ts) · [Engine REST API](https://github.com/rivet-dev/rivet/blob/v3.1.1/rivetkit-typescript/packages/rivetkit/src/engine-client/api-endpoints.ts) · [Web client](../../web/src/api/rivet.ts) · [Runner client](../../runner/src/control.ts)

On a loopback demo stack, check the candidate rules before installation (substitute the configured hostnames). This uses cloudflared's offline matcher and a local reverse proxy to run a demo login and a paired stand-in runner turn. It creates demo actor data. With the staging `RIVET_ADMIN_TOKEN` in the check process environment, it also sends authenticated requests to the local edge. No Cloudflare account or tunnel connection is required.

```sh
cloudflared tunnel --config deploy/selfhost/tunnel.example.yml ingress validate
server/node_modules/.bin/tsx scripts/selfhost-ingress-check.ts deploy/selfhost/tunnel.example.yml app.example.com engine.example.com
```

At cutover, replace any whole-host engine route with the allowlist and validate the final configuration. Start or restart the connector with those rules, then route both DNS names to the configured tunnel. Confirm that `/namespaces` and `/auth/tokens` on the public engine hostname return the edge's 404, then sign in, open the session feed and confirm the paired runner completes a turn.

The engine supports an expiring namespace JWT with the `node` resource and `create` operation for node registration. Its only static engine credential is the admin token. The current server also bootstraps namespaces and pools and mints browser and runner credentials, which requires a persistent management credential. Isolating that credential from the server requires moving those operations to a private service and renewing the node JWT before reconnects (maximum lifetime 24 hours). [Node registration](https://github.com/rivet-dev/rivet/blob/v3.1.1/engine/packages/pegboard-envoy/src/routes.rs) · [Wire resource names](https://github.com/rivet-dev/rivet/blob/v3.1.1/engine/packages/auth-policy/src/types.rs) · [Issuance](https://github.com/rivet-dev/rivet/blob/v3.1.1/engine/packages/api-public-shim/src/tokens.rs) · [Engine auth configuration](https://github.com/rivet-dev/rivet/blob/v3.1.1/engine/packages/config/src/config/auth.rs)

Before first live boot, run `SELFHOST_ENV_DIR=<private directory> deploy/selfhost/init-env.sh live` (see [Keep live env files outside the checkout](#keep-live-env-files-outside-the-checkout)), stage the target architecture's Windlass binary using `server/stage-windlass.sh`, and select the live env file in the commands above. Edit the application and gateway origins to the intended HTTPS names. Set the engine's canonical origin to that gateway name **before initializing its volume**. A tunnel may be installed later. The server issues tokens over Compose DNS, so the public hostname need not resolve from inside its container.

The gateway URL clients dial (`WLP_PUBLIC_ENDPOINT`) and the engine's canonical leader URL (`SELFHOST_ENGINE_ORIGIN`) are separate settings. The latter determines the JWT issuer persisted in the signing ring. Keep it stable for the life of the data, including restores. For an existing loopback staging volume, keep its original canonical URL when assigning it a client-facing hostname. Changing the issuer of an existing ring can produce `503 auth.issuance_unavailable` even with correct admin credentials.

The live preset selects the production image, disables demo login and runs real Windlass sign-in commands locally. Choose paired-machine sessions for workloads on a separate machine. The preset's hosted provider is fake. Configure a supported real provider separately if hosted sessions are required. Additional application settings, including the user allowlist, go in the mode-600 server env file the stack env file selects. Set `WLP_PLAN_USERS` there too (user ids, or `*`) for users to run hosted turns on a connected plan, hosted Windlass's own ChatGPT models included. The server warns at startup while it is unset. Repo setup (contributor guides drafted into a pull request, the `windlass/guides` check, weekly setup runs) is off unless the server env file sets `WLP_REPO_SETUP=1`; a stack that used it before must add that line and recreate the server to keep it ([configuration.md, "Repo setup"](../../docs/configuration.md#repo-setup)). Configure and pair a runner for the intended stack independently. A runner paired to another deployment has its own identity and session data.

For platform login with the existing GitHub App, keep its repository connection callback first and add `<web-origin>/signin` as a second callback URL. Enable the App's **Email addresses** read-only permission only when admitting GitHub users through `WLP_ALLOWED_EMAILS`. For Google, register a **Web application** OAuth client with the exact authorized redirect URI `<web-origin>/signin`. Set `WLP_GOOGLE_CLIENT_ID` and `WLP_GOOGLE_CLIENT_SECRET` in the protected server env file and recreate the server. Google login is disabled and its button is hidden unless both are set. Register each web origin where people sign in.


### The model relay's hostname

E2B sandboxes reach Windlass's model relay at a hostname of its own, so that their allow list opens only the relay and not the web app (see [the model relay](../../docs/model-relay.md#where-the-relay-runs)). Choose a name, for example `windlass-relay.example.com`, and set it in the server env file:

```sh
WLP_MODEL_RELAY_URL=https://windlass-relay.example.com
WLP_E2B_WINDLASS_VERSION=0.7.1
```

Add one ingress rule for it, before the final `http_status:404` rule, to the same loopback port as the application hostname (26440 on live, 16440 on staging). The server checks the method, path and turn lease for requests under the relay prefix:

```yaml
  - hostname: windlass-relay.example.com
    path: '^/model-relay/'
    service: http://127.0.0.1:26440
```

Then route the name to the tunnel (`cloudflared tunnel route dns <tunnel> windlass-relay.example.com`, or a proxied CNAME to `<tunnel UUID>.cfargotunnel.com`) and restart the connector. Leave the `Host` header as it comes (no `httpHostHeader`): the server serves the relay only when the request's `Host` is that name. Check from outside: `curl -s https://windlass-relay.example.com/model-relay/v1/models -H 'authorization: Bearer x'` answers `relay_lease_ended`, and `https://windlass-relay.example.com/` answers 404. The server logs `e2b.model_relay: Settings-key requests go through https://windlass-relay.example.com/model-relay; plan requests leave from a relay inside each sandbox, …` at startup. Without `WLP_MODEL_RELAY_URL` it logs `e2b.model_relay: off (…): Settings keys are unavailable`, and a warning that E2B turns are handed their access token in the sandbox.

## Agents never run on the platform host

An agent container escape or a compromised runner with the Docker socket can expose the engine data, tunnel credentials and every user's sealed sign-ins and their decryption key. Keep hosted sandboxes set to `fake` or `e2b` and pair a runner on a separate machine, since running the owner's development agents under a root-equivalent account on the platform host exposes the same secrets.

Before opening an invitation-only deployment to traffic, verify that the effective live configuration
has demo sign-in disabled and at least one entry in `WLP_ALLOWED_USERS` or `WLP_ALLOWED_EMAILS`.
Empty lists admit any authenticated GitHub or Google account. Confirm that staging and production use
independent credentials and that the gateway exposes only the intended routes listed above.
Record pass/fail results without printing the configuration values.

### Resource allocation

The engine has 4,096 CPU shares and a 2,304 MiB memory limit. The server has 3,072 shares and a 1,792 MiB memory limit. Both restart unless explicitly stopped. Size both stacks together on a 12 GB host.

### Configuration names

| Purpose | Variables |
|---|---|
| Project, ports, data and release | `COMPOSE_PROJECT_NAME`, `SELFHOST_HTTP_PORT`, `SELFHOST_GATEWAY_PORT`, `SELFHOST_VOLUME` or `SELFHOST_DATA_DIR`, `SELFHOST_RELEASE`, `SELFHOST_ENGINE_TAG`, `SELFHOST_SERVER_TARGET`, `WLP_COMMIT` (build argument), `SELFHOST_SERVER_ENV_FILE`, `SELFHOST_ENV_DIR` (initializer only) |
| Release bundle images | `WLP_SERVER_IMAGE`, `WLP_ENGINE_IMAGE` (replace the release's images, for a mirror) |
| Public origins and canonical issuer | `WLP_PUBLIC_URL`, `WLP_PUBLIC_ENDPOINT`, `SELFHOST_ENGINE_ORIGIN`, `SELFHOST_ISSUER_GENERATION` |
| Engine readiness | `SELFHOST_ENGINE_SETTLE_SECONDS`, `SELFHOST_ENGINE_READY_TIMEOUT` (backup only) |
| Credentials and node version | `WLP_SECRET`, `RIVET_ADMIN_TOKEN`, `RIVET_NODE_VERSION` |
| Application modes | `WLP_DEMO`, `WLP_SANDBOX`, `WLP_SIGNIN_RUNNER`, `WLP_REQUIRE_SIGNED_RUNNER`, `WLP_SNAPSHOTS` (default `off`), `WLP_SNAPSHOT_MIN_SETUP_MS` (default 30000) |
| Set by Compose for the server | `RIVET_ENDPOINT`, `RIVET_TOKEN`, `RIVET_ADMIN_TOKEN`, `RIVET_NAMESPACE`, `RIVET_POOL`, `WLP_TOKEN_ENDPOINT`, `WLP_WEB_ORIGINS`, `WLP_MACHINES`, `WLP_HTTP_PORT` |
| Optional server settings | `WLP_SECRET_KEYS`, `WLP_SIGNIN_KEYS`, `WLP_SIGNIN_KEY`, `WLP_ALLOWED_EMAILS`, `WLP_ALLOWED_USERS`, `WLP_GOOGLE_CLIENT_ID`, `WLP_GOOGLE_CLIENT_SECRET`, `WLP_PLAN_USERS`, `WLP_CLIENT_IP_HEADER`, `WLP_REPO_SETUP`, `WLP_MODEL_RELAY_URL`, `WLP_E2B_WINDLASS_VERSION`, `WLP_RUNNER_IMAGE`, `WLP_RUNNER_CAPABILITIES`, `WLP_PLATFORM_KEY`, `WLP_BUCKET_*`; the rest are in [configuration.md](../../docs/configuration.md) |

`SELFHOST_SERVER_ENV_FILE` selects the optional server env file. A stack initialized with `SELFHOST_ENV_DIR` sets it to `<that directory>/<compose-project>.server.env`; otherwise the default is `.data/selfhost/<compose-project>.server.env`. An explicit relative path is resolved from the Compose file's directory. Stack settings listed under `environment` in Compose take precedence over this file. Avoid printing expanded Compose configuration or unfiltered container inspections.

### Enable signed runner connections

Leave `WLP_REQUIRE_SIGNED_RUNNER=0` in the stack env file for the initial server deployment. This is the
default for existing stacks as well. Protocol-1 runners can keep their current image and pairing.
Switch every server node together when the owner is ready to update and re-pair the machines.

1. On the **owner's laptop**, in a checkout of this release with dependencies installed, run the following
   commands. Use a private directory on owner-controlled offline storage for the root. The output file
   for the certified **online** key is a deployment secret. The root command refuses to overwrite a file.

   ```sh
   umask 077
   root=/path/on/offline-storage/wlp-platform-root.pem
   pnpm --filter @windlass-platform/server exec tsx ../scripts/platform-key.ts root --out "$root"
   pnpm --filter @windlass-platform/server exec tsx ../scripts/platform-key.ts fingerprint --root "$root"
   pnpm --filter @windlass-platform/server exec tsx ../scripts/platform-key.ts certify --root "$root" --serial 1 --days 90 > /path/to/private-transfer/platform-online.env
   ```

2. Keep the root and its backup offline. Record its public fingerprint independently. Transfer only
   `platform-online.env` through the deployment's secret channel. Install its single `WLP_PLATFORM_KEY`
   line in the mode-600 optional server env file (`SELFHOST_SERVER_ENV_FILE`).
   Keep both the env file and generated key material outside Git, images, logs and chat.
3. Stage a runner of **0.3.13** or later (the oldest the server serves) at a new immutable digest. Keep the old setup command available until cutover. Set the new pinned `WLP_RUNNER_IMAGE` and matching
   `WLP_RUNNER_CAPABILITIES` in that server env file. To obtain the capabilities JSON, export the new
   `WLP_RUNNER_IMAGE` digest reference and run `docker run --rm --network none -e WLP_RUNNER_IMAGE "$WLP_RUNNER_IMAGE" capabilities`.
   Set `WLP_REQUIRE_SIGNED_RUNNER=1` in
   the live stack env file. Recreate the server and check health.

   ```sh
   docker compose --env-file "$stack" -f deploy/selfhost/compose.yaml up -d --no-deps --force-recreate --wait server
   curl -fsS http://127.0.0.1:26440/health
   ```

4. On each runner host, stop and remove the old runner container (`docker rm -f windlass-runner` for the
   default name), retaining its named state volume. On the Machines page choose **Add a machine**, run
   its setup command with the same volume and approve the new pairing. Compare the printed fingerprint
   with the offline fingerprint. Run the background command printed by setup and
   confirm it appears online and completes a turn. Each new pairing has a new machine id. Old pairings
   and their workspaces stay associated with their original ids.

Schedule renewal before the certificate expires. Expiry prevents new handshakes, including reconnects.

For renewal or a leaked online key, run `certify` again under the same root with the next unused serial.
Replace the online env line on every server and recreate the services. Reconnect each runner so it
records the higher serial. A disconnected runner can still accept its previous unexpired certificate
until it sees the newer serial. For a gateway move, also pass `--endpoint https://new-gateway.example`
to `certify` and update `WLP_PUBLIC_ENDPOINT` together with that certificate. Include the same gateway
origin on subsequent certificates until every runner has recorded the move. A lost root requires a new
root and a fresh pairing on every runner. Reverting the server switch restores protocol 1 for old runners.
Pinned runners require a signed platform on their next connection.

For the public origins, the owner should enable hardware-key 2FA and auditing on the Cloudflare account,
use scoped API tokens, enable DNSSEC for `usewindlass.com` and restrict CAA to the CA used for the edge
certificate. Check `dig CAA usewindlass.com` after edge certificate renewal. The deployment does not verify CAA.

### Rotate signing and sealing keys

Key rotation is a separate operation. Finish in-flight authorization before changing keys. When separating a deployment's sealing key from an existing `WLP_SECRET` fallback, preserve that exact sealing material in its protected configuration. Keep the originals with the corresponding backups.

In the mode-600 optional **server env file**, set `WLP_SECRET_KEYS` for platform signatures and `WLP_SIGNIN_KEYS` for encryption. Each is an ordered comma-separated list of `id:secret` entries. The first entry issues new material and every entry can read material bearing its id. Use a distinct `openssl rand -hex 32` value per root and keep its id for its lifetime. Ids permit 1–32 letters, digits, underscores or dashes. Each list overrides its single-key setting. Without a dedicated sealing setting, encryption follows the signing keyring, so retiring a signing root also retires its decryption capability.

1. Back up the actor data and its corresponding protected configuration. For the initial conversion from singleton settings, use `default` as the id of the exact existing `WLP_SECRET` to retain sessions issued by this release. Put the exact existing seal secret in the sealing ring under a stable id. Legacy ciphertext carries a derived id that the reader recognizes automatically. Switch all servers together for this first conversion, because a singleton seal reader only recognizes the derived id.
2. Before each subsequent rotation, distribute the old and new roots to every server with the **old entry first**. For example, the signing list has the form `default:<existing>,nov26:<new>`. Recreate the server with `dc up -d --no-deps --force-recreate --wait server` for each configuration change. Once all readers have both entries, promote the new root by reversing the order on each server. Signing and sealing can rotate independently.
3. For routine signing rotation, keep the old entry for 30 days after the last server stopped issuing with it. Removing it sooner ends any remaining sessions signed under that id. For a compromised root, remove it immediately across all servers and sign in again. Keep the required Compose `WLP_SECRET` and any singleton sealing fallback aligned with the current roots when retiring old material, to keep retired root material off the server. Keep the named rings configured so previously issued ids remain recognizable.
4. For sealing rotation, check each connected Claude or ChatGPT plan and use each account and repository secret after promotion. Reading stored material re-seals it with the current key. Opening a metadata-only secret list leaves the ciphertext untouched. Re-save dormant values individually or retain the previous key until every needed value has been migrated. Allow pending sign-in attempts to finish or expire. Verify a restored copy with only the new key before dropping the previous key from servers. Keep the old key protected alongside any historical backups that still require it.

### Revoke one user's platform sessions

**Settings → Account → Sign out everywhere** ends the current browser session and the user's other platform sessions. Its dialog's **Also revoke all API tokens and webhooks, and pause every schedule** box is ticked by default. To end the platform sessions as an operator, run the following inside the selected stack using its existing server configuration. Substitute the platform uid.

```sh
dc exec -T server node --import tsx src/revoke-user-tokens.ts u_example
```

The user's actor stores the new token generation durably and closes existing user and agent-session feeds. If a session actor is temporarily unreachable, the server retries its feed cleanup. Every subsequent user action checks the new generation. Their next login receives that generation. Running agents, saved credentials and paired machines keep working, and so do API tokens unless the user ticked the dialog's box; the operator command leaves API tokens alone. Restoring actor data also restores the generations in that backup. After a restore, revoke affected uids again before reopening the gateway if more recent sign-outs must be honored.

## Backup and restore

Use a Linux amd64 or arm64 host with Docker, curl, GNU tar and coreutils, `flock`, Python 3 and gzip. The scripts download [age v1.3.2](https://github.com/FiloSottile/age/releases/tag/v1.3.2) and [rclone v1.75.2](https://github.com/rclone/rclone/releases/tag/v1.75.2) for the host architecture and check each release archive against its pinned SHA-256 on every use. For offline operation, pre-stage both release archives in `tools/` beside the stack env file.

| Script | What it does |
|---|---|
| [`backup.sh`](backup.sh) | Copies the engine's data, from an LVM snapshot with the engine running when the data is on its own disk, otherwise by stopping and restarting the stack, and publishes an encrypted archive with a `.sha256` file to `SELFHOST_BACKUP_DIR/<project>/`. |
| [`data-disk.sh`](data-disk.sh) | Prepares a disk of its own for the engine's data (see [Engine data on its own disk](#engine-data-on-its-own-disk)). |
| [`export.sh`](export.sh) | Reads every actor's state through the running server into the platform's own export format, encrypts it and publishes it beside the engine archives. Nothing is stopped. |
| [`offsite.sh`](offsite.sh) | Uploads every local archive (engine backups and exports) not yet off the host to the bucket, verifies it, applies remote retention and prunes local copies. |
| [`restore.sh`](restore.sh) | Loads one archive into a newly generated volume and prints its name. |
| [`drill.sh`](drill.sh) | Restores an archive into a throwaway loopback stack, checks it and removes it. |

| Purpose | Variables |
|---|---|
| Local archives | `SELFHOST_BACKUP_DIR` (required by `backup.sh` and `offsite.sh`) |
| Encryption | `SELFHOST_BACKUP_AGE_RECIPIENT` (one public key) and/or `SELFHOST_BACKUP_AGE_RECIPIENTS_FILE` (public keys, one per line); `SELFHOST_BACKUP_AGE_IDENTITY` (identity file path, at restore time only) |
| Bucket | `SELFHOST_BACKUP_ENDPOINT`, `SELFHOST_BACKUP_BUCKET`, `SELFHOST_BACKUP_PREFIX` (optional), `SELFHOST_BACKUP_ACCESS_KEY_ID`, `SELFHOST_BACKUP_SECRET_ACCESS_KEY`, `SELFHOST_BACKUP_REGION` (default `auto`), `SELFHOST_BACKUP_PROVIDER` (rclone S3 provider, default `Cloudflare`) |
| Remote retention | `SELFHOST_BACKUP_REMOTE_KEEP_HOURS` (48), `_DAILY` (14), `_WEEKLY` (8), `_MIN` (7) |
| Local retention | `SELFHOST_BACKUP_LOCAL_KEEP` (2) with a bucket; `SELFHOST_BACKUP_KEEP` (7 daily), `SELFHOST_BACKUP_KEEP_HOURS` (48), `SELFHOST_BACKUP_KEEP_WEEKLY` (0), `SELFHOST_BACKUP_KEEP_MIN` (2) without one |
| Settings file and status | `SELFHOST_BACKUP_ENV` (path of the settings file), `SELFHOST_BACKUP_STATUS_DIR` (default: beside the stack env file) |
| Export pacing | `SELFHOST_BACKUP_EXPORT_MAX_MINUTES` (60), `SELFHOST_BACKUP_EXPORT_CONCURRENCY` (1, at most 2), `SELFHOST_BACKUP_EXPORT_PAUSE_MS` (50) |
| Snapshot mode | `SELFHOST_BACKUP_MODE` (`auto`, `snapshot` or `stop`; default `auto`), `SELFHOST_BACKUP_SNAPSHOT_RESERVE` (100: the percentage of the LV's size that must be free in the thin pool) |
| Restart pacing | `SELFHOST_ENGINE_SETTLE_TIMEOUT` (1,500 s; `SELFHOST_ENGINE_READY_TIMEOUT` is read when it is unset), `SELFHOST_ENGINE_SETTLE_SECONDS` (120 s, the readiness window when the clean-up is not seen to finish), `SELFHOST_SERVER_HEALTH_TIMEOUT` (300 s); `backup.sh` waits `SELFHOST_BACKUP_ENGINE_WAIT` (300 s) for engine readiness, then starts the server anyway |

### Owner setup: bucket, token and keys

Do these once, on the owner's own machine and Cloudflare account. Only public keys and the bucket-scoped token reach the platform host.

1. **Bucket.** In the Cloudflare dashboard open R2 and create a bucket for engine backups only, for example `windlass-engine-backups`. Do not reuse the sandbox bucket (`WLP_BUCKET_*`): the server's runtime credentials should not be able to read or delete backups, and the backup token should not reach session data. Under the bucket's settings add an object lifecycle rule that aborts incomplete multipart uploads after one day. Do not add age-based expiry: `offsite.sh` applies retention itself and never goes below its minimum, while an expiry rule would delete every copy if uploads stopped.
2. **Token.** Under R2, Manage API tokens, create an account API token with **Object Read & Write**, limited to that one bucket. Note the access key ID, the secret access key and the S3 endpoint `https://<account-id>.r2.cloudflarestorage.com`. The secret is shown once.
3. **Age keys.** Install age and run `age-keygen -o windlass-backup.agekey`. Keep this private identity in a password manager and on one offline copy, never on the platform host. `age-keygen -y windlass-backup.agekey` prints the public `age1…` recipient. A second key (an escrow or second person) is optional: generate it the same way and keep it separately. Put the public recipients, one per line, in a recipients file on the host. Before relying on the setup, download one object and decrypt it on the owner's machine (see below).

On the host, write a mode-600 settings file outside every checkout, for example beside the live env files. It accepts only `SELFHOST_BACKUP_*=value` lines and is never passed on a command line:

```sh
SELFHOST_BACKUP_DIR=/home/ops/backups/windlass-live
SELFHOST_BACKUP_AGE_RECIPIENTS_FILE=/home/ops/.config/windlass-platform/live/age-recipients.txt
SELFHOST_BACKUP_ENDPOINT=https://<account-id>.r2.cloudflarestorage.com
SELFHOST_BACKUP_BUCKET=windlass-engine-backups
SELFHOST_BACKUP_PREFIX=engine
SELFHOST_BACKUP_ACCESS_KEY_ID=<access key id>
SELFHOST_BACKUP_SECRET_ACCESS_KEY=<secret access key>
```

```sh
export SELFHOST_BACKUP_ENV=/home/ops/.config/windlass-platform/live/backup.env
deploy/selfhost/backup.sh "$stack" && deploy/selfhost/offsite.sh "$stack"
```

### Backup

This describes stop mode, used for a stack on a Docker volume; for a stack whose data is on its own disk see [snapshot mode](#snapshot-mode). Both services must be running before a backup. `backup.sh` stops the server first so actors can finish shutdown, stops the engine, checks both exit statuses and archives the whole mounted volume. The engine CLI exposes storage operations but no whole-engine online snapshot command. Stopping all writers gives the log and object store a common point in time. Right after the local tar copy the script starts the engine alone with `docker start`, waits until it reports ready (see [Engine readiness](#engine-readiness), up to `SELFHOST_ENGINE_SETTLE_TIMEOUT`, default 1,500 s), then starts the server and waits for its health check. An engine created before it had a healthcheck gets the same probe through `docker exec`. If the engine does not become ready, the server stays stopped. A stack that does not come back healthy fails the run after the archive is published. An interrupted copy triggers the same restart. The lock, the tool cache and the uncompressed tar go in the stack env file's directory, so allow space there for the tar and archive. Downtime depends on graceful shutdown, data size, disk throughput and how long the engine takes to become ready. Check `dc ps` after recovery.

The archive is encrypted to every configured recipient before it is written to `SELFHOST_BACKUP_DIR`. A plaintext local copy needs an explicit `SELFHOST_BACKUP_PLAINTEXT=1` with no recipient; `offsite.sh` then encrypts it on the way out, so plaintext never leaves the host either way. A recipient that looks like a private key, or a recipients file that contains one, is refused.

Without a bucket, `backup.sh` applies local retention: everything from the last `SELFHOST_BACKUP_KEEP_HOURS`, the newest archive of each of the last `SELFHOST_BACKUP_KEEP` days that have one, optionally `SELFHOST_BACKUP_KEEP_WEEKLY` weeks, and never fewer than `SELFHOST_BACKUP_KEEP_MIN`. Pre-deploy and reboot backups share their day's slot instead of pushing older days out. With `SELFHOST_BACKUP_BUCKET` set, `offsite.sh` prunes local copies instead.

### Engine data on its own disk

With the engine's data on a disk of its own, `backup.sh` copies it from an LVM snapshot while the engine keeps running: no container is stopped, paused or restarted, so a backup causes no downtime. The archive is the same as a stop-mode backup's, so `offsite.sh`, `restore.sh` and `drill.sh` treat both alike.

**Disk setup.** Attach a blank disk of at least 17 GiB and install `lvm2`, `thin-provisioning-tools` (without `thin_check` the pool does not activate at boot) and `xfsprogs`. [`data-disk.sh`](data-disk.sh) turns the whole disk into one LVM thin pool holding one thin LV, formats it XFS, mounts it and adds an fstab entry by LV path with `nofail` and `x-systemd.before=docker.service`:

```sh
sudo deploy/selfhost/data-disk.sh --dry-run /dev/nvme1n1 /srv/windlass-engine
sudo deploy/selfhost/data-disk.sh /dev/nvme1n1 /srv/windlass-engine
```

The LV is half the pool by default; a third argument sets another size (`300G`). The other half is room for snapshots: a snapshot takes pool space only as the engine overwrites or adds data during a backup, at most the LV's size, so with the default size even a full rewrite during a backup cannot fill the pool. A full pool would stop the engine's writes. The pool's metadata is 1% of the disk. The LV must be at least 8 GiB: Rivet keeps 10% or 4 GiB of its filesystem free, whichever is more, and does not start without room beyond that. To grow it later, `sudo lvextend -L <size> windlass/engine && sudo xfs_growfs /srv/windlass-engine`; beyond half the pool, lower `SELFHOST_BACKUP_SNAPSHOT_RESERVE` to match. The script is safe to run again: it completes a partial layout and changes nothing on a finished one. It refuses a device with partitions, a filesystem or other LVM data. The engine's directory is `/srv/windlass-engine/data`, owned by uid 1000. The empty mountpoint is made immutable, so if the disk is ever missing the engine fails to start instead of starting on an empty directory of the root disk.

**Using it.** The stack env file sets either `SELFHOST_VOLUME` (a Docker volume) or `SELFHOST_DATA_DIR` (a host directory), never both; the scripts refuse both. With `SELFHOST_VOLUME` the Compose file resolves exactly as before. Switching between the two changes the engine's Compose definition, so recreate the engine when you switch, as below: otherwise the next `release.sh` replaces the engine (with the server stopped while it starts). `restore.sh` and `drill.sh` restore into a new Docker volume whichever the source uses.

**Moving an existing volume onto the disk.** In a maintenance window, after a fresh backup:

```sh
img=$(docker inspect -f '{{.Image}}' "$(dc ps -q engine)")
vol=$(sed -n 's/^SELFHOST_VOLUME=//p' "$stack")
dc stop server && dc stop engine
docker run --rm --network none --user 0 --entrypoint cp -v "$vol:/from:ro" -v /srv/windlass-engine/data:/to "$img" -a /from/. /to/
# In the stack env file, replace the SELFHOST_VOLUME line with:
#   SELFHOST_DATA_DIR=/srv/windlass-engine/data
# and keep the old volume's name in a comment for rollback.
dc up -d --no-build --wait --wait-timeout 1500
docker inspect -f '{{range .Mounts}}{{.Type}} {{.Source}} {{end}}' "$(dc ps -q engine)"
```

The old volume stays as it was. Check a known user's session, then take a backup: it should print `Backup mode: snapshot`.

**Rollback.** Stop the server and the engine, put the `SELFHOST_VOLUME` line back in place of `SELFHOST_DATA_DIR` and run the same `dc up`. The old volume holds the data as of the move. To keep later writes, copy the directory into a new, empty volume instead (`docker volume create`, then the command above with source and target swapped) and name that volume, or restore the newest backup with `restore.sh` and point `SELFHOST_VOLUME` at the printed volume. Never copy into a volume that already holds data: files the engine deleted since would come back. To restore an archive onto the disk, stop both services, move the directory's contents aside and copy the restored volume into the empty directory the same way.

#### Snapshot mode

`SELFHOST_BACKUP_MODE=auto` (the default) picks snapshot mode when `SELFHOST_DATA_DIR` is on LVM, and stop mode otherwise. `snapshot` requires it, and `stop` forces stop mode on either kind of stack. In snapshot mode `backup.sh`:

1. Checks that a running engine mounts `SELFHOST_DATA_DIR`, that the directory is on an XFS thin LV, and that the pool has room: at least `SELFHOST_BACKUP_SNAPSHOT_RESERVE` percent (100) of the LV's size free, and metadata below half. Otherwise it refuses and changes nothing.
2. Removes any snapshot an earlier, interrupted run left (tag `wlp_backup`), then takes a thin snapshot of the LV. LVM holds the LV's writes only for that instant. The snapshot is crash-consistent: the same data the engine would find on its disk after a power cut.
3. Mounts the snapshot read-only at `/run/windlass-backup/<project>` with `ro,nouuid`. The snapshot's XFS log normally needs replaying, and XFS replays it into the snapshot (copy-on-write, so the engine's LV is untouched) before serving it read-only. `nouuid` is needed because the snapshot has the mounted LV's UUID. `norecovery` is never used: it would skip the replay and could archive a torn copy.
4. Archives the engine's directory inside the snapshot with the engine image's tar, exactly as stop mode archives the volume, then unmounts and removes the snapshot before compressing, encrypting and publishing as usual.

Every exit, including failure and interruption, unmounts and removes the snapshot. The status file's `last_success_detail` names the mode, for example `engine-….tar.gz.age (snapshot mode)`. LVM and mount need root: run `backup.sh` as root or as a user with passwordless sudo for `lvs`, `lvcreate`, `lvchange`, `lvremove`, `mount`, `umount`, `findmnt`, `mkdir`, `rmdir` and `test`.

`deploy/selfhost/check-snapshot-backup.sh` checks all of this locally on a loop device over a sparse file: the disk layout and its refusals, a backup with a throwaway engine running (which must not be stopped, paused or restarted), the room check, the removal of a stale snapshot, the archive's age header, checksum and tar layout, and an engine that becomes healthy on the restored archive. It needs passwordless sudo, LVM, xfsprogs, Docker, an engine image (`SELFHOST_CHECK_ENGINE_IMAGE`) and an expendable age keypair (`SELFHOST_BACKUP_AGE_RECIPIENT`, `SELFHOST_BACKUP_AGE_IDENTITY`).

### Off-site copies

`offsite.sh` takes the same lock as `backup.sh`, so the two never overlap. For each local archive without a `.offsite` marker it checks the local `.sha256` file, uploads the archive to `<bucket>/<prefix>/<project>/` in one part, compares the remote size, downloads the object again to compare its SHA-256, uploads a `<archive>.sha256` file and reads it back. Only then does it write the local marker. Remote retention counts only objects that have a checksum file: everything from the last 48 hours, the newest of each of the last 14 days and 8 ISO weeks that have one, and never fewer than the 7 newest. An upload left without a checksum file is removed once it is older than 48 hours, and the next run uploads it again. Objects of other projects and other names are left alone. Locally the newest `SELFHOST_BACKUP_LOCAL_KEEP` archives always stay; older ones are deleted only once their marker exists. If uploads keep failing, local archives accumulate, so watch the status file and disk space.

`backup.sh` and `offsite.sh` print one `FAILED` line naming the step on any failure and exit non-zero. Each also writes `<project>.backup.status` or `<project>.offsite.status` with `result`, `last_run`, `last_success`, `last_success_detail`, `last_error` and `last_error_at`, for a later alert to read. A failure keeps the previous success time and the reverse. Errors that happen before the stack env file resolves (a missing or group-readable settings file) only print.

To check a copy on the owner's machine, download the object and its checksum file with any S3 client, then:

```sh
sha256sum -c engine-….tar.gz.age.sha256
age -d -i windlass-backup.agekey engine-….tar.gz.age | tar -tz | wc -l
```

### Application export

`export.sh stack.env` is a second backup layer, independent of the engine's files: the platform's own versioned export of every actor's SQLite tables (`server/src/export/`), and a future migration path. It runs `server/src/export.ts` in the running server container with `docker exec`. The script lists the actors through the engine's admin API and reads each one through service-only export actions, one actor at a time (`SELFHOST_BACKUP_EXPORT_CONCURRENCY`), pausing between pages. It is niced. It streams a tar back to the host, which compresses it, encrypts it to the same age recipients (always: an export holds prompts, timelines and emails in clear) and publishes `export-<time>-<uuid>.tar.gz.age` with its `.sha256` file to `SELFHOST_BACKUP_DIR/<project>/`. It takes its own lock, so it never holds up `backup.sh`, and takes the archive lock only while it publishes. `offsite.sh` uploads exports with the engine archives and keeps them by the same tiers, counted separately, so neither kind takes the other's slots. Without a bucket, `export.sh` applies the local retention settings to exports. It writes `<project>.export.status` like the other jobs.

Inside the archive: `manifest.json`, then one JSON-lines file per actor under `actors/<type>/<key parts>.jsonl`, starting with the actor's schema as SQLite reports it and ending with per-table counts and SHA-256s. It also holds `bucket.jsonl`, the bucket objects rows point at (listed, not copied), and `errors.jsonl`, with actors that could not be read, tables that changed while they were read, and index rows with no actor or the reverse. The manifest names the platform commit, the engine version, per-type counts and every file's hash. It also lists the sealing key ids in use: a restore needs a sealing ring holding all of them. Sealed values stay ciphertext; the keys are never in an export. Live, transient and derived tables (running turns, nonces, caches) are left out. Each actor is consistent on its own: a session up to the timeline position recorded when its read began, an item's row, effects and events from one transaction. Different actors are read minutes apart. The engine archive remains the consistent copy.

Reading an asleep actor wakes it, and a wake does its usual recovery work (due effects, webhook re-sync, timers). Measure a run on a drill stack before scheduling one nightly. A run stops starting new actors after `SELFHOST_BACKUP_EXPORT_MAX_MINUTES`, and its manifest then says `"complete": false` and where it stopped. An export is imported with `server/src/import.ts` ([Application import](#application-import)).

```sh
export SELFHOST_BACKUP_ENV=/home/ops/.config/windlass-platform/live/backup.env
deploy/selfhost/export.sh "$stack" && deploy/selfhost/offsite.sh "$stack"
```

### Application import

`server/src/import.ts` loads an export into a stack, run in its server container like the export. It is the way back from an export alone, when the engine archives are unusable, or onto a different engine. By default it goes only into an empty stack: a fresh engine volume with no actor of an exported type.

What the stack needs beyond the export:

- The sealing ring. It must hold every key id that `manifest.json` lists under `sealing.keyIds`, in `WLP_SIGNIN_KEYS`, `WLP_SIGNIN_KEY`, or `WLP_SECRET`/`WLP_SECRET_KEYS` when no separate sealing key was set. The import checks this before writing anything and names the missing ids. Uids never change, since sealed values are bound to them.
- The same GitHub App, OAuth clients and bucket as the source, or the restored connections and session backups are of no use.

For every actor in the export, the import:

1. creates it with its own key and holds it (`import_hold`);
2. writes its rows by its export rule;
3. reads every table back and compares counts and SHA-256s with what it wrote.

A held actor does nothing on its own:

- its wake stops before any outbound work: no item effects, webhook drains, schedule timers, turn take-up or GitHub sync;
- reads work;
- actions that would start work answer `restoring`.

What a restore changes on purpose:

- **Token generation** goes up by one, so every user signs in again.
- **Sessions** come back idle, with no sandbox. The next turn restores the workspace from the bucket copy.
- **Billing usage** is marked as already reported.
- **Machines** come back removed, so their owners pair them again. `--keep-pairings` keeps them for a restore on the same domain.
- **API tokens** are kept.
- **Schedule handles** are written empty, and each actor sets its timers again on release.
- **Index rows** that name an actor the export lacks are left out and reported.

Running the same import again changes nothing. `--resume` goes on with one that stopped. `--from DIR` reads an unpacked export directory instead of a tar on stdin, and `--allow-incomplete` accepts an export that stopped on its time budget (`"complete": false`).

```sh
server=$(dc ps -q server)
age --decrypt -i /secure/windlass-backup.agekey export-….tar.gz.age | gzip -dc |
  docker exec -i -w /app/server "$server" node --import tsx src/import.ts --tar --report /tmp/import-report.json
# Look at what came back (a held actor answers reads), then let it act:
docker exec -w /app/server "$server" node --import tsx src/import.ts --release-only x_…
```

The report, the last line on stdout, gives counts per type, any mismatch, failed actor or orphan index row, and partial-restore conflicts. Exit 0 and `IMPORT PASS` mean every actor was read back as written. `--release` releases straight after a fully matching import. Release before pointing users at the stack, after checking what came back: for example a restored work item's pending effects, such as an auto-merge decided against the world as it was at export time.

A partial restore takes only part of an export:

- `--uid U[,U2]` restores those users' own actors and merges their rows into the shared directories (sign-in identities, billing customers, linked accounts, GitHub, Linear, Jira and Slack links) by key. It leaves their API tokens out.
- `--session U/S` restores one session into its account; repeat it for more. The account must be in the target.

By default a partial restore also goes only into an empty stack. `--into-live` lets it into a live one, for support (bringing back a deleted session, for example). There it never overwrites an actor that exists, keeps the target's directory rows where keys collide (reported as conflicts), and holds what it restores until `--release-only X --uid U` or `--session U/S` releases just those actors.

### Restore

`restore.sh stack.env <archive>` loads one archive into a newly generated volume of the env file's project, prints its name and leaves the running stack alone. The archive can be a path to a file (another project's folder, or an object downloaded from the bucket), or a basename looked up under `SELFHOST_BACKUP_DIR` or in the bucket. `SELFHOST_RESTORE_SOURCE_PROJECT` selects another project's folder or prefix. A checksum file beside the archive is verified; from the bucket it is required. Encrypted archives need `SELFHOST_BACKUP_AGE_IDENTITY` at run time.

`restore.sh` extracts with the stack's engine image as Compose resolves it: `<project>-engine:<SELFHOST_ENGINE_TAG>` from a checkout, so that tag must exist locally, or the release's engine by digest (or `WLP_ENGINE_IMAGE`) from a release bundle. For a replacement host running from a checkout, build or load the matching engine image under that tag first, and keep `SELFHOST_ENGINE_TAG` from the original env file. Restore the original stack secrets, project and canonical origin. To switch volumes during a maintenance window, stop the services, save the previous volume name, edit `SELFHOST_VOLUME` in the private stack env file to the printed name, and run `dc up -d --no-build --wait --wait-timeout 1500`. Verify a known user's session and timeline before retiring the previous volume. A smoke-test proof can be checked with the command below. These archives cover engine state. Runner workspaces, credentials on the runner, sandbox files, optional bucket contents and the env files themselves have independent backup requirements.

### Restore drill

`drill.sh source-stack.env <archive>` proves an archive restores without touching the source stack. It reads the source env file through Compose and keeps only what must match the data: the engine's canonical origin, issuer generation, admin token, `WLP_SECRET`, the sign-in key and any older key rings. It writes a separate stack env file and a server env file with nothing else in a private directory (`SELFHOST_DRILL_DIR`, default `~/.cache/wlp-drill`), so the drill server has no GitHub App, E2B, Linear, billing or model credentials, uses fake sandboxes and has demo sign-in off. The project must be `wlp-drill` or `wlp-drill-<suffix>` (`SELFHOST_DRILL_PROJECT`) and differ from the source. Its ports (`SELFHOST_DRILL_HTTP_PORT` 36440, `SELFHOST_DRILL_GATEWAY_PORT` 36420) must be free and bind to loopback only. No tunnel is involved. Before starting anything it checks the resolved drill stack: its own project and restored volume, loopback ports, and no server setting beyond the platform's own. The drill containers get 256 CPU shares, a CPU cap and no restart policy. The engine's cap is `SELFHOST_DRILL_ENGINE_CPUS` (default 2): on a long-lived deployment its start-up clean-up may not finish within the engine's start period on one CPU. It refuses to start, and stops, while the 1-minute load is at or above `SELFHOST_DRILL_MAX_LOAD` (3).

It tags the source's engine and server images as `wlp-drill-engine:drill` and `wlp-drill-server:drill` (`SELFHOST_ENGINE_TAG` and `SELFHOST_RELEASE` are `drill`), and the drill engine reads this checkout's `engine.json`, so it gets the 10 minute storage command deadline whatever the source image carries. It restores into a new `wlp-drill_restore-<uuid>` volume, starts the engine and waits until it is ready (`SELFHOST_ENGINE_SETTLE_TIMEOUT`, default 1,500 s), starts the server (`SELFHOST_SERVER_HEALTH_TIMEOUT`), then runs read-only checks: engine health, server `/health` and `/platform/connection` (which needs the original origin and keys), the counts of `user` and `agentSession` actors (`SELFHOST_DRILL_MIN_USERS`, `SELFHOST_DRILL_MIN_SESSIONS`), and one account read through the user actor (`SELFHOST_DRILL_UID`, default the first listed user). It always removes the containers, the restored volume, its image tags and the generated files, and prints `DRILL PASS` or `DRILL FAIL`. Run it when the host is idle, away from scheduled backups and deploys.

```sh
SELFHOST_BACKUP_AGE_IDENTITY=/secure/windlass-backup.agekey \
  deploy/selfhost/drill.sh "$live_stack" /path/to/engine-….tar.gz.age
```

### Import drill

`import-drill.sh source-stack.env <export>` proves an application export imports, without touching the source stack. The export is a path or a basename under `SELFHOST_BACKUP_DIR`, or in the bucket, for the source's project (`SELFHOST_RESTORE_SOURCE_PROJECT` selects another). It needs `SELFHOST_BACKUP_AGE_IDENTITY`. `fetch-export.sh` fetches it, checks its `.sha256`, decrypts it and decompresses it into the drill's private directory.

The drill reads the source env file the way `drill.sh` does and keeps only what must match:

- the engine origin, issuer generation and admin token;
- `WLP_SECRET`, the sign-in key and any older key rings.

It writes a separate stack env file and server env file. The server has no outside credentials, uses fake sandboxes and has demo sign-in off, and the stack is checked before it starts.

How it differs from `drill.sh`:

- **Engine:** an empty `wlp-drill-import_import-<uuid>` volume, not a restored one.
- **Project:** `wlp-drill-import` (`SELFHOST_DRILL_PROJECT`).
- **Ports:** 36441 and 36421 (`SELFHOST_DRILL_HTTP_PORT`, `SELFHOST_DRILL_GATEWAY_PORT`).
- **Engine CPU cap:** 1 by default (`SELFHOST_DRILL_ENGINE_CPUS`), since an empty engine has no start-up clean-up.

Once the stack is up, the drill:

1. pipes the export into `src/import.ts --tar` in the drill server, niced;
2. requires `IMPORT PASS`;
3. requires the engine's actor count for every exported type to equal the manifest's;
4. reads one account (`SELFHOST_DRILL_UID`, default the first user) through the server's service credentials and checks it is still held.

It never releases: restored actors hold sealed Slack, Linear, Jira and GitLab tokens, which the drill's ring opens, and a released actor could act with them. It always removes its containers, volume, image tags and files, and prints `IMPORT DRILL PASS` or `IMPORT DRILL FAIL`.

A partial export (`"complete": false`) is refused unless `SELFHOST_IMPORT_DRILL_ALLOW_INCOMPLETE=1`. The load guard (`SELFHOST_DRILL_MAX_LOAD`) and wait timeouts are the same as `drill.sh`'s. Run it when the host is idle.

```sh
SELFHOST_BACKUP_AGE_IDENTITY=/secure/windlass-backup.agekey \
  deploy/selfhost/import-drill.sh "$live_stack" export-….tar.gz.age
```

`deploy/selfhost/check-offsite.sh [archive-copy]` checks `offsite.sh` and the download side of `restore.sh` offline, against a loopback S3 stand-in and throwaway keys.

## Test the stack

Install workspace dependencies using `pnpm install --frozen-lockfile`. Run from the repository root against a local, demo-enabled stack with fake sandboxes.

```sh
server/node_modules/.bin/tsx scripts/selfhost-load.ts \
  --origin http://127.0.0.1:16440 --project wlp-staging \
  --sessions 4 --minutes 25 --burners --interval 10 --baseline 60 \
  --proof .data/selfhost/load-proof.json
# After restoring and switching to the new volume:
server/node_modules/.bin/tsx scripts/selfhost-load.ts \
  --origin http://127.0.0.1:16440 --project wlp-staging \
  --verify .data/selfhost/load-proof.json
```

The generator signs in as a new demo user, pairs an in-process runner, opens K independent sessions and sends each another short turn after its previous turn ends. The fixture spaces ACP thoughts, text, tool calls and plan updates 250 ms apart. The optional burners are isolated, networkless containers with the agent CPU and memory settings above. An idle baseline precedes load. The test lets in-flight turns finish, removes the burners and samples recovery. It retains the demo account and timeline on the test stack. The optional mode-600 proof contains a demo credential and a digest of the persisted timeline. Use a fresh proof filename for each run.

Every probe interval launches four concurrent reads, with a 30 s deadline per read. The page probe reads and checks the HTML. Actor probes use the browser's scoped token and read the user's session list, models and one rotating session's snapshot. The report prints successful-sample p50/p95/max in milliseconds (nearest rank), errors, completed turns, streamed updates, log severity and stall-signature counts, and engine/server restart deltas per run. Samples are grouped by request start time into idle, first 15 minutes, subsequent load and recovery. The load test can be interrupted with Ctrl-C.

The served page allows scripts and fonts from its own origin, inline styles, images from its own origin, `data:` and any HTTPS address, and HTTP and WebSocket connections to the configured `WLP_PUBLIC_ENDPOINT` origin and to the origin of `WLP_WAITLIST_URL` when that is set. Set this endpoint at runtime when using a custom gateway. The page forbids framing. An HTTPS `WLP_PUBLIC_URL` enables one-year HSTS on web responses, including behind a tunnel that reaches the server over HTTP.

To check the built app on a loopback demo stack, run `node scripts/selfhost-csp-check.cjs http://127.0.0.1:16440` with Playwright and its Chromium available to Node. Set `CHROMIUM_EXECUTABLE` to use an installed Chromium. The check signs in to the demo, receives a user actor WebSocket frame, and attempts an inline script insertion in the rendered page.

## Logs, upgrade and rollback

```sh
dc ps
dc logs --since 10m engine server
dc logs -f server
```

Docker rotates the services' JSON logs at 32 MiB with up to three files per service. Inspect the node's health and gateway token availability after restarts. Restrict access to raw logs.

The platform and the runner name the log driver of every container they start, whatever the daemon's default. Session, relay, egress and helper containers use `--log-driver none`: nothing reads those logs, and an agent can write to its session container's main process output, so a default unbounded log would let it fill the host's disk. The one exception is the model relay container on a machine, which keeps a small `json-file` log (4 MiB, two files). The runner's own container, started by setup's printed command or the Machines page, uses `--log-driver json-file --log-opt max-size=16m --log-opt max-file=3`, and `docker logs windlass-runner` still works. Containers created before that change keep the log settings they were created with until they are replaced.

### Releasing to a running stack

`release.sh <stack env file>` releases the checked-out commit. It builds the server image, then backs up first only when the newest backup is older than `SELFHOST_RELEASE_BACKUP_MAX_AGE_HOURS` (default 6; a stop-mode backup restarts the engine). Then it replaces only the server. The engine is replaced only when its image or its Compose definition differs from the running container. In that case the server is stopped first, and it starts once the engine reports ready (see Engine readiness). On failure the previous env file is put back and the previous release started again. `SELFHOST_RELEASE_DRY_RUN=1` prints the plan and changes nothing. The script's header lists the other settings: history and log directories, minimum free disk, backup command and wait times.

Each release leaves a server image of about 1.25 GB, so after a release that succeeded, release.sh runs [`prune-images.sh`](prune-images.sh). It removes the stack's server images (`<project>-server:<tag>`, with the registry digest reference a pull leaves) except this release's and the previous one's, which a rollback needs. It keeps any image a container uses, running or stopped, and any image with a tag outside `<project>-server`. Engine images and volumes are never touched. It logs one line per image and the free disk afterwards. A failed release removes nothing, and a dry run lists what would go. `SELFHOST_RELEASE_PRUNE=0` turns it off.

```sh
SELFHOST_RELEASE_DRY_RUN=1 deploy/selfhost/release.sh "$ENV"
deploy/selfhost/release.sh "$ENV"
```

`SELFHOST_RELEASE_IMAGE=<name>@sha256:<digest>` uses a server image CI built instead of building one on the host. After printing its plan, release.sh checks the image's cosign keyless signature: it must come from this repository's `server-image.yml` on `main` (`SELFHOST_RELEASE_IMAGE_IDENTITY` names another workflow) and from exactly the checked-out commit. release.sh downloads a pinned cosign into `SELFHOST_RELEASE_TOOLS_DIR` and checks its SHA-256 on every use. Next it pulls the image and checks two labels: the image's revision must be the checked-out commit, and its build target must match the stack's `SELFHOST_SERVER_TARGET`. Then it tags the image `<project>-server:<release>`, where Compose expects it. Every other step is the same as for a host build. In a dry run the image is still verified, pulled and tagged, and the stack is not touched. `SELFHOST_RELEASE_TEST_SKIP_VERIFY=1` skips the signature check. It is for `check-pull-release.sh` only.

### CI deploys

The server image is built in CI. A deploy runs only after the owner approves it, and it needs no SSH and no stored cloud keys:

- [`server-image.yml`](../../.github/workflows/server-image.yml) runs on every push to `main`. It stages the pinned Windlass and builds the Compose server service's image (repository root, `server/Dockerfile`, `production` target) for linux/arm64 on a native runner. It pushes the image as `ghcr.io/windlassai/windlass-platform-server:sha-<first 12 of the commit>` and signs it with cosign keyless. The repository variable `WLP_WAITLIST_URL`, when set, is baked in as the landing's waitlist form service ([configuration.md](../../docs/configuration.md)).
- [`deploy.yml`](../../.github/workflows/deploy.yml) is started by hand with a commit of `main` (blank means main's head) and `dry_run`. It runs in the `production` environment, so it waits for a required reviewer. It resolves the image's digest and assumes an AWS role through GitHub OIDC. Then it sends one AWS Systems Manager Run Command (`AWS-RunShellScript`) to the instance and waits for it, printing the host's output. The job fails when the command fails. Only one deploy runs at a time.
- On the host, the command ([`deploy-command.sh`](deploy-command.sh) prints it) runs as the stack's user. It fetches the checkout and checks that the commit is on `origin/main`. Then it runs [`pull-release.sh`](pull-release.sh) from that commit. pull-release.sh refuses a checkout with local changes or a deploy that is already running. It checks out the commit, detached, and runs `release.sh` with `SELFHOST_RELEASE_IMAGE`. After a dry run or a failed release, it checks out the previous commit again. Old server images are removed only once the release has succeeded and `DEPLOY_SITE_URL`, when set, answers with a 2xx or 3xx status.

**One-time setup, cloud side** (AWS here; the same pattern fits other clouds):

1. Add an IAM OIDC identity provider for `https://token.actions.githubusercontent.com` with audience `sts.amazonaws.com`.
2. Create the deploy role. Its trust policy allows `sts:AssumeRoleWithWebIdentity` from that provider only when `token.actions.githubusercontent.com:sub` is `repo:<owner>/<repo>:environment:production` and `aud` is `sts.amazonaws.com`. Its permissions allow `ssm:SendCommand` on the one instance's ARN and on `arn:aws:ssm:<region>::document/AWS-RunShellScript`, plus `ssm:GetCommandInvocation` and `ssm:ListCommandInvocations`. It gets nothing else.
3. Give the instance a role with `AmazonSSMManagedInstanceCore`, and check that it shows as Online in Systems Manager (Fleet Manager). The instance needs outbound HTTPS only; it needs no inbound rule. Run Command runs as root, and the command switches to the stack's user with `sudo`.

**One-time setup, GitHub side:**

1. Create the environment `production`. Add the required reviewers, and limit its deployment branches to `main`.
2. Add environment or repository variables: `AWS_ROLE_ARN`, `AWS_REGION` and `EC2_INSTANCE_ID`. Add `DEPLOY_USER` (default `ubuntu`) and `DEPLOY_CHECKOUT` (default `/home/ubuntu/projects/wlp-deploy`) when the host differs. `WLP_WAITLIST_URL` is optional (see above).
3. After the first `server-image.yml` run, make the `windlass-platform-server` package public. Otherwise the host also needs a registry login.

**One-time setup, host side** (as the stack's user): clone the repository into the deploy checkout, keep it free of local changes, and set up the stack and its env files as above. Then write the settings file `~/.config/windlass-platform/deploy.env`, mode 600 (`WLP_DEPLOY_SETTINGS` names another path). It holds paths and no secrets, and only the keys that pull-release.sh's header lists:

```sh
DEPLOY_STACK_ENV=/home/ubuntu/.config/windlass-platform/live/live.env
DEPLOY_SITE_URL=https://example.com/
SELFHOST_RELEASE_HISTORY_DIR=/home/ubuntu/.config/windlass-platform/live/history
SELFHOST_RELEASE_LOG_DIR=/home/ubuntu/backups/deploy-logs
SELFHOST_RELEASE_BACKUP_DIR=/home/ubuntu/backups/live
SELFHOST_RELEASE_BACKUP_CMD=/home/ubuntu/backups/live-backup.sh
```

**Dry run first.** Run the Deploy workflow with `dry_run` checked (the default). After approval, the host fetches the commit and checks it is on main. It reads the settings file and the stack env file, and checks free disk. It decides whether the engine changes and whether a backup is due, and prints that plan. Then it verifies the image's signature, pulls it, checks its labels and tags it. The running stack, the stack env file and the checkout stay as they were. A host without a settings file or stack env file fails at that step and says so.

**Deploy:** run it again with `dry_run` unchecked. The release logs are in `SELFHOST_RELEASE_LOG_DIR` on the host, as for a host release. If the job is cancelled or times out, the command keeps running on the host. Check the logs there, or Systems Manager's command history, before starting another deploy.

**Roll back** by running the Deploy workflow with an earlier commit of `main`. Its image is still in the registry, so nothing is rebuilt. The engine is replaced only if its definition differs. A data migration still needs the restore described under Logs, upgrade and rollback.

`deploy/selfhost/check-pull-release.sh` tests the host side without a cloud account. It uses a local `registry:2`, a stand-in image and a throwaway origin, checkout and stack env file. It dry-runs the command a deploy sends and checks the pull, tag and refusals. With a stand-in `docker compose`, it also runs a failed, a site-down and a successful release and checks which old server images each removes. It removes everything it created.

### Docker daemon settings

On a platform host, set `live-restore` and a bounded default log in `/etc/docker/daemon.json`, for the containers that set none themselves (a tunnel connector, for example):

```json
{ "live-restore": true, "log-driver": "json-file", "log-opts": { "max-size": "16m", "max-file": "3" } }
```

Validate the file before anything reads it, because dockerd refuses to start with a bad one: `sudo dockerd --validate --config-file /etc/docker/daemon.json`. `sudo systemctl reload docker` applies `live-restore`. Log options apply only after a dockerd restart, and only to containers created after it. The next reboot does that restart. To do it sooner:

1. Check `docker info --format '{{.LiveRestoreEnabled}}'` prints `true`. Without it the restart stops every container, and session containers (`restart=no`) do not come back.
2. Check no turn is running: `docker exec windlass-runner windlass-runner status` lists no sandbox as `running`, and `docker ps --filter label=dev.windlass-platform.session --filter status=running -q` prints nothing. Keep the restart short: containers block once their output buffer fills while the daemon is down.
3. Record `docker ps --format '{{.Names}} {{.RunningFor}}'`, run `sudo systemctl restart docker`, and run the same command again. Every container is still listed with the same age, which shows they kept running.
4. Check the stack: `dc ps` shows both services healthy, `curl -fsS http://127.0.0.1:26440/health` succeeds, the public origin answers, and `windlass-runner status` shows the runner online.
5. Check the new default on a container that is never started: `docker create --name wlp-log-default <any local image> true`, then `docker inspect -f '{{json .HostConfig.LogConfig}}' wlp-log-default` shows `json-file` with `max-size` 16m and `max-file` 3, then `docker rm wlp-log-default`.

Never set `"debug": true` on a platform host: debug output can carry the values of secret environment variables.

### Weekly conditional reboot

Unattended upgrades install security fixes daily but do not reboot. [`reboot-if-required.sh`](reboot-if-required.sh) reboots only when `/var/run/reboot-required` exists. It first waits up to `WLP_REBOOT_WAIT_MINUTES` (90) for the host to be idle: the runner (`WLP_RUNNER_CONTAINER`, default `windlass-runner`) lists no sandbox as `running`, no session container runs on the daemon, and apt is not upgrading. The runner's `status` reports container state, not turns, so a sandbox that has not yet been suspended after its last turn also counts as busy. Next it runs the backup command (`WLP_REBOOT_BACKUP`) as `WLP_REBOOT_BACKUP_USER`, checks again that the host is idle, and reboots. A runner that cannot report, a busy host after the wait, or a failed backup skips the reboot until the next week. `--dry-run` runs the checks and stops before the backup.

[`systemd/windlass-reboot.timer`](systemd/windlass-reboot.timer) runs it on Sundays at 04:00 UTC, and does not catch up on a missed run. The service runs a root-owned copy in `/usr/local/sbin`, never the file in a checkout that other users can write. `check-reboot.sh` exercises the script against stand-in commands. Install it from a checkout of the deployed release:

```sh
deploy/selfhost/check-reboot.sh
sudo install -o root -g root -m 755 deploy/selfhost/reboot-if-required.sh /usr/local/sbin/windlass-reboot-if-required
sudo install -o root -g root -m 644 deploy/selfhost/systemd/windlass-reboot.service deploy/selfhost/systemd/windlass-reboot.timer /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now windlass-reboot.timer
systemctl list-timers windlass-reboot.timer
```

Edit the service's `Environment=` lines for another backup command or user first. Read its runs with `journalctl -u windlass-reboot.service`. Compose services, the runner and the tunnel restart by their `unless-stopped` policies after the reboot. Session containers do not: the platform replaces them on the next turn. Without a bucket, the reboot's backup shares its day's retention slot.

### Keep live env files outside the checkout

The stack env file and the server env file hold every deployment secret. Keep a live stack's two files in a mode-700 directory outside every Git checkout, so that a process working in a checkout or one of its worktrees never finds them. `SELFHOST_ENV_DIR` tells `init-env.sh` where to create them; it also writes `SELFHOST_SERVER_ENV_FILE` into the stack env file. Run `deploy/selfhost/check-env-files.sh "$stack"` after any change. It checks that both files are regular mode-600 files of the current user, in directories no other user can enter, outside every checkout, and that a stack without demo sign-in resolves an allowlist. It prints only verdicts.

To move an existing stack, back it up, copy both files with `cp -p` into the new directory, set `SELFHOST_SERVER_ENV_FILE` in the copied stack env file to the copied server env file's absolute path, run the check, then recreate the server with the new `--env-file`. Update every job that names the old path, such as a backup cron entry. Delete the old copies only after the server is healthy. The server env file is optional to Compose, so a stack that silently loses it also loses its allowlist. The check refuses a missing one.

### Upgrade a checkout stack by hand

`release.sh` (above) does these steps for you.

1. Record the current Git revision, engine and server image tags, private configuration and volume name. Take a backup at a quiet point.
2. Build the new revision under a new `SELFHOST_RELEASE` tag and increase `RIVET_NODE_VERSION`. Run `dc build` and test it in staging.
3. For a release that changes only the server, run `dc up -d --no-build --no-deps --wait server`. The engine keeps running. When the engine image or its service definition changed (`dc config --hash engine` differs from the engine container's `com.docker.compose.config-hash` label), use a maintenance window: `dc stop server`, then `dc up -d --no-build --no-deps --wait --wait-timeout 1500 engine`, then `dc up -d --no-build --no-deps --wait server`. Check the web page, token issuance and a known actor read.
4. To roll back, select the previous sources (including the bootstrap script), prior images and configuration. If the new engine or actor code migrated data, restore the pre-upgrade backup to a fresh volume and point `SELFHOST_VOLUME` there before restarting. Writes since that backup remain on the upgraded volume. Keep both volumes until verification is complete.

## Rivet 3.1.1 implementation references

The installed SDK reads the endpoint, token, namespace, pool and node version, then starts the serverful registry. The engine CLI resolver selects the static Linux binary for the architecture. The installed generated API declares namespace creation and the pool upsert. [SDK environment](https://github.com/rivet-dev/rivet/blob/v3.1.1/rivetkit-typescript/packages/rivetkit/src/utils/env-vars.ts) · [Registry configuration](https://github.com/rivet-dev/rivet/blob/v3.1.1/rivetkit-typescript/packages/rivetkit/src/registry/config/index.ts) · [Registry listener](https://github.com/rivet-dev/rivet/blob/v3.1.1/rivetkit-typescript/packages/rivetkit/src/registry/index.ts) · [Pool API](https://github.com/rivet-dev/rivet/blob/v3.1.1/rivetkit-typescript/packages/rivetkit/src/engine-client/api-endpoints.ts) · [CLI resolver](https://github.com/rivet-dev/rivet/blob/v3.1.1/rivetkit-typescript/packages/engine-cli/index.js)

The npm engine package contains the executable. The matching tagged Rust source defines the two persistent paths, automatic single-node partition provisioning, environment overrides, admin authentication and derivation of the JWT issuer from the leader's public URL. [Storage validation](https://github.com/rivet-dev/rivet/blob/v3.1.1/engine/packages/config/src/config/mod.rs) · [Storage log and partitions](https://github.com/rivet-dev/rivet/blob/v3.1.1/engine/packages/config/src/config/depot.rs) · [Filesystem object store](https://github.com/rivet-dev/rivet/blob/v3.1.1/engine/packages/config/src/config/object_storage.rs) · [Configuration loader](https://github.com/rivet-dev/rivet/blob/v3.1.1/engine/packages/config/src/lib.rs) · [Topology](https://github.com/rivet-dev/rivet/blob/v3.1.1/engine/packages/config/src/config/topology.rs) · [Authentication](https://github.com/rivet-dev/rivet/blob/v3.1.1/engine/packages/config/src/config/auth.rs)
