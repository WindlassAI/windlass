# Testing

**CI** runs on pushes to `main`, `wip/**` and `windlass/**`, on pull requests and on demand. **CI heavy**
runs on pushes to `wip/**` and `windlass/**`, on pull requests, nightly on `main` and on demand; a push to
`main` gets the light CI only. A pull request from an agent branch (`wip/…`, `windlass/…`) skips the jobs of
both, because the push already ran them.

- **CI** (`.github/workflows/ci.yml`) validates the AGENTS.md guides (`scripts/agents-docs-check.ts`),
  fails on a new comparison against an agent id (`scripts/agent-id-guard.ts`), checks formatting and lint
  with Biome (`pnpm lint:ci`, `biome.json`), typechecks, builds the web app and scans for secrets with
  gitleaks. Pushes to `main`, pull requests from non-agent branches and manual runs also run the four fake
  test shards in parallel. The `test` check combines their results. A newer branch run cancels a superseded
  run of the same event and ref; CI on `main` keeps its runs.
- **CI heavy** (`.github/workflows/ci-heavy.yml`) selects groups by changed paths on agent branch pushes and
  other pull requests, and skips Dependabot. It runs all groups nightly on `main` and on a dispatch with
  `full` (run one before a deploy: `gh workflow run "CI heavy" --ref main -f full=true`). A newer heavy run
  cancels a superseded run for the same event and ref. A feature's subtask branches
  (`windlass/feature-i_…-<part>-i_…`) get the light CI only; the heavy groups run on the feature branch.

The other workflows build and release: `server-image.yml` (the server image on every push to `main`),
`deploy.yml` (a manual deploy of a `main` commit), `release-images.yml` (runner releases and the Daytona boot
image), `platform-release.yml` (self-host releases), `publish-cli.yml` (`@windlassai/cli`), and
`windlass-integration.yml` with its self-test (a feature's cross-repository command, run with the Windlass CLI).
[Releases](releases.md) covers the release ones.

`pnpm test` runs the four shards in sequence locally (about 30 minutes; leave it to CI). Each script can also
run on its own.

| Script | Suites |
| --- | --- |
| `pnpm test:factory` | `check:release` (workflow lint, release images, self-host bundle), readiness and setup commits, snapshots, container logs, keyring, login handover, revocation, the relay and runner setup `.mjs` checks, the runner's OpenCode, Codex and egress adapters, factory, orchestrator, the G3 webhook and the factory orchestration E2E |
| `pnpm test:core` | `scripts/e2e.ts --section=core`: identity, platform and sessions, backups, GitHub, approvals and browser connection |
| `pnpm test:usage` | Fairness, timeline writes, runner fairness (`runner-e2e.ts fairness`) and `e2e.ts --section=usage` (usage faults and idle sandboxes) |
| `pnpm test:resume` | Web staging, item feed, the web Vitest suite and `e2e.ts --section=resume` (turn resumption) |

## What a change runs

`scripts/ci-groups.json` is the map. Each group lists the paths it covers and the checks it runs, and
each group (or each shard of one) is one job. `scripts/ci-heavy.mjs select` reads the changed files
against the merge base (the pull request's base, or `main` for a branch) and picks the groups:

- a file that a group lists runs that group;
- a core file (the package and workspace files, the lockfile, `server/package.json`, `server/tsconfig.json`,
  `runner/package.json`, `server/src/contract.ts` and `server/src/contract/**`, the two CI workflows,
  `scripts/ci-heavy.mjs` and `scripts/ci-groups.json`) runs every group;
- documentation (`docs/**`, any `*.md`, `LICENSE`, `NOTICE.md`) runs nothing, and neither does a file no
  group lists;
- the nightly run and a dispatch with `full` run every group.

While a PR changes a core file, each update runs every heavy group.

In the Actions UI each job shows a readable title (for example "Factory 1 of 4" for `factory/1`, "Runner:
service and lifecycle" for `runner-docker/runner`); the titles live in `TITLES` in `scripts/ci-heavy.mjs`. Run a
job locally with `node scripts/ci-heavy.mjs run <group>[/<shard>]`; it runs each check from `server/` with the
server's tsx on `PATH`, after fetching Windlass's release and building any agent image the job needs.

The Docker groups load the sandbox images from the Actions cache. The `images` job builds the base and
screenshots images once per run, with `docker buildx` and the GHA cache, so an unchanged Dockerfile builds
nothing. Each agent's image (`claude`, `opencode`, `codex`, and their `-shots` variants) is built on base or
screenshots inside the job that needs it (`sandbox/harness/build.sh`). The runners are `ubuntu-24.04` (x86-64):
every image, the Windlass release and the engine have an x86-64 build.

To see what a change would run, before you push:

```sh
node scripts/ci-heavy.mjs select --base origin/main             # what a PR into main would run
node scripts/ci-heavy.mjs select --files server/src/usage.ts    # what a change to these files would run
node scripts/ci-heavy.mjs select --all                          # every job
```

## The checks by group

Names are the check ids in `scripts/ci-groups.json`; most run `scripts/<id>-check.ts`, the rest a
`*.test.ts` under `tsx --test` or the script the map names.

| Group (jobs) | Needs | Checks |
| --- | --- | --- |
| `rules` | fake sandboxes, no Docker | access, account, attachments, backup, machine-backup, connection, continue-session, harness, availability, acp-servers, agent-screenshots, paying, platform-checks, resolve-run, resolver-differential, agent-models, models, model-providers, model-plans, cli (`cli/test/`: token, connect, connect-codex and connect-machine), plan-relay, stored-data, network, session-network, repository, repo-setup (readiness), setup-commit-git, review, reviewer-task, runner-control, runner-protocol, runner-signin, secrets, setup, environment, git-config, untrusted, sources, api-input, session-pages, mcp-tools, session-title, usage, billing, billing-prices, cost, usage-summary, verified, web-files, github, codehost, codehost-ref, codehost-branch, gitlab-protocol, gitlab-connect, daytona-provider, e2b-provider, e2b-snapshot, shot, sizing, model-relay-route, start-times, install-script, runner-wizard, pay-with, workflow-lint (`ci-heavy.yml`) |
| `actors` | a fake-sandbox server | idempotency, kept-sandbox, signin, platform-login, connection-e2e, http-limits, mcp-server |
| `machines/protocol`, `machines/machines` | a fake-sandbox server and fake runners | runner-e2e (split by `RUNNER_E2E_ONLY`); frame-auth, machine and runner-socket-probe in `machines` |
| `factory/1` … `factory/4`, `factory/orchestration` | a fake-sandbox server | factory-e2e split by `FACTORY_ONLY` prefixes; the orchestration shard also runs factory-check and orchestrator-check |
| `webhook` | a fake-sandbox server, the GitHub stand-in | webhook (`webhook-check.ts`), every section |
| `gitlab`, `linear`, `jira`, `slack`, `hooks`, `schedules` | a fake-sandbox server and each service's stand-in | gitlab-intake (`gitlab-check.ts intake webhook refuse untrusted`); linear-protocol and linear; jira; slack-blocks and slack; hooks (`inbound-hook-check.ts`); schedule-cron and schedules |
| `export` | a fake-sandbox server | export-coverage, export-tables, export-run, machine-orphans, export-e2e, import-hold, import-restore, import-rows, import-roundtrip, import-partial, import-hold-e2e |
| `sandbox-docker/1`, `/2`, `/mcp` | base image (shard 1 also `:shots`) | sandbox-check in two shards by `WLP_CHECK_SECTIONS`, verified `--docker`; e2b-provider-test, e2b-snapshot and sizing on Docker; mcp, model-relay-docker (also `--hosted-keys`), windlass-key-docker, github `--docker` |
| `shots-docker` | screenshots image (`:shots`) | shot `--docker`, browser-hello `--docker`, attachments `--docker` |
| `agent-shots-docker` | each agent's screenshots image | agent-shot `--docker`: `wlp-shot` in a hosted session container of each agent's image |
| `e2e-docker/actors`, `/snapshots` | base image | `e2e.ts` with `WLP_SANDBOX=docker`, and with `--snapshots-only` |
| `runner-docker/runner` | base image; builds its own runner and Claude images | runner-check `--service-only` (service, sandbox lifecycle and packaged runner) |
| `runner-docker/outages` | base image | runner-check `--outages-only` (the five-minute outage and two-minute sleep are wall time) |
| `runner-docker/suites` | base, screenshots and OpenCode images, full git history | runner-check `--profiles-only`, `--harness-only`, `--sizing-only`, `--snapshots-only`, `--screenshots-only`; opencode-docker |
| `runner-docker/harness` | base and Claude images | claude-relay-docker, runner-egress-live, `runner-e2e.ts egress`, machine-backup `--docker=claude` |
| `codex-docker` | base and Codex images | codex-docker: the relay, sign-in and mode, and that Codex loads nothing from a repository's `.codex/`, with a scripted model |

These stay local, never on CI:

| Needs | Checks |
| --- | --- |
| The Claude, Codex and OpenCode images (`sandbox/harness/build.sh`) | backup-check `--agents-docker` (a real ACP turn with no network, the real pack and restore scripts, and `session/resume` in a new container; no bucket, no sign-in); machine-backup `--docker` (all three agents through the runner's real Docker transfer) |
| An E2B account | e2b-check, e2b-hardening-check (nobody in the sandbox can become root: [Operating](operating.md#what-e2b-adds-to-the-template-and-why-the-platform-takes-it-away)), model-relay-e2b, e2b-snapshot `--live`, e2b-backup-check, e2b-template (except `--print`), e2b-cleanup |
| A real bucket | backup-check `--bucket` |
| A real engine and its admin token | connection-check's `cluster` section, runner-socket-probe with `WLP_CHECK_ENGINE` |
| A running self-hosted stack | selfhost-csp, selfhost-ingress (with cloudflared), selfhost-load: the loopback demo stack of `deploy/selfhost` |

The account check compares against Windlass's own source when `WLP_WINDLASS_SOURCE` points at a
checkout; on CI that comparison is skipped and the rest runs.

## For agents

1. Follow the root [AGENTS.md](../AGENTS.md) and the guide in the area being changed. `node scripts/agents-docs-check.ts` validates their file references and command targets. Run the typecheck first, then the affected check files or cases
   one at a time. Full suites run in CI.
2. Push a `wip/<name>` branch to run CI's typecheck, web build and secret scan, plus the path-selected
   heavy checks. The heavy plan summary names the groups and files that selected them.
3. Read the branch results with `gh run list -b wip/<name>`. Use `gh run view <id> --log-failed`
   for the failing job's output.
4. **Force a full run** when a change reaches further than its paths say (a new shared helper, say):
   `gh workflow run ci-heavy.yml --ref wip/<name> -f full=true`. The nightly run on `main` is a full run
   already; a push to `main` runs no heavy checks. On a branch stacked on another, `-f base=<parent branch or commit>` chooses
   by the changes since that parent rather than since `main`.

When you add a check, put it in a group of `scripts/ci-groups.json`, with the paths it covers, and add it to
the table above.
