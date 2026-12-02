# Development

[AGENTS.md](../AGENTS.md) links the scoped agent guides and the commands for checking changes in each area.

Running the platform from a checkout, the layout of the repository, the checks, and how the public pages
are built. [CONTRIBUTING.md](../CONTRIBUTING.md) says how to send a change.

## Run it

Use Node.js 22.22.2 (or a newer patch in 22.x) and pnpm 11.25.0 (`corepack enable pnpm`), on a machine the
local Rivet engine supports, such as Linux x64 or arm64. The README's quick start runs fake sandboxes, which
replay recorded Windlass sessions and need no Docker, account or API keys.

For real containers, install Docker as well. The Windlass the platform runs is the released 0.7.1, which the
build scripts fetch by themselves (`sandbox/fetch-windlass.sh`: the release is pinned there by tag and by the
SHA-256 of each executable, and a file that does not match is not installed).

The server and Docker image build require Windlass 0.4.0 or later. Each turn checks for host tools in its engine’s `initialize` response before opening the session. Keep the Docker image and E2B template at 0.7.1 or later when rolling back. Windlass 0.6.0 cannot open sessions written by 0.7.x.

```sh
pnpm install

# Build the sandbox image, with the released Windlass. For a Windlass that is not released yet:
# WINDLASS_BINARY=/path/to/windlass-linux-<arch> sandbox/build.sh
sandbox/build.sh
WLP_SANDBOX_VARIANT=shots sandbox/build.sh  # browser image for opted-in work items

scripts/dev.sh                              # the server: Rivet endpoint on http://localhost:6420, its own routes on :6440, demo sign-in on
pnpm --filter @windlass-platform/web dev    # the web app on http://localhost:5173
```

Open http://localhost:5173/signin. **Try the demo** needs no account: it runs Windlass's real engine and real tool
calls in a real container, with a scripted model in place of ChatGPT. **Continue with GitHub** and **Continue with
Google** appear when the server has those sign-ins configured ([configuration.md](configuration.md)); a signed-in
user then connects a ChatGPT or Claude plan with `npx @windlassai/cli connect codex` or `connect claude`, and adds
keys on Connections.

When the browser is on another machine, forward ports 5173, 6420 and 6440, or set `VITE_WLP_ENDPOINT` (web) and
`WLP_WEB_ORIGINS` (server) to the addresses you use (the web app looks for the server's routes on the endpoint's
host, port 6440, unless `VITE_WLP_API` says otherwise).

Without Docker, `WLP_SANDBOX=fake scripts/dev.sh` runs in-memory sandboxes that replay recorded Windlass runs, and
`VITE_WLP_MOCK=1 pnpm --filter @windlass-platform/web dev` runs the web app with no server at all.
`WLP_SANDBOX=e2b scripts/dev.sh` runs sandboxes at E2B (needs `E2B_API_KEY` and `WLP_WINDLASS_BIN`, and costs money).
Actor data lives in `server/.data/.rivetkit`; removing it with the server stopped starts from nothing.

The agents' images (Claude Code, Codex, OpenCode) are built on the sandbox image with
`sandbox/harness/build.sh <agent>`; `WLP_SANDBOX_VARIANT=shots` builds one on the screenshots image.


## Layout

| Path | What it holds |
|---|---|
| `server/src/contract.ts`, `server/src/contract/` | The contract between the actors and the web app: types and shared constants, one module per topic, re-exported by `contract.ts` |
| `server/src/actors/` | The actors registered in `server/src/registry.ts`: `login`, `accountIdentities`, `billingCustomers`, `user`, `agentSession`, `machine`, `machinePairing` with `pairingDirectory`, `connectCodes`, `workItem`, the code hosts' and trackers' (`githubInbox`, `githubHooks`, `githubAccount`, `githubRepository`, `userGitlab`, `gitlabInbox`, `linearWorkspace`, `jiraSite`, `slackWorkspace`) and `surfaceAccounts`. `user-machines.ts` and `user-items.ts` hold what the `user` actor does for machines and for work items (the index, the turn queue, the API tokens), `session-inbox.ts` what a session does for its item |
| `server/src/index.ts`, `platform-info.ts`, `login-route.ts`, `connect-route.ts`, `runner-routes.ts`, `api-routes.ts`, `mcp-route.ts` | The server: one Rivet node, and its HTTP routes (`/platform/info`, `/platform/connection`, `/health`, platform login, `/platform/connect` for the CLI, the code hosts' and trackers' callbacks and webhooks, users' own webhooks, the model relay, billing, runner, item and `/mcp` routes) |
| `server/src/web.ts` | The web app's built files, served on the same port where `WLP_WEB_DIR` names them |
| `server/src/connection-tokens.ts` | The tokens browsers connect with: issued by the engine for the admin token, kept and handed out by each server |
| `server/Dockerfile` | The server as an image, for the self-host kit, a Rivet Cloud cluster or a machine of your own ([operating.md](operating.md#running-on-several-servers)) |
| `server/src/sandbox/api.ts` | The sandbox layer's interface; everything about Docker and the `windlass` command line is behind it |
| `server/src/sandbox/` | That layer on Docker, E2B (`e2b/`) and Daytona (`daytona/`): containers, volumes, running a turn, the agents (`harnesses.ts`, `acp-harness.ts`), the model and plan relays, the hand-off of an access token to a turn, the demo scripts |
| `server/src/credentials/`, `server/src/pay-with.ts`, `server/src/paying.ts` | What pays for a turn: saved keys and connected plans, sealed in the user's actor, and the Pay with choice |
| `server/src/signin/` | The ChatGPT sign-in for every layer: Windlass's sign-in commands and where they run, the encryption, and the one place per user that asks for an access token |
| `server/src/sandbox-fake.ts` | The same interface in memory, for tests |
| `server/src/server-question.ts` | The words of the question about a project's MCP server, for each sandbox profile, and of the timeline's lines about it |
| `server/src/server-approvals.ts` | The user's remembered approvals of projects' MCP servers: what a project is, the record itself, and what a session keeps of its project's servers for its side panel |
| `server/src/submissions.ts` | A submission and its key: what a key may be, what is held against it, and how an attempt that arrives while another is being decided ends as that one does ([A message sent twice](architecture.md#a-message-sent-twice)) |
| `server/src/usage.ts` | A user's sandbox time and kept sandboxes: what is counted, the two limits, the book the `user` actor decides with, and the words of a refusal ([Usage and limits](architecture.md#usage-and-limits)) |
| `server/src/setup-command.ts`, `server/src/sandbox/setup.ts` | A repository's setup command: what it is saved for, its limits, what is kept of a run's output and what the agent is told; and the run itself in a sandbox |
| `server/src/repository-defaults.ts` | A repository's defaults for new sessions: what may be saved, and how a save writes only the fields it names ([A repository's page](github-and-repositories.md#a-repositorys-page)) |
| `server/src/repository-checks.ts` | A repository's checks: what may be saved, the list as Windlass takes it (as required checks), and how it is stored whole ([A repository's checks](github-and-repositories.md#a-repositorys-checks)) |
| `server/src/verified.ts` | What a session's work was verified with: what a turn's events come to, what is looked for in the work's changes, and the section of a pull request's description ([What a pull request shows was verified](github-and-repositories.md#what-a-pull-request-shows-was-verified)) |
| `server/src/account-models.ts` | The models a user may choose ([Models](architecture.md#models)): the list of their ChatGPT plan as the `user` actor keeps it, when Windlass is asked again, the stand-in, and how a model and an effort are held against the list |
| `server/src/repository-defaults.ts`, `server/src/personal-servers.ts`, `server/src/account-secrets.ts` | What a user keeps for their account ([Account settings](github-and-repositories.md#account-settings)): the defaults for new sessions; their own MCP servers, what a name and a definition may be and how many are kept; and the secrets those read, whom they reach and how they give way to a repository's |
| `server/src/windlass-config.ts` | Windlass's own configuration file in a sandbox: what the platform writes into it for a turn (the user's own MCP servers, the repository's checks), how it is taken out again, and what a repository's own file says about checks, and that wake-ups are off (`wake.enabled: false`) for every session, since nothing delivers one while a sandbox is paused |
| `server/src/agent-publish.ts` | The agent asking the platform to publish: the tool and its server, what a request may hold, and the words of the question, of the timeline's lines and of what the agent is told |
| `server/src/repo-secrets.ts` | A repository's secrets: what may be saved, whom a secret is given to, the sealing, and taking saved values out of text |
| `server/src/bucket/`, `server/src/sandbox/backup.ts` | The object store the copies of the agents' session data go to (S3 protocol, and a stand-in for tests), how a copy is saved and restored, and (`session-files.ts`) what each agent's copy holds |
| `server/src/github/` | The GitHub App: its tokens and API calls, connecting (the callback route), which repositories a user may work on, the git commands the platform runs in a sandbox ("GitHub"), and the reader of a commit's CI (`ci.ts`) |
| `server/src/runner/` | What the server and the runner share: a session socket's protocol and its resumable channel (`protocol.ts`, `channel.ts`), the control socket's frames and refusals (`control.ts`), and the checks both are built from (`check.ts`) |
| `server/src/machines/`, `server/src/sandbox/runner-layer.ts`, `server/src/runner-keys.ts` | A machine on the server: the one-use tickets of a session's socket and the profiles a machine offers from its report; the session's link to its runner, and what the session says when the machine does not answer; the pairing codes, and the machine keys and their signatures ([Machines of your own](machines.md)) |
| `server/src/factory/` | Work items as pure modules: the fixed sequence (`blueprint.ts`), the verdict, the budgets and waits, which agent, model and payer a run gets (`decide-run.ts`), and the types they share ([Work items](work-items.md)) |
| `server/src/codehost/`, `server/src/gitlab/`, `server/src/linear/`, `server/src/jira/`, `server/src/slack/`, `server/src/sources/`, `server/src/hooks/`, `server/src/schedules/` | The code-host interface items use, GitLab, the trackers and Slack, what each source of work may do (`sources/`), users' own webhooks and schedules |
| `server/src/repo-setup/` | Repo setup: the setup guides and the readiness of a repository |
| `server/src/billing/` | Plans and billing with Dodo Payments ([billing.md](billing.md)) |
| `server/src/export/`, `server/src/import/` | Exporting every actor's tables, and importing an export into a stack ([the self-host guide](../deploy/selfhost/README.md)) |
| `server/src/api-tokens.ts` | The API's tokens: how one is made, kept as a digest, checked and revoked |
| `sandbox/` | The sandbox image (`Dockerfile`, `build.sh`, `cleanup.sh`, `fetch-windlass.sh`, `wlp-run`, `wlp-shot` and `wlp-pnpm`), the E2B template build (`e2b/`), the Daytona boot image (`daytona/`), the Claude Code, Codex and OpenCode images (`harness/`) and the relays that hold their credentials (`relay/`) |
| `deploy/selfhost/` | The Docker Compose kit for one Linux host, with backups and the load test ([its guide](../deploy/selfhost/README.md)) |
| `docs/` | These developer and operator docs. The user docs are `web/src/docs/content/`, served at `/docs` |
| `runner/` | The runner program for a user’s machine. `bundle.mjs` bundles the Node executable. `scripts/runner-build.sh` builds the image with its `Dockerfile`. |
| `cli/` | `@windlassai/cli`, run with npx: `connect codex` and `connect claude` connect a plan, and `connect --machine` pairs a machine ([its guide](../cli/AGENTS.md)) |
| `web/` | The web app (Vite, React); `src/api/rivet.ts` is the real client, `src/api/connection.ts` where it gets its connection and renews its token, `src/api/mock.ts` the mock; `src/site/` the public pages, prerendered by `site-build.ts` ([Public pages](#public-pages)) |
| `fixtures/windlass-events/` | Recorded Windlass events, used by the fake layer, the mock and the reducer's tests |
| `fixtures/acp-agent/`, `fixtures/claude-relay/`, `fixtures/codex/`, `fixtures/opencode/` | A scripted ACP agent and the agents' recorded or stand-in inputs, for the harness and relay checks |
| `fixtures/mcp-repo/` | A small repository whose `.windlass/config.json` names an MCP server, and the server (Python, nothing else), for `scripts/mcp-check.ts` |
| `scripts/` | `dev.sh`, `e2e.ts` (the actors), `sandbox-check.ts` (the sandbox layer), `signin-check.ts` (the sign-ins), `connection-check.ts` and `connection-e2e.ts` (what browsers connect with, and its renewal), the stand-ins the checks use (`github-standin.ts`; `runner-fake.ts` and `runner-stub-server.ts` for a runner and for the platform), `readme-shots.mjs` (the README's screenshots, from the mock), and the [check catalogue](testing.md#the-checks-by-group) |

## Checks

Start with [AGENTS.md](../AGENTS.md#if-you-change-x-run-y) for the typechecks and case selectors.
[Testing](testing.md#the-checks-by-group) lists the checks, CI groups and prerequisites.
For example, check the repository setup-command rules from the repository root:

```sh
cd server && npx tsx ../scripts/setup-check.ts
```

From `server/`, `pnpm e2e` targets fake sandboxes and `pnpm e2e:docker` uses real containers.
`node scripts/ci-heavy.mjs run <group>[/<shard>]` from the root runs one CI heavy job's checks as CI does.
For image-backed checks, `verified-check.ts --docker` and `shot-check.ts --docker` exercise real sandboxes.
`runner-check.ts` builds from the pinned sandbox unless `WLP_RUNNER_CHECK_IMAGE` supplies the image.
Live E2B checks require `E2B_API_KEY`, and `e2b-backup-check.ts` also requires bucket configuration.

The following checks need additional local services or images.

```sh
cd server && pnpm exec tsx ../scripts/claude-relay-docker-check.mjs sha256:<local Claude image id>   # the credential relay in real containers (sandbox/relay/README.md)
server/node_modules/.bin/tsx scripts/selfhost-ingress-check.ts deploy/selfhost/tunnel.example.yml <app host> <engine host>   # the tunnel's ingress rules, offline
node scripts/selfhost-csp-check.cjs http://127.0.0.1:16440                                         # the built app's content security policy, with Playwright
```

The last two are described in the [self-host guide](../deploy/selfhost/README.md).

`runner-check.ts` plays a five-minute outage of the machine's network and a two-minute sleep of the machine
in wall time, so it takes some minutes.

`runner-socket-probe.ts` measures a runner socket's raw text messages up to `WLP_PROBE_MAX_BYTES` (default 32 MiB), waits without sending
for `WLP_PROBE_IDLE_MS` (default one minute), then drains its own node. To use an existing cluster, set
`WLP_CHECK_ENGINE` to its public engine origin, `RIVET_NAMESPACE`, `RIVET_POOL` to an existing pool
reserved for the probe, and `RIVET_ADMIN_TOKEN` in the environment. It uses a scoped token for its client
and removes its actor when it finishes.

`connection-check.ts` also runs against a real engine when it is given one, with about ten requests that issue
and read back tokens and nothing else (`WLP_CHECK_ENGINE=https://<name>-api.onrivet.dev RIVET_ADMIN_TOKEN=...`).
The local engine asks for no token, so `connection-e2e.ts` puts a front before it that asks for one as a
cluster's engine does, with tokens that last twelve seconds, and runs real turns through it with the web
app's own client: past a token's expiry, across a dropped connection, and with a clock that runs behind.

Local checks can run together, including multiple copies of the same check. Each starts its own
listeners on OS-assigned ports. RivetKit requires an engine port before startup and opens two more
at base + 1 and base + 10. Each check reserves the engine and HTTP port numbers on loopback UDP and
probes them on TCP before starting the server. The UDP sockets stay bound until the check exits,
so other checks skip those ports even during a server restart. `machine-check.ts` waits for its
machines' state changes. There is no host-wide cap.

Docker checks resolve input images to an image ID at startup or build a labelled, private tag
and remove it when finished. Docker shares the build cache. To publish the local sandbox image,
run `sandbox/build.sh` with no image override. This command takes a nonblocking lock on
`/tmp/wlp-sandbox-publish.lock` because two publishers would both write
`windlass-platform-sandbox:latest`. For a private build, set `WLP_SANDBOX_IMAGE` to a distinct
tag and remove that tag after use. Run the host-wide `sandbox/cleanup.sh` manually on an idle host.


## Public pages

Signed-out visitors can open the landing page and the public routes listed in `PUBLIC_PAGES`. Agent sessions and account pages require sign-in. The
landing page, and any other public page (the docs, say), is prerendered at build time to static HTML, so a
visitor, a crawler or an answer engine reads it with no JavaScript at all.

- **One list.** `web/src/site/pages.tsx` lists every public page (`PUBLIC_PAGES`): its path, title,
  description, body (a React element rendered with `renderToStaticMarkup`), its Markdown for
  `llms-full.txt`, its line in `llms.txt`, and its JSON-LD. To add pages, make `PublicPage`s in a module of
  your own and spread them into that list; `web/src/site/pages.test.ts` holds every page to the rules
  (title and description lengths, one `h1`, no inline script, JSON-LD that parses, Markdown). A page's
  styles go into the app's stylesheet, imported in `web/src/main.tsx`: the public pages link the app's own.
- **The build.** `vite build` (the Dockerfile's web stage included) runs `web/site-build.ts` after the app
  is written. It renders every page into `dist/<path>/index.html` (the landing into `dist/index.html`),
  keeps the app's shell as `dist/app.html` with `noindex`, and writes `sitemap.xml`, `robots.txt`,
  `llms.txt` and `llms-full.txt` from the same list. Each page has its canonical address, Open Graph and
  Twitter tags (`web/public/og.png`), the favicon set and the web manifest.
- **Serving.** `server/src/web.ts` answers an address without an extension with `<path>/index.html` where
  the build wrote one, and with `app.html` otherwise; `vite preview` does
  the same. `vite` in development has no prerender: the app renders the landing itself for a signed-out
  visitor at `/`.
- **Signed in at `/`.** The landing names the app's entry module in `<meta name="wlp-app">`.
  `web/public/site.js` sees a saved sign-in, hides the page before first paint and loads the app, which
  starts from an empty root. Everyone else gets the static page, whose only script wires the theme button.
- **The content security policy.** The pages run no inline script: `theme.js` and `site.js` are files, and
  JSON-LD is a `<script type="application/ld+json">` data block, which browsers do not run and do not check
  against `script-src`.
- **Where they are published.** `VITE_WLP_SITE_URL` (build time) is the origin the pages are canonical at,
  with the default defined in `web/src/site/config.ts`. `VITE_WLP_ACCESS_URL` is where "Request access" leads (a form or
  a `mailto:` link); unset, the pages offer "Sign in" alone and say that access is by invitation.
  `VITE_WLP_WAITLIST_URL` makes the landing's hero card a waitlist form that posts to that form service, with
  the sign-in buttons at `/signin` (`web/src/site/waitlist.ts`, and `site.js` on the static page); the server
  allows its origin in the content security policy with `WLP_WAITLIST_URL` (`server/src/web.ts`).
  `VITE_WLP_SHOW_PRICING=1` shows the landing's Pricing section and the plans in `llms-full.txt`; it is off by default.
- **Images.** `web/site-assets/og.html` is the source of `og.png` and `web/site-assets/icons.js` of the
  PNG icons and `favicon.ico`; neither is built, and each says how to make its files again.

