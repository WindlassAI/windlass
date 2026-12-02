## The start composer

You start an agent from the field at the top of the **Factory**, the home page, with **Agent** chosen above it. With a repository chosen in the rail, the field launches on that repository. The prompt comes first. Type what the agent should do in **What should an agent do?**, then adjust the choices under the field if you need to.

- Press <kbd>Enter</kbd> or choose **Launch** to create the agent and send the prompt.
- Press <kbd>Shift</kbd>+<kbd>Enter</kbd> for a new line.
- Choose **Create without sending it**, or press <kbd>Alt</kbd>+<kbd>Enter</kbd>, to create the agent and send nothing yet. With an empty field the link reads **Create without a prompt**.

You do not name the agent. The platform names it from its first prompt. You can rename it later from the list of agents.

A prompt can be up to 20,000 characters long. Over that, the field says how many characters you are over the limit.

The choices are one line under the field, in this order:

- **+**: the repository's setup command and secrets, once a repository is chosen.
- **Model**: the agent's logo, the model and, quieter, the agent that runs it, for example **GPT-6.1 Sol Windlass**. Its menu holds the models and, under them, the agent.
- **Effort**: the effort as small bars and its level, for example **default**. It is greyed out for a model that takes none.
- **where**: where it runs and the repository at its branch, for example **Hosted · harbor / main**. Its menu holds the place, the hosted size and the repository.
- **Options** (the sliders icon): the mode.
- **Launch**, with its menu.

A dot on the model or **where** marks a choice that cannot run as it stands, or a machine that is offline: open its menu to read why.

On a phone the line keeps the logos, the repository's name and the icons, and each menu opens as a sheet. Press <kbd>Escape</kbd> to close an open menu.

## Choose the repository

The repository is the last row of the **where** menu, with its branch, for example `you/project` **at main**. Choose it to open the list.

- The list shows the repositories your GitHub connection covers, each marked **private**, **read only** or when it was last pushed. Type in **Filter repositories…** to find one, and open a repository for its branches. The default branch is chosen for you and tagged **default**.
- **Paste an address** takes a repository's https address, for example `https://github.com/you/project.git`. **Choose from GitHub** goes back to the list.
- **No repository** starts the agent in an empty repository.

The repository is cloned at that branch when the sandbox is created. The work can come back as a pull request.

A repository marked **read only** is one you can read on GitHub but not push to. The agent can work on it, but no pull request can be opened.

> **Tip** Not seeing a repository? Under the list, **Not listed? Give the app access at GitHub:** links to each account's installation. Add the repository there, then reload the list. If someone else installed the App, choose **Reconnect GitHub** to pick it up.

## Choose where it runs

The **where** menu lists **Hosted** and, once you have paired one, **My machines**. It starts at the repository or account default, falling back to Hosted.

- **Hosted**: a sandbox the platform makes and controls. It uses your daily hosted time. Where the platform has more than one size, open **Hosted** to choose one: see [Hosted sizes](#hosted-sizes).
- **A machine of yours**: the runner on that machine makes the sandbox. Turns use the runner’s slots and take no hosted time.

A machine that cannot be used now is greyed out with the reason, for example "Its runner needs an update." or "Not connected yet." See [Use your own machine](/docs/machines).

## Choose the model and agent

The **Model** control shows the agent's logo, the model and the agent, for example **GPT-6.1 Sol Windlass**. You choose the model; the agent that runs it follows from the model and from what you connected.

### The model

The menu lists every model that something you connected can run at the chosen place, grouped by vendor. Each model says which agent runs it and what pays, for example "Claude Code · your Claude plan". The first row, **Default model**, runs your saved default, or the agent's own default when nothing is saved. With many models, type in **Filter models…** to find one. A model you saved that no longer runs is shown marked **not offered now**. When no model runs, the menu says "No model runs here with what you connected." and links to **Open Connections**.

The lists come from your connections: your ChatGPT plan's models, as the platform read them for your account, and the models of each key you checked. A machine's runner reports what its agents offer there. You can change the model with a later prompt.

### The agent

Under the models, **Agent: Automatic (Windlass)** names the agent that runs the chosen model. Choose **Change** to pick another from the row of logos; an agent that cannot run the model here says why when you hover it. **Back to automatic** lets the model decide again. There are four agents:

- **Windlass** runs on your ChatGPT plan or on an OpenAI, Anthropic, Google or OpenRouter key, hosted and on a machine.
- **Claude Code** runs on your Claude plan or your Anthropic key, hosted and on a machine. On a machine it can also use a login of its own kept there.
- **OpenCode** runs on your OpenAI, Anthropic, Google or OpenRouter key on Hosted. On a machine it uses the providers signed in there, and your keys for the rest.
- **Codex** runs on your ChatGPT plan or your OpenAI key, hosted and on a machine. On a machine it can also use a login of its own kept there.

Where an agent has both a plan and a key, **Connections → Pay with** decides which pays. See [Connections](/docs/settings#connections). For an agent on a machine that pays with something of the machine's own, **What pays** or **Sign-in command** under the menu says what that is, or the command that signs it in there.

For Claude Code, OpenCode and Codex, the platform runs the repository’s saved checks when the agent ends a turn. Windlass runs them itself.

Claude Code reads the repository’s `CLAUDE.md` and `.claude/` settings, skills, commands and hooks, and has its bundled skills, such as `/simplify` and `/code-review`. A repository’s hooks run in the sandbox as the agent’s commands do, in work items too, with two exceptions:

- A review runs none: a hook on the builder’s branch would be the builder’s code deciding what its reviewer runs or files.
- A session that has one of your MCP servers set to ask first runs none, because a hook can answer Claude Code’s permission questions.

Three things stay off. Dynamic workflows run in the background, and a turn’s process ends with the turn. Skills and plugins from your Claude.ai account are not synced, because your Claude sign-in never enters the sandbox. The built-in tools for code-review findings and loop wakeups are disabled: a session has nowhere to show the first, and nothing would fire the second. A machine with an older runner runs no hooks and has no bundled skills.

See [Agents on your machine](/docs/machines#agents-on-your-machine) to set them up on a machine.

### The effort

**Effort** sets how hard the model reasons. Its menu lists **default** and the levels the chosen model offers, each with its bars. The levels come from the model, so they differ between models.

## Choose the mode

The mode sets what the agent may do without asking you. **Options**, the sliders icon, lists the modes of the agent you chose. Every agent starts in the mode that runs commands in the sandbox without asking, or, for Claude Code, decides that itself.

### Windlass modes

Windlass has two modes. **Full** is the default.

| Mode | What it does |
| --- | --- |
| **Ask** | Ask before writes, commands, network access and MCP calls. |
| **Full** | Runs commands without asking. |

### Claude Code modes

| Mode | What it does |
| --- | --- |
| **Manual** | Ask before using tools. |
| **Accept edits** | Allow file edits. |
| **Plan** | Plan the work before editing. |
| **Auto** | Automatically assess tool permissions. This is the default. |
| **Bypass permissions** | Run tools without permission prompts. |

Once a session has opened, Claude Code reports its own list of modes, and the session's composer shows that list.

### OpenCode modes

OpenCode sessions start in **full**, which runs and edits without asking; **build** asks.

**Full** is the default, as the other agents’ default modes are. Choose **build** to have OpenCode ask you before it runs a command, edits a file or works outside the workspace, or **plan**, which allows no edits. The asking is OpenCode’s own setting, and its commands could change it: the sandbox holds what OpenCode does, not the question. A machine with an older runner lists **build** and **plan** only, and OpenCode starts in **build** there.

### Codex modes

Codex has one mode, **Container access**: its commands run directly in the sandbox, and Codex asks for nothing. See [Codex](/docs/runner#codex).

**Plan mode** is a separate choice in the session's composer, beside the effort and the model. With **Plan mode · on**, the next prompt asks Codex for a plan and it changes nothing. Set it back to **off** to have it do the work. It applies to a prompt that starts a turn, not to a message that steers a running one, and it can't be changed while a turn runs. It is not the work items' **Plan first**.

> **Careful** **Full** and **Bypass permissions** let the agent run commands without asking. Use them in a sandbox you trust with the repository and its secrets.

## Choose the sandbox

The sandbox is where the agent's files live and its commands run. Each place has one: a hosted sandbox, or the sandbox a machine's runner makes. You choose it by choosing the place in the **where** menu. Every agent's commands run directly in it, with no sandbox of their own inside.

The foot of the **where** menu says in one line what commands can do there, for example "Commands run freely and can reach the internet." or "Commands run freely and reach only allowed hosts.", with **How sandboxes are isolated**. On one of your machines, what commands can reach follows the machine's [network mode](/docs/machines#network-access).

Your ChatGPT and Claude sign-ins are never in the sandbox. Where the sandbox has the model relay, commands can read only a placeholder for the turn, which makes model requests through the relay while the turn runs. Read [Sandboxes and security](/docs/security) for what each sandbox protects.

## Hosted sizes

Where the platform offers more than one, open **Hosted** in the **where** menu to choose a size. Each shows its CPUs, memory and estimated price an hour:

| Size | CPUs | Memory |
| --- | --- | --- |
| Small | 1 vCPU | 1 GiB |
| Medium | 2 vCPU | 4 GiB |
| Large | 4 vCPU | 8 GiB |

Where the platform has plans, your plan may offer only some of them. A new agent starts on the repository's saved size, then your account's saved size, then **Small**; the saved one is marked "saved for" the repository. Choosing a size moves the agent to Hosted. A sandbox keeps its size for its life: an agent that exists keeps the size it was launched with, and another size means a new sandbox. The daily hosted time counts every size the same; a larger one costs more.

A sandbox that runs out of memory stops answering, and every command in it hangs. The timeline then says, for example, "The sandbox ran out of memory (942 of 977 MiB). A larger size has more room: Medium · 2 CPU · 4 GB." and the sandbox is restarted from its disk. Large builds, type checks and test suites of a big repository need **Medium** or more.

A machine has no hosted sizes: the runner sets the memory of each slot (`--slot-memory`, see [Runner reference](/docs/runner#run-options)), and a slot that is too small runs out of memory the same way.

## Defaults

A new agent starts from saved defaults, so you rarely need to change the choices. A model or agent you changed from the default is marked with a dot on the **Model** control.

For the place, model, effort, agent and hosted size, the platform takes the first choice it finds in this order:

1. what you choose when you launch the agent;
2. the repository's **Overrides**, in its **Saved settings**;
3. your account's default: the place under **Machines → Where work runs**, the model under **Settings → Models**;
4. the platform's own default: Hosted, and the agent's default model.

The effort goes with the model it was saved with. A saved model that can no longer run is not swapped for another: the composer says so, and you pick another model. If the saved machine cannot be used, the **where** menu says why.

See [Where each choice lives](/docs/settings#where-each-choice-lives) to save defaults.
