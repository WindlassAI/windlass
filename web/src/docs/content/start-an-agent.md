## The start composer

You start an agent from the field at the top of the **Factory**, the home page, with **Agent** chosen above it. With a repository chosen in the rail, the field launches on that repository. The prompt comes first. Type what the agent should do in **What should an agent do?**, then adjust the choices under the field if you need to.

- Press <kbd>Enter</kbd> or choose **Launch** to create the agent and send the prompt.
- Press <kbd>Shift</kbd>+<kbd>Enter</kbd> for a new line.
- Choose **Create without sending it**, or press <kbd>Alt</kbd>+<kbd>Enter</kbd>, to create the agent and send nothing yet. With an empty field the link reads **Create without a prompt**.

You do not name the agent. The platform names it from its first prompt. You can rename it later from the list of agents.

A prompt can be up to 20,000 characters long. Over that, the field says how many characters you are over the limit.

The choices are one line under the field, in this order:

- **+**: the repository's setup command and secrets, once a repository is chosen.
- **agent**: the agent's logo, its name and model, and the effort as small bars, for example **Windlass gpt-6.1-sol**. Its menu holds the models and the effort.
- **where**: where it runs and the repository at its branch, for example **Hosted · harbor / main**. Its menu holds the place, the sandbox, the repository and the branch.
- **Options** (the sliders icon): the mode, and what the sandbox lets the agent's commands do.
- The **lock**: hover or focus it to read what the sandbox lets the agent's commands do. It turns into a warning sign when something is open, for example the network.
- **Launch**, with its menu.

On a phone the line keeps the logos, the repository's name and the icons, and each menu opens as a sheet. Press <kbd>Escape</kbd> to close an open menu.

## Choose the repository

The repository is the last row of the **where** menu, with its branch, for example `you/project` **at main**. Choose it to open the list.

- **Choose from GitHub** lists the repositories your GitHub connection covers. Type in **Search your repositories** to filter them, then pick a branch. The default branch is chosen for you.
- **Paste an address** takes a repository's https address, for example `https://github.com/you/project.git`.
- **No repository** starts the agent in an empty repository.

The repository is cloned at that branch when the sandbox is created. The work can come back as a pull request.

A repository marked **read only** is one you can read on GitHub but not push to. The agent can work on it, but no pull request can be opened.

> **Tip** Not seeing a repository? Under the list, **Not listed? Give the app access at GitHub:** links to each account's installation. Add the repository there, then reload the list.

## Choose where it runs

The **where** menu lists **Hosted** and, once you have paired one, your machines. It starts at the repository or account default, falling back to Hosted.

- **This platform**: a sandbox the platform makes and controls. It counts against your daily sandbox time.
- **A machine of yours**: the runner on that machine makes the sandbox. Turns use the runner’s slots and take no hosted sandbox time.

A machine that cannot be used now is listed under **Listed, but not usable now**, with the reason. For example, its runner may be too old, or it may not have connected yet. See [Use your own machine](/docs/machines).

## Choose the agent and model

The **agent** control shows the agent's logo, its name, the model and the effort as bars, for example **Windlass gpt-6.1-sol**.

### The agent

There are four agents, each shown by its own logo. The row of logos at the top of the **agent** menu switches to another agent the place offers in one press, on that agent's default model.

- **Windlass** runs everywhere.
- **Claude Code** uses your Claude plan or your Anthropic Settings key, as **Connections → Pay with** says, hosted and on a machine.
- **OpenCode** uses your saved OpenAI, Anthropic, Google or OpenRouter keys on hosted. On a machine it uses the providers signed in there, and your keys for the rest.
- **Codex** uses your ChatGPT plan or your OpenAI Settings key, as **Connections → Pay with** says, hosted and on a machine.

The agent menu explains what to connect for a disabled agent. The platform runs the repository’s matching saved checks after either agent changes files. The **agent** menu groups the models under each agent's name, with its sign-in state. An agent offered only on another machine of yours says "choose that machine first". For OpenCode on a machine, **Sign-in command** shows the command that signs it in there.

Claude Code runs a repository’s own hooks and its bundled skills, except in reviews and in a session that holds an MCP server of yours set to ask first.

On machines with the updated runner, Claude Code reads the repository’s `CLAUDE.md` and `.claude/` settings, skills, commands and hooks, and has its bundled skills, such as `/simplify` and `/code-review`. A repository’s hooks run in the sandbox as the agent’s commands do, in work items too. A review runs none: a hook on the builder’s branch would be the builder’s code deciding what its reviewer runs or files. A hook can also answer Claude Code’s permission questions, so a session that has one of your MCP servers set to ask first runs none either. Three things stay off. Dynamic workflows run in the background, and a turn’s process ends with the turn. Skills and plugins from your Claude.ai account are not synced, because your Claude sign-in never enters the sandbox. The built-in tools for code-review findings and loop wakeups are disabled: a session has nowhere to show the first, and nothing would fire the second. Claude uses shorter tool descriptions and keeps the platform tools and their usual approvals. A machine with an older runner runs no hooks and has no bundled skills.

See [Agents on your machine](/docs/machines#agents-on-your-machine) to set them up.

### The model

**Model** lists the models you can choose. The default one is marked **default**. For Windlass, these are the models of your ChatGPT plan, as the platform read them for your account. For Claude Code, OpenCode and Codex, the agent reports its models when a hosted session starts. A machine runner can report its catalog before launch. Until a catalog is available the menu offers the agent's default model. With many models, type in **Filter models…** to find one. You can change the model with any later prompt.

### The effort

**Effort** sets how hard the model reasons. It is the last group of the **agent** menu, under the models, shown when the chosen model has levels: choose **default**, or one of the levels the chosen model offers. The **agent** control shows it as bars. The levels come from your plan, so they differ between models.

## Choose the mode

The mode sets what the agent may do without asking you. **Options**, the sliders icon, lists the modes of the agent you chose. A dot on it warns of a mode that runs commands without asking.

### Windlass modes

Windlass has two modes. **Full** is the default.

| Mode | What it does |
| --- | --- |
| **Ask** | Ask before writes, commands, network access and MCP calls. |
| **Full** | Run commands directly in the sandbox, without asking. |

### Claude Code modes

| Mode | What it does |
| --- | --- |
| **Manual** | Ask before using tools. |
| **Accept edits** | Allow file edits. |
| **Plan** | Plan the work before editing. |
| **Auto** | Automatically assess tool permissions. This is the default. |
| **Bypass permissions** | Run tools without permission prompts. |

Once the machine reports Claude Code's own list of modes, **Options** shows that list instead.

### OpenCode modes

OpenCode sessions start in **full**, which runs and edits without asking; **build** asks.

**Full** is the default, as the other agents’ default modes are. Choose **build** to have OpenCode ask you before it runs a command, edits a file or works outside the workspace, or **plan**, which allows no edits. The asking is OpenCode’s own setting, and its commands could change it: the sandbox holds what OpenCode does, not the question. A machine with an older runner lists **build** and **plan** only, and OpenCode starts in **build** there.

### Codex modes

Codex has one mode, **Container access**: its commands run directly in the sandbox, and Codex asks for nothing. See [Codex](/docs/runner#codex).

**Plan mode** is a separate choice in the session's composer, beside the effort and the model. With **Plan mode · on**, the next prompt asks Codex for a plan and it changes nothing. Set it back to **off** to have it do the work. It applies to a prompt that starts a turn, not to a message that steers a running one, and it can't be changed while a turn runs. It is not the work items' **Plan first**.

> **Careful** **Full** and **Bypass permissions** let the agent run commands without asking. Use them in a sandbox you trust with the repository and its secrets.

## Choose the sandbox

The sandbox sets where the agent's files live and its commands run. Choose the place in the **where** menu. Each place has one sandbox, where every agent's commands run directly. The menu says:

- whether commands can reach the network;
- whether commands can read the session's access token. Your ChatGPT sign-in itself is never in the sandbox. Hosted Claude Code, Codex and OpenCode receive a per-turn relay placeholder. In an OpenCode session on your own machine, commands can use the machine's login through the session's model relay, but cannot read it. A plan's token stays in its turn's relay on the machine.

The **lock** in the line, and the foot of **Options**, say the chosen sandbox's facts in full. For Claude Code and OpenCode, they show the mode in place of the first fact. On hosted it shows **Settings key via relay**. On a machine, for OpenCode it says **OpenCode relay** where commands have no other network, and **credentials on machine**: "Commands can use the OpenCode model relay. Provider credentials stay on the machine." For Claude Code it says **Claude relay only** where commands have no other network, and **Claude login via relay**.

The sandboxes on offer depend on the platform and on the machine. Read [Sandboxes and security](/docs/security) for what each one protects. A sandbox that cannot be used is listed under **Listed, but not usable on this deployment**, with the reason.

## Hosted sizes

Where the platform offers more than one, **Options**, the sliders icon, lists the hosted sizes for a hosted sandbox, each with its estimated price an hour:

| Size | CPUs | Memory |
| --- | --- | --- |
| Small | 1 vCPU | 1 GiB |
| Medium | 2 vCPU | 4 GiB |
| Large | 4 vCPU | 8 GiB |

A new agent starts on the repository's saved size (**Saved settings**, **Hosted size**), then your account’s saved size, then **Small**. The foot of **Options** says the size and its price. A sandbox keeps its size for its life: an agent that exists keeps the size it was launched with, and another size means a new sandbox. The daily sandbox time counts every size the same; a larger one costs more.

A sandbox that runs out of memory stops answering, and every command in it hangs. The timeline then says "The sandbox ran out of memory (942 of 977 MiB)", restarts it from its disk, and names the next size up. Large builds, type checks and test suites of a big repository need **Medium** or more.

A machine has no hosted sizes: the runner sets the memory of each slot (`--slot-memory`, see [Runner reference](/docs/runner#run-options)), and a slot that is too small runs out of memory the same way.

## Defaults

A new agent starts from saved defaults, so you rarely need to change the choices. When a choice differs from the default, its menu offers **Back to the default**.

For the hosted sandbox and Windlass model, the platform takes the first available choice in this order:

1. what you choose when you launch the agent;
2. the repository's default, in its settings;
3. your account's default, in **Settings**;
4. the platform's own default.

For **where it runs**, a choice in the composer wins. Otherwise Windlass uses the repository default, then the account default, then Hosted. If that machine is unpaired or cannot make a sandbox, the composer explains which choice it skipped.

See [Where each choice lives](/docs/settings#where-each-choice-lives) to save defaults.
