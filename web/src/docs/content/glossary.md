### Acceptance criteria
Lines a work item's agent is given, which the verdict lists for you to check. No machine checks them.

### Access token
The short-lived ChatGPT token that authorizes a Windlass turn’s model requests. With the model relay it stays outside the sandbox. Each token lasts about an hour from issue. The platform replaces it during a long turn. The sign-in stays on the platform.

### Agent
A coding agent working on one task, with its own conversation and sandbox. Each has its own page, at `/agents/<id>`. Also called a session.

### Budget
What a work item may spend before it asks you for more: dollars of turns an API key pays for, and on this platform its hosted sandbox time. Turns on your Claude or ChatGPT plan don't count; the item's turn and time limits hold them. Used up, the item pauses and keeps its work. See [When the budget is used](/docs/factory#when-the-budget-is-used).

### Checks
Commands you set for a repository. Windlass runs them before it calls a turn done, and sends the agent back with what fails.

### Claude Code
Anthropic's coding agent. It runs on your machine with its sign-in or a configured key, or on Hosted with your Anthropic key.

### Credential relay
The container on your machine that holds an agent's login and forwards the agent's model requests with it, so the login is never inside the agent's container.

### Docker, hardened
The Docker profile, in which commands run directly in the container, with network, under Docker's default seccomp and AppArmor profiles. Its ID is `docker-hardened`.

### Effort
How hard the model reasons. The levels come from the model.

### Factory
The page that lists your work items, and the pipeline that carries them from a task to a pull request.

### Feature
An orchestrated work item: a planner can split it into subtasks, and their work lands on one feature branch per repository.

### GitHub App
The Windlass App you install on your GitHub accounts. The platform acts as its installation to clone, push and open pull requests.

### Harness
Which agent runs: Windlass, Claude Code, OpenCode or Codex.

### Machine
A computer of yours with Docker, paired with your account, where agents can run.

### MCP server
A program that gives an agent more tools. You can add your own in **Settings**. A repository can name its own, and the agent asks before it starts one.

### Mode
What the agent may do without asking you: for Windlass, **Ask** or **Full**; for Claude Code, OpenCode and Codex, their own modes.

### OpenCode
An open-source coding agent. It runs on your machine with its configured providers, or on Hosted with a supported provider key from Settings.

### Pairing code
The `XXXX-XXXX` code the runner prints, which you enter on the Machines page to pair the machine. It lasts ten minutes.

### Network mode
What the agents' commands on one of your machines can reach: `restricted`, `open` or `none`. Set with the runner's `--egress`.

### Planner
The agent that writes a feature's plan. It reads but cannot write, edit or run commands.

### Profile
A kind of sandbox, with what isolates it and what it allows.

### Runner
The program that runs on your machine, in the `windlass-runner` container. It connects out to the platform and makes the sandboxes there.

### Sandbox
Where an agent's files live and its commands run: a container or a microVM of its own.

### Sandbox time
The time your sandboxes on this platform run. You have a daily allowance.

### Second review
A second agent that reviews a work item's pushed commit against the task, where the platform offers it.

### Secret
A value you save for a repository or your account, given to the setup command, MCP servers or the agent's commands as an environment variable.

### Setup command
A command that runs once when a repository's workspace is created, before the agent starts.

### Subtask
One part of a feature's plan. It runs as a work item of its own, under the feature.

### Steer
A message you send to an agent while it works. It reads it after its current step.

### Turn
One run of the agent, from your prompt to its answer.

### Verdict
What a handed-over work item's evidence says: CI, your checks and what was seen in the changes. It never rests on the agent's words.

### Windlass
The coding agent the platform runs, and the platform itself.

### windlass/verified
The GitHub check run that publishes a Factory verdict for one commit. Its details link opens the evidence for the item's owner.

### Work item
A task that an agent carries on its own from your words to a pull request.
