# Configuration

Every setting the server, the web app, the connect command and the build scripts read, grouped by what it is for.
Unless a row says otherwise, a setting of the server must be the same on every server of a deployment
([operating.md, "Running on several servers"](operating.md#running-on-several-servers)). `server/src/config.ts`
is the source of truth; the hosted providers' settings are read in `server/src/sandbox/hosted-settings.ts`,
`server/src/sandbox/e2b/config.ts` and `server/src/sandbox/daytona/config.ts`, billing's in
`server/src/billing/config.ts`.

A duration (`WLP_..._MS`) that is set and is not a number of milliseconds the platform can use stops the
server when it starts, with one line that names the variable (`[wlp] WLP_IDLE_SUSPEND_MS must be a number
of milliseconds of at least 1000, or not set for its default.`). One that is not set takes its default.
A count (`WLP_DAILY_SANDBOX_SECONDS`, `WLP_MAX_KEPT_SANDBOXES`, `WLP_USAGE_HOLD_SECONDS`, the `WLP_FACTORY_*`
settings, the rate limits) that is not a whole number in its range stops the server the same way.

## Server basics

| Variable | Effect |
|---|---|
| `WLP_DEMO` | `1`: offer the demo sign-in (scripted model, no ChatGPT account). `scripts/dev.sh` sets it |
| `WLP_ALLOWED_EMAILS`, `WLP_ALLOWED_USERS` | Invite verified provider emails or platform user ids, comma-separated. Empty lists allow any authenticated account. Checked at sign-in and at every call |
| `WLP_GOOGLE_CLIENT_ID`, `WLP_GOOGLE_CLIENT_SECRET` | Google Web application OAuth credentials. Both enable Google login. Register the web origin followed by `/signin` as the redirect URI |
| `WLP_SECRET` | signs tokens; at least 16 characters (`openssl rand -hex 32`). When unset one is generated in `.data/secret`. Required with a remote engine (`RIVET_ENDPOINT`): the server refuses to start without it |
| `WLP_WEB_ORIGINS` | origins the web app may connect from, comma-separated (default `http://localhost:5173,http://127.0.0.1:5173`). Checkout and the billing portal return only to an origin listed here |
| `RIVETKIT_STORAGE_PATH` | where the local engine keeps actor data, in a `.rivetkit` folder inside it (default `<repository>/.data`) |
| `WLP_HTTP_PORT`, `PORT` | the port of the server's own routes (`WLP_HTTP_PORT` first, then `PORT`, which Rivet Cloud sets on its nodes; default 6440). [operating.md](operating.md#running-on-several-servers) lists the routes |
| `WLP_HTTP_HOST` | the address they bind (default `127.0.0.1` with the local engine, `0.0.0.0` with a remote one) |
| `WLP_WEB_DIR` | the web app's built files (`web/dist`), for the server to serve on that port; unset, it serves none. `server/Dockerfile` sets it |
| `WLP_WAITLIST_URL` | the form service the landing's waitlist form posts to, the same address as the build's `VITE_WLP_WAITLIST_URL`: its origin is added to the served pages' `connect-src`, so the form can send without leaving the page |
| `WLP_COMMIT` | the commit the image was built from, recorded in an export's manifest. `server/Dockerfile` sets it from its `WLP_COMMIT` build argument |

## Engine and browser connection

| Variable | Effect |
|---|---|
| `RIVET_ENDPOINT` (or the older `RIVET_ENGINE`), `RIVET_NAMESPACE`, `RIVET_TOKEN`, `RIVET_POOL`, `RIVET_NODE_VERSION` | RivetKit's own: the engine to join instead of starting a local one, the namespace, the node token, the pool (default `default`) and a number that goes up with every deploy |
| `NODE_ENV` | `production` with a remote engine: RivetKit then never starts an engine of its own |
| `RIVET_RUN_ENGINE_PORT` | RivetKit's own: the port of the local engine it starts (default 6420), for a second development server on one machine. The engine also binds the port after it and the tenth after it; the web app is then built with `VITE_WLP_ENDPOINT` naming it |
| `WLP_PUBLIC_ENDPOINT` | the Rivet endpoint browsers connect to, without a namespace or a token, which the server tells the web app. Unset: the web app uses `VITE_WLP_ENDPOINT` |
| `RIVET_ADMIN_TOKEN` | the engine's admin token, a secret: the server issues the short-lived tokens browsers connect with. Needs `WLP_PUBLIC_ENDPOINT`. Unset, as with the local engine: browsers are handed no token |
| `WLP_TOKEN_ENDPOINT` | optional private route to the same engine for issuing those tokens (default `WLP_PUBLIC_ENDPOINT`); no query string or fragment |
| `WLP_CONNECTION_TOKEN_TTL_MS` | how long such a token lasts (default one hour; from one minute to 24 hours) |
| `WLP_CLIENT_IP_HEADER` | the header a trusted ingress writes with the client's address; unset, no per-address limit applies ([operating.md, "Public HTTP rate limits"](operating.md#public-http-rate-limits)). Set it behind a trusted ingress: without it, plan connect requests from every address share one budget |
| `WLP_LOGIN_ADDRESS_PER_MINUTE`, `WLP_LOGIN_TOTAL_PER_MINUTE`, `WLP_API_ADDRESS_PER_MINUTE`, `WLP_API_TOKEN_PER_MINUTE`, `WLP_API_FAILURES_PER_MINUTE`, `WLP_WEBHOOK_REFUSALS_PER_MINUTE`, `WLP_RUNNER_POLLS_PER_MINUTE`, `WLP_RUNNER_CONNECTIONS_PER_MINUTE`, `WLP_CONNECT_PER_MINUTE`, `WLP_CONNECT_POLLS_PER_MINUTE` | the public HTTP rate limits (defaults 120, 600, 240, 60, 12, 30, 240, 120, 30 and 240 a minute; each from 1 to 1,000,000). [operating.md](operating.md#public-http-rate-limits) says what each covers |

## Sign-ins

| Variable | Effect |
|---|---|
| `WLP_SECRET_KEYS`, `WLP_SIGNIN_KEYS` | Ordered signing and sealing key rings for rotation, as `id:secret,id:secret` (ids of letters, digits, `_` and `-`; secrets of at least 16 and 32 characters). The first entry writes new values and the remaining entries verify or open existing values. Each ring overrides its single-key setting. Without `WLP_SIGNIN_KEYS` or `WLP_SIGNIN_KEY`, the signing ring also opens sealed values |
| `WLP_SIGNIN_KEY` | what the key that encrypts sign-ins and secrets is derived from; at least 32 characters, the same on every server. Unset: derived from `WLP_SECRET`. Setting it lets `WLP_SECRET` change without every user signing in again |
| `WLP_OPENAI_BASE_URL`, `WLP_ANTHROPIC_BASE_URL`, `WLP_GOOGLE_BASE_URL`, `WLP_OPENROUTER_BASE_URL` | Override the provider origins the server asks to list a Settings key's models (`server/src/credentials/keys.ts`); the OpenAI and Anthropic ones also serve the checks of a connected plan (`server/src/credentials/plans.ts`). HTTPS, or HTTP on loopback for a stand-in. Defaults are the providers' own API origins. Agents use their existing sign-ins. |
| `WLP_WINDLASS_BIN` | a Windlass executable on the server, for the sign-in and model-list commands (a path, or a name on `PATH`; default `windlass`). `server/Dockerfile` puts one at `/usr/local/bin/windlass` and sets this |
| `WLP_SIGNIN_RUNNER` | `local` or `docker`; default: `local` when `WLP_WINDLASS_BIN` is set, else `docker` with Docker sandboxes, else `local` |
| `WLP_SIGNIN_TMPDIR` | where the local runner makes its private directories (default `/dev/shm`, else the system's temporary directory) |
| `WLP_LOGIN_TTL_MS` | how long a sign-in attempt stays open (default 10 minutes) |

## Sessions and sandboxes

| Variable | Effect |
|---|---|
| `WLP_SANDBOX` | `docker` (default), `e2b` ([operating.md, "E2B"](operating.md#e2b)), `daytona` ([operating.md, "Daytona"](operating.md#daytona)) or `fake`. Anything else stops the server |
| `WLP_ALLOW_DOCKER_HOSTED` | `1`: allow `WLP_SANDBOX=docker` with a remote engine. Without it the server refuses, since hosted agents would run on the server host |
| `WLP_SANDBOX_IMAGE` | base image for the Docker layer, or the private output tag for either variant of `sandbox/build.sh`. By default the build publishes `windlass-platform-sandbox:latest` for base or `windlass-platform-sandbox:shots` for shots |
| `WLP_SANDBOX_SHOTS_IMAGE` | screenshots image for the Docker layer and local runner builds (default `windlass-platform-sandbox:shots`) |
| `WLP_CLAUDE_IMAGE`, `WLP_CODEX_IMAGE`, `WLP_OPENCODE_IMAGE` | hosted Docker: the image an agent other than Windlass runs in (default `windlass-platform-<agent>:dev`, which `sandbox/harness/build.sh <agent>` builds) |
| `WLP_CLAUDE_SHOTS_IMAGE`, `WLP_CODEX_SHOTS_IMAGE`, `WLP_OPENCODE_SHOTS_IMAGE` | hosted Docker: that agent's screenshots image (default `windlass-platform-<agent>-shots:dev`), used only for agents `WLP_HOSTED_AGENT_SCREENSHOTS` lists |
| `WLP_HOSTED_AGENT_SCREENSHOTS` | agents (`claude`, `codex`, `opencode`), comma-separated, whose screenshots image is built for this deployment's hosted provider (hosted Docker, E2B or Daytona). Unset: none, and those agents' hosted sandboxes have no screenshots. An unknown id stops the server |
| `WLP_TURN_RESUME` | `1` enables pausing and resuming eligible turns across restarts and machine outages. Default off. |
| `WLP_TURN_RESUME_FLOOR_MS`, `WLP_TURN_RESUME_DELAY_MS`, `WLP_TURN_HEARTBEAT_MS`, `WLP_MACHINE_AWAY_ASK_MS` | Minimum remaining time on resume (five minutes, bounded by the turn timeout), earliest resume after a graceful pause (three seconds), heartbeat interval (one minute), and wait before an item asks about an absent machine (six hours). |
| `WLP_TURN_TIMEOUT_MS` | how long one turn may run (default 45 minutes). The durations that keep its access token fresh are constants and hold for a turn of any length |
| `WLP_ACP_IDLE_MINUTES` | how long a Claude Code, OpenCode or Codex agent may send nothing, with no call of its own running and no question waiting for a person, before the platform ends its turn (default 10). The turn ends sooner, as a usage limit, when OpenCode logs that it gave up on the provider's rate limit |
| `WLP_HOSTED_QUESTION_TIMEOUT_MS` | in a hosted sandbox, how long an approval waits before the platform ends the turn and pauses the sandbox at once (default 5 minutes; never more than `WLP_QUESTION_TIMEOUT_MS`). On a machine a question waits `WLP_QUESTION_TIMEOUT_MS`, is declined, and the turn goes on |
| `WLP_QUESTION_TIMEOUT_MS` | how long a question waits for an answer before the platform declines it (default 10 minutes) |
| `WLP_SERVER_APPROVAL_TTL_MS` | how long an approval of a project's MCP server is remembered for its user (default and most: 30 days, which is how long Windlass keeps its own). A shorter time is for the checks |
| `WLP_SNAPSHOTS` | `on` enables post-setup snapshots for Docker sessions of every agent. Defaults to `off`. |
| `WLP_HOSTED_SNAPSHOTS` and its limits | post-setup snapshots for hosted E2B sessions, independent of `WLP_SNAPSHOTS`: see [Hosted providers](#hosted-providers-e2b-and-daytona) and [E2B setup snapshots](#e2b-setup-snapshots) |
| `WLP_SNAPSHOT_MIN_SETUP_MS` | Minimum successful setup duration for saving a snapshot. Defaults to 30000 and can be raised. |
| `WLP_SNAPSHOT_MACHINE_MAX_GB` | GB (decimal, above 0) of Docker setup snapshots on the platform's own Docker (default 10). Once set, also the most a machine's `--snapshot-disk` can give ([Snapshot storage limits](#snapshot-storage-limits)) |
| `WLP_SNAPSHOT_USER_MAX_GB` | GB of one user's snapshots on the platform's own Docker (default 2). Once set, also the most a machine's `--snapshot-user` can give |
| `WLP_KEEP_FREE_MIN_GB` | GB (0 or more) of free disk the platform's own Docker keeps: below it snapshots are evicted oldest-first, and neither snapshots nor Git mirrors are written (default 40). Once set, also the least a machine's `--keep-free` can give |
| `WLP_SETUP_TIMEOUT_MS` | how long a repository's setup command may run in a new sandbox before the platform stops it (default 10 minutes) |
| `WLP_MODEL_RELAY` | `off`: Windlass turns get their access token in a file in the sandbox, as before the relay. Unset or `on` (default): hosted Docker sends Windlass's model requests through the relay when its image's Windlass is 0.6.0 or later. So do machines whose runner says `modelRelay`, and E2B with `WLP_MODEL_RELAY_URL` set and `WLP_HOSTED_WINDLASS_VERSION` 0.6.0 or later. Daytona requires it ([model-relay.md](model-relay.md)) |
| `WLP_MODEL_RELAY_URL` | the hostname of its own at which E2B and Daytona sandboxes reach the model relay route: `https://<DNS name>`, no port and no path, routed to this server as `WLP_PUBLIC_URL` is. Under `/model-relay/` the server checks each method and path against the turn lease. E2B's `restricted` and `none` allow it in place of `api.openai.com`. Unset (default): E2B turns get their access token in the sandbox, and the server says so at startup ([model-relay.md](model-relay.md#where-the-relay-runs)) |
| `WLP_MODEL_RELAY_REQUESTS` | the most model requests in flight through the hosted relay, and through the E2B relay route of one server process (each process has its own), for the whole deployment (default 64, 1 to 4096). Per turn the limit stays 8, and per user 16 |
| `WLP_MODEL_RELAY_TURN_REQUESTS` | the most model requests one turn sends through a plan's relay, or through the platform's relay with a Settings key on hosted (default 300; a positive whole number) |
| `WLP_IDLE_SUSPEND_MS` | how long after a session's last turn ended its sandbox is suspended (default 10 minutes) |
| `WLP_IDLE_DESTROY_MS` | how long after its last use a sandbox is removed with its files; the timeline stays (default 7 days). E2B keeps a paused sandbox for as long as it is not killed and does not bill it, so a deployment there can set this to years: then a sandbox goes only with its agent |

## Usage limits

| Variable | Effect |
|---|---|
| `WLP_DAILY_SANDBOX_SECONDS` | how many seconds a user's sandboxes may run in one UTC day, all of them together (default 7200, two hours; at least 60), or `unlimited` ([architecture.md, "Usage and limits"](architecture.md#usage-and-limits)) |
| `WLP_MAX_KEPT_SANDBOXES` | how many of the platform's own (hosted) sandboxes a user may keep at the same time, running or paused; sandboxes on the user's machines are not counted, and have only the limits their owners set on the runner (default 5; at least 1), or `unlimited` |
| `WLP_USAGE_HOLD_SECONDS` | how much of the day's allowance a running sandbox reserves at a time, and so how often its session reports (default 300, from 5 to 3600). A shorter time is for the checks |

## Subscription plans

A Claude plan or a ChatGPT plan that a user connects with `npx @windlassai/cli connect claude` or `connect codex` ([model-relay.md](model-relay.md)).
The command asks the platform `--platform` names, else `WINDLASS_PLATFORM`, else `https://usewindlass.com`.

| Variable | Effect |
|---|---|
| `WLP_PLAN_USERS` | who may connect a Claude plan and run hosted turns on a plan: user ids (`u_...`), comma-separated, or `*` for everyone. Unset or empty: nobody, and the server says so at startup. Hosted Windlass's own models run on the ChatGPT plan, so hosted Windlass on them is refused too, and users are told to run on their machine or pick a Settings key's model. Removing a user stops their plan-paid turns at the next turn, and a running turn's relay within a minute. On a user's machine, the ChatGPT plan is not behind this setting |
| `WLP_PLAN_PARALLEL_TURNS` | the most hosted turns one connected plan pays for at once (default 3, 1 to 20); past it an item waits and a person is asked, as at the plan's limit |

## Plans and billing

Off unless `WLP_BILLING_PROVIDER` is set. With billing off there are no plans, and every account has the limits above. [billing.md](billing.md) covers the plans, how to set up the provider and how the money code behaves.

| Variable | Effect |
|---|---|
| `WLP_BILLING_PROVIDER` | `dodo` turns billing on with Dodo Payments; unset, empty or `off` leaves it off. Any other value stops the server at start |
| `WLP_BILLING_EXEMPT_USERS` | comma-separated, case-sensitive account uids (e.g. `u_owner,u_operator`) that use deployment limits and skip checkout and overage reporting. Empty by default |
| `WLP_BILLING_GRACE_DAYS` | days Pro's limits last after a failed payment before the account falls back to Free (default 7, from 0 to 60) |
| `WLP_DODO_API_KEY` | the Dodo API key (a secret); required with `dodo` |
| `WLP_DODO_WEBHOOK_SECRET` | the webhook endpoint's signing secret, `whsec_…` (a secret); required with `dodo` |
| `WLP_DODO_ENVIRONMENT` | `test_mode` (default) or `live_mode` |
| `WLP_DODO_PRODUCT_PRO_MONTHLY`, `WLP_DODO_PRODUCT_PRO_YEARLY` | the product ids (`pdt_…`) of Pro billed monthly and yearly; required with `dodo` |
| `WLP_DODO_METER_EVENT` | the event name of the overage meter (default `hosted_minutes`) |

## Hosted providers (E2B and Daytona)

Read only with `WLP_SANDBOX=e2b` or `daytona`. The defaults are sized for E2B's free Hobby plan.
[operating.md, "E2B"](operating.md#e2b) and ["Daytona"](operating.md#daytona) explain each.

On E2B each `WLP_HOSTED_*` setting below also answers to its older `WLP_E2B_*` name, given in brackets; when
both are set the `WLP_HOSTED_*` one wins and the server warns once. Daytona reads the `WLP_HOSTED_*` names only.
A value that is not usable stops the server.

| Variable | Effect |
|---|---|
| `WLP_HOSTED_DEPLOYMENT` (`WLP_E2B_DEPLOYMENT`) | marks every sandbox of this deployment in its metadata (default `default`; 1 to 64 letters, digits, `_` or `-`); different for another deployment that shares the provider account |
| `WLP_HOSTED_MAX_RUNNING` (`WLP_E2B_MAX_RUNNING`) | how many of the deployment's sandboxes may run at the same time (default 3); allow for other deployments sharing the account's quota |
| `WLP_HOSTED_SIZES` (`WLP_E2B_SIZES`) | the hosted sizes whose templates or snapshots are built, comma-separated: `small`, `standard`, `large` (default `small`; small is always offered). Work items default to Medium |
| `WLP_HOSTED_IDLE_TIMEOUT_MS` (`WLP_E2B_IDLE_TIMEOUT_MS`) | a sandbox's own timeout while no turn runs in it (default two minutes; 30 seconds to 30 minutes) |
| `WLP_HOSTED_IDLE_ACTION` (`WLP_E2B_PAUSE`) | `pause` (default) or `destroy`: what happens to an idle sandbox. The older name takes `1` or `0` |
| `WLP_HOSTED_TURN_LEASE_MS` (`WLP_E2B_TURN_LEASE_MS`) | E2B: a sandbox's own timeout while a turn runs, renewed every third of it (default three minutes; one to 30 minutes) |
| `WLP_HOSTED_MAX_CONTINUOUS_MS` (`WLP_E2B_MAX_RUNTIME_MS`) | E2B: how long the account lets a sandbox run without a pause (default one hour, at least ten minutes); match the account's runtime limit |
| `WLP_HOSTED_WINDLASS_VERSION` (`WLP_E2B_WINDLASS_VERSION`) | the Windlass version in the template or image, to show before the first sandbox was made (default: learned from the first sandbox). The model relay is used for ChatGPT when this says 0.6.0 or later. Windlass Settings keys require 0.7.1 or later |
| `WLP_HOSTED_NETWORK` (`WLP_E2B_NETWORK`), `WLP_HOSTED_NETWORK_ALLOW` (`WLP_E2B_NETWORK_ALLOW`) | egress mode (`open` by default, `restricted` or `none`). With `restricted` the allow list takes comma-separated exact hosts and presets (default `@npm,@pypi,@github`); it is refused with any other mode. Daytona needs `open` and no list. See [Network](operating.md#network) |
| `WLP_HOSTED_NETWORK_MAX_HOSTS` | the most hosts a restricted sandbox may reach, the platform's included (default and most 64) |
| `WLP_HOSTED_SNAPSHOTS` (`WLP_E2B_SNAPSHOTS`) | `on` enables post-setup snapshots for hosted E2B sessions ([E2B setup snapshots](#e2b-setup-snapshots)). Default `off`; Daytona refuses `on` |
| `WLP_HOSTED_SNAPSHOT_MAX` (`WLP_E2B_SNAPSHOT_MAX`), `WLP_HOSTED_SNAPSHOT_USER_MAX` (`WLP_E2B_SNAPSHOT_USER_MAX`), `WLP_HOSTED_SNAPSHOT_MAX_GIB` (`WLP_E2B_SNAPSHOT_MAX_GB`) | with snapshots on: the most snapshots the deployment keeps (default 10, at most 1,000), the most one user keeps (default 3, at most 100), and the most a sandbox's disk may hold to be saved, in GiB (default 4, at most 64) |
| `WLP_HOSTED_SNAPSHOT_TTL_MS` | how long a snapshot is kept unused (default 14 days) |
| `WLP_HOSTED_RATE_CARD_FILE` | a JSON file of running rates in USD per second (`e2b.microvm`, `daytona.linux-vm`), for cost estimates. Unset: the built-in rates ([operating.md](operating.md#hosted-deployment-settings)) |
| `WLP_HOSTED_MAX_VCPUS`, `WLP_HOSTED_MAX_MEMORY_MIB` | the most CPUs and memory a template build may ask for (defaults 8 and 8192) |

E2B only (`server/src/sandbox/e2b/config.ts`):

| Variable | Effect |
|---|---|
| `E2B_API_KEY` | the E2B account's API key. Required: without it the server does not start |
| `WLP_E2B_TEMPLATE`, `WLP_E2B_SHOTS_TEMPLATE` | the small size's templates (defaults `windlass-platform-sandbox` and `windlass-platform-sandbox-shots`), for the build scripts and the server. An agent other than Windlass uses the template's name followed by `-<agent>` |
| `WLP_E2B_TEMPLATE_STANDARD`, `WLP_E2B_TEMPLATE_LARGE`, `WLP_E2B_SHOTS_TEMPLATE_STANDARD`, `WLP_E2B_SHOTS_TEMPLATE_LARGE` | the other sizes' templates (defaults `windlass-platform-sandbox-standard`, `-large`, and the same with `-shots`) |
| `WLP_E2B_SIZE` | `sandbox/e2b/build.sh` only: which size to build (default `small`): 1 vCPU and 1 GiB, 2 and 4 GiB, 4 and 8 GiB |
| `WLP_E2B_CPU`, `WLP_E2B_MEMORY_MB` | `sandbox/e2b/build.sh` only: override the size's CPUs and memory, for a test build under another name (the server prices a size at its own figures) |
| `WLP_E2B_HARNESS`, `WLP_E2B_HARNESS_IMAGE` | `sandbox/e2b/build.sh` only: build an agent's template (`claude`, `codex` or `opencode`) from its published amd64 image |

Daytona only (`server/src/sandbox/daytona/config.ts`); it also requires `WLP_MODEL_RELAY_URL` with the relay on:

| Variable | Effect |
|---|---|
| `DAYTONA_API_KEY` | the API key. Required: without it the server does not start |
| `DAYTONA_API_URL` | the API (default `https://app.daytona.io/api`) |
| `DAYTONA_TARGET` | the region id; unset, the organization's default |
| `WLP_DAYTONA_SNAPSHOT` | the small size's snapshot name (default `windlass-platform-sandbox`); other sizes and variants append to it |

## The bucket for agent memory and screenshots

[operating.md, "The bucket for agent memory"](operating.md#the-bucket-for-agent-memory) says how to set it up.

| Variable | Effect |
|---|---|
| `WLP_BUCKET_ENDPOINT` | the store's S3 endpoint without the bucket: for R2, `https://<account id>.r2.cloudflarestorage.com` |
| `WLP_BUCKET_NAME` | the bucket |
| `WLP_BUCKET_ACCESS_KEY_ID`, `WLP_BUCKET_SECRET_ACCESS_KEY` | an access key that may read, write and delete objects in that bucket. The second is a secret |
| `WLP_BUCKET_REGION` | optional: the region the signatures name (default `auto`, which is R2's) |
| `WLP_BUCKET_STYLE` | optional: `path` (default) or `virtual`, where the bucket's name goes in an address |
| `WLP_BUCKET_PREFIX` | optional: put before every key, for a bucket that is shared |
| `WLP_BACKUP_MAX_BYTES` | optional: the largest copy of an agent's memory that is kept (default 67108864, 64 MiB) |

With none of the first four set the feature is off; with only some, it is off and the server says which are
missing when it starts.

## GitHub

[operating.md, "The GitHub App"](operating.md#the-github-app) says how to register the app.

| Variable | Effect |
|---|---|
| `WLP_GITHUB_APP_ID`, `WLP_GITHUB_APP_SLUG`, `WLP_GITHUB_CLIENT_ID` | the deployment's GitHub App: its numeric id, its name as its address has it, its client id. With these and the two below, users can connect GitHub; with none, nothing of GitHub is offered; with some, GitHub is off and the server says which are missing |
| `WLP_GITHUB_CLIENT_SECRET`, `WLP_GITHUB_PRIVATE_KEY` | the app's client secret and private key, both secrets. The key as the `.pem` file has it, with `\n` for its line breaks, or in base64. Where a secret store holds less, the base64 in pieces `WLP_GITHUB_PRIVATE_KEY_1`, `_2`, ... |
| `WLP_GITHUB_API_URL`, `WLP_GITHUB_URL` | GitHub's API and GitHub itself (defaults `https://api.github.com` and `https://github.com`) |
| `WLP_GITHUB_WEBHOOK_SECRET`, `WLP_GITHUB_WEBHOOK_SECRET_PREVIOUS` | the webhook's secret (at least 32 characters) and the previous one while it is rotated. Unset: no webhook route |
| `WLP_GITHUB_POLL_FALLBACK` | `1`: keep polling GitHub, more slowly, beside the webhook; requires `WLP_GITHUB_WEBHOOK_SECRET` |

## Repo setup

Repo setup drafts a repository's contributor guides (`AGENTS.md`) and opens a pull request with them; it also posts
the `windlass/guides` check on pull requests and can run weekly. **It is off by default.** A deployment that used it
before these settings existed must set `WLP_REPO_SETUP=1` on every server to keep it; without it the Factory's
repository view leaves the setup card out, setup, notes and the guide check switch are refused, weekly runs already scheduled stop
quietly and the guides are not checked. A repository that had the guide check on still gets a `windlass/guides` run
on each head, neutral and saying that nothing was checked, so a branch rule that requires the check is met instead of
waiting. Turning weekly runs off stays allowed.

| Variable | Effect |
|---|---|
| `WLP_REPO_SETUP` | `1`: offer Repo setup (platform info carries `repoSetup`, and the web app shows it). Unset or anything else: off |
| `WLP_REPO_SETUP_WIRING` | `0`: setup skips its read-only pass over the code and its recent Git history (change recipes, places a new item must be registered, traps) and drafts the guides straight away. Default on. The pass gets five minutes and runs only when at least twelve of the draft's minutes would be left; a skip or a failure falls back to the plain draft. On Windlass the pass is read-only by its tools (`ls` and `read` only); on Claude Code, OpenCode and Codex it runs with the agent's own tools and is read-only by instruction only, which the run's diagnosis records |
| `WLP_REPO_SETUP_SKILLS` | `1`: setup also drafts skills (`.agents/skills/<name>/SKILL.md`) beside the guides, each kept only when its read-only check ran and passed. Default off |

## GitLab

GitLab work items need one GitLab instance's OAuth application and work items turned on. With none of the three required variables, nothing of GitLab is offered; with some, GitLab is off and the server says which are missing.

| Variable | Effect |
|---|---|
| `WLP_GITLAB_BASE_URL` | `https://gitlab.com` or the self-managed instance's base URL, including any path prefix |
| `WLP_GITLAB_CLIENT_ID`, `WLP_GITLAB_CLIENT_SECRET` | the instance's OAuth application |
| `WLP_GITLAB_REDIRECT_URL` | OAuth callback. Defaults to `/gitlab/callback` on `WLP_PUBLIC_URL`, or the local server when no public URL is set |

Each project hook delivers to `/gitlab/webhook` under `WLP_PUBLIC_URL`, path prefix included. Windlass generates the hook's secret when a user saves a project.

The OAuth application needs the `api` and `read_user` scopes. `read_user` is the read-only sign-in a user makes to link their own GitLab account in Settings: Windlass reads who they are, then revokes the token. Without it, linking shows that GitLab refused the scope. The `api` scope is for the connection: Windlass uses it to register hooks, open merge requests, write notes, read pipelines and create project access tokens. That grant stays on the server. For each clone, fetch or push in a sandbox, Windlass creates a project access token for that one project (`read_repository` as Reporter to clone or fetch, `write_repository` as Developer to push) and revokes it as soon as the operation ends. GitLab expiry dates are whole days, so a token Windlass could not revoke expires within about a day, and the next operation on that project revokes it. Creating project access tokens needs Maintainer on the project and, on GitLab.com, a Premium or Ultimate plan. Self-managed GitLab allows them on any plan unless an administrator or group owner has turned them off. Without them, the clone or push stops and says what is needed. Windlass does not fall back to the user's sign-in.

## Linear

Linear intake requires work items, a GitHub repository connection and a configured Linear OAuth app. A partial set of credentials leaves the integration unavailable.

| Variable | Effect |
|---|---|
| `WLP_LINEAR_CLIENT_ID`, `WLP_LINEAR_CLIENT_SECRET`, `WLP_LINEAR_WEBHOOK_SECRET` | OAuth client ID and secret and the secret for signed issue deliveries. The webhook secret must be at least 32 characters. |
| `WLP_LINEAR_REDIRECT_URL` | Registered OAuth callback. Defaults to `/linear/callback` on the platform’s public origin, or the local server when no public origin is set. |
| `WLP_LINEAR_API_URL`, `WLP_LINEAR_URL` | Override Linear’s API and authorization origins, for example for a test stand-in. |

## Jira Cloud

Create an OAuth 2.0 (3LO) app in the Atlassian developer console. Enable the Jira API scopes `read:jira-user`, `read:jira-work`, `write:jira-work` and `manage:jira-webhook`. Windlass also requests `offline_access` to renew access without asking the user to sign in again. A user linking their own Jira account in Settings signs in with `read:jira-user` alone, with no refresh token, so the app needs no other scope for it. Register the exact callback URL below and allow the intended users to authorize the app.

| Variable | Effect |
|---|---|
| `WLP_JIRA_CLIENT_ID`, `WLP_JIRA_CLIENT_SECRET` | Both are required. The server uses the secret for OAuth and to verify Jira’s signed webhook tokens. There is no separate webhook secret. |
| `WLP_JIRA_REDIRECT_URL` | OAuth callback. Defaults to `/jira/callback` on `WLP_PUBLIC_URL`, or `http://localhost:<WLP_HTTP_PORT>/jira/callback` when no public URL is set. |
| `WLP_JIRA_AUTH_URL`, `WLP_JIRA_API_URL` | Authorization and API origins. Default to `https://auth.atlassian.com` and `https://api.atlassian.com`; override for a local stand-in. |

Use a public HTTPS origin for Jira Cloud. Route the callback and `/jira/webhook/<key>` to the server and keep webhook keys out of access logs. The app registers and renews dynamic webhooks for issue creation and updates; do not create a static webhook in Jira. Each user authorizes Jira in Settings, selects an accessible site, and maps a project to a connected GitHub repository. Work items must be enabled for filing.

## Slack

Slack intake needs a Slack app, work items and a GitHub repository connection. Set all three variables below; with any missing, Slack is not offered.

| Variable | Effect |
|---|---|
| `WLP_SLACK_CLIENT_ID`, `WLP_SLACK_CLIENT_SECRET` | the Slack app's OAuth client |
| `WLP_SLACK_SIGNING_SECRET` | verifies Slack's signed requests |
| `WLP_SLACK_URL` | Slack's origin (default `https://slack.com`); override for a local stand-in |
| `WLP_SLACK_SIGN_IN` | `1` offers **Sign in with Slack** for linking a user's own Slack account in Settings. Needs the app set up for it, below. Off, a user links through the private link the bot sends them |

Under `WLP_PUBLIC_URL`, register `/slack/callback` for OAuth, `/slack/events` for the `app_mention` bot event, `/slack/commands` for the `/windlass` command, and `/slack/interactions` as the Interactivity Request URL. Buttons and the **Request changes** form need no extra scope. The bot scopes are `app_mentions:read`, `commands`, `chat:write`, `channels:read` and `groups:read`.

For `WLP_SLACK_SIGN_IN=1`, open the Slack app's **OAuth & Permissions** page and add `openid` and `profile` under **User Token Scopes**. The `/slack/callback` redirect URL above serves Sign in with Slack too. Windlass reads only who signed in and their workspace, then revokes the token.

## Machines

| Variable | Effect |
|---|---|
| `WLP_MACHINES` | `1`: users may pair machines of their own ([machines.md](machines.md#turning-machines-on)); default off |
| `WLP_PUBLIC_URL` | the platform's address for runners: an `https://` origin, or `http://` on a loopback address, with no path. Required with `WLP_MACHINES=1` and a remote engine; with the local one, default `http://localhost:<WLP_HTTP_PORT>` |
| `WLP_REQUIRE_SIGNED_RUNNER`, `WLP_PLATFORM_KEY` | Set the former to `1` to require signed runner connections (default `0`). The latter supplies the certified online platform key; with `1` and no valid, unexpired key the server does not start |
| `WLP_RUNNER_CAPABILITIES` | the JSON the pinned runner image prints for `docker run --rm --network none -e WLP_RUNNER_IMAGE "$WLP_RUNNER_IMAGE" capabilities`. The install dialog offers the agents it lists; a report for another image is ignored |
| `WLP_RUNNER_DURABLE_TURNS` | `1` keeps machine turn progress across a server restart on runners supporting resumable conversations. |
| `WLP_RUNNER_IMAGE` | the runner image the Machines page names, `<name>@sha256:<64 hex>`; unset: none is published yet. Set to anything else, the server does not start |

The runner's own variables (`WLP_RUNNER_CPUS`, `WLP_RUNNER_STATE_DIR`) are in the
[runner reference](../web/src/docs/content/runner.md#environment).

## Work items

Operators can set [per-user limits](#per-user-limits), including a daily token cap. Only what costs the operator or invites abuse is capped: a user's own machines have no platform limit, and an item's budget pauses and asks its person instead of stopping work.

| Variable | Effect |
|---|---|
| `WLP_ITEMS` | `1`: every user of the deployment may file work items ([work-items.md](work-items.md#turning-work-items-on)); default off. The `WLP_FACTORY_HOSTED_RUNNING` ceiling holds either way |
| `WLP_SCHEDULES` | `1`: users may file work items on a timer ([work-items.md](work-items.md#schedules)); default off, and it needs `WLP_ITEMS=1`. Off, the schedule actions refuse with `schedules_off` and no schedule files anything; schedules made while it was on stay stored and run again from their next time once it is back on |
| `WLP_INBOUND_WEBHOOKS` | `1`: users may make webhooks, addresses that other systems (Sentry, PagerDuty, Grafana, a script) post JSON to and that file work items ([work-items.md](work-items.md#webhooks)); default off, and it needs `WLP_ITEMS=1`. Off, `/hooks/…` answers 404 and the webhook actions refuse with `hooks_off`. The address a webhook is given begins with `WLP_PUBLIC_URL`, so set that to the address other systems reach |
| `WLP_HOOK_ADDRESS_PER_MINUTE`, `WLP_HOOK_PER_MINUTE` | the webhook request limits: per client address (default 240 a minute, applied only with `WLP_CLIENT_IP_HEADER`) and per webhook (default 60 in a UTC minute); each from 1 to 1,000,000. Refused deliveries count against `WLP_WEBHOOK_REFUSALS_PER_MINUTE` ([operating.md](operating.md#public-http-rate-limits)) |
| `WLP_FACTORY_HOSTED_RUNNING` | how many hosted sandboxes a user may have at work at once, their own agents and their work items' together (default 3, from 1 to 100). A work item's turn past it waits; a prompt of the user's own is refused with the reason. Sandboxes on the user's machines never count |
| `WLP_FACTORY_ITEM_USD`, `WLP_FACTORY_ITEM_TOKENS`, `WLP_FACTORY_ITEM_HOSTED_SECONDS` | a new work item's budget: dollars API keys pay for its turns, a plan's turns not counted (default 5); cost-weighted tokens while a key turn can't be priced, cached input counted at a tenth (default 2,000,000); and seconds of hosted sandbox time (default 7200). A feature's budget is its approved subtasks' and one item's for its own turns |
| `WLP_FACTORY_GITHUB_ITEMS_PER_DAY` | how many items a user may file from GitHub, GitLab, Linear and Jira issues, Slack requests, schedules and webhooks together in a UTC day, drafts among them (default 20) |
| `WLP_FACTORY_ORCHESTRATE` | `0`: hide the Orchestrate control and refuse new orchestrated filings (default on) |
| `WLP_FACTORY_REVIEWER` | `on`: give new top-level items a second review on their builder’s place, agent and profile. A feature is reviewed as a whole. Default off. |
| `WLP_FACTORY_CROSS_REPO` | `1` enables Plan-first features spanning two connected repositories, subject to the account’s plan. Default off. |
| `WLP_FACTORY_SCREENSHOTS` | `off`: no work item of the deployment takes screenshots, whatever its repository's setting says. Sessions get the base image or template, never the screenshots one (also a builder that reconnects to a sandbox made before), agents are not offered screenshots in their reports, plans see no machine with screenshots, and a repository's setting cannot be turned on (one saved on can still be turned off). `on` or unset: each repository's setting decides (default on) |
| `WLP_FACTORY_ATTACHMENT_BYTES`, `WLP_FACTORY_ATTACHMENTS_PER_ITEM`, `WLP_FACTORY_ATTACHMENT_ACCOUNT_BYTES`, `WLP_FACTORY_ATTACHMENT_DAYS` | screenshots on work items: bytes per screenshot (default 2 MiB), screenshots per item (40), bytes per account (1 GiB), and days they are kept after the item ended (180) |
| `WLP_MODEL_PRICES_URL` | the public model catalog items' dollar cost and budget price tokens from, whoever pays (default `https://models.dev/api.json`). Read once a day by each server, at most 32 MiB within 20 seconds; a failed read keeps the prices read before and is tried again in an hour. `off`: none is read, turns show "cost unknown" unless their agent reported its own cost, and items are held to tokens. Hosted sandbox time is what billing included or charged as extra; with billing off it is estimated from the rate card (`WLP_HOSTED_RATE_CARD_FILE`) |

## Web app

Read at build time (Vite) unless a row says otherwise.

| Variable | Effect |
|---|---|
| `VITE_WLP_ENDPOINT` | the Rivet endpoint the web app connects to when the server names none, as a development server does (default `http://localhost:6420`). A server with `WLP_PUBLIC_ENDPOINT` names its own, and this is not needed |
| `VITE_WLP_API` | where the web app asks for `/platform/info` and `/platform/connection` (default: the endpoint's host on port 6440 when the endpoint is on 6420, else `http://localhost:6440`; a web app served by the server asks the address it was loaded from) |
| `VITE_WLP_MOCK` | `1`: the web app runs on its mock, with no server |
| `VITE_WLP_SITE_URL` | the origin the public pages are canonical at (default `https://usewindlass.com`, in `web/src/site/config.ts`) |
| `VITE_WLP_ACCESS_URL` | where "Request access" leads (a form or a `mailto:` link); unset, the public pages offer "Sign in" alone and say that access is by invitation. With `VITE_WLP_WAITLIST_URL` set it is not read: "Request access" leads to the landing's waitlist card |
| `VITE_WLP_SHOW_PRICING` | `1`: the landing shows its Pricing section and `llms-full.txt` lists the plans. Anything else, or unset: pricing stays off the public pages |
| `VITE_WLP_WAITLIST_URL` | a form service's endpoint (Formspree, formzero or another that takes a plain form post) that the landing's waitlist form posts the email to. Set, the landing's hero card is that form, and the sign-in buttons move to `/signin`, the address to send an approved person (someone just signed out still gets them on `/`). Set `WLP_WAITLIST_URL` on the server to the same address. `server/Dockerfile` takes it as the `WLP_WAITLIST_URL` build argument and sets both; `server-image.yml` passes the repository variable `WLP_WAITLIST_URL` |

## Build scripts

| Variable | Effect |
|---|---|
| `WINDLASS_BINARY` | the executable `sandbox/build.sh` and `sandbox/e2b/build.sh` put in the image (default: the released Windlass that `sandbox/fetch-windlass.sh` pins by tag and SHA-256, and fetches) |
| `WINDLASS_RELEASE_DIR` | where `sandbox/fetch-windlass.sh` keeps the releases (default `~/.cache/windlass-platform/windlass-<tag>`) |
| `WINDLASS_BUILDS` | `server/stage-windlass.sh`: a directory of Windlass builds to stage into the server image, in place of the release `sandbox/fetch-windlass.sh` fetches |
| `WINDLASS_SOURCE`, `WINDLASS_OUT` | `sandbox/e2b/build-windlass-x64.sh`: the local Windlass checkout to build an x86_64 executable from, and where to write it |
| `WLP_SANDBOX_VARIANT` | `shots`: build the screenshots image or template (default `base`), for `sandbox/build.sh`, `sandbox/e2b/build.sh` and `sandbox/harness/build.sh` (`scripts/runner-build.sh` takes `--screenshots` instead) |
| `WLP_HARNESS_TAG` | `sandbox/harness/build.sh`: the tag of the agent image it builds (default `dev`) |
| `WLP_CI_BASE_IMAGE` | `sandbox/build.sh` in CI: build with Buildx on the builder CI has warmed |
| `WLP_RUNNER_HARNESSES` | `scripts/runner-build.sh`: space-separated harnesses to include, such as `claude` |
| `WLP_RUNNER_PLATFORMS`, `WLP_RUNNER_ARCHIVE` | `scripts/runner-build.sh`: build for several platforms (`linux/amd64,linux/arm64`) into an OCI archive, and where to write it |
| `WLP_RUNNER_PUSH`, `WLP_RUNNER_BUILD_TAG`, `WLP_RUNNER_RELEASE_DIR`, `WLP_RELEASE_VERSION` | `scripts/runner-build.sh`: the versioned registry tag to push (its sandbox and agent pins must be registry references), an extra local tag, a directory to copy the release files into, and the release version (required for a dry run into a release directory) |

## Checks and the fake layer only

| Variable | Effect |
|---|---|
| `WLP_FAKE_DELAY_MS` | delay between replayed events (default 15) |
| `WLP_FAKE_BACKUP_DIR` | a directory that stands in for the bucket; the fake sandboxes then hold Windlass's sessions as E2B's do |
| `WLP_FAKE_RESERVE_FAULT` | for `scripts/e2e.ts`: makes the answers between a session and its user's actor about sandbox time go wrong (`lose:<n>`, `lose-renewal:<n>`, `down:<ms>`, comma-separated) |
| other `WLP_FAKE_*` | fault switches the checks set for themselves; see `server/src/sandbox-fake.ts` |
| `WLP_CHECK_ENGINE`, `WLP_RUNNER_CHECK_IMAGE`, `WLP_PROBE_MAX_BYTES`, `WLP_PROBE_IDLE_MS` | checks against a real engine, a prebuilt runner image, and the socket probe ([development.md](development.md#checks)) |
| `WLP_TEST_RUNNER_GRACE_MS` | how long the platform waits for a runner that went away before it lets the conversation go (default ten minutes), shortened by the checks |

## Local data

Actor data is in `.data/.rivetkit`; stop the server and remove that directory to start from nothing.
`sandbox/cleanup.sh --keep-image` removes every container and volume this project made; the sign-ins in the
users' actors go with the actor data.

## Docker setup snapshots

Only a repository's prepared-environment builds save snapshots, and sessions start from one only while its environment is ready and current ([github-and-repositories.md](github-and-repositories.md#a-repositorys-prepared-environment)). The rules below are those of the store the builds save into.

A snapshot lives on the Docker daemon that ran setup. Windlass keeps one image per user and repository there, of the agent its environment is built for. The cache key includes the agent's image ID, OS and architecture, sandbox profile, screenshots variant, network mode, setup text, lockfile contents and toolchain pins. Every `package.json` and recognized dependency file contributes its Git blob ID. A hosted deployment keeps its index identity in `snapshot-deployment` under `RIVETKIT_STORAGE_PATH`. Preserve that directory when replacing the server. If the tree has no recognized lockfile or GitHub cannot provide a complete tree, the session uses the ordinary setup path. Editing setup or reconnecting GitHub changes the settings generation. A new session verifies access and the fetched revision before it skips setup.

Each Docker daemon allows 10 GB of incremental image storage by default, with a 2 GB share per user. Eviction removes the least recently used images first. Sweeps and new saves evict oldest-first when the Docker filesystem has less than the keep-free amount free (40 GB by default), and no snapshot or Git mirror is written below it. Images expire after 14 days unused. An evicted image still counts toward both caps until its last container releases it.

### Snapshot storage limits

On the platform's own Docker, `WLP_SNAPSHOT_MACHINE_MAX_GB`, `WLP_SNAPSHOT_USER_MAX_GB` and `WLP_KEEP_FREE_MIN_GB` set the three limits; each one not set keeps its default (10, 2 and 40 GB). Keep-free is 40 GB because the engine on a self-hosted platform host sizes its log store from the free disk it finds at start, and 15 GB, the old default, is too little there.

On a machine, its owner sets them with the runner's `--snapshot-disk`, `--snapshot-user` and `--keep-free` ([machines.md](machines.md#snapshot-storage-on-this-machine)). The settings above that are set also hold the machines: a ceiling on the two sizes and a floor on keep-free. A machine can choose less space or more free disk than the deployment, never more space or less free disk. With none of them set, the deployment holds no machine to anything, and a small machine can lower keep-free as far as it likes. The platform sends its caps in the signed welcome, and the Machines page shows the limits in force under **Snapshot storage**.

Machine snapshots require signed runner connections. Create and save use the authenticated protocol 2 session. The runner verifies each retention answer with the certified online platform key against its paired root. Protocol 1 sessions start cold. Connected runners check retention every 15 minutes and retire images from previous pairings. Hosted Docker uses the server's local index.

## E2B setup snapshots

With `WLP_HOSTED_SNAPSHOTS=on`, a hosted E2B session saves a snapshot after setup by the same rules as Docker: the setup succeeds on the repository's default branch, takes at least `WLP_SNAPSHOT_MIN_SETUP_MS`, and receives no repository secrets. A later session of the same user and repository starts from it, after the same GitHub checks. Snapshots are never shared between users, even for the same public repository. The cache key holds the template's name and the build its tag points at in place of the image ID, then the profile, screenshots variant, network mode and hosts, setup command and dependency files. Rebuilding the template starts every session cold until it saves again.

The snapshot is E2B's filesystem-only snapshot (`Sandbox.createSnapshot` with `mode: "filesystem"`). A sandbox made from it boots from that disk with none of the source's processes or memory. An account that cannot take filesystem-only snapshots saves none, and the server says so once. A memory snapshot is never taken instead. Just before the save, a check runs as root. It removes the platform's staging under `/tmp` and refuses the save if Windlass's data directory holds any file, or if the workspace's git configuration holds a credential, extra header or URL rewrite. A credential store, a user in a remote URL, or a GitHub-token-shaped or model-relay-placeholder-shaped string under `/workspace/.git`, `/home/agent`, `/tmp` or `/var/tmp` also refuses it. Each snapshot holds a root-owned record of its deployment, user, repository and key. A sandbox made from it is used only when that record matches.

The deployment keeps one snapshot per user and repository. A newer one replaces it, and a lookup removes one saved under an earlier setup or GitHub connection. Snapshots expire after 14 days (`WLP_HOSTED_SNAPSHOT_TTL_MS`). The oldest go first when a user has more than `WLP_HOSTED_SNAPSHOT_USER_MAX` or the deployment more than `WLP_HOSTED_SNAPSHOT_MAX`. Snapshots are named by digests, so any server of the deployment sees the same index. E2B publishes no price for keeping a snapshot: it bills running sandboxes by the second and lists disk as free (read 2026-11-22). Saving costs the seconds the source sandbox runs while E2B writes the image. Turning the switch off keeps snapshots already saved. `scripts/e2b-cleanup.ts --kill` deletes them with the deployment's sandboxes.

Factory placement gives a place that holds a fresh snapshot of the subtask's repository a bonus worth two free slots (`server/src/factory/placement.ts`). That covers hosted Docker, hosted E2B and each machine. It only ranks places the plan allows that can take the subtask now. It never puts an alternative ahead of the preferred place unless that alternative ranks higher without the bonus. A person's own session always runs where they chose.

To measure startup on a development host, run `WLP_SANDBOX=docker pnpm --filter @windlass-platform/server exec tsx ../scripts/e2e.ts --snapshot-benchmark` from the repository root. It uses a small local fixture repository served by a GitHub App stand-in and runs three alternating pairs of scripted turns with snapshots off and on. Each row reports elapsed time from sandbox creation to the first Windlass event, setup duration and their difference in milliseconds.

## Per-user limits

`WLP_DAILY_TOKENS` sets the model token cap per user per UTC day. Its default is `unlimited`. A positive integer applies to hosted sessions and Windlass on paired machines, which receive the platform’s model credential. Machine-local Claude Code, OpenCode and Codex use the machine’s own provider credentials. Input and output are counted as the model reports them, including compaction. Cached input and reasoning are already included.

Per-item budgets take effect when an item is created. An existing item keeps its budget and any increases its person gave it. The daily model cap applies across items regardless of their individual budgets, and counts tokens as reported, not weighted.

Run the command from `server/` in the operator environment with the normal service signing key.

```sh
node --import tsx src/set-user-limit.ts u_example dailyTokens 18000000
node --import tsx src/set-user-limit.ts u_example item.tokens 4000000
node --import tsx src/set-user-limit.ts u_example item.tokens default
node --import tsx src/set-user-limit.ts u_example --history
```

Use `default` to remove an override and inherit the deployment setting. Each change is recorded in the existing user actor with its timestamp, operator’s OS account, old and new effective values, and the resulting overrides. The history command shows 100 changes newest first. Pass its lowest ID after `--history` for the previous page. Operators using a shared OS account appear under that account name. Users can read their effective limits on **Usage**.

| Setting | Accepted values |
| --- | --- |
| `hostedRunning` | 1–100 |
| `item.tokens` | 1–1,000,000,000, cost-weighted |
| `item.hostedSeconds` | 1–604,800 |
| `githubItemsPerDay`, `attachments.perItem` | 1–1,000,000 |
| `attachments.bytes`, `attachments.days` | 1–2,097,152 bytes per screenshot and 1–36,500 days of retention |
| `attachments.accountBytes`, `dailyTokens` | Positive safe integer. `dailyTokens` also accepts `unlimited`. |
| `dailySeconds`, `maxKept` | 60–86,400 hosted sandbox seconds and 1–1,000 kept hosted sandboxes. Both accept `unlimited`. |
| `hostedMinutes`, `machines` | 1–10,000,000 hosted minutes a month (accepts `unlimited`) and 1–100 paired machines. With billing these replace the plan's figures for that user; a Pro user's spend cap still adds overage past `hostedMinutes`. |

Factory turns already admitted finish their step, so reported usage can exceed the cap. Further Factory turns wait until 00:00 UTC or an operator raises the cap. Interactive prompts show the reason immediately.
