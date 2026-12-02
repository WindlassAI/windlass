# Codex

Codex runs hosted and on a user's machine, from its own image (`sandbox/harness/codex/`: codex-acp 2.9.0 and Codex
0.171.0). Its turns pay through Connections → Pay with: the ChatGPT plan (connected with
`npx @windlassai/cli connect codex`) through a plan relay, or the OpenAI Settings key through the platform's relay
([model-relay.md](model-relay.md#hosted-acp-agents), [machines.md](machines.md#plans-on-this-machine)). On a machine,
a Codex login kept there wins over Pay with: `windlass-runner login codex`, offered by the setup wizard and run by
`npx @windlassai/cli connect codex --this-machine` ([machines.md](machines.md#codexs-own-login-on-this-machine)).
With nothing to pay, a machine's turn is refused with "Nothing can pay for Codex on “nas” yet. Connect a plan or add
a key on Connections, or run windlass-runner login codex there." The session never holds the plan's token, the key
or the kept login: it gets a placeholder for its turn's relay. The plan's token reaches only that turn's plan relay
(on a machine, the one there).

Codex runs in one mode, **Container access** (`agent-full-access`): commands run as `agent` directly in the session's
sandbox, under the place's network setting, and Codex asks for nothing. Its own sandbox is off, as nothing confines any agent's
commands inside the container. Auto review is not offered: `requirements.toml` makes a turn that asks for it fail. The runner starts each
Codex container in that mode (`INITIAL_AGENT_MODE`), and a turn in which Codex reports another mode is stopped.

The **Plan mode** control selects the collaboration mode independently (`planMode` on the prompt). It is not the work items’ Plan first.

## Work items

A Codex builder runs Quick items and Plan-first subtasks in Container access. Codex asks for nothing, and a request
that still arrives is allowed once, as for the other agents. The platform runs the repository's saved checks after its
prompt, directly in the container ([work-items.md](work-items.md)).

Tokens count by what pays (`paidPerToken` in `server/src/sandbox/harnesses.ts`): a Settings key's turn counts against the item's budget, and a turn the ChatGPT plan pays is shown, not counted. codex-acp 2.9.0 returns the turn's `usage` in its `session/prompt` answer (the sum of each Responses request's usage). A turn on a login kept on the machine counts by the method the item was filed with: the machine's listing gives it (`method`: "chatgpt" or "api-key"), and the item keeps it (`ItemAgent.signIn`, the session's `origin.signIn`).

The platform's tools (`report`, `ask_person`, `request_secret`, `push`, `fetch_base`, and `publish` in a person's session) reach Codex over MCP as for the other agents; a planner gets `file_plan`, a reviewer `file_review` once per turn, and a repo setup session its filing tools. An approval hands the item to its person, who merges. See [The second review](work-items.md#the-second-review). codex-acp takes a `"type": "acp"` server itself, but serves it on a random loopback port, and Codex starts an MCP server only if `requirements.toml` allows its exact URL. So the image runs `wlp-acp-mcp` (`sandbox/harness/shared/`) in front of codex-acp, on `127.0.0.1:17895`, which `requirements.toml` allows as `windlass_platform` and nothing else. It says so in its `initialize` answer (`_meta["windlass-platform/acpMcp"]`). An image without it gets no server, and the timeline says the turn has no `report` or `ask_person`. If another process holds the port first, the session gets no server. `DISABLE_MCP_CONFIG_FILTERING` keeps codex-acp from dropping the server when a repository's `.codex/` names one the same. The endpoint is outside Codex's sandbox, in the launcher's process: a root-owned script, started with fixed arguments, that forwards each request on the platform's ACP connection. Its bearer token stays in memory. Codex calls them without asking. codex-acp hands Codex the server as a URL and headers only, so Codex would give a call 300 s; `wlp-codex-app-server` sets the server's `tool_timeout_sec` to an hour, since a publish waits for the person. A command can connect to it, as with the other agents, if it can read the token from a process's memory.

`scripts/runner-codex-check.ts` checks the mode and an item's turn, and `scripts/codex-docker-check.mjs` the relay, sign-in, mode and what Codex loads from a repository's `.codex/` against a local image. CI runs the Codex Docker check in the `codex-docker` group.

## A repository's `.codex/`

codex-acp 2.9.0 marks the session's workspace as a trusted project. Codex 0.171 loads a trusted project's `.codex/`: `config.toml`, `hooks.json` and `rules/*.rules`. MCP servers, hooks and commands allowed by a rule run outside Codex's sandbox. A cloned repository's contents are untrusted, so the image's `wlp-codex-app-server` (between codex-acp and `codex app-server`) removes that trust setting. The workspace has no trust decision, and Codex ignores its `.codex/`. It also refuses codex-acp's writes to Codex's own config, the only way to trust a hook.

A repository's settings could do no more than the agent's commands in Container access. They are still ignored: the image is the same, the platform chooses the model and the modes itself, and an MCP server or hook from a repository would start without anyone asking for it.

A `.codex/` written during a session stays unloaded as long as nothing trusts the workspace, and only Codex's user config could (see [Codex's own config](#codexs-own-config-codex_home)). A repository's setup command and Codex's commands can, and Codex reads config afresh for each session and still ignores it.

A repository's `.codex/` cannot:

- start an MCP server (`mcp_servers`). `requirements.toml` also allows only the platform's server, by its URL, so Codex starts no other MCP server from any config, including one a skill names. The list takes a server only by its exact name with its exact address, or its command and every argument. A person's own servers (Settings) set to run without asking are named after the image's text for each turn, as root, and declared in `session/new` ([MCP servers of the user's own](github-and-repositories.md#mcp-servers-of-the-users-own)); Codex asks about nothing in Container access, so one set to be asked about is left out. A `windlass_platform` entry there does not replace the platform's;
- run a hook (`[hooks]` in `config.toml`, or `hooks.json`). `requirements.toml` also lets only managed hooks run, and the image has none;
- run a command outside the sandbox with an exec policy rule (`decision = "allow"` in `rules/*.rules`);
- widen the sandbox with `sandbox_mode`, `approval_policy`, `approvals_reviewer`, `sandbox_workspace_write` (`writable_roots`, `network_access`), `default_permissions` or `[permissions]` profiles;
- set the environment of commands (`shell_environment_policy`);
- send model requests elsewhere or run a command after a turn with `model_provider`, `model_providers`, `openai_base_url`, `chatgpt_base_url`, `notify`, `profile`, `profiles`, `otel` or the `experimental_realtime_*` base URLs. Codex 0.171 drops these from every project config anyway;
- set any other key: features, agent roles, `experimental_*` settings, instruction files and the rest.

Codex still reads the repository's `AGENTS.md` and its skills (`.agents/skills`, `.codex/skills`). They are instructions to the model, and whatever they ask for runs in the same sandbox under the same refusals.

## Codex's own config (`CODEX_HOME`)

Besides a project's `.codex/`, Codex 0.171 loads a user layer from `CODEX_HOME` every turn: `config.toml`, `rules/*.rules`, `hooks.json`, `AGENTS.md` and `.env`. A user `config.toml` can trust the workspace (`[projects."/workspace"] trust_level = "trusted"`), which loads its `.codex/` after all. It can also set `notify`, which runs outside the sandbox after each turn, or `otel` exporters, which send the session's events elsewhere. A rule with `decision = "allow"` runs a command outside the sandbox, and `.env` sets the environment of Codex and of every command.

A repository's setup command runs as `agent`, before the session's turns, and Codex's commands run as `agent` too. Neither can write that layer. `CODEX_HOME` is `/opt/wlp-codex/home`, a directory owned by root and outside `/home/agent`, where `agent` could rename a directory away and make its own. Only what Codex writes belongs to `agent`:

- `sqlite/` (`CODEX_SQLITE_HOME`): Codex's state, logs, goals, queue, memories and thread history databases;
- `sessions/` and `archived_sessions/`: the rollout of each thread;
- `skills/`: the skills bundled with Codex, unpacked into `skills/.system` at start;
- `tmp/`, `.tmp/` and `thread-writer-locks/`: temporary files, the helper links Codex puts first on `PATH`, plugin staging and locks;
- `shell_snapshots/`, `log/` and `cache/`: created in advance, unused with this configuration;
- `installation_id` and `.sandbox_migration`: two files Codex opens for writing. The installation ID is the same for every session of the image.

Skills written to `skills/` are instructions to the model, like a repository's. `wlp-codex-app-server` refuses to start Codex if `CODEX_HOME` is writable by its user, or holds any of the user layer's files. It also sets `CODEX_HOME` and `CODEX_SQLITE_HOME` itself.

Codex's shell snapshot would run the agent's login shell at each session start, and with it `~/.bash_profile` or `~/.profile`. `requirements.toml` turns it off. A repository's setup command can still write the agent's shell startup files, since `/home/agent` belongs to `agent`; Codex runs each command as a login shell, so they run with it, like any command in the container.

In `restricted` egress mode the machine's proxy treats OpenAI's hosts as it treats any public host, as it does in every agent's session: a command (an app test with the person's own OpenAI key, say) can reach them, through `--egress-domains` if the runner has a list. Codex's own model requests go through its session's relay. Credentials are safe regardless, because a session holds only a placeholder for its turn's relay and never the plan's token or the key.
