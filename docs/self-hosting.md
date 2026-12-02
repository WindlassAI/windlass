# Self-hosting from a release

A platform release runs on one Linux host with Docker Compose. You download one bundle, generate the secrets and
start two containers: the server (web app and platform routes) and the Rivet engine (actors and their storage).
Nothing is built on the host and no Git checkout is needed.

Agents do not run on this host. Hosted sessions use a sandbox provider you configure, and people's own machines run
the [runner](https://github.com/WindlassAI/windlass/blob/main/docs/machines.md).

## What you need

| | |
|---|---|
| Host | Linux, amd64 or arm64, with 2 CPUs, 4 GB of memory and 40 GB of free disk |
| Software | Docker Engine with Compose v2.24 or later, Bash, OpenSSL, curl and tar; Python 3 for the backup scripts |
| Network | An HTTPS name for the web app and one for the engine's gateway, from a tunnel or a reverse proxy of your own |

The engine sizes its storage from the free disk it finds at start, so keep the 40 GB free.

## Install

Choose a release on the [release page](https://github.com/WindlassAI/windlass/releases) (tags
`platform-v<version>`), then download and unpack its bundle:

```sh
version=0.1.0  # replace with the chosen release
base=https://github.com/WindlassAI/windlass/releases/download/platform-v$version
curl -fsSLO "$base/windlass-selfhost-$version.tar.gz"
curl -fsSLO "$base/windlass-selfhost-$version.tar.gz.sigstore.json"
```

Verify it with cosign v3. This checks that the release workflow of this repository made the bundle for that tag:

```sh
cosign verify-blob --bundle "windlass-selfhost-$version.tar.gz.sigstore.json" \
  --certificate-identity "https://github.com/WindlassAI/windlass/.github/workflows/platform-release.yml@refs/tags/platform-v$version" \
  --certificate-oidc-issuer https://token.actions.githubusercontent.com \
  "windlass-selfhost-$version.tar.gz"
```

Unpack it and create the stack's two env files. They hold every secret of the deployment and go to a directory only
your user can enter, `~/.config/windlass-platform/live` (set `SELFHOST_ENV_DIR` for another one):

```sh
tar -xzf "windlass-selfhost-$version.tar.gz"
cd "windlass-selfhost-$version"
./init-env.sh live
stack=~/.config/windlass-platform/live/live.env
dc() { docker compose --env-file "$stack" -f compose.yaml "$@"; }
```

Before the first start, edit the two files:

1. In `live.env`, set `WLP_PUBLIC_URL` to the web app's HTTPS address, and `WLP_PUBLIC_ENDPOINT` and
   `SELFHOST_ENGINE_ORIGIN` to the engine's. **`SELFHOST_ENGINE_ORIGIN` is fixed for the life of the data**: the
   engine stores it as its token issuer at first start.
2. In `wlp-live.server.env`, say who may sign in: `WLP_ALLOWED_USERS` or `WLP_ALLOWED_EMAILS`. With both empty,
   any GitHub or Google account is admitted. Set `WLP_PLAN_USERS` (user ids, or `*`) for people to run hosted
   turns on a connected Claude or ChatGPT plan; while it is unset the server warns at start and refuses those turns.
   The sign-in providers, the sandbox provider and every other setting are in
   [configuration.md](https://github.com/WindlassAI/windlass/blob/main/docs/configuration.md).

Then start it and check it:

```sh
./check-env-files.sh "$stack"
dc up -d --wait --wait-timeout 300
dc ps
curl -fsS http://127.0.0.1:26440/health
```

The web app listens on `127.0.0.1:26440` and the engine's gateway on `127.0.0.1:26420`. Put your tunnel or reverse
proxy in front of both. `tunnel.example.yml` is a Cloudflare Tunnel configuration that opens only the paths
browsers and runners use; keep the engine's other paths private whatever you put in front.
[Routing](https://github.com/WindlassAI/windlass/blob/main/deploy/selfhost/README.md#routing-and-a-future-live-stack)
has the list.

To try it on your own machine first, run `./init-env.sh staging` instead: demo sign-in, stand-in sandboxes, and the
web app on `http://127.0.0.1:16440`.

## Upgrade

Each release has its own Compose file, which names that release's images by digest and gives the server a higher
`RIVET_NODE_VERSION`, so new and woken actors move to the new server. Upgrading is running the same
stack from the new release's bundle:

```sh
./backup.sh "$stack"                       # from the old bundle, see Backup
cd ../windlass-selfhost-<new version>      # downloaded, verified and unpacked as above
dc pull
dc stop server
dc up -d --wait --wait-timeout 1500
```

The server stops first so that a changed engine starts alone, and starts again once the engine reports ready. With
an unchanged engine the web app is away for under a minute. A changed engine, which the release notes say, cleans
up its index before it reports ready: allow up to 25 minutes on a deployment with a lot of history.

You can go from any release to any later one unless the notes of a release in between name it as a required stop.

Settings a release turns off by default stay off on upgrade until the server env file sets them. Repo setup is one:
a stack that used it must set `WLP_REPO_SETUP=1` in its server env file before upgrading to a release that has the
setting ([configuration.md, "Repo setup"](https://github.com/WindlassAI/windlass/blob/main/docs/configuration.md#repo-setup)).

### Deploying the one place and agent field change

The release that writes one place shape and names the run's agent `agent` (formerly `harness`) does not read data
stored in the older shapes. Before deploying it, end or delete existing sessions and work items. After it is up,
choose the default agent again in **Settings → Runs**.

## Roll back

Run the same three commands from the previous release's bundle. If the release you are leaving changed the engine,
its data may no longer suit the older engine: restore the backup taken before the upgrade into a new volume, as
below, and point `SELFHOST_VOLUME` at it before starting. Writes made since that backup stay on the newer volume.

## Backup and restore

All state is in the engine's volume, or its directory on a disk of its own (`data-disk.sh`). `backup.sh` stops both
containers for a consistent copy and starts them again, or, with the data on such a disk, copies an LVM snapshot while
the engine keeps running. It writes an archive, encrypted with [age](https://age-encryption.org) when a recipient is set; `restore.sh` loads
an archive into a new volume and leaves the running stack alone; `offsite.sh` copies archives to an S3-compatible
bucket; `drill.sh` restores one into a throwaway stack and checks it. `export.sh` writes the platform's own export of
every actor's state beside the archives, and `import-drill.sh` imports one into a throwaway stack with an empty engine
and checks it. Their settings and the restore procedure are in
[Backup and restore](https://github.com/WindlassAI/windlass/blob/main/deploy/selfhost/README.md#backup-and-restore).

Back up before every upgrade, and keep a protected copy of the two env files: an archive is of no use without the
secrets it was written under.

## What a release contains

| File | |
|---|---|
| `INSTALL.md` | This guide |
| `compose.yaml` | The stack, with both images by digest |
| `release.json` | The version, the commit, the node version, the two image digests and the identity that signed them |
| `init-env.sh`, `check-env-files.sh` | Create the env files, and check they are private |
| `backup.sh`, `restore.sh`, `offsite.sh`, `drill.sh` | Backups, with the helpers they load (`archive-common.sh`, `stack-wait.sh`) |
| `data-disk.sh` | Prepares a disk of its own for the engine's data, for backups without downtime |
| `export.sh`, `fetch-export.sh`, `import-drill.sh` | The application export, and its import drill |
| `engine-ready.sh`, `engine.json` | The engine's readiness check and configuration, as the engine image carries them (the drills read `engine.json`) |
| `tunnel.example.yml` | The ingress rules for a Cloudflare Tunnel |

The images are `ghcr.io/windlassai/windlass-platform-server` and `ghcr.io/windlassai/windlass-platform-engine`,
tagged with the version and signed by the same identity as the bundle. `WLP_SERVER_IMAGE` and `WLP_ENGINE_IMAGE` in
the stack env file replace them, for a mirror or a registry of your own.

## Support

Self-hosting is supported by the community: report problems as
[issues](https://github.com/WindlassAI/windlass/issues), without a promised response time. Security
reports go through [SECURITY.md](https://github.com/WindlassAI/windlass/blob/main/SECURITY.md). Fixes ship
in the next release; earlier releases are not patched.

Running from a checkout, building the images yourself and releasing a commit to a running stack are covered by the
[operator notes](https://github.com/WindlassAI/windlass/blob/main/deploy/selfhost/README.md).
