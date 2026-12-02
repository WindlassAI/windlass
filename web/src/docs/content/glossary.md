### Acceptance criteria
Lines a work item's agent is given, which the verdict lists for you to check. No machine checks them.

### Access token
The short-lived ChatGPT token that authorizes a Windlass turn’s model requests. It stays in the model relay, outside the sandbox. Each token lasts about an hour from issue. The platform replaces it during a long turn. The sign-in stays on the platform.

### Agent
A coding agent working on one task, with its own conversation and sandbox. Each has its own page, at `/agents/<id>`. Also called a session.

### Budget
What a work item may spend before it asks you for more: dollars of turns an API key pays for, and on this platform its hosted sandbox time. Turns on your Claude or ChatGPT plan don't count; the item's turn and time limits hold them. Used up, the item pauses and keeps its work. See [When the budget is used](/docs/factory#when-the-budget-is-used).

### Checks
Commands you set for a repository. Windlass runs them before it calls a turn done, and sends the agent back with what fails.

### Claude Code
Anthropic's coding agent. It runs hosted and on your machines, on your Claude plan or your Anthropic key as **Pay with** says, or on a machine with a login kept there.

### Codex
OpenAI's coding agent. It runs hosted and on your machines, on your ChatGPT plan or your OpenAI key as **Pay with** says, or on a machine with a login kept there.

### Connections
The page where you connect a Claude or ChatGPT plan and add API keys, and see what pays for each agent, hosted and on each machine.

### Credential relay
A container on your machine that holds an agent's login, or a plan's token for one turn, and forwards the agent's model requests with it, so neither is ever inside the agent's container.

### Docker, hardened
The profile every machine runs, and Hosted on a deployment that makes its own containers: commands run directly in the container, as a non-root user, under Docker's default seccomp and AppArmor profiles. Its ID is `docker-hardened`.

### Done without a change
How a work item ends when its agent found the task needed no change and you chose **Accept: no change needed**.

### Effort
How hard the model reasons. The levels come from the model.

### Factory
The home page, which holds your agents and your work items, and the pipeline that carries them from a task to a pull request.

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

### Network mode
What the agents' commands on one of your machines can reach: `restricted`, `open` or `none`. Set with the runner's `--egress`.

### OpenCode
An open-source coding agent. It runs hosted on your OpenAI, Anthropic, Google or OpenRouter key, and on your machines also with the providers signed in there.

### Pairing code
The `XXXX-XXXX` code the runner prints, which you enter on the Machines page to pair the machine. It lasts ten minutes.

### Pay with
The choice on **Connections**, per agent and plan, of whether a plan or a key pays for its turns, and what a turn does when the plan reaches its limit.

### Plan first
The default way a work item runs: a planner files a plan, you approve it, then one implementer or several subtasks follow it. **Quick** skips the plan.

### Planner
The agent that writes a feature's plan. It reads but cannot write, edit or run commands.

### Profile
A kind of sandbox, with what isolates it and what it allows. Each place has one, so it is never a choice.

### Runner
The program that runs on your machine, in the `windlass-runner` container. It connects out to the platform and makes the sandboxes there.

### Sandbox
Where an agent's files live and its commands run: a container or a microVM of its own.

### Sandbox time
The time your sandboxes on this platform run. You have a daily allowance, and where the platform has plans, hosted minutes a month.

### Second review
A second agent that reviews a work item's pushed commit against the task, where the platform offers it.

### Secret
A value you save for a repository or your account, given to the setup command, your checks, MCP servers and the agent's commands as an environment variable.

### Setup command
A command that runs once when a repository's workspace is created, before the agent starts.

### Steer
A message you send to an agent while it works. It reads it after its current step.

### Subtask
One piece of a feature's plan. It runs as a work item of its own, under the feature.

### Turn
One run of the agent, from your prompt to its answer.

### Validated environment
A repository's prepared sandbox at one place, where setup and every saved check passed. New sessions there start from it, with setup already done.

### Verdict
What a handed-over work item's evidence says: CI, your checks and what was seen in the changes. It never rests on the agent's words.

### Windlass
The coding agent the platform runs, and the platform itself.

### windlass/verified
The GitHub check run that publishes a Factory verdict for one commit. Its details link opens the evidence for the item's owner.

### Work item
A task that an agent carries on its own from your words to a pull request.
