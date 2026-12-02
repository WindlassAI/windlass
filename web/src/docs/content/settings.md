## Account settings

Choose **Settings** in the top bar (in the account menu on a phone). What you save here holds for every agent of yours, whatever the repository. What you save for one repository is under **Saved settings**, beside its name in the Factory's list of repositories.

Settings has four groups:

- **Account**: your **Sign-in** methods, your **Plan** where the platform has plans, **Sign out everywhere**, and your **Account id** with a copy button. Under **Sign-in**, **Link** adds GitHub or Google as another way into the same account, and **Unlink…** removes one. The last method cannot be unlinked.
- **Models**: what your work builds and plans with. See below.
- **Tools**: your own [MCP servers](#mcp-servers) and [secrets](#secrets).
- **Integrations**: GitHub, GitLab, Linear, Jira and Slack, then API tokens, schedules and webhooks. Each appears only where the platform offers it.

### Where each choice lives

Four places choose what runs, each saving as soon as you change it:

- **Machines → Where work runs**: the default place, Hosted or one of your machines. For a machine, what happens when it is offline: **Wait for it**, or **Offer Hosted**, where the item asks you before it moves. Where work runs on Hosted and the platform has several sizes, **Hosted size** is here too. Nothing moves to another place, payer or sandbox without asking. See [Where work runs](/docs/machines#where-work-runs).
- **Connections**: what pays for each agent, hosted and on each of your machines: your plans and your API keys, or an agent's own login on a machine. See [Connections](#connections).
- **Settings → Models**. **Builds with** sets the **Model**, **Effort** and, optionally, the **Agent**: the agent otherwise follows from the model and what you connected. **Plans & reviews with** sets the **Planning model** and effort Windlass plans, summarizes and reviews with. Its default, **Same as building**, plans on the model you build with. It shows only where Windlass plans: where another agent builds and nothing pays for Windlass, a line says that agent plans, reviews and summarizes its own work, on the model it builds with. Its approval of a review never merges on its own.
- **A repository's Overrides**: a different place, agent, planning model or hosted size for that repository only.

An item's own choice comes first, then the repository's, then yours, then the deployment's. The composer and each subtask of a plan show one line of what will run and where it comes from, for example "nas · Codex · Astra — your default", with **Change** for that item only.

### Connections

Choose **Connections** in the top bar (in the account menu on a phone). The page has four parts:

- **Your connections**: one row for each plan and API key, connected ones first. A connected row says which agents it runs on Hosted, for example "Runs Windlass, Claude Code and OpenCode" on an Anthropic key, and how many models it offers. Only the row that pays for what runs your work says **Used by**. A key that stands behind a plan says **Backup for Claude Code when the plan can't pay**. A ChatGPT plan with plans off for your account says **Pays only on your own machines** where the deployment lets you pair machines. Every row has the same layout and actions: **Check** (which reads a key or a plan again; on the ChatGPT plan it rereads the account and, where plans are on, its models), then **Reconnect** and **Disconnect** for a plan, or **Replace…** and **Remove…** for a key. A Claude plan whose token Anthropic no longer accepts says **Check failed** and pays for nothing until a check passes or you reconnect it. A row whose plan or key a saved Pay with choice leaves unused says so, for example "Claude Code is set to pay with your key only.", with a link to change it, and shows **Not in use** rather than **Connected**. A plan that is not connected has no card; where a saved choice needs it, the key's row says so in full and offers to let the key pay again. Until the Pay with choices have been read, the rows say only what is connected; if they cannot be read, the page says so, with **Retry**. A row that is not connected has one button: **Connect** or **Add key…**. One plan or key is enough.
- **What runs your work**: one line with the agent, model and payer used when nothing is chosen, for example "Windlass on GPT-6.1 Sol, paid by your ChatGPT plan." Where nothing pays, the line says so first, for example "Nothing pays for Windlass on GPT-6.1 Sol yet.", then why and what to do. It appears once your connections, machines, Pay with choices and models have been read; a read that failed says so, with **Retry**. Change the agent in **Settings → Models**, or for one item when you start it. Under the line, **Where something won't work** lists any other part of the work that nothing you connected can run, such as planning Plan first items or reviewing the work, and why.
- **Machines** (once you have paired one): each machine's agents, and what pays for each there. **Same as Hosted** means it pays as on Hosted; otherwise **This machine's own login**, **Own sign-in**, **Nothing pays yet**, **Sign in needed** or **Couldn't check**. An agent the machine lacks is listed as not on this machine, with **Set up on Machines**. Claude Code and Codex can keep a login of their own on a machine, chosen here: see [Claude Code's own login on this machine](/docs/machines#claude-codes-own-login-on-this-machine) and [Codex's own login on this machine](/docs/machines#codexs-own-login-on-this-machine).
- **Pay with**: for an agent that can use both a plan and a key, which pays first and what happens when the plan reaches its limit; one card per agent and connected plan, described below.

Hosted uses a connected plan first, then a key. For a plan with a key of the same provider, each agent that runs on it (Windlass and Codex on the ChatGPT plan, Claude Code on the Claude plan) has a card under **Pay with** with two choices that every turn follows from its start, hosted and on your machines:

- **Pay with**: **Plan first, then key** (the default), **Plan only**, or **Key only**. Under **Plan first, then key** only, a tickbox: **If the plan stops, let my key pay**, off by default.
- **At the plan's limit**: what a turn does when the plan hits its limit: **Items wait, sessions ask** (the default), **Wait for the reset**, **Use my key**, or **Ask me**. It applies only under **Plan first, then key** with a saved key; without one a limited plan always waits.

**Pay with** lists **Plan first, then key (default)** once, whether you chose it or not. With it, your key pays at the plan's limit as **At the plan's limit** says. When a connected plan cannot pay at all (it stopped working, failed its check, or is not enabled for hosted runs), every agent stops and tells you, unless you tick **If the plan stops, let my key pay**; then your key pays in those cases. The tickbox does not change **At the plan's limit**, which still decides what happens when the plan reaches its usage limit. **Plan only** never uses the key and **Key only** never uses the plan, so neither shows the tickbox. The line under the choices says what happens at the plan's limit and what happens if the plan stops working.

A plan pays only for your own work, never a teammate's, and only for the real Claude Code or Codex. A plan runs a few turns at once (three by default); more wait for one to finish, like a limit, and **At the plan's limit** decides for them too.

A plan's row shows how the platform last saw it:

- **Limited until 14:00**: the plan reached its 5-hour or weekly limit, and the provider said when it resets. **Limited · trying again at 14:00**: the provider named no time, so the platform tries again then, and waits longer each time it is still limited.
- **Stopped working**: the provider refused the plan's token twice in a row. Choose **Reconnect** and run the command again. Until then, turns use your key where Pay with allows, or say so.

A work item waiting for a limited plan says so on its page, for example "Your Claude plan is limited until 14:00 UTC. This item starts by itself then." It starts by itself at that time. Where a saved key could pay, **Use my key now** runs its next turn on the key instead, once; **Change who pays** leads to the agent's card under **Pay with**.

In your own session, a prompt sent while the plan is limited asks first when your rule is **Ask me** (the default for sessions): **Use my key this time** sends it on your key, and **Wait** keeps it in the composer so you can send it after the reset. With **Wait for the reset** the composer says until when and keeps your message. The key pays this way only while the plan is limited or busy, and never under **Plan only**; where the plan can pay, the turn runs on the plan.

Windlass has the same two choices, for its ChatGPT plan and your OpenAI key. With **Plan first, then key** its ChatGPT models run on the plan, and at the plan's limit your OpenAI key can pay: it runs the key's version of the same model, such as `openai/gpt-5` for `gpt-5`, where the key offers it. **Use my key this time** (or **Use my key now** on an item) does that for one turn. As for every agent, under the default the key pays for a plan model only at the limit, and only as **At the plan's limit** says; with **If the plan stops, let my key pay** ticked it also pays when the plan cannot. With **Key only** Windlass lists and runs only your keys' models; with **Plan only**, only the plan's. A model under a provider (such as `openai/gpt-5` or `anthropic/claude-sonnet-5`) always runs on that provider's key, so **Plan only** does not run it. Windlass's turns do not count toward the plan's few turns at once. Windlass's limits on the ChatGPT plan show in the plan's row, as Codex's do.

When a hosted agent in the composer is not connected, it says so and links to the plan or key row that would pay for it.

### Model providers

Under **Connections → Your connections**, choose **Add key…** for OpenAI, Anthropic, Google Gemini or OpenRouter. You can save one key per provider. Windlass stores it encrypted, checks it with the provider and shows its last four characters and the number of models found. Use **Check**, **Replace…** or **Remove…** to manage it later.

These keys authorize model requests on your behalf. The platform stores them encrypted, shows only the last four characters, and uses a per-turn relay to keep the key outside the sandbox. Removing or replacing a key stops new requests through leases for the old key. Hosted sandboxes use these keys where no connected plan pays: Claude Code your Anthropic key, Codex your OpenAI key, and OpenCode the key for the selected provider. On a paired machine, Claude Code and Codex use your plans and keys as on Hosted, and OpenCode uses its own logins there and your keys for the other providers. Windlass uses your API key for the models listed under that provider, and your ChatGPT sign-in for your plan's models.

For the ChatGPT plan, **Connect** on its row under **Connections → Your connections** shows a command to run in a terminal on your own computer (Node 18 or later):

```sh
npx @windlassai/cli connect codex
```

The command shows a code and opens a Windlass page in your browser. Check that the page shows the same code, then choose **Approve**. The command then runs Windlass's sign-in, which opens ChatGPT's sign-in in your browser. On a computer without a browser it prints a link instead: open it anywhere, approve, and paste the address the browser ends on back into the terminal. The command hands the sign-in to your account; your own Windlass sign-in on that computer is untouched. The platform keeps the sign-in encrypted and refreshes it itself. **Reconnect** replaces it and **Disconnect** removes it. Your platform login and sessions stay with your GitHub or Google identity.

This connection is your **ChatGPT plan**. Windlass's ChatGPT models run on it. Where the platform offers plans, hosted Codex runs on it too, before an OpenAI key, and the row says it runs Codex too. Codex's models on the plan come from ChatGPT's own list, read when you connect; **Check** reads it anew. Until it has been read, Codex offers only **Agent default**. The plan's tokens never enter a sandbox, and turns already running on an old connection stop within a minute of a reconnect or disconnect.

### Connect your Claude plan

Where the platform offers it, the **Claude plan** row under **Connections → Your connections** lets hosted Claude Code run on your Claude Pro or Max plan instead of an API key. Choose **Connect**, then run the command it shows in a terminal on your own computer:

```sh
npx @windlassai/cli connect claude
```

The command shows a code and opens a Windlass page in your browser. Check that the page shows the same code, then choose **Approve**; choose **Deny** if you did not just run the command yourself. After you approve, the command runs `claude setup-token` (installing Claude Code through npx if needed). Sign in to Claude there, and the command hands the token it prints to your account. Windlass checks it with Anthropic and keeps it encrypted. The token never enters a sandbox, and the command does not save it. A code expires after three minutes if you do not approve it; once approved, the command has ten minutes to hand the token over. **Reconnect** replaces the token and **Disconnect** removes it; turns already running on the old one stop within a minute.

Claude Code's models on the plan are, at first, the ones Anthropic lists for the token when you connect or check it, as Claude Code names them (such as `sonnet` or `opus`). From its first turn on the plan they are the ones Claude Code itself offers.

For a self-hosted platform, add `--platform https://your-platform` to the command. To keep a Claude Code or Codex login on one paired machine only, run `connect claude --this-machine` or `connect codex --this-machine` on that machine instead; see [What pays on your machine](/docs/machines#what-pays-on-your-machine).

### MCP servers

Add servers of your own with **Add…**. They give your Windlass sessions their tools, whatever the repository. Windlass starts them without asking first. **Run this server's tools without asking** is on for a server you add: the platform answers for you, and each call still shows in the timeline with a line that says it was allowed for you. Turn it off to have Windlass ask before each call. A server is given **As JSON**, as Windlass's configuration takes one (a snippet from a server's README can be pasted as it is), or **At an address** with an optional header. `${NAME}` in a value of `env` or `headers` reads one of your account's secrets; write no credential into the definition itself. A server that reads a secret you have not saved says **Needs** and its name, with **Add secret**. **Change…** edits or deletes a server.

Windlass asks before a call only in its Ask mode. In Full, the mode a work item runs in, it asks about no tool, so the setting changes nothing there.

Your servers stay with a turn whatever it reads: the run's own logs and reviews, a web page, a server's result. A turn that carries text from someone else does not start until you choose **Run it anyway**; once you do, it runs with your servers as you set them.

OpenCode gets the servers set to run without asking; it cannot be made to ask. Its commands could answer its questions themselves, so a server you want to be asked about is left out for OpenCode, and the timeline says so once. Each call shows in its timeline as one of its tool calls.

Claude Code gets your servers as saved, by address or by command, and asks before each call as you set: with **Run this server's tools without asking** off it asks every time, in every mode, and offers no "always". A work item's turn, where nobody answers, gets only the servers it need not ask about.

Codex gets the servers set to run without asking, by address or by command; like OpenCode, it cannot be made to ask in the access it runs with.

For Claude Code and Codex the platform names a session's servers to the agent before each turn, in a file the agent cannot change, so nothing a repository names is started in their place. If that file cannot be written, the turn does not run and says so. On your own machine this needs a runner that can write that file; an older one leaves the servers out and the timeline says to update it.

OpenCode, Claude Code and Codex get a server as Windlass would, or not at all, and the timeline says which it left out and why:

- None in planning or review turns.
- Not a server that reads a secret that is not saved, reads `${NAME}` anywhere but `env` and `headers`, names a working directory (`cwd`) or limits its tools (`tools`).
- Not a server whose name could pass for the platform's tools, such as `windlass`, or for OpenCode one of OpenCode's own, such as `apply` or `read`. For Claude Code, not one whose name holds a "." or "__", or whose address holds a `*`. Save it under another name.
- On Hosted, where the network is limited to named hosts, not a server the sandbox cannot reach: a host that is not allowed, an IP address, or anything but `https` on port 443. Allow a host in the repository's network settings.

> **Careful** With this on, nothing stops to ask if something the agent read talks it into misusing a tool of this server. Such a tool runs in the sandbox, with its network access.

A change holds from each agent's next turn. An account can keep 20 servers. A server's name can be up to 64 characters long.

### Secrets

Account secrets go to MCP servers and to the agent's commands, for every agent of yours. A repository's setup command never gets an account secret. A repository secret with the same name takes precedence for that repository's agents. An account can keep 50. See [Secrets](/docs/security#secrets) for where each one goes.

### GitHub

**Connect GitHub…** installs the Windlass app on your GitHub account or an organization, and you choose the repositories it may reach. Agents see only those, and hand their work back as pull requests. Once connected, the card lists each account the app is installed on, with **Repositories** to change its choice at GitHub, and **Add an account** installs it on another. **Disconnect…** is in the card's **⋯** menu.

### GitLab

GitLab appears under **Settings → Integrations** only when the deployment operator has [configured OAuth](https://github.com/WindlassAI/windlass-platform/blob/main/docs/configuration.md#gitlab) for one GitLab instance.

1. Choose **Connect GitLab…** and approve access on GitLab. This connects your GitLab account for project work; it does not change how you sign in to Windlass.
2. Back in Settings, pick the project from the list (type to search it), then select **Save project**. You need Maintainer access or higher so Windlass can register the project webhook. Settings shows the selected project and its default branch.

Your GitLab sign-in never enters a sandbox. For each clone, fetch or push, Windlass creates a short-lived project access token for that project, with read access to clone or write access to push, and revokes it when the operation ends. Maintainer access is also needed for this. On GitLab.com, project access tokens need a Premium or Ultimate plan. On self-managed GitLab any plan works, unless an administrator or group owner has turned them off. Without them, the item stops and says what is needed, and nothing is cloned or pushed.

Windlass generates a secret for the project hook; you do not need to enter one. Deliveries with a missing or incorrect `X-Gitlab-Token` are refused and file nothing. To try the connection, [file an item from a GitLab issue](/docs/factory#from-a-gitlab-issue).

If GitLab stops accepting the connection (you revoked it, or it expired), Windlass forgets it and Settings asks you to reconnect. Connect again and save the project.

Choose **Disconnect…** in the card's **⋯** menu and confirm to forget the connection and selected project. Windlass no longer accepts events for that connection. Your GitHub connection is unchanged.

### Linear

Where Linear is available, choose **Connect Linear…**, then **Map team** to map each team to a GitHub repository. **Disconnect…** removes its mappings and stops new filings. Existing items stay. Label an issue `windlass` or assign it to the Windlass app. Use `windlass-quick` or `windlass:quick` for Quick mode. Linear's connection acts as the Windlass app, not as you, so right after connecting Windlass asks you to sign in to Linear as yourself once more to [link your account](#linked-accounts). See [From a Linear issue](/docs/factory#from-a-linear-issue).

### Jira Cloud

Choose **Connect Jira…**, approve access in Atlassian, then choose a site. Under **Jira Cloud**, **Map project** maps a Jira project to a GitHub repository you can push to. Remove a mapping or choose **Disconnect Jira…** to stop filing. Existing items stay. Connecting also [links](#linked-accounts) the Jira account you approved with. See [From a Jira issue](/docs/factory#from-a-jira-issue).

### Slack

Choose **Connect Slack…**, approve the workspace, and invite Windlass to a public or private channel. In Settings, choose **#channel** and a repository you can push to, then **Map channel**. Installing the app [links](#linked-accounts) your own Slack account. Disconnecting removes the bot token, the workspace's linked accounts and mappings. Existing items stay. See [From Slack](/docs/factory#from-slack).

**Post plan and question details** is set per channel. Every member of the channel can read what Windlass posts there. With it on, Windlass posts the plan's goal, subtasks, checks and budget, and a question's text. With it off, Windlass posts links and choice buttons, with a line in its own words for what is needed ("the agent could not run") and nothing taken from the plan or the question. A new mapping turns it on for a public repository and off for a private one.

Slack appears only when the deployment operator has [configured the Slack app](https://github.com/WindlassAI/windlass-platform/blob/main/docs/configuration.md#slack).

### Linked accounts

Work filed from Slack, Linear, Jira or GitLab belongs to the person who asked for it: whoever mentioned Windlass, added the label or made the assignment. It is filed in the Windlass account linked to that person, and runs with that account's connections, limits and repository access. It never runs in the account of whoever connected the workspace on their behalf. Nothing is filed for a person who hasn't linked an account.

Each of those cards under **Integrations** has a **You:** line under its status. It reads **linked as** your name there, or **not linked yet**, with a button to link. A notice at the top of Integrations names each source you connected but aren't linked on, because what you file there won't run.

Linking is a read-only sign-in as yourself at that service. Windlass reads only who you are, then drops the sign-in. Back in Settings, you're linked straight away, and the card names the account, for example "Linked Linear user Ada Lovelace (Acme workspace)".

- **Slack.** Choose **Sign in with Slack…**. Where the operator hasn't set up Sign in with Slack, mention Windlass in a mapped channel instead. Windlass sends you a private, one-time link. Installing the app links the person who installs it.
- **Linear.** Choose **Link Linear…**. Connecting Linear asks for this sign-in right after.
- **Jira.** Choose **Link Jira…** and pick a Jira site you use when Atlassian asks. This doesn't touch the Jira connection. Connecting Jira links the account you connect with.
- **GitLab.** Choose **Link GitLab…**. Connecting GitLab links the account you connect with.

When someone who hasn't linked labels or assigns a Linear or Jira issue, Windlass comments once on that issue asking them to link. On Slack, Windlass sends them the private link.

A private link from Slack may have been forwarded, so opening it doesn't link anything by itself. The Slack card names the Slack user and workspace on its button, for example **Link Slack user ada in Acme to this account**. Choose it only if that's your Slack account.

A sign-in's return works only for the Windlass account that started it, and a private link works once. A newer link of the same account replaces the older one. **Unlink me** in a card's **⋯** menu removes your link there. You're then treated as not linked again.

### API tokens

Where the platform offers work items, you can make up to 20 API tokens for scripts that work with your work items. Choose **New token…**, give it a name that says where it is used, and choose what it may do:

- **File work items** files items on your repositories.
- **Read work items** lists your items and reads where each one is.
- **Act on work items** does what an item's page offers you: approve a plan, answer a question, send a note, retry or cancel.
- **Merge work items** merges a reviewed item where its page offers **Merge…**.

To file an item, send `POST /api/items` with the header `Authorization: Bearer <token>`. See [From the API](/docs/factory#from-the-api). To give a token to Claude Code, Claude Desktop or Cursor, see [From an MCP client](/docs/factory#from-an-mcp-client).

The token is shown once, when you make it: copy it then. The platform keeps only a digest of it. A token works until you revoke it. Choose **Revoke token** to stop it at once. Work items it filed stay.

### Schedules

Where the platform offers schedules, **New schedule…** files a work item on a timer and starts it, as if you filed it yourself, for example "Every Monday at 09:00, update dependencies in acme/web". A schedule runs at most once an hour, and skips a run while the item it filed before is still open. An account can keep 20. Each row shows when it runs next and what its last run came to, with **Run now**, **Pause** or **Resume**, **Edit…** and **Delete…**. See [From a schedule](/docs/factory#from-a-schedule).

### Webhooks

Where the platform offers webhooks, **New webhook…** gives another tool an address to post alerts to, for example "Point Sentry's alert webhook here". Each delivery files a work item on the repository you choose. Choose who signs its deliveries: **Windlass signature**, **Sentry**, **PagerDuty**, or **No signing** for tools such as Grafana or Alertmanager that cannot sign. Anyone who learns an unsigned address can post to it, so its deliveries file drafts that wait for you to start them. The address, and a Windlass signing secret, are shown once. An account can keep 20. **Signing…** adds Sentry's or PagerDuty's secret later or makes a new Windlass secret, and **Revoke…** stops the address at once. See [From a webhook](/docs/factory#from-a-webhook).

### Plans and billing

Where the platform has plans, **Plan** under **Settings → Account** shows your plan, what it includes, when it resets, and on Pro its overage and spend cap. On Free it offers **Upgrade to Pro**, which opens the **Plans** page; otherwise **Manage billing** and **Compare plans**.

A **hosted minute** is one minute of a Medium sandbox on the platform (2 vCPU, 4 GiB). A small one counts half and a large one twice. Agents on your own machines are never counted, on any plan.

| | Free | Pro |
| --- | --- | --- |
| Price | $0 | Monthly or yearly, as the **Plans** page shows it |
| Your own machines | Unlimited runs, up to 3 machines | Unlimited runs, up to 10 machines |
| Hosted minutes | 120 a month | 1,800 a month |
| Hosted at once | 1 | 5 |
| Hosted sandboxes kept | 2 | 10 |
| Sandbox sizes | Small, Medium | Small, Medium, Large |
| Features over two repositories | No | Yes |
| Items filed from connected services (GitHub, GitLab, Linear, Jira, Slack, schedules and webhooks together) | 20 a day | 100 a day |
| Past the included minutes | Hosted agents stop until the month resets | Monthly Pro bills $0.006 a minute up to your spend cap. Yearly Pro stops at 1,800 minutes a month. |

- **Reset dates.** Free resets at 00:00 UTC on the first of the month. Pro starts when your subscription starts. Monthly Pro resets at the end of your billing period. Yearly Pro resets on each monthly anniversary, on the last day of a shorter month. Settings shows your next reset.
- **Near the limit** the Factory shows how many of your minutes you've used. **At the limit** hosted agents can't start, and a running turn stops when the time it holds is over, with its files kept. Agents on your own machines keep running.
- **Spend cap.** On monthly Pro, minutes past the included 1,800 are billed at $0.006 each, up to the cap. The cap starts at $20 per billing period. Set it lower under **Spend cap**, or to $0 for no overage. At the cap hosted agents stop until the period resets, so you're never billed past it.
- **Yearly Pro** has no overage or spend cap. Switch to monthly Pro for overage.
- **Prices** come from the payment provider's Pro products, in US dollars before any tax the payment page adds. The **Plans** page shows them, and how much **Yearly** saves.
- **Upgrade.** On the **Plans** page, choose **Monthly** or **Yearly**, then **Upgrade to Pro** (or **Upgrade to Pro, yearly**) to open the payment provider's checkout. Pro's limits apply as soon as the payment goes through.
- **Manage billing** opens the provider's portal, where you change your card or cancel. A cancelled plan stays Pro until the end of the period you paid for.
- **If a payment fails or the subscription is paused**, Pro's limits stay for a grace period (seven days unless the platform says otherwise), and Settings says until when. Then the account moves to Free's limits. Nothing is deleted. Kept sandboxes, machines and items stay, and only what can start next follows Free's limits. Use **Manage billing** to resume a paused subscription.

Without plans, the platform's operator sets your limits, and **Usage** shows them.

### Sign out everywhere

**Sign out everywhere** signs you out on every device, including this one. **Also revoke all API tokens and webhooks, and pause every schedule** is checked by default. Clear it to keep your scripts working with their existing tokens and webhooks. Paused schedules are kept; resume the ones you still want. Running agents continue, and paired machines keep working. On the **Machines** page, you can [remove a pairing](/docs/machines#remove-a-machine).

## Repository settings

Choose a repository in the Factory's rail, then **Saved settings**. The page has five groups: **Work items** (screenshots and approvals), **Workspace** (setup command, checks and environment), **Access** (network, secrets and MCP server approvals), **Overrides** and **Reset**. Most sections have a direct address, for example `/repositories/<id>/settings#checks`; the others are `#screenshots`, `#autonomy`, `#setup`, `#network`, `#secrets`, `#servers` and `#forget`.

### Screenshots

**Allow screenshots for work items** lets builders and reviewers attach pictures of the app to their work item reports. It is off by default. Where the platform has screenshots turned off, the switch says so and can only be turned off. For a feature, only subtasks marked in the approved plan get a browser.

### Work item approvals

**Auto-approve small plans** is an opt-in, for plans of up to three subtasks where a reviewer accepts the recommended answer to every open question. See [Automatic plan approval](/docs/factory#automatic-plan-approval). Reviews do not merge by themselves: you merge each pull request.

**Wait for CI on each subtask** is off by default. With it off, subtasks can join the feature after their local checks pass, and the Factory watches CI on the assembled branch. Turn it on before the branch opens to have each subtask also wait for CI on its own push. It applies only where the repository's CI runs on pushes to the subtasks' branches; otherwise subtasks join on their saved checks, and the feature's log says so. See [Subtasks](/docs/factory#subtasks).

### Setup command

A command that runs once when a workspace is created for the repository, before the agent starts: for example, to install dependencies. It runs with the sandbox's network access, for at most 10 minutes. Setup receives the repository's secrets, for a builder and for a reviewer. On a machine, **Send saved secrets** must also be enabled.

It can be 2,000 characters long. Put a longer one in a script in the repository and run that. A change applies to workspaces created after it: an agent that already has one is not set up again.

### Checks

Commands that verify the agent’s changes. Within a turn Windlass can send the agent back three times. For Claude Code, OpenCode and Codex the platform can send it back twice. A pull request the platform opens says which checks ran and how each ended. Without checks, a pull request says that nothing was verified.

| Limit | Value |
| --- | --- |
| Checks per repository | 20 |
| Name | 64 characters |
| Command | 2,000 characters |
| Time per check | 1 to 3,600 seconds, 120 by default |
| File patterns | 20, of up to 200 characters each |

Each check has a name, a command, **only when these change** (file patterns; empty runs it on any change) and **seconds allowed**. File patterns are comma-separated globs, such as `src/**, test/**`. Tick **show its output in a pull request also when it passes** to see a passing check's output there too; otherwise only a failing check's is shown. Choose **Add a check**, then **Save**. Without saved checks, work items use CI.

The repository can add checks in `.windlass/config.json`. Pull requests show which checks ran and who set them.

Agents on the repository have new checks from their next turn.

### Environment

A prepared sandbox for the repository: the platform runs the setup command in a fresh sandbox, then every check above, all of them, on the default branch. It keeps the result when setup passes and the sandbox could run every check. New agents and work items on the repository then start from it, with setup already done, and say "Started from a validated environment". Until one passes, and while the one there is stale, they start cold, as without one.

There are environments for up to three places where the repository’s sessions ran in the last 14 days, counting hosted and machine places together. The section shows each place with its state:

| State | What it means |
| --- | --- |
| Ready | It passed, under the setup command and checks saved now. New sessions start from it. When a check ran and failed on the default branch's own code (main is red), it is still ready and says so: "Ready · main's checks fail: lint". |
| Building | A build is running. |
| Failed | The latest build failed because of the sandbox: the repository could not be cloned, setup failed, the prepared sandbox could not be kept, or the sandbox could not run a check (an **environment problem**, such as a pnpm that is not the one the repository pins). The section shows which check, what kind of problem, and the end of its output. A failed build never replaces the last one that passed: if that one still matches the saved settings, sessions keep starting from it. |
| Stale | The setup command or the checks changed since it was built, or the image is no longer at that place. Sessions start cold until it is rebuilt. |
| Build interrupted | The build stopped before it ended, through no fault of the repository. It says **Build interrupted — trying again** and is tried again twice, 90 seconds apart, then says **Build interrupted after two retries**. |

An environment needs a saved setup command: without one the section says to save one first. The first is built where the repository's agents and work items run, after the first of them starts there; **Build one on** a place builds one where there is none yet.

It is rebuilt:

- on the **Rebuild** schedule: **Nightly** (the default once a setup command is saved), **Every 12 hours**, **Every 6 hours**, or **Off**;
- 10 minutes after a push to the default branch (or a merged pull request), at most an hour after the first of several;
- 2 minutes after you save the setup command or the checks;
- when you choose **Rebuild** for a place, or **Rebuild all** where there are several.

A build takes sandbox time like an agent, counts as one of your running agents while it runs, and is held to the same limits. When a limit is reached it waits, says why, and tries again later. It is built only on machines left on **Any feature** under [Let features use it](/docs/machines#let-features-use-it), never on one set to **When named** or **Never**, and waits while a machine is offline. A repository with saved secrets has no environment. Each agent runs on its own image, so an environment is built for the agent of your latest agent or work item on the repository at its place (Windlass where that place cannot run the agent), and the section names it: only that agent's sessions start from it, and another agent's start cold. Once the environment is a day old, a cold start with another agent builds it again for that agent. On this platform an environment is built in one [hosted size](/docs/start-an-agent#hosted-sizes), that of the repository's latest agent or work item here (else its saved size, else **Medium**), and only sandboxes of that size start from it: one of another size starts cold.

### Network

Where the platform limits its hosted sandboxes' network (**Restricted**, see Security), the repository's agents reach the model API, GitHub, the bucket that keeps their memory and the hosts the platform allows. Here you can let them reach more, for every hosted agent on the repository. It changes nothing for agents on your own machines. A [cross-repo feature](/docs/factory#cross-repo-features)'s own agent, which plans over both repositories, reaches what each one's list allows; each of its subtasks gets its own repository's.

**Hosted sandboxes** makes the hosted sandboxes of the agents you start on this repository reach less than the platform allows. It is yours, like the list: other people's agents on the same repository are unaffected. It only ever narrows what the platform allows, never widens it; **As the deployment**, the default, changes nothing.

- **Restricted**, offered only where the platform leaves hosted sandboxes open: the model API, GitHub, the npm, PyPI and GitHub download hosts, and this list.
- **Only this list**: the model API, GitHub and this list, without the hosts the platform allows for every sandbox.
- **GitHub and the model only**: the model API, GitHub and the platform's own hosts. Dependency installs, package registries and every host of this list fail, and a host an agent asks for cannot be allowed. It is not a seal: GitHub stays reachable because the platform clones and pushes from inside the sandbox, so an agent talked into it by text it read can still push the code, or a secret it can read, to someone else's repository with a token that text hands it. It narrows what installs and scripts reach; it does not make it safe to give an agent untrusted text and real secrets.

Under the control, the page names what the repository's hosted sandboxes reach with the setting and the list, and, under **Only this list** or **GitHub and the model only**, warns when the repository has a setup command: it runs in the same sandbox, so an install from any other host fails. Where the setting would do nothing (the platform gives hosted sandboxes no network but the model API, or its git host cannot be named) there is nothing to choose and the page says why. It is for hosted sandboxes only: on a machine of yours, the runner's `--egress` decides. A cross-repo feature's own agent gets the tightest setting of its repositories and, once one of them is set, only the hosts every one of them allows.

A tighter setting reaches a running sandbox at once, and a paused one when it starts again. The agent's **Where it runs** panel names its network on a line of its own, from the moment it is started. The first host its sandbox could not reach under the setting is named in its timeline with the setting as the likely cause, and a link to change it.

**Presets** are named sets of hosts, chosen with a checkbox each. A preset the platform allows for every sandbox already is shown checked and cannot be changed here (unless **Only this list** or **GitHub and the model only** leaves it out; under the latter the presets and hosts cannot be changed, since they do nothing).

| Preset | For | Hosts |
| --- | --- | --- |
| npm registry `@npm` | npm, pnpm, Yarn and Bun packages | `registry.npmjs.org`, `registry.yarnpkg.com` |
| PyPI `@pypi` | pip, uv and Poetry packages | `pypi.org`, `files.pythonhosted.org` |
| GitHub downloads `@github` | Release assets, raw files and archives | `github.com`, `codeload.github.com`, `objects.githubusercontent.com`, `raw.githubusercontent.com`, `release-assets.githubusercontent.com` |
| crates.io `@crates` | Cargo packages | `crates.io`, `index.crates.io`, `static.crates.io` |
| Go module proxy `@go` | Go modules and their checksums | `proxy.golang.org`, `sum.golang.org` |
| nodejs.org `@node` | Node.js downloads, and the headers node-gyp builds native addons with | `nodejs.org` |
| Playwright browsers `@playwright` | What `playwright install` downloads, except Chromium on x86_64, which comes from Google Cloud Storage (`@gcs`) | `cdn.playwright.dev`, `playwright.download.prss.microsoft.com` |
| Google Cloud Storage `@gcs` | Every public Google Cloud Storage bucket, anyone's. Playwright's Chromium for x86_64 comes from it | `storage.googleapis.com` |
| Prisma engines `@prisma` | The engines Prisma downloads when it is installed | `binaries.prisma.sh` |
| Debian packages `@debian` | Debian's apt sources | `deb.debian.org`, `security.debian.org` |
| Ubuntu packages `@ubuntu` | Ubuntu's apt sources; the sandbox runs Ubuntu | `archive.ubuntu.com`, `security.ubuntu.com`, `ports.ubuntu.com` |

`@gcs` is a preset of its own because `storage.googleapis.com` serves every public Google Cloud Storage bucket, not only Playwright's: allowed, it lets a command send to or fetch from any of them. The page says so wherever you can allow it.

- **Hosts** are exact names, such as `registry.example.com`: no addresses, ports, paths or wildcards. A repository can allow 40 hosts, presets counted by their hosts, and fewer where the platform's own list leaves less room.
- **Asked for by its agents** lists the hosts a command in one of the repository's sandboxes looked up and could not reach. Choose **Allow** or **Dismiss**. The agent and the repository's scripts choose what a command looks up, so allow only a host you expect. The list keeps 30 hosts; once it is full, a new one is not added, and the agent's timeline says so, until you allow or dismiss some.
- **Look for hosts in the repository** reads the manifests, lockfiles, install scripts and CI files of the default branch, and the setup command, and lists the presets and hosts they name that the sandboxes cannot reach yet, each with where it was found, for example "package.json scripts.postinstall". Nothing is allowed until you choose **Allow** for it: a file in a repository can name any host.

The repository list applies to restricted E2B sandboxes. A turn's **Blocked network requests** row in the session timeline, and a work item's **Network** block, offer **Allow for this repository** for a host this list can allow. On a paired machine, the machine owner controls the runner’s public host list with `--egress-domains`, and the row says so for each host the machine refused. Work-item pull requests include a count of blocked requests.

A change to the list or the setting applies to each hosted agent from its next turn. **Allow for this repository** in an agent's timeline applies at once to that agent's sandbox while a turn is running in it, and otherwise from its next turn. Only you can change this list: it is saved with your settings for the repository.

### Secrets

A repository secret is given to the setup command, to the platform's run of your checks, to MCP servers that read it as `${NAME}`, and to the agent's commands. Where your account has a secret of the same name, the repository's agents get the repository's. Its value is hidden in the timeline, but what a command prints goes to the model.

- A repository can have 50 secrets, and you can have 2,000 over all your repositories.
- A name uses letters, digits and underscores, does not start with a digit, and is up to 64 characters long. Names that would change how the sandbox or an agent runs are refused, such as `PATH`, `HOME`, `ANTHROPIC_BASE_URL` or names starting with `WLP_`, `CLAUDE_`, `CODEX_` or `OPENCODE_`. `GH_TOKEN`, `GITHUB_TOKEN`, `NPM_CONFIG_*` and model keys such as `OPENAI_API_KEY` are allowed. An agent is not given a model key it would sign in with itself (Claude Code: `ANTHROPIC_API_KEY`; Codex: `OPENAI_API_KEY`; Windlass: the key variable of the provider whose key pays for it); the timeline says so, and you can save the key under another name for your tests.
- A value is at least 8 characters long, so it can be found and taken out of what the platform shows, and at most 16,384 bytes. It can have several lines.
- A saved value cannot be shown again.

### MCP server approvals

An agent asks before it starts an MCP server that the repository names: **Start this project's MCP server "…"?**, or for a server at an address **Connect to this project's MCP server "…"?**. When you choose **Start it for this project** or **Connect for this project**, the approval is remembered for up to 30 days; **Not now** remembers nothing. This section lists each approval with when it was given and until when it holds. Choose **Forget** to remove one.

### Overrides

Each row shows what this repository's work runs with and where it comes from (set for this repository, your default, or the default): **Place**, **Agent**, **Plans & reviews** where Windlass plans, and **Hosted size** where the platform has several sizes. Choose **Override for this repository** to change one here, with the same fields as your own defaults; **Use your default** removes the override. Without a size saved here or in your defaults, work items run on **Medium**. A choice made when you file an item still wins. See [Hosted sizes](/docs/start-an-agent#hosted-sizes).

### Delete what is saved

**Delete what is saved…** removes, at once, the repository's setup command, checks, prepared environments and their schedule, network list, its requests and the **Hosted sandboxes** setting, secrets, overrides and remembered approvals. Screenshots and both work item approval settings return to off. Confirm with **Delete**, or choose **Keep it**. The repository's agents stay, with their conversations and workspaces; a sandbox made after this is set up without what was deleted, and their MCP servers are asked about again. Where nothing is saved, the section says so and has no button. This cannot be undone, and a secret's value cannot be read back, so keep a copy of any you still need.

## Usage

The **Usage** page shows your effective limits, hosted sandbox time, what your work items' model turns cost today and kept sandboxes. At the top are **Hosted time today**, **Models today** and, where sandboxes are priced, **Estimated today**, with your kept sandboxes and how many run now. Where the platform has plans, a block shows the hosted minutes of your plan used since the last reset, with **Manage your plan**. **Models today** prices the day's turns as an item's cost is priced: what your API keys paid, and, where a plan carried turns, what they are worth at API prices, for example "$1.20 on your keys + ≈ $3.40 included in your plans". Model tokens are under **Details**. The deployment operator sets account limits.

### Daily model tokens

Windlass turns on ChatGPT count input and output once toward the daily model cap, including on paired machines. For turns on your API keys, Usage reports tokens under the selected provider. Hosted time counts for either kind of turn. The allowance resets at 00:00 UTC. If a cap is set and you reach it, running turns finish, new Factory turns wait and new interactive prompts show when you can try again.

### Sandbox time

Sandbox time is the time your agents' sandboxes run: while an agent works, and for a short while after. A paused sandbox uses none. The default is 2 hours of sandbox time a day, for all your sandboxes together. The allowance is whole again at 00:00 UTC.

**Hosted time today** shows time used and time left. Open **Details** for time held and the reset time. A running sandbox holds 5 minutes at a time ahead. A turn needs at least 30 seconds left to start.

When less than a fifth of the day's time is left, the session and the composer warn you. When it is used up, a turn cannot start, and a running turn is stopped at the end of the time it held. Its sandbox is paused with its files as they are, and the conversation is kept.

### Hosted sandboxes you keep

**Usage** shows your limit for keeping hosted sandboxes, running or paused. The default without plans is five (two on Free, ten on Pro). Sandboxes on your own machines are not counted: **My machines** lists them, with the only limits a machine has, the ones its owner set on its runner (`--max-running`, `--max-sandboxes`, and the snapshot and mirror disk limits). With none set there is no cap; the machine's slots and free disk decide. To free one, choose **Free…** beside it under **Kept sandboxes**, then **Free sandbox** (or **Keep it**). While its agent works the button says **Working**: stop its turn first. The dialog says what is lost and what is kept: the workspace's files that are not on GitHub go with the sandbox, while the agent, its conversation and, where the platform keeps one, the copy of the agent's memory stay. The agent's next prompt starts a new sandbox. This cannot be undone.

A finished, failed or cancelled work item frees its sandboxes, including its subtasks' sandboxes as they end. An item waiting for review or an answer keeps its sandbox for three days after its last activity. Later PR feedback starts a fresh checkout of the published branch. If a new turn reaches the hosted kept limit or a runner’s configured kept limit, Windlass frees the least recently used eligible sandbox there. Working turns are protected, and a personal agent is eligible only after more than three idle days.

A hosted sandbox left behind by an agent that no longer exists takes no place, and the platform removes it within 30 minutes. A work item's second reviewer is listed as **Task title · Code review**, and shares its item's place.

### Estimated cost

Where the platform's sandboxes are billed by the second, as on E2B, the page shows an estimated cost: the counted seconds times the provider's published price for the sandbox size. Where there are hosted sizes, **Details** lists each size with its price an hour, and **Today by agent** names each agent's size and prices its time at that size. The daily allowance counts seconds the same whatever the size: a larger sandbox costs more, and uses no more of the allowance. Earlier days in the history are priced at the small size. It is labelled as an estimate. The provider's bill can differ by a few seconds, and by more when a server stops under a running sandbox.

### Other sections

The tabs below the top are:

- **Today by agent**: the day's time, agent by agent, with its estimated cost. **Show held time** adds the time each one holds. Work items are rolled up into one row that leads to **Work items**.
- **Work items**: what the Factory may run for you at once, and what each item may spend. **All limits** lists the rest, such as items filed from connected services each day.
- **Summary**: what finished work cost over the last 7, 30 or 90 days, by size and by type, with what was spent on retries and on items that did not finish. See [What finished work costs](/docs/factory#what-finished-work-costs).
- **Kept sandboxes**: see [Hosted sandboxes you keep](#hosted-sandboxes-you-keep).
- **My machines**, where the platform pairs machines: agents on your machines. They are not counted against your daily sandbox time, running agents or kept sandboxes.
- **Last 14 days**: one row a UTC day, today so far included.

## Limits

These are the deployment defaults without plans or account overrides. Your runner sets its machine’s sandbox capacity. The account’s daily Windlass model-token limit also applies on machines.

| Limit | Default |
| --- | --- |
| Sandbox time on this platform | 2 hours a day, reset at 00:00 UTC |
| Sandboxes running at once on this platform | 3, your agents and work items together |
| Sandboxes kept on this platform | 5 |
| A paused sandbox on this platform | removed after 7 days without use |
| Model tokens | Unlimited |
| Prompt length | 20,000 characters |
| Turn length | 45 minutes |
| Time to answer a question during a turn | 10 minutes; 5 minutes for an approval in a hosted sandbox |
| Note with an answer | 2,000 characters |
| Clone of a repository | 3 minutes |
| Setup command | 10 minutes |
| Pull request title or commit message | 120 characters |
| Pull request description | 4,000 characters |
| Machines per account | 3 |
| MCP servers per account | 20 |
| Account secrets | 50 |
| Secrets per repository | 50 |
| API tokens | 20 |

A question during a turn is one the agent asks while its turn runs, for example to approve a command. The turn holds its sandbox while it waits, so after 10 minutes the question is declined and the agent goes on. In a hosted sandbox an unanswered approval ends the turn after 5 minutes instead, and the sandbox pauses until you send a prompt. A work item never asks this way: its questions end the turn and wait for days if need be.

Work items have their own budgets and one shared daily limit on items filed from connected services: GitHub, GitLab, Linear, Jira, Slack, schedules and webhooks together. See [Factory limits](/docs/factory#limits). On your own machines, your runner sets sandbox limits. Windlass shares the daily model cap shown on Usage. See [Runner reference](/docs/runner#run-options).
