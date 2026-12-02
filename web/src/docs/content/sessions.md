## The Factory

**Factory** is the home page, at `/`. It holds your own agents and your work items together, by what they need from you.

At the top, **Agent** and **Work item** choose what the field starts. **Agent** launches an agent you talk with turn by turn. **Work item** hands off work that comes back as a pull request ([The Factory](/docs/factory)). Your browser remembers the choice. Where the deployment offers no work items, the field only launches agents.

Your agents stand beside the work items, each tagged **Agent** with its agent's logo:

- **Needs you**: an agent that asks you something, with **Answer**.
- **In progress** (on the board, **Building**): an agent at work.
- **Recent agents**: idle agents you can continue, newest first, as one row of small cards between **Needs you** and the board. **Show all** opens every idle agent as a row, where you can rename or delete it.
- **Ended**: an agent whose last turn failed, could not run or was stopped.

Your repositories are in a rail on the left, by activity. **Pinned** comes first: hover a repository and choose the pin to keep it at the top. **Active now** holds the repositories with something running or asking, **Recent** up to five used in the last 7 days, and the rest stand under their owner. A repository not used for 14 days is quiet: each owner folds its quiet ones into one **N quiet** row, and your browser remembers which owners you opened. A repository shows a turning mark while something on it runs, and an amber dot and count when something needs you. Hover a repository for its **Saved settings**. The foot of the rail shows today's sandbox time, what is working and the sandboxes you keep, and leads to **Usage**.

**Everything** at the top of the rail shows all of it. **No repository** shows the agents launched without one, at `/?repository=none`. Choose a repository to filter the page to it, at `/?repository=<id>`. A head then shows what is in progress, what needs you, its agents, its work items and its default branch, with **Pull requests** and **Saved settings** (`/repositories/<id>/pulls` and `/repositories/<id>/settings`). Where the deployment offers [Repo setup](/docs/factory#repo-setup), the repository's setup stands under the head until it is ready, then one line, **Ready**, with its trust level and **Setup details**. The field launches on that repository.

Press <kbd>/</kbd> to search the rail (**Find a repository**), and the arrow keys to move through it. <kbd>Ctrl</kbd>+<kbd>B</kbd> (<kbd>⌘</kbd>+<kbd>B</kbd> on a Mac) hides the rail and shows it again; your browser remembers whether it is hidden. On a phone, a **repo** filter stands for the rail.

## The session page

Each agent has its own page, at `/agents/<id>`. The bar at the top shows its title and its status. When it runs on one of your machines, it also says which one.

The page has two parts. The timeline of the work takes most of it. The side panel holds the details: the session, its sandbox, its tokens or usage, and its changes.

If the agent asks you something while its tab is in the background, the tab's title starts with **(?) Needs you**.

### Statuses

| Status | Meaning |
| --- | --- |
| **idle** | Nothing is running. Send a prompt to start a turn. |
| **starting** | The sandbox is getting ready. |
| **working** | A turn is running. |
| **needs you** | A question waits for your answer. |
| **stopping** | The turn is being stopped. |
| **paused** | The turn is waiting to resume: the server restarted, or its machine went offline. |

When a turn ends, its outcome is one of **done**, **done, checks unresolved**, **failed**, **stopped**, **interrupted** or **error**.

### When the server restarts or the machine goes away

On a deployment that turns it on, a turn that is running when the platform's server restarts is **paused**, not ended. It keeps its turn number, and it resumes by itself in a few seconds, once a server is back. The timeline says **Resumed after a server restart**, with how long the turn was paused.

A turn on your machine is paused in the same way when the machine shuts down or goes to sleep. It waits for as long as the machine is away. When the machine is back, the turn resumes by itself, and the timeline says **Resumed after the machine came back**. While it waits, the chip beside the offline banner says **turn paused**.

A resumed turn goes on from the agent's own saved session. The step that was running when it paused, such as a command or a model reply, may be done again. If the agent no longer has its conversation, for example because its sandbox is new, it is given the whole task again. That is this turn's message and what you sent since, the session's first prompt, and a short account of the earlier turns rebuilt from the timeline. The account is marked as a reconstruction.

What you send while a turn is paused is **held**: the button reads **Hold**, the message shows with a **held** chip, and it goes to the agent when the turn resumes. **Stop** ends a paused turn at once, and it does not resume.

The time a turn is paused does not count toward its time limit. A resumed turn gets what is left of its limit, and at least five minutes. If the server stops three times in a row while a turn resumes, with nothing done in between, the turn is ended as **interrupted**.

A turn is **interrupted** when the server stops while it runs and it cannot be resumed. For a Windlass turn, its tokens are the ones its finished model requests reported before the cut. They count toward the turn, a work item's budget and the selected provider’s usage. For ChatGPT they also count toward your daily cap, and the timeline says how many there were. A request still under way at the cut is not counted. Other agents report their tokens only when a turn ends, so an interrupted turn of theirs counts none, and the timeline says so.

## The timeline

The timeline shows everything the agent does, live: your prompts, its reasoning (**thinking**, then **thought**), its tool calls and its answers. Each tool call shows its state, such as **running**, **done**, **failed** or **refused**.

Tool calls that finished one after another are folded into one line that says what they did, for example **Read 4 files, searched twice and ran 1 command**, with how many failed. Choose the line to see each call, and a call to see its input and output. A call that is running, asks you something, was refused or was answered stays on its own line, as do subagents and pushes.

Above the field, a status line says what is happening, for example **running `bun test` · step 3**, with a timer. If you scroll up, **Jump to latest** takes you back to the end. When you hide the side panel, the timeline stays in the middle of the page.

At the end of each turn, a summary line gives the outcome, the number of steps, the time it took and the files it changed. The tokens it used are folded behind **tokens** at the end of that line: choose it, or hover it, to see them. For Claude Code, OpenCode and Codex the line also gives how full the context is, the cost so far and what paid, for example "Included in your Claude plan" or "Paid with your Anthropic key". The side panel shows the tokens too.

You can copy a prompt, an answer (as Markdown) or a code block with the copy button beside it.

### Blocked network requests

When the sandbox's network policy refuses a request, the turn shows one **Blocked network requests** row. It counts the refused requests and lists each destination as `host:port` (a hosted E2B sandbox sees only the name, so it shows the host alone), with how many times it was refused and when last. The first three are shown; **Show N more** opens the rest. The row updates while the turn runs. A session keeps 50 destinations; requests to any beyond those are counted under the list, not named.

Each destination says what can be done about it:

- **Allow for this repository**, on a restricted E2B sandbox of a repository agent. It adds the host to the repository's network list. While a turn is running, this agent's sandbox reaches it at once; otherwise it applies from the next turn, as it does for the repository's other hosted agents. **Network list** under the row opens the list, where the host also waits under **Asked for by its agents**. The agent and the repository's scripts choose what a command looks up, so allow only a host you expect.
- **Blocked by machine *name*'s settings**, on a paired machine. Its owner allows it by adding it to `--egress-domains` when starting the runner; **How to allow** shows the flag.
- **Only the deployment's operator can allow it**, for a hosted agent with no repository.
- A short reason for what is never allowed: a **private address**, **cloud metadata**, or the **provider policy**.

The session panel's **Sandbox** section says how many requests were blocked in the current turn; **Show** scrolls to the row. A work item's page rolls up its builder's and reviewer's blocked requests in its **Network** block, and its pull request description includes a count of them. A private, single-repository pull request can also name the destinations; public and cross-repository ones show counts only.

## Send a prompt

When the agent is **idle**, type in **Tell the agent what to do** and press <kbd>Enter</kbd>, or choose **Send**. <kbd>Shift</kbd>+<kbd>Enter</kbd> makes a new line.

A finished session is not closed. Send another prompt to go on from where it stopped. There is no separate resume step.

The mode, the model and the effort sit in the field's toolbar. For Windlass, the model picker groups the models by who serves them, each group with whose credential it uses: your ChatGPT plan, a provider's Settings key, or a machine's sign-in. A Windlass session keeps its provider: start a new session to change providers. For Claude Code, OpenCode and Codex, the picker lists the models the agent offered for this session; where it offered only one, a quiet word names it instead. The effort picker beside the model sets the reasoning effort, for models that take one.

You can change the model, effort and mode before each prompt. While a turn runs, only the mode can be changed, and it **applies from the next prompt**.

A **Codex** session also has **Plan mode** in the composer, beside the effort and the model. Turned on, the next prompt asks Codex for a plan, and it changes nothing; turned off, it does the work. It is set before a prompt that starts a turn, not while one runs. It is not the work items' **Plan first**.

## Steer a running agent

While the agent works, the field says **Steer — it reads this at its next step**. Type a message and press <kbd>Enter</kbd>, or choose **Steer**. The agent reads it after its current step. Your message is marked **steer** in the timeline. The model and effort don't apply to a steer: it runs on the turn's own.

- With **Claude Code**, if the turn cannot take the message yet, it is held. It shows **Sent when this turn ends.** Choose **Take it back** to remove it.
- With **Windlass**, if the turn cannot take the message, the field says so and keeps your text: "Your message is still here."

## Answer the agent's questions

In some modes the agent asks before it acts. The question appears at the tool call in the timeline, and in a dock above the field. The usual question is **May this call run?**

Choose one of the answers it offers. With Windlass, you can also decline with a note: choose **add a note**, then say why, or what to do instead.

A question waits 10 minutes. A countdown shows **declines in** and the time left. If nobody answers in time, the platform declines for you, and the timeline says "Nobody answered … within 10 minutes, so it was declined." The agent is told, and goes on. In one of the platform's own (hosted) sandboxes, which runs and is counted while it waits, an approval waits 5 minutes: then the turn ends, the timeline says "Nobody answered … within 5 minutes, so the turn was ended and its sandbox paused.", and the sandbox pauses at once. Send a prompt to go on.

The agent asks one question at a time.

A `request_secret` entry gives the variable name, the supplied reason, the connection that made the request, and where the value would be saved. In a Claude Code, OpenCode or Codex session, any program inside the sandbox can make the request. The platform cannot tell whether third-party text prompted it. Review the reason before entering a value through the secret action.

The value is saved for the connected repository, or for your account when there is no connected repository. An account secret goes to all your agents; on a machine, only while it sends saved secrets. An existing name in either applicable store must be managed under **Secrets**. In a plain session, starting another turn without supplying the value skips that name for the rest of the session. A plain session can request at most three secrets, one per turn. Keep values out of prompts and notes.

A card above the field asks for the value. It quotes the agent’s reason as its own words and shows the platform’s notice apart from it. **Add it and continue** saves the value, and the next turn receives it in its environment. **Continue without it** tells the agent to go on without it.

## Stop

Choose **Stop**, beside the field, to stop the running turn. It shows **Stopping** while it works. The conversation and the files stay. Send a prompt to go on.

With Windlass, you can also stop a single tool call: choose **Stop this call** on it.

## The side panel

### Agent and where it runs

**Agent** gives the agent and its model, the mode, the repository with its branch, and the agents it was continued from or in. **More** adds when it was created and its id, **Last start** and, for Claude Code, OpenCode and Codex, **Models and modes it offers**.

**Last start** says how long the last turn took to reach the agent's first output, and each part of that start: making or resuming the sandbox (on your machine, with the image check, and "pulled" when the runner downloaded an image), the repository's setup, the platform's own preparation, the agent's start, opening its session, and the wait for its first output. The four turns before it get one line each. A turn that ended before any output shows what it measured.

**Where it runs** names the place, Hosted with its size and price an hour or your machine by name, whether the sandbox is running or paused, and what its commands can reach on the network and read. On one of your machines, the network follows the machine's [network mode](/docs/machines#network-access). **How it's isolated** lists the layers that isolate it, and says when the session started from a validated environment.

### Usage

For Windlass, **Usage** shows the tokens in and out. **Token details** counts input, cached, cache share, output, reasoning and calls, for this agent and for the last turn, and **Cache per call** charts how much of each of the last 40 calls came from the cache.

For Claude Code, OpenCode and Codex, **Usage** shows the cost so far when the agent reports it, how full the context is, and the plan's 5-hour window where it is known. Once a turn has answered with its tokens, **Token details** counts them too: these agents report no single model calls, so there is no cache chart. Under the figures, Usage says what paid, for example "Included in your Claude plan" or "Paid with your Anthropic key".

On hosted, each Claude Code, Codex or OpenCode turn gets a fresh relay placeholder for your plan or Settings key. Removing the selected provider's key disables Send until you reconnect it or choose an available model with another key. Hosted minutes accrue while the sandbox runs.

### Changes

**Changes** lists the files that differ from the last commit, each with its git status: modified, added, deleted, renamed or untracked. Choose **View the diff** to read the whole diff. You can copy the whole diff, or one file's.

### Repository setup

**Repository setup** holds what is saved for the agent's repository rather than for this agent, with **Edit** to its saved settings. Above its fold stands only what needs you: an MCP server that could not start, with **Add secret** when a variable is missing or **See why**, and a server that waits for your approval, with **Review**. The fold, **Setup, secrets and tools for** the repository, holds its setup command, its secrets and its MCP servers. A session with no repository has an **MCP servers** section instead, when it has some.

## Open a pull request

The **Pull request** section appears for an agent on a repository from your GitHub connection.

1. Choose **Open pull request**.
2. Enter a **Title** and, if you like, a **Description**. The title starts as the agent's title. The description starts as the start of the agent's last answer, or the list of changed files.
3. Choose **Commit, push and open**.

The platform commits the changes, pushes a branch named `windlass/<the title in a few words>` (with `-2`, `-3`… when that branch exists) and opens the pull request into the branch the agent started from. It is not opened as a draft. Where the agent already pushed its branch, the button reads **Open pull request**, and nothing is committed. Your GitHub access is never given to the agent's sandbox: the platform does the push itself.

After that, the button is **Push changes**. Use it to push new work to the same pull request: enter a **Commit message** and choose **Commit and push**.

On that pull request, anyone with write access can start a comment with `/windlass` or the GitHub App’s @mention, or submit a **Request changes** review. Windlass reacts with 👀 and sends the feedback to this session. If the agent is working, the feedback waits for its next turn. The prompt quotes each author’s words. Feedback from another writer is text from someone else: before running it the session asks you to **Run it anyway** or **Leave it**. Running it covers the rest of the session, so later feedback from others runs without asking again; leaving it drops that feedback, which you can still read on GitHub.

If the pull request has no linked session or work item, Windlass replies once to explain.

To push from the panel, wait for the turn to end. The agent can push its own branch during a turn.

### When the agent opens it

The agent can also ask to publish. It then asks **Allow the agent to open a pull request?**, or **Allow the agent to push to pull request #N?** Answer **Allow once**, **Allow for this session** or **Don't allow**. If nobody answers in time, the request is declined.

**Allow for this session** turns on **Let the agent publish without asking**, under **Pull request** in the session panel, where you can turn it off again. You can also turn it on when you start the agent, under **Before the agent starts**. It holds for this session only: a new session asks again.

> **Note** With it on, a program in the sandbox could open or update a pull request from this session's branch in your name, with its own title and description, which starts the repository's CI. It cannot merge it or touch another branch, and its @mentions notify nobody. The agent can publish at most 5 times a turn.

> **Note** Before it pushes, the platform looks for the values of your saved secrets in the changes. If it finds one, nothing is pushed, and it names the files.

The agent can also push its work to the session's branch, and fetch the branch it started from, without asking you. It pushes only to the session's own branch, never to the default branch. A commit someone else pushed to that branch is never pushed away: the push is refused, and the agent is told to fetch and merge it first. Claude Code, OpenCode and Codex can push at most 5 times and fetch at most 3 times a turn, and the timeline says of each such push or fetch that another program in the sandbox may have made it.

### What was verified

Every pull request the platform opens ends its description with a section, **What was verified**. The platform writes it from what Windlass recorded of the checks, not from what the agent wrote, and writes it again with every push. A Plan-first feature's pull request gets it at handoff, from the checks and CI on the assembled work. The agent's own text sits in a block of its own at the top, which a later push writes again. Text you add outside that block and the section stays.

The section says:

- how the checks of the agent's last turn ended, and each check's name, command, whose it is, result and time;
- the end of the output of a check that did not pass;
- which of your checks did not run, and why;
- when nothing was verified, why: for example, no checks are set for the repository;
- under **To look at**, what a reviewer may want to check: test files deleted or renamed away, tests newly skipped, a change to what the checks run, a check's command that now ignores an exit status, or files changed after the checks last ran.

It ends by saying that it is not a review. A push the agent makes during its turn comes before that turn's checks, so the section first says that what the turn changed had not been checked yet. The platform writes it again once the turn has ended.

For a session on one of your machines, the section adds that the checks ran on that machine, and that this is what the machine reported.

### Continue in a new pull request

An agent works on one branch and one pull request. To take the work further in a separate pull request, choose **Continue in a new PR** in the side panel's **Pull request** section once the agent's turn has ended. A new agent starts with the same repository, agent, model, effort, mode, place and sandbox, in a new workspace on a branch of its own. The first agent and its pull request stay as they are.

The dialog asks where the new branch starts:

- **Start from** the repository's default branch, with none of the first agent's unmerged work.
- **Stack on #N**, offered once the first agent's work is on GitHub: the new branch starts from that pull request's branch, and the new pull request is based on it.

The new agent starts with a copy of the first agent's memory of the conversation when one is kept: in the platform's storage on a hosted sandbox, or on the same machine when its runner keeps copies. Otherwise its first prompt includes an account of the first agent's turns, which the platform reconstructs from the timeline. Text from someone else that the first agent saw stays marked as untrusted in the new one. The side panel's **Agent** section links the two agents with **continued from** and **continued in**, and the agent list marks the new one **continued**.

## The repository's setup command

Where the repository has a [setup command](/docs/settings#setup-command), it normally runs once in each new sandbox, after the clone and before the agent's first turn there. The timeline shows the command, what it prints as it runs, how it ended and how long it took. **Stop** stops it, and the turn with it.

**A repository that pins pnpm.** The sandbox has its own pnpm. Where `package.json` pins another version (`"packageManager": "pnpm@…"`), install with `corepack pnpm install` in the setup command: corepack then keeps that version, and the agent's `pnpm` runs it even where its commands have no network, as in Windlass's command sandbox. Without that, `pnpm` runs the sandbox's own version with a warning and never downloads the pinned one.

Hosted Docker and supported machine runners can reuse Git objects from your earlier clones of the same connected repository on that machine. GitHub still supplies the branch head at launch. Each session keeps its own complete clone, including after the machine evicts the mirror.

On deployments with prepared sandboxes enabled, a session starts from the repository's [validated environment](/docs/settings#environment) at its place when there is one that is ready: setup already ran there, and every saved check passed. The timeline then says "Started from a validated environment", with the commit and when it passed, and so does **How it's isolated** in the side panel. Every agent can start from one, but an environment is built for one agent and one hosted size: a session of another agent or size starts cold. It also needs matching dependency files, setup command, sandbox image and platform, and no saved secrets. Otherwise the session runs setup itself, as without one. Sessions don't save prepared sandboxes; only environment builds do.

Hosted E2B deployments can enable the same for E2B sandboxes. The snapshot is kept at E2B for your account on this platform only, never for another user, and expires after 14 days. Changing the setup command, reconnecting GitHub or adding a repository secret stops it being used.

On a match, the platform fetches and checks out the session’s source and skips setup. The timeline and the agent’s first prompt identify the base commit that produced the build outputs. The agent can rebuild them if the source has changed.

If setup fails or runs out of time, the session goes on. The agent is told before its next prompt, with the command, how it ended and the last 20 lines it printed.

You can change the command in the side panel, under **Repository setup**. A change applies to sandboxes made after it. A sandbox that already has its clone is not set up again.

## MCP servers of the repository

A repository can name MCP servers for Windlass in `.windlass/config.json`. Windlass does not start them by itself, because opening a repository must not run a command the repository chose. Before a turn, the agent asks you: **Start this project's MCP server "…"?**, or **Connect to this project's MCP server "…"?** for one at an address. The question shows the server's command with every argument, or its address, and the file that defines it. It also says what the server can do: it runs in the sandbox as the agent's commands do, so it has their network and can read Windlass's own data, including the session's access token.

- **Start it for this project** (or **Connect for this project**) starts it. The agent has its tools from this turn on.
- **Not now** leaves it stopped. Your next message asks again.

A question nobody answers within 10 minutes counts as **Not now**. If a server's definition reads a secret, the question says which saved secret approving hands over, or which secret to save if it is not set.

Your approval is remembered for 30 days, for that repository and exactly that definition. A changed definition is asked about again. A changed script that the definition runs is not.

The side panel's **MCP servers** section lists each server with its command, its state in the last turn and, where an approval is remembered, until when, with **Forget**. A server that waits because you said **Not now** has **Approve…** there; it starts with the next turn.

> **Note** Forgetting holds for new sessions and new sandboxes. A sandbox where the server already started goes on starting it, and a running server is not stopped. Each sandbox has Windlass data of its own, so the platform's approval is what your other sessions go by.

Windlass runs none of the repository's hooks and starts none of its language servers. Claude Code runs a repository's own hooks, except in reviews: see [The agent](/docs/start-an-agent#the-agent).

## Sandboxes after the work

A hosted sandbox that has stopped answering commands, most often because something in it used all of its memory, is restarted from its disk when the next turn starts. The files in the workspace are kept, and the programs that were running in it are not. The timeline says when that happened.

A sandbox is paused 10 minutes after its last turn. A paused sandbox uses no sandbox time. On this platform it is removed after 7 days without use. The timeline stays either way. If the sandbox is gone, the next prompt starts a new one.

### When a sandbox is replaced

A new sandbox has a fresh workspace. The platform clones the repository at the branch the session started from and runs its setup command. Where the session's work was pushed, it then puts the workspace on the session's branch as GitHub has it. What was only in the old sandbox is lost. The agent is told with its next prompt.

Where the platform keeps a copy of the agent's memory of the conversation, it restores it, and the timeline says "Restored the agent's memory of the conversation into the new sandbox." Otherwise the agent starts without it, and the timeline says so. On Docker, Windlass's memory can outlive the sandbox, except in a hardened Docker sandbox with Windlass data of its own, so that other sessions' commands cannot read it: that data goes with the sandbox.

On one of your machines, a sandbox is not removed after a time. It goes when you delete its agent, when you remove the machine with its sandboxes, or when you prune the runner.

**Usage** shows how many hosted sandboxes you can keep (five by default when plans are off); those on your own machines are not counted. To free one, go to **Usage**, open **Kept sandboxes** and choose **Free…** on it. See [Settings, usage and limits](/docs/settings#usage).

## Rename or delete an agent

On the Factory, each agent's card or row, under **Recent agents** (**Show all**) or **Ended**, has **Rename** and **Delete**. Deleting asks first: **Delete this agent?**

An agent that works for a work item cannot be deleted while the item has it. Cancel the item instead.

The Factory sends the prompts in a work item’s session. To steer the builder, use **Send note** on the item or its running subtask. The first stands as **The factory's brief** (for the second reviewer, **The platform's brief for this review**), with its first lines and **Show all**.

Deleting an agent on one of your machines records that its sandbox must be removed, and the runner removes it now or when it is next online. If that record cannot be written, the delete is refused: "The agent could not be deleted: its machine's record of the sandbox to remove could not be written. Try again in a moment."
