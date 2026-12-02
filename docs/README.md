# Developer and operator docs

These files are for people who run, self-host or work on Windlass Platform. People who use the product
read the user docs instead: they live in [`web/src/docs/content/`](../web/src/docs/content/) and are served
at `/docs`, for example at <https://usewindlass.com/docs>.

| File | What it covers |
|---|---|
| [architecture.md](architecture.md) | The actors and how a turn runs; a message sent twice; sleep, shutdown, start times and idle sandboxes; ChatGPT sign-ins and access tokens; the users' models and how a run is decided; the sandbox profiles; the copy of the agent's memory; how sandbox time is counted |
| [github-and-repositories.md](github-and-repositories.md) | The GitHub connection, its tokens and the agent's publish tools; a repository's setup command, checks, prepared environment, network, secrets and MCP servers; the "What was verified" section of a pull request; the repository page; account settings |
| [work-items.md](work-items.md) | The Factory: turning it on, Linear intake and schedules, how a work item runs, verdicts, waits and budgets, feature orchestration, untrusted text, the second review, the items API and MCP, webhooks and screenshots |
| [machines.md](machines.md) | Users' own machines: pairing, what the runner does and cannot do, the link and its failures, Claude Code, Codex, OpenCode and their credential relays, building the runner |
| [codex.md](codex.md) | Codex: what pays for it, its one mode, the platform's tools over MCP, and why a repository's `.codex/` and Codex's own config are not loaded |
| [model-relay.md](model-relay.md) | The model relay: Settings keys in Windlass, where it runs on each provider, the placeholder, refresh, limits, the rollout and why it fails closed, and hosted ACP agents |
| [operating.md](operating.md) | Running a deployment: several servers on one engine, Rivet Cloud, public HTTP rate limits, E2B, Daytona, recovering a platform login, registering the GitHub App, the bucket |
| [self-hosting.md](self-hosting.md) | Self-hosting from a published platform release, with no checkout and nothing built on the host |
| [billing.md](billing.md) | Plans and billing: Free and Pro, hosted minutes, the spend cap, grace and downgrade; turning on Dodo Payments (what to create in its dashboard, the webhook, the env) |
| [configuration.md](configuration.md) | Every environment variable, grouped, with defaults and how bad values are reported |
| [development.md](development.md) | Running from a checkout, the repository layout, running checks locally, and the public pages' build |
| [testing.md](testing.md) | CI and CI heavy: what each workflow runs, how a change selects heavy groups, every check by group, and the checks that stay local |
| [releases.md](releases.md) | Cutting and verifying runner image releases, platform (self-host) releases and the CLI |
| [known-limitations.md](known-limitations.md) | What the platform does not do, or does only in part, and why |

The Docker Compose kit that [self-hosting.md](self-hosting.md) is made from has the operator's guide:
[`deploy/selfhost/README.md`](../deploy/selfhost/README.md).
How to contribute is in [CONTRIBUTING.md](../CONTRIBUTING.md), and how to report a vulnerability in
[SECURITY.md](../SECURITY.md).

## Where a new fact goes

- Something a user sees or does: the user docs page for it, in `web/src/docs/content/`.
- How it works, how to run it, or a setting: the file above that covers it. Add a section rather than a new
  file, and a variable to [configuration.md](configuration.md) as well.
- The top-level README stays short: what the project is, how to try it, and links here.
