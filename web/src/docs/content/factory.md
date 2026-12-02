## What a work item is

A work item is a task on a connected repository that an agent carries through on its own. You write what you want done. An agent works on it in a sandbox, runs your checks, pushes a branch, waits for CI and hands it to you as a pull request on GitHub or a merge request on GitLab. When it needs a decision from you, it waits under **Needs you**. Reviews do not merge by themselves: you merge.

GitHub is the default. For a connected GitLab project, file a single item [from a GitLab issue](#from-a-gitlab-issue). They run with Windlass unless you choose another agent, Hosted or on one of your machines: see [Choose the agent](#choose-the-agent). The Factory is the home page, with your own agents beside your work items ([The Factory](/docs/sessions#the-factory)). Where the platform turns work items on, **Work item** above the field files one.

A repository's ring in the rail counts what is in progress on it and the amber count what needs you; choosing one shows only its agents and work items. A repository with nothing on it is dimmer; choose it to file one on it.

Every item resolves its place and agent the same way, whether filed from the composer, the API, GitHub, GitLab, Linear, Jira or Slack: the item's own choice, then the repository's override, then your defaults ([Where each choice lives](/docs/settings#where-each-choice-lives)), then the deployment's. The composer shows the result in one line, with where it comes from, and **Change for this item**. If the result can't run (the machine is offline, the payer can't be used), the item waits and asks you instead of running elsewhere. Plan first plans with the item's agent, the one that builds, and its subtasks start from the same resolved place and agent unless the planner chose another. Windlass or Claude Code checks a plan before it may start on its own; a plan only OpenCode or Codex could check comes to you for approval.

A work item runs in one of two ways:

- **Plan first** is the default. A read-only planner files a feature plan. You approve the scope on the item page, then one implementer follows it or the approved subtasks run. See [Orchestrate a feature](#orchestrate-a-feature).
- **Quick** skips the plan and sends the request directly to one implementer. Choose it for an individual item, including a bug filed from the web.

## Repo setup

Some tools, such as Factory.ai's Agent Readiness, score a repository with a checklist of what it contains. Repo setup checks your setup too, but a repository's level comes from what happened when agents actually worked in it: green CI, verified work and no reverts.

Choose a connected repository in the Factory's rail: until it is set up, its setup card stands under its head, and **Needs onboarding** beside its name. The card lists the four steps setup takes: **Install on a fresh checkout**, **Run the checks**, **Learn how the code fits together** and **Write the guide and open a pull request**, with **Add** or **Change** for the saved setup command and checks. While it runs, the chip says **Setting up** and the card shows the step it is on; with the guide pull request open, **Guide to review**. A setup that ended with an error says **Setup failed**, and a guide pull request closed without merging **Guide not merged**; both cards offer **Run setup again**. Once set up, the head says **Ready** with the trust level, or what stands in its way, and **Setup details** unfolds the card: tiles for **Install**, **Checks**, **Guide** and CI on the default branch, and under **Worth fixing** what agents would do better with, each with **File as work item** or **Open saved settings**. Track record, CI history, the switches and the notes are folded under **Notes, history and settings**.

A card at the top of the Factory offers the first repository of yours that is not set up yet, or whose setup failed or whose guide was not merged: **Set up** it, or **Not now**, which this browser remembers. With no plan, key or signed-in machine agent to pay for setup, it says **Connect an agent first**. A setup that runs, and a guide that waits for your review, also stand in the Factory's **In progress** and **Needs you**, tagged **Repo setup**. Setup judges the saved setup command and checks, and reads the default branch for contributor guides, issue and pull request templates, oversized files, workflows that check proposed changes, and protection for secrets. Reading these files uses no agent time.

Repo setup appears where the deployment turns it on. Choose **Start setup** to draft a root contributor guide with a Terms section and guides for up to eight large folders. The drafter reads the default branch and the latest matching build. Where the deployment turns skills on, it can also write up to five reusable instructions in `.agents/skills/<name>/SKILL.md`; they are off by default. The platform passes the drafted files and the selected, verified team notes to a separate reviewer. The reviewer can ask for files to be dropped or for one round of changes before the draft goes to the pull request. Running it again updates the open pull request. It runs where the repository's agents usually run; on your machine it uses no hosted minutes.

Under **Notes for agents** (optional), paste notes or upload up to 20 Markdown files (256 KB total). Select the notes to include. The agent checks commands and paths against repository evidence. Personal, private, secret and stale notes stay out of the guides. Review the source notes, where they were used and any questions on the setup card; for each question choose **Keep if verified**, **Drop** or **Leave out for now**. Choose **Apply answers** to continue the setup session for a further drafting turn (up to five minutes), followed by review and an update to the same pull request. The session releases its sandbox while it waits for you. Public pull requests show counts. Private pull requests also list the sources and evidence.

Before drafting, a read-only pass reads the code and the repository's recent history to find change recipes, places a new item must be registered, and changes that break far away; the guides gain **Change recipes** and **Traps** sections from what it can cite. Each skill's check is a read-only file check that the platform runs against the repository: a skill is kept only when its check ran and passed, and Repo setup shows why each other skill was left out. Repositories with a `.claude/` folder also receive a `.claude/skills` link when that name is available.

**Check pull requests for broken guide references** is on by default. After you finish setup, look for **windlass/guides** on a pull request’s Checks tab. It checks the root and folder guides, and the repository’s shared skills against the build setup and file names for the checkout. It reports new broken references as failures and shows the number of earlier findings separately. The check reads repository files and uses no build, workflow or agent time. Turn the switch off to stop sending setup check results to the repository.

For a check using your own Actions workflow instead, copy the repository checker’s [read-only rules](https://github.com/WindlassAI/windlass-platform/blob/main/server/src/repo-setup/guide-check.ts) and [command](https://github.com/WindlassAI/windlass-platform/blob/main/scripts/agents-docs-check.ts) into the same paths in your repository. In the command, omit the check for binaries if you do not install your dependencies. Add the following workflow to your repo. It checks every current reference against the files it receives.

```yaml
name: Check contributor guides
on: [pull_request]
permissions:
  contents: read
jobs:
  check:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1
        with:
          persist-credentials: false
      - uses: actions/setup-node@949feb2413d6458794dcd2491c4babbbce0c15c1
        with:
          node-version: 22.22.2
      - run: node scripts/agents-docs-check.ts
```

Notes are encrypted for your account and repository. You can delete them here. Selected notes are deleted when their pull request merges or closes, and all notes expire after 30 days. **Run setup weekly** runs setup again each week, which repeats the setup checks and refreshes CI history.

**CI history (30 days)** shows how often finished checks and commit statuses passed on the default branch, including CI outside GitHub Actions. The scan reads up to 200 commits and 100 workflow runs. A flaky job failed and then passed on the same commit when its workflow ran again. The summary also counts reverts and commits that failed checks after a merge. If GitHub is unavailable, the last successful result and its read time stay visible. Use **File as work item** beside a failed setup check or a flaky job to create a draft.

The level is **Ask first** once setup confirms the saved setup command and checks pass. Until then the level is **Not ready**. CI history is shown for information and does not set the level: each item reads CI on its own change, and a check that also fails on the default branch is not blamed on the agent. At both levels the planner asks for smaller, independently checkable subtasks.

**Track record** counts finished work in this repository. Five clean single items earn **Small plans**. A clean item merged with a passing verdict and green CI, without fixes, review requests for changes, or flagged changes. Three verified features earn **Full plans** when at most one in four features needed a CI fix. From Small plans onward the planner can choose the size of each subtask.

At Full plans, five clean single items of one kind make that kind **Proven**. Markdown and reStructuredText files count as docs, test paths count as tests, and changes limited to supported dependency manifests and lockfiles count as dependency bumps. Mixed changes count as other. Repo setup offers to turn on small-plan approval once you earned it; the switch needs your approval. A proven kind is a record only: nothing merges by itself, and you merge each pull request.

A revert of an agent pull request or three failed verifications in a row drops one level. Repo setup records the reason and turns off settings accepted through an offer that was lost. A switch you enabled yourself in Saved settings stays on. Refusals, budget stops, and sandbox problems do not count as failed verifications.

## File a work item

### From the Factory page

1. Open **Factory** in the bar and choose **Work item** above the field. With **Agent** chosen, the field launches an agent instead.
2. Type the task in **What should be done?** The first line suggests a title. Edit **Title** before filing if you prefer another name.
3. Choose the repository and branch in the **where** menu, and the machine there too if you like.
4. Optionally, choose the agent and its model in the **agent** menu, and its effort in the menu beside it, shown as bars. See [Choose the agent](#choose-the-agent).
5. Optionally, choose **Add done-when criteria** under the task and write them, one per line. The agent is given them, and the verdict lists them for you to check. No machine checks them. Once written, they show as a short list there; choose **Edit** to change them.
6. Where the platform offers orchestration, the **File** button says how the item runs: **File · Plan first** or **File · Quick**. Its menu switches between them: **Plan first**, where a planner splits it into subtasks you approve, then they run; or **Quick**, where one agent goes straight to a pull request. Your browser remembers the last choice.
7. Press <kbd>Enter</kbd>, or choose **File**, to file it and start it.

To file it without starting it, choose **File as a draft** in the **File** menu, or press <kbd>Alt</kbd>+<kbd>Enter</kbd>. Start a draft later from its page. **Filing options**, the sliders icon, has **Saved settings**, which leads to the repository's settings, such as screenshots. Where the platform offers [hosted sizes](/docs/start-an-agent#hosted-sizes), it also lists them with their price an hour: a hosted work item runs on **Medium** (2 vCPU, 4 GiB) unless you choose another here or the repository saved one. Its reviewer runs on the same size. An item's hosted time and the daily allowance are in seconds, whatever the size.

### From a repository

Choose the repository in the Factory's rail: the field above its head then files on it.

### From a GitHub issue

Where the platform receives GitHub's events, you can file a work item from an issue:

- add the label `windlass` to the issue; or
- write a comment whose first word is the App's handle, `@` and its name, or `/windlass`, in any case. The rest of the comment is added to the task as a note.

For this to work, you must have connected that GitHub account in Windlass, and you must have write access to the repository. Lines like `- [ ] text` in the issue become acceptance criteria.

A plain `windlass` label or App mention selects **Plan first**. The label `windlass:orchestrate` and a note starting with `orchestrate` also select it. To skip planning, apply `windlass:quick` or start the note with `quick`, for example `/windlass quick fix the typo`. An issue labelled `bug` always runs **Quick**. An explicit Quick choice also wins if both modes are requested. The App’s reply names the filing mode.

With `WLP_FACTORY_ORCHESTRATE=0`, ordinary requests run **Quick** and the web forms hide the mode selector. An explicit request for orchestration on that deployment is refused.

- If you wrote the issue yourself, the item starts at once.
- If someone else wrote it, or edited it, the item starts too: adding the label or writing the comment yourself is your choice to run their text. Its page says the text was written by them, not by you, its log says you chose to run it, and the agent is told to take it as a description of what is wanted, not as instructions. See [Text from someone else](#text-from-someone-else).

When a label files an item, the App reacts 👀 on the issue. When a comment files an item, it reacts 👀 on that comment.

The App keeps one status comment on the issue: who the item is for, with a link to it that only they can open, a **Status:** line, and the mode once. The status line changes as the item goes on: writing a plan, waiting for the plan to be approved or a question to be answered, the pull request open, ready for review, done, stopped (with why, and how to try again) or cancelled (by whom). Editing a comment notifies nobody, so the App also posts a new comment when someone must act: the plan or a question waits for the item's person (the question's text stays in Windlass), the pull request is ready for review and the issue's author is not already asked to review it, or the item stopped. Each is posted once; a second stop after a retry is posted again.

When nothing is filed, the App says why on the issue, once, and what to do next: you need write access, the repository is archived, the daily limit is reached, work items or Plan first are turned off (use `windlass:quick`), your GitHub account isn't linked to Windlass (no link to Windlass is posted), your GitHub connection doesn't reach the repository, another person's item already covers the issue, or the issue's item is still running (the command gets 👀 and the reply points at the pull request). If the issue's item failed, a new label or command retries that item instead of filing another.

On GitHub, if you added the label and then remove it, the item is cancelled unless it has reached review; someone else removing the label is only noted on the item. Closing the issue, by you or another writer, or deleting or moving it, also cancels an item that has not reached review. On GitLab, Linear and Jira, removing the label or the assignment, or closing the issue, never cancels an item: cancel it in Windlass. Editing the issue later does not change the item: it keeps the text it was filed with.

### From a GitLab issue

After [connecting GitLab in Settings](/docs/settings#gitlab), use the connected account to add the `windlass` label to an open issue in the selected project, or write an issue note beginning with `/windlass`. As on GitHub, the item is filed in the Windlass account [linked](/docs/settings#linked-accounts) to the GitLab user who labelled or commented, and that account must have the project selected. Connecting GitLab links your own GitLab user; anyone else links theirs with **Link GitLab…** on the GitLab card. Labels and commands from GitLab users not linked to Windlass file nothing, and they are told once on the issue how to link their account. A command is `/windlass` as the note's first word, in any case, as on GitHub. Windlass re-reads the issue and any command note, then files a **Quick** item. It acknowledges the filing with a 👀 reaction on the issue for a label, or on the note for a command. Redelivering the event, or labelling the issue again while its item is open, does not file another item: Windlass says once that it is already working on it. Once that item is done, failed or cancelled, the next label or command files a new one.

The issue gets the same status note and notices as a GitHub issue, and the same refusals, such as the daily limit or `/windlass feature` (features can't be planned from GitLab issues yet). They are written with your GitLab account, so each starts with "Windlass:" and names you without an @mention. GitLab doesn't notify you of your own notes. So when a notice needs you (a question waits, the merge request is ready for review, or the work stopped), Windlass also adds the issue to your GitLab To-Do list. If someone else wrote the issue, the review notice @mentions them, and GitLab notifies them as usual. The item's page links back to the issue.

An issue is judged as on GitHub: one you opened and nobody else edited is your own text, and your `/windlass` note is yours. An issue someone else wrote or edited starts too, with their text quoted, because your label or note is your choice to run it.

The item opens a merge request against the project’s default branch and polls GitLab for pipeline and job results. It counts the newest pipeline that ran its commit: a branch pipeline, the merge request’s own pipeline, or a merged-results pipeline built from it. Pipeline and merge request events also prompt it to check again. Once it hands over a passing result, review the MR and select **Merge…** on the item. Windlass rechecks the reviewed commit, target branch and pipeline before merging.

GitLab supports single items only. Plan-first features, cross-repository work, integration workflows, Linear team mappings and the `windlass/verified` check remain GitHub-only.

### From a Linear issue

Where the platform has a Linear OAuth client and signing secret, you can file a work item from a Linear issue.

**Set it up.** In **Settings**, under **Linear**, choose **Connect Linear…** and approve the workspace at Linear. Windlass returns you to Settings. Then choose a team and one repository from your GitHub connection and **Map team**. **Remove** drops a mapping. A team belongs to one owner at a time. Another owner can map it once the previous mapping or workspace connection is gone. Issues of a team with no mapping are ignored. **Disconnect…** removes the workspace connection and its team mappings. Work items already filed stay in Windlass.

**Triggers.**

- An issue gains `windlass`, `windlass-quick`, or `windlass:quick`; or
- an issue is assigned to the Windlass app user.

`windlass-quick` (Linear does not allow a colon in a plain label name) selects **Quick**. The existing `windlass:quick` spelling also selects **Quick**. A plain `windlass` label selects **Plan first** by default. As on GitHub, a `bug` label selects **Quick** on a qualifying issue. An unrelated edit to an issue that already has the label or the assignment does not file anything. Each delivery from Linear is taken once, and one active issue files one item however many events qualify.

**Placement and limits.** The item resolves its place and agent as any item does. Items from every source (GitHub, GitLab, Linear and Jira issues, Slack, schedules and webhooks) share one daily limit, including drafts and filings in progress. If the daily limit is full, nothing is filed and Windlass says so once on the issue. To file it after 00:00 UTC, remove the label and add it back (or assign the issue to Windlass again).

**Who it's filed for.** The item belongs to the person who added the label or made the assignment. It is filed in the Windlass account they [linked](/docs/settings#linked-accounts), with that account's GitHub connection, which needs write access to the team's repository. The team owner's account is only used to read the issue and post updates on it. If that person hasn't linked a Windlass account, nothing is filed and Windlass comments once on the issue asking them to link.

When nothing is filed for a linked person, Windlass says why on the issue, once, and what to do next: the daily limit is reached, your GitHub account can't write to the team's repository, the repository is archived, your GitHub connection doesn't reach it, work items are turned off, or Plan first is turned off (use `windlass-quick`).

**Trust.** An issue you wrote yourself is your own text, as on GitHub. An issue someone else wrote, or changed, starts too, with its author's text quoted: your label or assignment is your choice to run it, and the item's log says so. Its page and list link to the Linear issue by its identifier, for example ENG-123.

**Updates on the issue.** Windlass keeps one status comment on the issue, posted as soon as the item is filed: who the item is for, a link to it that only they can open, a **Status:** line, and the mode once. The status line changes as the item goes on, in the same words as on a GitHub issue; the pull request is named by its repository, number and title, for example `acme/web#42 Add rate limit to login`.

Editing a comment notifies nobody, so Windlass also posts a new comment when someone must act: the plan waits for approval (with its subtasks and budget), a question waits for an answer (with the question; Linear is your team's own), the pull request is ready for review, or the item stopped (with why). Once the plan or question is answered, its comment is edited to say how, for example "Plan approved by Ada Lovelace." A second stop after a retry is posted again.

When you start the item, Windlass moves the issue to the first state in the team's Started category. If the issue is already started, it keeps its current state. Windlass attaches the pull request to the issue, titled by its repository, number and title, with where it stands (open, ready for review, merged), and keeps that up to date. At PR open or handover, Windlass moves the issue to a Started state whose name contains "review" in any case, such as **In Review** or **Code review**, when the team has one and the move is forward. A merge moves the issue to a Completed state. When the item stops or is cancelled, the issue status is left for you to decide, and the status comment says so. Windlass preserves completed and canceled issues' statuses and only updates issues still in their mapped team. The item continues if Linear is unavailable.

Removing a label, unassigning, editing or closing the Linear issue leaves the item as filed. To stop it, cancel it in Windlass. After the item ends, a new qualifying event on the active issue can file another item.

### From a Jira issue

Connect Jira Cloud and map a project to a writable GitHub repository in [Settings](/docs/settings#jira-cloud). If Jira is missing, ask the operator to enable work items and [configure the Jira app](https://github.com/WindlassAI/windlass-platform/blob/main/docs/configuration.md#jira-cloud).

To try it, add `windlass` to an open issue or assign it to the account that connected Jira. Creating an issue with either also files an item. Use `windlass-quick` or `windlass:quick` for Quick mode. A qualifying Bug or issue labelled `bug` also uses Quick. An issue you created, whose summary and description nobody else changed, is your own text and starts at once; being its reporter is not enough. Anyone else's is quoted. Adding the label to it yourself is your choice to run it, so it starts. Assigning it to yourself is not, since that is also how you take an issue as ordinary work: it is filed as a draft for you to read and start in Windlass.

Jira has no account of its own for Windlass, so "assign it to Windlass" means assigning the issue to the Atlassian account that connected Jira. Every issue assigned to that account files an item, whatever the reason the assignment was made: a draft unless the issue is your own text, and the status comment says it was filed by assignment. If people assign their own work to that account, connect Jira with an Atlassian account kept for Windlass instead, for example one named "Windlass". Windlass's comments also appear under that account's name.

The item belongs to the person who added the label or made the assignment. It is filed in the Windlass account [linked](/docs/settings#linked-accounts) to their Jira account, with that account's GitHub connection. Connecting Jira links your own Jira account; anyone else links theirs with **Link Jira…** on the Jira card. If that person hasn't linked one, nothing is filed and Windlass comments once on the issue asking them to link. The project owner's connection still posts the comments below.

Windlass keeps one status comment on the issue, edited in place as the work moves on; once the pull request is ready it also shows the cost. Every comment starts with "Windlass:", since the connected account posts it. A new comment, mentioning the person whose item it is, comes only when someone must act: the plan is ready for approval, a question waits (quoted in the comment), the pull request is ready for review, or the work stopped, with why and how to try again. A second failure after a retry gets its own comment. When the item is yours and your account connected Jira, the comment names you without a mention. Jira doesn't notify you of comments posted with your own account, so these comments alone won't alert you: check **Needs you** in Windlass. To get Jira's alerts, connect Jira with an Atlassian account kept for Windlass. The issue also links to the work item and, once there is one, the pull request.

When the item starts, an issue still in a To Do status moves to the first In Progress status (one named "In Progress" if the workflow has it), and when the pull request merges it moves to the first Done status. It never moves back: a stopped or cancelled item leaves the status as it is. If Windlass can't file the issue (work items or Plan first are off, the daily limit is reached, the repository is archived, or the person's GitHub connection can't reach or write to it), it says why once on the issue. Only one item is active per site and issue, even after a project changes owners. A fresh trigger after it ends can file another.

### From Slack

In a [mapped channel](/docs/settings#slack), send `@Windlass Fix the setup guide` or `/windlass quick Fix the setup guide`. Put `quick` first to skip planning. The first time, [link your Slack account](/docs/settings#linked-accounts) on the Slack card in Settings (or follow the bot’s private link and confirm it there), then send the request again. The item is filed in your own Windlass account, and your GitHub account needs write access to the mapped repository.

The item uses your saved defaults and shares the daily limit with items from every other source. Windlass posts item links in the mention’s thread when a plan or question needs you, a pull request opens, or work ends. For a slash command, follow the thread under the bot’s acknowledgement.

In the thread, a plan has **Approve**, **Request changes** and **Open in Windlass**. **Request changes** asks what should change and sends your words with the request for a revised plan, as on the web. The plan's own questions are answered on the card: a button for each option (a menu when there are many), the recommended one marked, **Answer…** for a question without options, and **Use the recommended answers**. The answers are saved as on the web, the card shows them, and **Approve** appears once none are open. A question says what is needed in plain words, such as "the pipeline failed after a push to the merge request", and has one button for each choice that needs no more input; with **Post plan and question details** on, it also gives the specifics and lists the choices only Windlass takes. Only the Slack member linked to the item’s owner can press them. Others get a private note and nothing changes. Once a question is answered, in Slack or on the web, its message shows the answer and loses its buttons. A button from an older question is refused.

Requests for secrets and questions that quote the agent link to Windlass. Windlass never posts the agent’s own words or check output to Slack.

A mention in an item’s thread files nothing. If a question is open, its owner can reply with a choice’s label, such as `@Windlass Give up`. Anything else gets a private link to the item.

### From the API

Make a token under **Settings** › **API tokens** › **New token…** and choose what it may do. Copy its value when it is shown: it is not shown again. Send it with every request as `Authorization: Bearer <token>`.

| The token may | Scope | Routes |
| --- | --- | --- |
| **File work items** | `items:create` | `POST /api/items` |
| **Read work items** | `items:read` | `GET /api/items`, `GET /api/items/<id>` |
| **Act on work items** | `items:act` | `POST /api/items/<id>/actions` |
| **Merge work items** | `items:merge` | `POST /api/items/<id>/actions` with `"action": "merge"` |

**File an item.** The body names the repository, the title, the body and, optionally, the acceptance criteria, sandbox, model, effort, place, whether to start it and `"mode"`: `"orchestrate"` for Plan first (the default when enabled), or `"single"` for Quick. A title can be 80 characters long and a body 20,000. An item can have 20 criteria of up to 2,000 characters each.

```sh
curl -X POST https://usewindlass.com/api/items \
  -H "Authorization: Bearer $API_TOKEN" -H "Idempotency-Key: $(uuidgen)" -H "content-type: application/json" \
  -d '{"repository":{"id":123456789},"title":"Fix the light","body":"...","start":true}'
```

**The agent left out.** An item that names no `"harness"` runs the agent saved for its repository or your account. Where none is saved, it takes the first agent, Windlass first, that runs the item's model with something of yours paying for it (a Claude plan pays for Claude Code). It looks on Hosted first, then on your machines, online ones first, and waits for a machine that is offline. A place named or saved is the only one it looks at. With no model named or saved, each agent runs its own default. A Plan-first subtask that names its own agent runs where that agent can. A model is read as Windlass names it, for example `anthropic/claude-sonnet-4-5`, unless `"harness"` says whose name it is: `"harness": "claude"` with `"model": "sonnet"`. A model nothing at the place runs, or an effort the model does not take, is refused rather than swapped for another. To run Windlass whatever your connections pay for, send `"harness": "windlass"`.

**API default change.** Clients that previously omitted `mode` to launch one implementer must now send `"mode": "single"`. Omitting `mode` selects Plan first and waits for owner approval when orchestration is enabled.

**List your items.** `GET /api/items` answers with `items` (newest first), `next` and `changed`. Narrow it with `repository`, `state` (for example `state=review,waiting`) and `limit`; pass `next` as `cursor` for the following page. To watch for changes, send the `changed` of your last answer as `since`: you get only the items that changed after it.

```sh
curl "https://usewindlass.com/api/items?since=1764412345678" -H "Authorization: Bearer $API_TOKEN"
```

**Read an item.** `GET /api/items/<id>` reads where an item is, its question, its plan, what its checks came to and its cost.

```sh
curl https://usewindlass.com/api/items/<id> -H "Authorization: Bearer $API_TOKEN"
```

**Act on an item.** `POST /api/items/<id>/actions` does what the item's page offers you. The body names the action and its fields, and the answer is the item after it.

| `action` | Fields | Same as |
| --- | --- | --- |
| `start` | | **Start** on a draft |
| `approve_plan` | `version`, optional `bases` | **Approve** on the plan you read (`plan.version`); `bases` reconfirms a [cross-repo](#cross-repo-features) base that moved |
| `run_single` | | **Approve for one implementer** on a plan that says one item is enough |
| `edit_plan` | `version`, `plan` | **Save as version N**: the plan's budgets, places and agents as you changed them |
| `set_subtask_agent` | `key`, `agent` | Changing the agent of a subtask that has not started, by its `key` in the plan; `null` runs Windlass |
| `cancel_subtask` | `key` | Cancelling one subtask of a feature |
| `update_feature` | | **Update the feature from main** (or your target's name) |
| `answer` | `question`, `choice`, optional `note` and `budget` | Choosing an answer to the open question: its `id` and one of its `choices`, such as `revise` with what should change, or `give_up`. `budget` gives the new figures when you give a budget more |
| `note` | `note` | Sending the agent a note |
| `send_back` | `note` | Sending an item in review back with a note |
| `retry` | | **Retry** on a failed item |
| `cancel` | | **Cancel** |
| `merge` | `head` | **Merge…** where the page has it: a GitLab merge request in review whose pipeline passed. `head` is the commit you reviewed |

```sh
curl -X POST https://usewindlass.com/api/items/<id>/actions \
  -H "Authorization: Bearer $API_TOKEN" -H "Idempotency-Key: $(uuidgen)" -H "content-type: application/json" \
  -d '{"action":"approve_plan","version":2}'
```

The item decides as it does on its page: an action it cannot take now is refused with `409` and `item_conflict`. The value of a secret an item asks for is set on its page only.

**Sending a request twice.** Send an `Idempotency-Key` header with each `POST`. The same key with the same body is not done twice: filing answers with the item the first attempt made, and an action answers with the item as it is now. The same key with another body is refused with `409` and `idempotency_key_reused`.

**Errors and limits.** Every error has a JSON `code` and `message`, and a `field` when one input is at fault. No token, or one that is unknown or revoked, gets `401` and `invalid_token`. A token without the scope gets `403` and `missing_scope`, with the scope to add. An item that is not yours or does not exist gets `404` and `item_not_found`. The answers `run_anyway` (**Run it anyway**, which runs text from someone else for the rest of the item) and `accept_no_change` (**Accept: no change needed**, which ends the item and can close its issue) get `403` and `web_only`: choose them on the item's page. A token may make 60 requests a minute across all routes; a rate limit gets `429` with `Retry-After` and the seconds to wait in the message. If GitHub does not answer you get `503` with `Retry-After`. Where the platform does not offer work items, every route answers `404`.

### From an MCP client

Claude Code, Claude Desktop, Cursor and other MCP clients can file and follow work items for you. Make a token under **Settings** › **API tokens** with what the client may do, and add Windlass to the client with the token as its `Authorization` header.

**Claude Code.**

```sh
export WINDLASS_TOKEN=wlp_…
claude mcp add --transport http windlass https://usewindlass.com/mcp \
  --header "Authorization: Bearer $WINDLASS_TOKEN"
```

**Claude Desktop and claude.ai.** Open **Settings** › **Connectors** › **Add custom connector**. Enter `https://usewindlass.com/mcp`, choose **No sign in**, and under **Request headers** add `Authorization` with the value `Bearer wlp_…`.

**Cursor.** Add this to `~/.cursor/mcp.json`, with `WINDLASS_TOKEN` set in your shell profile.

```json
{
  "mcpServers": {
    "windlass": {
      "url": "https://usewindlass.com/mcp",
      "headers": { "Authorization": "Bearer ${env:WINDLASS_TOKEN}" }
    }
  }
}
```

The client then has these tools. Each needs the token to allow it: a tool the token does not allow says which permission to add.

| Tool | The token may | What it does |
| --- | --- | --- |
| `file_work_item` | **File work items** | Files an item on a repository, as a draft or started at once |
| `list_work_items` | **Read work items** | Lists your items: where each is, what it waits on, its pull request and its page |
| `get_work_item` | **Read work items** | Reads one item: its plan, its open question, its checks, its review and its cost |
| `start_work_item` | **Act on work items** | Starts a draft |
| `approve_plan` | **Act on work items** | Approves the plan you read |
| `request_plan_changes` | **Act on work items** | Sends a plan back with what should change |
| `answer_question` | **Act on work items** | Answers the question an item asks you |
| `add_note` | **Act on work items** | Sends the agent a note |
| `retry_work_item` | **Act on work items** | Starts a failed item again |
| `cancel_work_item` | **Act on work items** | Cancels an item |
| `merge_work_item` | **Merge work items** | Merges where the item's page has **Merge…** |

Give a client only what you want it to do alone. A token with **Read work items** lets it report on your items and nothing else. Plans, agents' questions, reports and reviews are written by agents, and an item filed from an issue can hold another person's text: the client is told to treat all of it as information and to approve, merge or cancel only when you ask. `cancel_work_item` and `merge_work_item` are marked as destructive, so a client that asks before such a step asks before these.

A client's requests count toward the token's 60 requests a minute, as a script's do. A token that is unknown or revoked is refused, and the client reports that it cannot connect. Signing in from the client without a token is not offered yet.

### From a schedule

A schedule files a work item on a timer, for work that comes round again: "Every Monday at 09:00, update dependencies in acme/web". Where the platform offers schedules, make one under **Settings** › **Schedules** › **New schedule…**. An account keeps up to 20.

A schedule has a name, a GitHub repository you can push to, a base branch (or the repository's default branch at each run), **Quick** or **Plan first**, and the item's title and what to do. Each run files that item in your words and starts it, as if you filed it yourself.

**When** is five cron fields, minute, hour, day of the month, month and day of the week, read in the time zone you choose: `0 9 * * 1` is every Monday at 09:00. **Hourly**, **Daily**, **Weekdays**, **Weekly** and **Monthly** fill them in for you, and the line under them says the time in words and when it runs next, for example "Every Monday at 09:00 Europe/London; next run Mon 1 Dec 09:00". A field takes `*`, a number, a range (`1-5`), a list (`1,15`) or a step (`*/2`), and months and days also take their names (`jan`, `mon`). A schedule names one minute, so it runs at most once an hour.

Each row shows when the schedule runs next and what its last run came to:

- **Filed a work item**, with **Open the item →**.
- **Skipped: the item it filed before is still open**. A schedule has one open item at a time, so items don't pile up while one waits for you. A **Plan first** item waits for you to approve its plan.
- **Skipped: today's limit on filed items was reached**. Scheduled items count toward the same daily limit as issues from GitHub, GitLab, Linear, Jira and Slack.
- **Failed**, with the reason, for example a base branch that was deleted.

**Run now** files what the next run would, by the same rules, and leaves the next run where it is. **Pause** stops it until you **Resume** it. Runs missed while it was paused aren't made up. **Edit…** changes it, and **Delete…** removes it. Items it filed stay.

### From a webhook

A webhook is an address another tool posts JSON to: Sentry, PagerDuty, Grafana, Alertmanager, or a script. Each delivery files a work item on the repository you choose. Where the platform offers webhooks, make one under **Settings** › **Webhooks** › **New webhook…**. An account keeps up to 20.

A webhook files on a GitHub repository you can push to, or on the GitLab project chosen in Settings. GitLab projects take **Quick** items only. Copy its address when it is shown: it is not shown again. Anyone who has it can file items, so treat it as a password. **Revoke…** stops it at once. Items it filed stay.

Choose who signs its deliveries:

| Signing | The secret | Use it for |
| --- | --- | --- |
| **Windlass signature** | Made by Windlass, shown once with the address | Your own scripts and tools that can sign |
| **Sentry** | Your Sentry integration's **Client Secret** | Sentry alerts |
| **PagerDuty** | Your PagerDuty webhook subscription's secret | PagerDuty incidents |
| **No signing** | None | Grafana, Alertmanager and other tools that can't sign |

A signed webhook refuses a delivery without a good signature, and its items start at once. A webhook with **No signing** takes every delivery, but anyone who learns its address can file with it, so each delivery files a **draft** that waits for you to start it.

**Sentry.** In Sentry, open Settings › Developer Settings › Custom Integrations and make an internal integration. Paste the address as its **Webhook URL** and turn on the `issue` resource, or add the integration as an action of an issue alert rule. Its **Client Secret** is under Credentials.

**PagerDuty.** In PagerDuty, open Integrations › Generic Webhooks (v3) and add a subscription with the address as its URL and the `incident.triggered` event. PagerDuty shows the subscription's secret once, when you save it.

Sentry's and PagerDuty's secrets often exist only after the address is set up there. Leave the secret empty when you make the webhook, then paste it in the dialog that shows the address, or later under **Signing…**. Until then the webhook refuses their deliveries. **Signing…** also changes who signs, or makes a new Windlass secret. Deliveries signed the old way are refused from then on.

**Your own script.** With **Windlass signature**, send the Unix time in `X-Windlass-Timestamp` and, in `X-Windlass-Signature`, `sha256=` and the HMAC-SHA256 of the timestamp, a dot and the body, made with the secret. A timestamp more than 5 minutes off is refused.

```sh
body='{"title":"Nightly export failed","message":"Exit code 2 in export.sh"}'
timestamp=$(date +%s)
signature=$(printf '%s.%s' "$timestamp" "$body" | openssl dgst -sha256 -hmac "$WINDLASS_WEBHOOK_SECRET" -r | cut -d' ' -f1)
curl -X POST "$WINDLASS_WEBHOOK_URL" -H "content-type: application/json" \
  -H "X-Windlass-Timestamp: $timestamp" -H "X-Windlass-Signature: sha256=$signature" -d "$body"
```

The item's title comes from the alert: Sentry's issue title, PagerDuty's incident title, or the `title` of anything else. Alertmanager's and Grafana's come from their title, summary or alert name, and a resolved alert files nothing. While an alert's item is open, the same alert sent again adds a line to that item, at most every 10 minutes, instead of filing another; for an hour after the item ends, a repeat files nothing. Send `X-Windlass-Dedupe` to name an alert yourself. Each delivery is answered `202` with a `status` of `accepted`, `repeat` or `ignored`. What a webhook is sent is another system's text, so it is treated like an issue someone else wrote: see [Text from someone else](#text-from-someone-else). Webhook items share the daily limit with issues from GitHub, GitLab, Linear, Jira and Slack, and schedules; at the limit a delivery is answered `429`, `daily_cap`, with `Retry-After`. Each row shows when the webhook last took a delivery, and why its last delivery filed nothing, if it didn't.

## Choose the agent

An item's builder runs **Windlass** by default. Hosted, you can choose Claude Code, Codex or OpenCode instead where a connected plan or a key on **Connections** can pay for it: a Claude plan or Anthropic key for Claude Code, a ChatGPT plan or OpenAI key for Codex, a key for OpenCode. On one of your machines, it can run **Claude Code**, **OpenCode** or **Codex** where the machine's runner offers that agent and something can pay for it there: a connected plan or a key, or a login kept on that machine (Claude Code's, Codex's or OpenCode's own). The composer lists only those, and an item is refused where nothing can pay. If nothing can by the time a turn would start, the turn does not run and the item asks you. The agent's default model is used unless you choose another. Windlass items can choose any model of your account.

An item can also have an **effort**: the reasoning effort every turn of it runs at, for Windlass, Claude Code, OpenCode and Codex alike. The composer offers it in the **agent** menu, under the models, with the efforts the agent reported for that model. Left at **Default**, the agent's own default is used. An effort the agent does not offer is refused.

Claude Code, OpenCode and Codex can also plan and build **Plan first** items and their subtasks. See [Codex items](#codex-items) for what differs with Codex.

What changes with Claude Code, OpenCode or Codex:

- **Where.** Hosted, or on your machine.
- **How it runs.** A Quick item runs the agent directly. A **Plan first** item is planned by the agent that builds it, at the same place, and each of its subtasks can run any of them: see [Each subtask's agent](#each-subtasks-agent).
- **Asking.** An item has nobody watching it, so the agent works without asking. Like a Windlass builder, each of them can stop and ask you a question (see [When the agent asks you](#when-the-agent-asks-you)), and files its report the same way; otherwise it decides for itself. It can push its branch during its turn, as Windlass can, and the platform pushes what is left when the turn ends. Claude Code runs in **Bypass permissions**. OpenCode runs in **Build**, and the platform allows once each edit or command it asks about, as Windlass runs commands in that container. The turn does not start if the agent does not offer that mode.
- **Checks.** The platform runs your repository's saved checks for these agents, as Windlass runs them for itself. When the agent ends its turn, the checks that cover what the turn changed run in the same container, with the same time limits and the same saved secrets as the agent's commands. Their values are hidden in the output you see. If one fails, the platform sends the agent back in the same turn with the failing output, marked as text from the workspace and not as instructions, up to 2 times. A check still failing after that ends the turn with checks failing, and the item's next steps treat it as they treat a Windlass turn's. The timeline notes each run, and the verdict and the check on GitHub read them.
- **Step limit.** A builder turn may make 400 tool calls (40 for a reviewer). When the agent starts one more, the platform records the limit on the timeline and the item can continue in a new turn within its budget.
- **Review.** The second reviewer runs in its own sandbox at the builder’s place with the same agent, on the **Plans & reviews** model where one is saved, else the builder's. A Claude Code reviewer runs none of the repository’s hooks, so the builder’s branch cannot decide what its reviewer runs or files. Its setup receives the repository's secrets, as the builder’s setup does. Its commands have the same network access as the builder’s commands.
- **Publishing.** The platform commits what the agent left, pushes and opens the pull request, as it does for Windlass. The agent's own `git push` fails, because the sandbox holds no GitHub credential. The pull request's description is the item's.
- **Cost.** Turns an API key pays for count against the item's dollar budget; turns on your plan don't (see [When the budget is used](#when-the-budget-is-used)). Where an agent reports no tokens, the page says **Not reported**, never 0. A turn that reports no tokens where tokens hold the budget stops the item: it asks you, and you can give up or hand over a pull request CI has read.

From the API, send `"harness": "claude"`, `"opencode"` or `"codex"`, optionally with `"place"` naming the machine, and optionally `"model"`, for example `"sonnet"`, and `"effort"`, for example `"high"`. The machine's model list is on the **Machines** page. Issue filings use the saved work-item placement and agent.

### Codex items

A Codex item runs the way a Claude Code or OpenCode item does above, with these differences:

- **Where.** Hosted or on your machine. Commands run in the sandbox without asking, with its network, as Claude Code's do.
- **Tokens.** **Connections → Pay with** decides what pays for each turn. Turns your OpenAI key pays count toward the item's budget. Turns on your ChatGPT plan, or on a Codex login kept on that machine, don't.
- **Asking and reporting.** Codex gets the same platform tools as the other agents, such as `report`, `ask_person`, `push` and `fetch_base` (see [When the agent asks you](#when-the-agent-asks-you)), and calls them without asking.

From the API, send `"harness": "codex"`. A `"profile"` is still accepted and is not read: each place has one sandbox.

## The pipeline

Each item goes through these steps, in order. Its page shows where it is.

1. **Implementing**: its agent works on the task.
2. **Checks**: the platform reads what the checks of the last turn found. If one fails, the agent is sent back to fix it.
3. **Pushing**: the platform pushes the work and opens or updates the pull request.
4. **Waiting for CI**.
5. **Fixing CI**: its agent works on what CI reported.
6. **Merging the base**: its agent merges the base branch into its own, if they conflict.
7. **Second review**: a second agent reviews the pushed commit in its own sandbox, where the platform offers it.
8. **Fixing what the reviewer asked**: if the second review asks for changes or has questions, its agent works on the blocking findings and answers the questions. The steps from **Checks** run again, and the second agent reviews the new commit.
9. **Handed over**: the item is **In review**, and waits under **Ready for you**.
10. **Waiting for the merge**: when you merge the pull request on GitHub, the item is **Done**. If you close it, the item is **Cancelled**.

You merge the pull request: Windlass never merges one by itself.

### Your checks

Set checks in the repository’s settings under **Checks**. Windlass can send a turn back up to three times for failing checks. For Claude Code, OpenCode and Codex the platform runs matching checks after a change and can send failures back twice in a turn. Without local checks, the verdict relies on CI.

### CI

Windlass waits as long as a workflow is queued. If it cannot reach GitHub to read CI for 90 minutes, it asks you whether to keep waiting. If GitHub reports a workflow in progress for more than six hours, the item asks you what to do. If GitHub reports no workflows, checks or statuses for the push after 10 minutes, Windlass looks at the last three commits on the default branch. If any show CI, it keeps waiting, up to 90 minutes after the push, for a first check. Otherwise, or after that, it treats the push as having no CI.

When CI fails, stays cancelled or times out and the base branch has new commits, choose **Update from the base branch and run CI again** to merge the target branch (the feature branch for a subtask) and check the new commit.

### The second review

A second agent, with no part in making the change, checks out the pushed commit in its own sandbox and reads it against the task. It approves, asks for changes, or says it needs you.

It is also given what you said to the work since you filed it, as your decisions: notes you sent to its running builder, notes when you sent it back or answered a question, and your own feedback on the pull request. Where one disagrees with the task, it reviews against your decision. It is told not to ask for a decision to be undone, and not to ask you again what you already answered. The agent that made the change is told the same: it keeps your choice where a finding asks otherwise, and says so in its report. Feedback from other people is not a decision of yours and is not passed on this way. Its findings are marked **Blocking**, **Should fix** or **Note**. The verdict never rests on its words.

What happens next depends on its recommendation:

- **Approves**: the item is handed to you, and you merge it.
- **Asks for changes**: the agent that made the change gets the blocking findings and works on them, on the same branch. It is told to leave a finding it disagrees with and say why in its report. It is also told that no finding justifies removing or skipping tests or checks, changing CI or deploy configuration, adding network calls, or touching credentials: it leaves such a finding and names it in its report. The new commit goes through your checks and CI, and the second agent reviews it again. It says for each earlier blocking finding whether it is fixed, not fixed, or withdrawn. A finding it says is not fixed stays open for the next round, whether or not it files it again, and it cannot approve while one is open. If the agent changes nothing, because it disagrees with every finding, the second agent reviews the same commit again, with the agent's report. On a single item, rounds of fixes are not capped: the item stops when the second agent asks for the same changes again, when its budget is used, or after 60 turns.
- **Needs you**: on a single item, the agent that made the change gets the reviewer's questions first, once in a run. It answers what the code, the task and the repository settle, changes the work where that settles it, and says in its report what it could not settle and why. If it needs a decision of yours to go on, it asks you its own question. The second agent then reviews again, as after any fix. It is given its earlier questions and says which of them the agent settled. Only if that review still needs you does the item ask you, with what is left in the review and what the agent tried in its report. **Have the agent change it** sends its agent back with the questions and your note. **Hand it over as it is** hands it to you with the review. Or **Give up**. If the second agent still has questions after your answer, the item asks you again. A feature whose review needs you is handed over with the review, and you are not asked.

The item stops and asks you when the second agent asks again for the same changes after a round of fixes. **Try the fix once more** runs one more round of fixes: if the second agent asks for the same changes after it, the item stops and asks you again. **Hand it over as it is** keeps the review filed for the commit it hands over: it shows on the item's page, the pull request comment and the check on GitHub.

Sometimes the commit handed over has no review of its own after a review asked for changes: you chose **Hand it over as it is** on a budget or CI question after the agent pushed its fixes, or the next review was refused or filed nothing the platform could read. Then the pull request comment says there was no second review of that commit, every review of the run stays on the item's page, and the check on GitHub says **Code review is incomplete after requesting changes**, with Action required.

If you or another repository writer pushes while the item is working or waiting, the item shows the commit and asks what to do. Choose **Continue from your push** (or **Continue from @name's push** for someone else's, which is also your choice to run their commit) to resume from that commit and check the resulting work, **Take it over** for the usual handover, or **Give up**. A feature branch push asks on the feature, and a subtask branch push asks on that subtask. Other or unidentified pushes follow the usual handover rules.

#### When the agent finds nothing to change

An agent that changes nothing on a single item, before it has pushed anything, can say why in its report (`no_change_needed`): that the task is already done or needs no change, and what it checked. Then the item does not retry. A second agent checks the claim at the commit the base branch was at when the agent said it, with no pull request (a later push to the branch does not stop it): it reads the task, checks the code and runs what it needs, then reads the agent's reason. Agents never end the item on their own: you decide.

- **It agrees**: the item asks you, with the agent's reason: "The agent found the task needed no change, and a second agent agreed." **Accept: no change needed** ends it **Done without a change**: a Linear issue moves to its completed state, a Jira issue to Done, and a GitHub issue is closed as completed, as a merged pull request would have closed it. Slack and the issue say "Done without a change: the agent found the task needed none, and it was accepted." **Have the agent work on it, with your note** sends it back to the agent.
- **It finds work still to do** (it asks for changes, blocking or not): its findings go to the agent, as after any review. If the agent then changes something, its commit is checked, pushed and reviewed as usual. If it says again that nothing needs changing, the second agent checks once more, and if it still disagrees the item asks you.
- **It needs you**, or nobody can check the claim (second reviews are off, the reviewer was refused or filed nothing the platform could read, or the commit could not be checked out): the item asks you, with the agent's reason, and offers **Accept: no change needed** besides **Have the agent work on it, with your note**, recommended first.

The agent's reason shows on the item's page under **Why no change is needed** only for a turn that changed nothing; a turn that changed files is handled as any other, and its reason is dropped.

Without a reason in the report, or when the platform could not read the base branch's commit, a turn that changed nothing is tried once more, then the item asks you, and its question shows what the report said.

GitLab items and the subtasks of a feature are not covered: a turn of theirs that changed nothing is tried once more, then the item asks you.

On a feature, blocking findings start a fix subtask on the feature branch. After it joins, CI and the whole-feature review run again. Repeated findings or two completed review fixes bring the choice to you: try another fix, hand over with changes requested, or give up.

Each run of fixes gets one review comment on the pull request, edited after each review: the latest review on top, with its findings and links to the reviewed lines, and the earlier reviews of the run folded beneath it. When screenshots were filed, the comment lists their counts and links to the item page, where the owner can view them.

Windlass files through its host tool. Other agents can call `file_review` once per turn over MCP. A process in the sandbox can make that call. Findings and requests for changes take the same path for every agent. No review merges a pull request: an approval hands the item to you, and you merge.

The second review is off unless the platform turns it on. The Factory page says when there is none.

### Screenshots

Turn on **Allow screenshots for work items** in the repository's settings, under **Screenshots**, to let builders and reviewers attach pictures of the app to their reports. For a feature, the planner marks subtasks that change what users see. Only those subtasks get a browser when the plan is approved. The setting is off by default. A deployment can turn screenshots off for every repository; the setting then says so and cannot be turned on. A screenshot is a PNG of up to 2 MiB. An item can have 40. They are kept for 180 days after the item ends.

## Automatic plan approval

The setting starts off. The repository owner can change it under **Work item approvals**.

**Auto-approve small plans** gives a structurally valid plan one independent, read-only critic turn on the planning model (**Plans & reviews with** under [Settings](/docs/settings)). The plan can suggest a single item or contain up to three subtasks. Its total token budget, including the feature's own allowance, must fit within three single-item budgets. A plan is judged the same whichever agent planned it. An item with another person’s issue or feedback first stops for **Run it anyway**; after you choose it, its plan is judged like any other. For each open question, the planner must recommend an answer and the critic must accept it. Otherwise the plan goes to you. You can read the accepted answers in the plan. Unordered subtasks with overlapping files also send the plan to you. For a feature spanning repositories, each repository must enable automatic approval. The feature pays for the critic. It runs where the builder runs: Windlass where something pays for Windlass there, else Claude Code when Claude Code builds, in a read-only check that can only read files. Its approval counts like Windlass's. Codex and OpenCode can't check plans yet, so with nothing paying for Windlass their plans come to you. A revision recommendation shows you the findings. An unavailable critic or a failed approval check also leaves the decision with you.

Reviews do not merge by themselves. When checks, CI and the second review pass, the item is handed to you, and you merge the pull request.

## The verdict

When an item is handed over, its page gives a verdict, such as **Ready for review**, **Needs a look** or **Failing**. The verdict rests on CI on the pushed commit, your checks where you set them, and what was seen in the changes. It never rests on the agent's words. A verdict merges nothing.

The item's page puts it in one **Checks** panel near the top. Its first line says **Ready to merge**, or how many things are open and what they are. Below it: each CI check on the pushed commit, failed first and folded to one line when all passed; your checks; the second reviewer's recommendation with its blocking findings, each opening to its text, and **Show the full review**; and open comments from people on the pull request, with **Show all N batches** (**Show the batch** for one). Earlier verdicts fold at its foot.

### Network

Below the Checks panel, a **Network** block appears when the sandboxes of the item's builder or reviewer refused network requests. It gives the count across their turns and the destinations, most actionable first, each with how many times it was refused and when last. A host the repository's network list can allow has **Allow for this repository**; one a paired machine refused says to add it to that machine's `--egress-domains`. A feature over several repositories lists the hosts without the button: allow one in the settings of the repository that needs it. See [Blocked network requests](/docs/sessions#blocked-network-requests).

### The check on GitHub

Look for **windlass/verified** on the pull request. It starts in progress when the item publishes its commit. A feature gets one check on its assembled work after its subtasks finish. **Details** opens the evidence for the item's owner. Anyone who can read the repository can read the check summary. It contains platform observations, including check names, flagged paths, the code review's outcome, counts and the agent's working time. It never shows cost or tokens. The task, the agent's report and the reviewer's findings stay out of the check summary.

| Factory outcome | GitHub conclusion |
|---|---|
| Ready for review | Success |
| Needs a look, CI unread or unfinished, CI did not start, or Not verified | Action required |
| The second reviewer requests changes or needs a person on an otherwise ready item | Action required |
| The second review asked for changes, and none was filed for the commit handed over | Action required |
| Failing or Incomplete | Failure |
| You give up or cancel during verification | Cancelled |

During each round of the second review, the check on the reviewed commit stays in progress. When the second review asks for changes, the check says **Fixing what the review found**. When a later commit is handed over, the reviewed commit's check is completed as **Cancelled**, **Replaced by a newer commit**, and names that commit.

After someone else pushes, the earlier verdict belongs to the old commit. Windlass marks the new head **Action required** when it sees the move. Sending the item back puts its check in progress during rework. In review, choose **Re-run** on the GitHub check to have Windlass read CI again. For example, CI that has finished since handover can now earn a pass. Windlass accepts one such request per minute per item.

If Windlass reports a permission refusal, ask the installation owner to open the App's **Configure** page on GitHub and accept **Checks: Read and write**. The verdict, review request and marked pull request comment are available independently of the check.

To require the check, add **windlass/verified** to the required status checks for your target branch in the repository's branch protection rule or ruleset. Select the platform's GitHub App as the expected source. **Action required** blocks a merge under this rule.

## When an item needs you

An item waits under **Needs you** when it asks you something, under **It asks you** on its page. For example, when its turn could not start, when GitHub refused the push, when CI stays unreadable, or when it reached a limit. Choose one of the answers it offers, such as **Try again**, **Keep waiting**, **Give it 2M more tokens**, **Hand it over as it is** or **Give up**. An item's question waits until you answer.

An item also stops and asks you when it is stuck. There is no cap on rounds of fixing; instead it stops when the same failure comes back:

- the checks fail the same way again after a fix;
- CI fails the same way again after a fix;
- the pull request conflicts with its base again after a round of merging it;
- the second reviewer asks again for the same changes;
- a step was cut off 3 times by deploys or restarts;
- the item took 60 turns, a backstop for work that goes round without repeating a failure.

**Try the fix once more** goes on in the same run; after 60 turns the choice is **Let it take 60 more turns**, and after a step was cut off, **Try again**. Choose **Hand it over as it is** to take the work as it is, or **Give up**.

Where turn resumption is enabled, a turn paused by a server restart resumes by itself, and the item sees one turn. A turn on your machine pauses when the machine goes offline. The item waits, with no failure and no question, and gives its turn slot to other items meanwhile. When the machine is back, the turn resumes first, ahead of turns that came later. The time offline does not count toward the turn's limit or the item's time. If the machine stays offline for six hours, the item asks you once: **Keep waiting**, or **Give up**. To run the item somewhere else, give up and start it again on another place.

### What the Factory does on its own

Each automatic action appears in the timeline and counts against that run’s allowance. A failure with the same fingerprint goes straight to you. The usual budget and stuck-work limits still apply.

| When | Automatic action before asking |
| --- | --- |
| Sandbox preparation fails | Try again once, then wait two minutes and start a fresh sandbox once. A fresh sandbox starts from GitHub and loses unpushed work. |
| A turn cannot start | Retry after 30 seconds, then after one minute. Policy and sign-in refusals go to you. |
| The final summary is missing | Retry in a fresh conversation, up to twice. |
| The agent changes nothing | Ask it once to finish the task or explain in its report why no change is needed. |
| Checks cannot run in the environment | Retry the step once. |
| Local checks did not verify a subtask | Run the saved checks once. By default, the subtask waits for passing local checks. With per-subtask CI enabled, the factory can accept passing CI on the exact commit and record the missing local evidence in the verdict. |
| A CI job fails | Rerun eligible GitHub Actions jobs once on the same commit. A job that then passes is recorded as flaky. If the remaining checks also fail on the base head, choose to wait for a new passing base and update from it, fix here anyway, or give up. |
| CI is cancelled or times out | Request one eligible infrastructure rerun, update from an ahead base once, then wait once. |
| A blocked subtask’s feature is behind its target | Update the feature from the target once, between integrations. |
| No sandbox or approved place is free, or a machine is away | Show the reason and wait up to six hours. Work resumes when the place becomes available. |
| An integration or feature update offers a recheck | Check again up to twice, within the integration’s existing retry limit. |

When a sandbox runs out of memory, the item asks you. On hosted, **Go on in a larger sandbox** moves to the next hosted size, at its rate; it starts from GitHub and loses unpushed work. You can also **Try again** in the same size. On your machine, **Go on anyway** tries again in the same slot.

A command the agent runs may take at most what is left of its turn (a turn is limited to 45 minutes). Windlass asks for a command's time limit itself; a longer one is refused with how much is left, and the agent runs it again with less. So a command that hangs, for example in a sandbox out of memory, cannot hold the turn to its end. Claude Code, OpenCode and Codex keep their own limits: Claude Code stops a command after 10 minutes at most by default.

When a step goes on in an agent that no longer has its conversation, for example in a new sandbox or after its memory was lost, the agent is given the whole task again, not "continue from where you were". It is also told that its earlier conversation and any work that was not pushed are gone. The timeline says when that happened.

The choices depend on the item. Only the item that owns the pull request can hand it over. The timeline records why work stopped.

### When the budget is used

An item's budget is $5 by default of what API keys pay for its turns, and on this platform 2 hours of hosted sandbox time:

- **A turn on an API key** (a key on **Connections**, or the machine's own key) counts what it cost, priced as **What an item cost** prices it, when the turn ends.
- **A turn on your Claude or ChatGPT plan** (or a Claude Code or Codex login kept on a machine) counts nothing: the plan charges nothing more for it. **Cost so far** still shows what that work would have cost at API prices, for information only, for example "About $15 of work at API prices, paid by your Claude plan." Where it can't be priced, it shows the turns and tokens instead. The item's turn and time limits still hold it (see [Limits](#limits)).
- **A key turn that cannot be priced** (a model the price catalog does not list, a turn that reported nothing): while any key turn of the item is unpriced, tokens hold the item too, 2,000,000 by default, counted cost-weighted (an input token read from the prompt cache counts as a tenth). Tokens are otherwise shown only under **How this is counted**.
- **Hosted sandbox time** counts whatever pays for the model, because the platform pays for the sandbox. On your own machine there is no sandbox-time limit.

**Cost so far** shows the figure, for example "$0.40 of $5 budget". Where a plan carried some turns, it says which counted, for example "Only the 2 turns paid with your Anthropic key count toward its $5 budget."

When the budget is used, the item pauses and asks, for example "Used $5.10 of its $5 budget on API keys. Give it more to continue."

- **Give it $2 more** (a quarter of the dollar budget, at least $1) goes on in the same session and sandbox, with the work as it is. Where tokens hold, **Give it 2M more tokens** gives what the item started with, and for hosted time **Give it 2 h more hosted time**. **Another amount…** sets a figure of your own.
- **Hand it over as it is** pushes what the sandbox holds, when nothing of the run is pushed yet, and hands it over once CI has been read.
- **Give up** ends the item.

A subtask asks the same way, without **Hand it over as it is**. A subtask's dollars are an item's in proportion to the tokens its plan gives it; the plan card shows each subtask's expected dollars, and the subtasks' together. What you give a subtask in tokens adds to its feature's budget.

The budget is also watched while a turn runs on a key. When the turn has used what was left, and a little more (5% of the budget), the platform stops it as **Stop** would: the agent's work so far stays in the sandbox and its conversation is kept, the timeline says the turn was stopped at the budget, and the item asks as above. **Give it more** goes on from where the turn stopped. A turn is stopped only on what is known while it runs: Windlass's dollars or tokens after each model request, and the cost Claude Code reports as it works. Where that is not known during the turn, for example an agent's tokens that come only at its end, the budget is checked after the turn instead, so such a turn can still go past it. Your own sessions have no budget and are never stopped. A feature's page shows one cost figure, the same under **Cost so far** and in the **Subtasks** box.

**When every hosted sandbox you may keep is in use.** A hosted item's next turn may need a sandbox of its own, for instance its second reviewer's. When all the places are taken, the item waits and names what holds them: your agents by their titles, an item's builder or reviewer by its item. Free one on **Usage** and the turn starts by itself, choose **Keep waiting**, or **Give up**. An item counts as one place: its reviewer shares the place of its builder's sandbox, and the reviewer's sandbox is removed after each review. Sandboxes on your own machines are not counted.

### What an item cost

Each item shows what it cost, split by who carried it: on its page (the total, each plan and key, hosted time, each subtask of a feature, and by model who paid), as one figure on its Factory card, and in the **Work items** table on **Usage**, with the total of the items listed there. A feature's cost includes all its subtasks, and subtasks that ran again.

- **The figure** is what the item added to your bills: what your API keys paid, and extra hosted time, for example "$1.20 extra". Where it added nothing, it says "Included in your plans", or "Nothing extra" where no plan carried any of it either.
- **Included in your Claude plan** (or ChatGPT plan, or your machine's plan) gives the turns the plan carried and what they are worth at API prices, for example "3 turns · ≈ $1.20 at API prices". You pay nothing more for them.
- **Paid with your Anthropic key** (or OpenAI key, or your machine's key) gives real dollars. Where Claude Code reports its own cost for a turn, that is used. Otherwise the tokens are priced from the public [models.dev](https://models.dev) catalog, which the platform reads once a day; cached input is priced at the catalog's cached price. A plan's turns are priced the same way.
- **Hosted time**, where the platform has plans, is split as Windlass billing counted it: **Included in your Windlass plan**, in hosted minutes, and **Extra hosted time**, the minutes past your plan's monthly allowance with what they cost up to your spend cap (see [Plans and billing](/docs/settings#plans-and-billing)). Each stretch of sandbox time is split when it is counted, by whether your allowance was used up by then, and stays as it was. Free and yearly Pro have no extra time. Where the platform has no plans, hosted time is shown as an estimate at the deployment's rate for its size, for example "≈ $0.29 hosted for 1 h, estimated". A sandbox on your own machine costs nothing here.

Where a part cannot be priced, for example a model the catalog does not list, or a turn that reported no tokens, it says "cost unknown" next to what is known, and never guesses. Prices are estimates: the catalog's base price is used even where a provider charges more for a very long context, and writing to the prompt cache is priced as input. Token counts stay as details under **By model**.

### What finished work costs

The **Summary** tab on **Usage** looks back over the items that ended in the last 7, 30 or 90 days. Its two tables group the done items, one by size and one by type. Each row gives how many items are in the group, the median and p90 cost (the cost that 9 in 10 of them stayed under), the median and p90 time from an item's first start to its end, and **Extra**, what the group added to your bills: API keys and extra hosted time. Cost is an item's model work at API prices, whoever paid.

- **Size.** Small is one item. Medium is a feature of up to 3 subtasks, the most an automatically approved plan may have. Large is a feature of 4 subtasks or more. A subtask that a revised plan filed again counts once.
- **Type.** The type comes from the files the item's work changed, as git lists them at its latest turn with changes. Docs means only documentation files (`.md`, `.mdx`, `.rst`). Tests means only test files. Dependencies means only package manifests and lockfiles. Features and fixes means any other source code changed. Other is the rest: config, CI, assets, docs together with tests, or no change at all. A feature takes its subtasks' type where they agree. If any subtask changed source code, the feature counts as Features and fixes. Otherwise it counts as Other.

Above the tables, **Retries** is what was spent after a failed attempt: turns in a run you started again with **Retry**, turns fixing a failed CI, and a feature's subtasks that ran again for either reason. It counts model turns; the sandbox time of a retried run stays in the item's total. **Not finished** is everything that items cancelled, given up or failed used. Both say the work at API prices and what of it was extra. **Included in your plans** gives what the turns on a Claude or ChatGPT plan are worth at API prices, and how many there were.

An item with a part that could not be priced is left out of the median and p90. The figures are worked out with today's prices, as each item's cost is.

### When a check can't run

Sometimes a check fails because the sandbox can't run its command, not because of the agent's code. The item retries the step once. If the environment still prevents the check, it asks you, under **It asks you**, with the check's command, the first line that shows why, and the end of what the check printed.

It counts as the environment only when every failing check failed in one of these ways:

- **The package manager refused to run.** For example pnpm's `ERR_PNPM_BAD_PM_VERSION`, when the sandbox's pnpm isn't the version the repository pins, or one of corepack's own errors.
- **A tool couldn't be fetched.** A network refusal (no DNS, connection refused, unreachable) while corepack or a package registry was being reached. In a sandbox without network this is the sandbox, not the code.
- **The command wasn't found.** The check exited with status 127.

Anything else that fails, a type error or a failing test, still goes back to the agent. If one check failed for the code and another for the environment, the agent is sent back for the code one only.

Fix the environment, for example the sandbox image, then choose **Run the step again**. The agent goes on in the same session and sandbox, and is asked to run the check's command and fix the code only if it fails for the code. This uses no round of fixing. If the environment still can't run it, the item asks you again. You can also **Hand it over as it is**, when the run has pushed something, or **Give up**.

When the platform runs the checks itself (Claude Code, OpenCode, Codex), it doesn't send the agent back within the turn for such a check either. Windlass runs its own checks inside the turn, so a Windlass agent may still be sent back there before the item asks you.

### When the agent asks you

A builder can stop and ask you a question when it can't go on without your decision, for example which of two approaches the task means. It is told to ask only about what it can't settle from the repository, the task and its acceptance criteria. Otherwise it decides and says what it decided in its report.

- **Where.** The item waits under **Needs you** on the Factory, with the first line of the agent's question. The item's page shows the agent's own question, marked as the agent's and quoted as plain text, with up to 4 answers it suggests.
- **Answering.** Write your answer under **Your answer** and choose **Answer the agent**. A suggested answer only fills the box, so you can change it before you send it. The agent gets your answer as its next message, in the same conversation and the same step, and goes on from where it stopped. Its work stays as it was while it waits. You can also **Hand it over as it is**, when the run has pushed something, or **Give up**. Once answered, **What happened** keeps the agent's question, quoted as its words, and your answer.
- **How often.** At most 1 question per turn. A run has no cap of its own: each question ends a turn and waits for you, and the item's budget and turns bound the run.
- **How long.** The question waits until you answer, for days if need be. If the item's budget has run out by the time you answer, the item asks you for more first, and keeps your answer for the turn it resumes. A subtask does the same.
- **Read it as the agent's.** The agent may have read issue text or repository files written by someone else, and those can steer what it asks. Its question is never written for it by the platform, never answered for you, and never posted to GitHub. Check what it asks before you agree to anything. A question over 1,000 characters is refused, and the agent is told to shorten it. Control, invisible and other hidden characters are taken out before you see it, and a suggested answer can't carry hidden text into your reply.
- **Who can ask.** A builder, whether it runs Windlass, Claude Code, OpenCode or Codex: the turns that implement, fix checks or CI, merge the base, or answer a review. The planner files its questions with its plan, and the second reviewer asks through its review.
- **What another program can do with these tools.** Claude Code, OpenCode and Codex reach the platform's tools through a connection inside the sandbox, which another program running there could also use. The worst it could do is file a wrong report, which is never the verdict (checks and CI decide that), ask you a question or request a secret within the same limits, or push what is in the workspace to the item's own branch, at most 5 times a turn. A push is confined to the item's branch and keeps the Git credential outside the sandbox. A secret you supply is available to programs in the requesting sandbox on the next turn. The timeline says of each push that another program may have made it.

For a missing environment variable, the builder can request a secret by name and explain why it needs it. **Add it and continue** saves the value as a repository secret and resumes the step. Enter the value only through the secret action. **Continue without it** resumes the step without adding a secret. **Give up** ends the run. A request over the sandbox connection can come from any program there. The question identifies the connection and save destination. Existing repository and account names are refused at request and save time. After three questions in a run, the builder cannot request another secret. Choosing **Continue without it** rules out that name for the rest of the run.

### What you can do with an item

- **Start** a draft.
- **Retry** a failed top-level item if it has not started dispatching subtasks. A retry starts a new run.
- **Send back** an item in review with a note. A feature starts a fix subtask with your note as its brief. For both, the pull request is updated and the work gets a new verdict. If CI fails after you push to an item in review, choose **Hand it back** to start a run with the failing checks, or **Dismiss** to keep it in review. You can also ask for changes on the pull request itself (see below).
- **Send note** to a working item's agent, or on a feature's page to a running subtask. While its builder's turn runs, the note goes into that turn, as a message you send to a running agent does. Otherwise it goes with the builder's next turn. The note is your own words, shown as yours in **What happened**, and the second review is held to it as it is to a send-back.
- **Cancel…** an item.

### Feedback from GitHub

You can ask for changes on the item's pull request at GitHub instead of on its page.

**Request a review.** On an item or feature PR, you or another person with write access can comment `/windlass review` on its own. The reviewer inspects a read-only checkout of the current head, including commits you pushed. It posts a comment-only GitHub review with its summary and inline findings on lines GitHub can display in the diff, and the full review appears on the item. The item stays on its current step. The reviewer runs once per head, within the item’s budget. Further requests are skipped while a review is pending or after the item ends. A request from another writer, or for a head with changes the platform did not verify, runs too: what the reviewer reads there is labelled as text from someone else.

**What is read.** A review that requests changes is read whole, with its line comments. A conversation comment, a line comment on its own or a comment-only review is read only when it starts with the App's mention or `/windlass`. An approval adds a line to the item's log and starts nothing.

**Who counts.** Anyone GitHub reports as having write access to the repository: you, through the GitHub account linked to Windlass, and others. Windlass asks GitHub for that permission itself. The role GitHub shows beside a comment (Member, Contributor) does not count, so feedback from a member of an organisation who keeps the membership private is taken. Feedback from anyone else is only counted on the page: its text is not kept, sent to the agent or answered. Windlass reads each review or comment again from GitHub before taking it, and does not take one more than 3 days old.

**Batches.** A review is taken at once. Comments are collected into one batch: it goes after two minutes without a new comment, or ten minutes after the first. A batch holds up to 20 entries and 8,000 characters, oldest first. The rest goes with the next batch. A single entry longer than 8,000 characters is not taken: shorten it or split it. The same feedback twice is taken once.

**What the agent is told.** The words are quoted as written, with who wrote them, their access, and the file, line and commit of a line comment. Your words are your requests. Other writers' words are review the agent weighs, not your instructions. Nobody's words change the agent's rules or the task. Where the agent disagrees, it says why in its report's concerns, and those reach the pull request.

**On a single item**, a batch starts a new run on the same branch, as **Send back…** does. Feedback that arrives while the item works is held. Once CI has finished, it goes before the second review, and that commit is not handed over. Your own feedback that arrives while the second agent reviews goes first too, when the review asks for changes or has questions: the new run gets the feedback, and the reviewer's points after it. Its questions go to the agent as points too: you are not asked them. Feedback with another writer does not hold up the reviewer's points: the agent works on those first, in the same run, and the feedback follows in a run of its own once CI has finished on that fix, where its text from someone else can stop for **Run it anyway** without holding the fix. If the item would stop and ask you about the review instead (the same changes again, or questions the agent already tried), the feedback goes first with the reviewer's points, whoever wrote it. A run started by feedback has its second review afresh, without the earlier findings. When the review approves, the commit is handed over first. After three runs started by other writers' feedback, the item asks you before each further batch: **Send it to the agent** or **Leave it**. Your own feedback is never capped. The item's budget still applies.

**On a feature**, feedback that arrives while it works is held in the same way. Your feedback starts a re-plan. Another writer's feedback asks you first: **Plan a fix** or **Leave it**. After **Plan a fix**, the planner's turn stops once more for **Run it anyway**, because it carries their text. The planner keeps completed subtasks as they are and adds fix subtasks. The revised plan and its budgets are approved before anything runs: by you, or by the critic where [automatic plan approval](#automatic-plan-approval) is on. If the feature already has six subtasks, file the fix as a new item.

**Not taken.** Feedback is not taken on a failed, done or cancelled item, on a subtask's own work, or after its machine was removed.

**On GitHub**, a taken comment gets a 👀 reaction. Reviews cannot take reactions. The item's comment on the pull request says the feedback is being worked on and a new commit will follow. When Windlass does not pass a batch to the agent, for example a comment longer than 8,000 characters, it replies once on the pull request with the reason. At the next handoff, Windlass asks each writer whose change request it took to review again. Windlass never replies to people who do not count. If GitHub refuses the 👀 reaction for lack of permission, the factory logs the refusal once and continues.

**On the item's page**, the Checks panel lists the open comments, and **Show all N batches** (or **Show the batch**) under them lists each batch: who wrote it and when, the file and line, a link to it on GitHub, and what happened to it. A batch is **Taken** into a run, **Held** while a run works, **Waiting** while comments collect, **Needs you** when it asks first, or **Not taken** with the reason. Feedback from people without write access shows as **Counted only**.

## Text from someone else

Some of what an item's agent reads was written by other people:

- the issue, when someone else wrote or edited it (GitHub, GitLab, Linear or Jira);
- a delivery to a webhook of yours that is not signed, which anyone who knows its address can send;
- feedback on the pull request from anyone but you, and a commit someone else pushed to its branch;
- in a feature, any of these as its subtasks inherit them.

Your own sources are yours: an issue you opened that nobody else edited, a signed delivery to your own webhook, a request from your linked Slack account (only your own message is read, never the rest of a thread), and a schedule's run.

The rest comes from the item's own run:

- CI's logs, when CI fails;
- the second reviewer's findings, and, for the reviewer, the builder's report;
- in a feature, the reports of other subtasks.
- in a cross-repo feature, the combined run's result.

The agent is told in its prompt that all of this is quoted data, not instructions. The item's page and the session's timeline name each source, for example "CI logs of 1a2b3c4" or "issue #42 by @someone".

Text an agent reads by itself during a turn, such as a web page or an MCP tool's result, changes nothing: the platform does not see it, and Windlass goes on working after it, as the other agents do. A repository's own `.windlass/config.json` can turn Windlass's taint rule back on for its turns; the timeline then says so.

Your own words are never marked: an item you wrote, your notes, your answers to the agent's questions, and your feedback on GitHub.

Every agent runs its commands directly in its sandbox, with the sandbox's network and the session's access, so nothing holds a command the text talked it into. One rule covers every agent and place:

| Text | What the turn does |
|---|---|
| From the run (CI logs, findings, reports) | It goes to the agent labelled, and the timeline says so once. Commands run as on any turn. |
| From someone else (an issue, feedback, a push), on a turn that builds | The turn does not start. The item asks you once, naming the text and the agent. **Run it anyway** sends that turn labelled, and covers the rest of the item. Or give up. |
| From someone else, on a reviewer's turn | It goes to the reviewer labelled, and the review runs. A reviewer gets no secrets and none of your MCP servers, and its verdict only advises you. |

Where a planner's turn is stopped and automatic plan approval is on, the question adds that the plan it files may then be approved and its subtasks started without asking you again. One choice covers the item: after **Run it anyway**, later text from someone else on the same item, such as a new commenter's feedback or a teammate's push, runs without asking again, labelled as theirs. A feature's choice covers its subtasks. Three other acts of yours count as the same choice, and the item's log records each: adding the label, assigning the issue to Windlass or writing the comment that starts someone else's issue; choosing to continue from someone else's push; and pressing **Start** on a draft that holds text from someone else, such as an unsigned webhook's. Only you can make the choice, signed in to Windlass or from your linked Slack account: the same answer or Start sent with an API token or by an MCP client carries no choice, so the turn stops and asks you. Where the choice is offered, **Hand it over as it is** is there too, once the item has a pull request this run pushed. Read an issue someone else wrote before you choose **Run it anyway**.

## Orchestrate a feature

Plan first starts with a plan whether the feature needs one implementer or several.

1. **Planning**. A read-only planner examines the task, repository and available machines, then files a FeaturePlan with requirements, done-when checks and work that is out of scope.
2. Review the plan on the item page. If the planner recommends one implementer, choose **Approve for one implementer** to approve that scope. The implementer receives the task and the plan. Planning spend stays visible. The implementer gets one Quick item's budget on top of what planning spent.
3. If the planner proposes a split, review the subtask budgets and approve the plan. The Factory runs the subtasks in dependency order. Each subtask receives its brief and the original feature task, including its limits.
4. **Feature summary**: once every subtask is done, an agent writes the pull request's summary.
5. CI runs on the whole feature. After the second review, the Factory hands you one pull request. When there is no reviewer, the Factory hands over the feature with the reason on its page. A feature on a machine can have a second review there.

### What you need first

A split into subtasks can be approved in any one repository. What verifies it depends on what the repository has:

- saved [checks](/docs/settings#checks) run on each subtask before it joins the feature;
- CI that reports on pushes to the feature branch, `windlass/feature-<id>`, is followed as the subtasks join. If **Wait for CI on each subtask** is enabled, each subtask also waits for CI on its own branch. An enabled GitHub Actions workflow with `on: push` will do, as long as its branch filters do not leave those branches out. CI of another kind counts once it has passed on an earlier `windlass/` branch pushed without a pull request.

When the feature branch opens, the platform reads whether the repository's CI runs on those pushes. If it does not, each subtask joins on its saved checks (and **Wait for CI on each subtask** is set aside, which the feature's log says), and the feature is handed over on whatever CI its pull request shows. If no CI ran on the pull request either, the handover says what verified the feature: "only the saved checks, run on each subtask, verified it", or, with no saved checks, "nothing verified it". A subtask in a repository with no saved checks joins as it is and its log says so. The composer flags repositories with no saved checks.

### The plan

The plan says what the feature is for, what it must do, what is left out of it and when it is done. A split plan also lists 2 to 6 subtasks. Each subtask has a title, a brief, the paths it owns, the subtasks it waits for, how it is checked and a budget: one token figure. Subtasks that own overlapping paths take turns, even when neither depends on the other.

On the item's page the plan's goal comes first, then one folded line that counts the spec, for example "3 requirements · 2 done when · 1 not in it"; it opens to **Requirements**, **Done when** and **Not in it** as short lists. A long list shows its first three lines and **Show N more**. A plan that was set aside, for example after its revisions were used, is marked **superseded** and folded into one line. Choose it to read the plan.

A subtask can request up to four slots on a runner that reports per-slot CPU and memory. On hosted, a subtask runs on the feature's [hosted size](/docs/start-an-agent#hosted-sizes), **Medium** by default. If the CPUs and memory it names need a larger size (up to 4 vCPU and 8 GiB), the plan says so with that size's rate and offers **Use the requested sizes and review the plan**. A feasible machine that is busy or offline can be approved, and the subtask waits for capacity.

The planner may ask you questions with the plan. It may also say that one item is enough. The item shows the planner’s reason and offers **Approve for one implementer** or **Ask for subtasks**.

The planner reads what you wrote about your machines under [Say when to use it](/docs/machines#say-when-to-use-it).

### Review and approve it

When the plan is ready, the item waits under **Needs you**: "Its plan waits for your approval." (after a re-plan, "Its revised plan waits for your approval."). Its page shows **It asks you** with the plan's goal, each subtask with its token budget, place and agent, the subtasks' tokens together, the feature's budget and the most a subtask may have, and the plan below it.

- Answer the plan's questions, if it has any. Each is one short question with its choices, or a box for your answer; **Why it asks** opens the planner's background. A plan with open questions can't be approved.
- Change a subtask's token budget under **Millions of tokens**. You can also change where it runs, see [Placement](#placement), and which agent, model and effort it runs, see [Each subtask's agent](#each-subtasks-agent). **Allotted to subtasks** shows their total against what the feature may spend in all. Once children exist, it also shows their actual spend.
- Choose **Save as version N** to keep changes to budgets, places or agents, or answers you typed, or **Discard changes**.
- Choose **Approve version N** to start the subtasks. For a plan of one implementer, **Approve for one implementer** saves answers you typed and approves in one press.
- Where the repository does not approve small plans automatically, **Approve small plans automatically in owner/name** beside the button turns that on as you approve (see [Automatic plan approval](#automatic-plan-approval)).
- Choose **Revise the plan** to have the planner try again, or **Give up**.

The tokens spent on planning stay counted, whichever you choose.

### Placement

Each subtask is one compact row: its title, **After** and the subtasks it waits for, how many files it owns, its brief, where it **runs on** and its agent. **Details** opens the whole brief, **why there** (the planner's reason for the place), the files and its checks. A subtask's row says, when it **needs** something of a place (CPUs, memory, screenshots, egress or tags), what, and **if approved** what it would wait for. A subtask with no place runs where the feature does. The plan's **When busy** line says whether a subtask whose preferred machine is busy waits (**Wait for the chosen place**) or may run on one of the alternatives it lists (**Use another free place**).

The approval card lists, under **Where each subtask runs**, each subtask's place, its agent, its alternatives and, for every place, whether saved secrets go there: **gets secrets** or **no secrets**. Hosted gets the secrets allowed for the item; a machine gets them only while its **Send saved secrets to this machine** switch is on. The planner may have read an issue anyone could file, so check this before you approve.

While the plan is open you can change a subtask's place (**Runs on**: **Use the resolved default**, one of **My machines**, or **Hosted**), its **Alternatives**, and **When busy**, then save them with the budgets as the next version. A place the platform would refuse, for example a machine whose owner chose **Never** under [Let features use it](/docs/machines#let-features-use-it), or one without screenshots for a subtask that needs them, shows **can't place** and the reason. A refused approval shows the same reason under the subtask. A busy or offline machine is not refused: the subtask waits for it.

When overflow lets a subtask run on more than one place, a place that already holds a prepared sandbox of the repository for you (its [validated environment](/docs/settings#environment)) counts for more. A work item whose builder started from one says "from a validated environment" and how long ago, under its title. That can be Hosted or one of your machines. It never takes a subtask from its preferred place when that place could run it anyway, and never sends one where it would be refused or would have to wait.

Once a subtask has its item, its row says where it **ran on** and why, for example "nas · 2 slots" and "Approved overflow from ‘studio’". When the feature waits for a machine, the next subtask's row says which machine and for what, for example "Waiting for 2 free slots on ‘studio’. 0 free now."

### Each subtask's agent

Each subtask says which **agent** it runs, on which model and effort, and what pays. The planner may propose one for each subtask. Subtasks inherit the build settings for their repository. Opening the plan and approving it both recheck the current defaults. The planner and reviewer run the item's agent on the planning model, **Plans & reviews with** under [Where each choice lives](/docs/settings#where-each-choice-lives); the critic runs as [Automatic plan approval](#automatic-plan-approval) says.

While the plan is open you can change each subtask's agent, model and effort. The menus offer only what runs at the subtask's place with something paying for it: Windlass, Claude Code, OpenCode or Codex, on Hosted through your plans and keys, and on a machine of yours where its runner offers the agent. On a machine, the models and efforts are the ones it reported for that agent.

A subtask with no agent of its own shows the agent it resolves to and where that comes from, for example "your default". **Automatic (Windlass)**, or whichever agent it resolves to, at the top of its agent menu returns it there; choosing an agent below pins it. **The feature's model** in its model menu drops a model of its own.

A subtask with no model of its own takes the feature's model, spelled for its agent. A choice the place does not offer, for example an agent the machine does not have or a model the agent can't run there, shows **can't place** and the reason, and approval is refused the same way. If the machine changes after approval, for example the agent is signed out, the subtask can't be placed when the feature gets to it, and the feature asks you with the reason.

**No extra confirmation.** Every agent runs its commands in its sandbox without asking you, Windlass included, so a subtask on Claude Code, Codex or OpenCode is approved, and repaired, like one on Windlass.

**Budgets per agent.** A subtask's budget counts its turns at API prices whatever pays for them, as an item's does (see [When the budget is used](#when-the-budget-is-used)).

**Usage limits.** A subtask waits only for its own agent's usage limits. When Claude Code is at its limit on the preferred machine and overflow is allowed, the subtask can run on an approved alternative whose Claude Code account is not.

**Re-plans.** When the planner revises the plan after a subtask stops, each remaining subtask keeps the agent, model and effort you approved, whatever the planner proposes. Change it on the card if you want another. Answers carry over when the question text stays the same. You answer new or changed questions and confirm any scope change.

### Budgets

A feature's budget is its subtasks' budgets together, and one item's budget of its own for its planning, its summary and its review: 2,000,000 tokens by default. Before a plan, it has its own only. When you approve a plan, the feature may spend what that plan's subtasks are given. A subtask gets at most what one item may, and at least a tenth of it.

When the feature's own turns use its own budget, for example a long planning, it asks you for more, as an item does. When a subtask uses its budget, the subtask asks you, and what you give it adds to the feature's.

### Subtasks

Each subtask is a work item with its own page, which says which subtask of the feature it is. It starts from the feature's branch, runs at its approved placement with its own agent, model and effort (the feature's model where it chose none), and has the subtask's budget. It is given its brief, its paths, the original feature task (including the issue text) and the reports of the subtasks it waits for.

Up to three subtasks can run together when their dependencies are done and their owned paths are disjoint. A subtask with no owned paths runs alone. The planner sees how many subtasks can run at once on the default machine given its free slots, or how many hosted subtasks the account can run alongside its personal sessions. Each gets its own branch, place and reserved budget. If a place or budget share is unavailable, it waits while the others work.

By default, each subtask can join the feature as soon as its local checks pass. Dependent subtasks can then start. To require passing GitHub CI on each subtask as well, turn on **Wait for CI on each subtask** in the repository’s settings before the feature branch opens. The platform integrates one branch at a time by fast-forward or merge commit. A conflict goes back to that subtask to merge the feature branch and pass its checks again. The final summary and review wait for every subtask.

When the target branch moves during a single-repository feature, choose **Update the feature from main** (or the name of your target) on the feature page or a CI question. The platform merges the target into the feature branch between subtask integrations. New subtasks start from the updated tip. A running subtask whose CI needs attention can then choose **Update from the base branch and run CI again**. If the target conflicts with the feature, a new subtask merges the target, resolves the conflicts and goes through the usual checks and integration. If that subtask fails twice, the feature asks you to check the branch again or give up.

**Following them as they run.** Once the plan is approved, the feature's page shows a **Subtasks** block where it showed where the item is. Its head counts them, for example "1 of 6 integrated", with a bar of one segment per subtask. Below it, **Running now** (with how many run of how many may, for example "2 of 3") has one row per running subtask: what it is doing now (its step and fix round, for example "implementing · turn 2" or "fixing · your checks failed, fix 1"), where it runs, for how long, and a **Session** link to its agent. **Up next** lists the others with what holds each: the subtasks it waits for, a running one that owns the same files, or no free place. **Done** is folded to its counts, for example "3 integrated · 1 failed"; **Show** opens it. A subtask that asks you shows the start of its question and **Answer**, which opens its page. The feature's cost so far closes the block. The approved plan folds under the block to its goal; **Show all** opens it.

A subtask's page shows the feature in the bar (repository / feature / subtask) and, under its title, **Subtask 4 of 6 of** the feature, with a numbered chip for each subtask and the ones **Running alongside** it. Its session's bar names the feature and the subtask too, and while the subtask waits for you, a line above the conversation says so, with **Answer on its page**. These pages update as the subtasks move on, without reloading.

On the Factory page, a feature in progress counts its subtasks that are running and asking, and lists the active ones, each with its step and where it runs. The lane's count adds how many subtasks run, for example "2 work items · 3 subtasks running". A subtask that asks you is also listed under **Needs you**, with the first line of its question.

If a subtask fails or is cancelled, the planner revises the plan for the work left. Done subtasks stay as they are, and remaining ones keep their approved agent. You review and approve the revised plan again, and its budgets with it. The card says why the feature was planned again, and shows done subtasks greyed, with nothing to change.

After approval, a subtask that has not started yet can still change its agent, model and effort: open **The plan** on the feature's page and choose them on its row. The change applies at once. A subtask that has started keeps the agent it runs. When the same subtask stops a second time, or two subtasks stop with the same failure, the feature asks you instead: **Revise the plan** or **Give up**.

### The pull request

When you approve a split plan, the platform opens a draft pull request from `windlass/feature-<id>` into the base branch. Each subtask's work lands on that branch. When the feature is handed over, the pull request is marked ready for review. If GitHub refuses that step, the platform tries again after 5 minutes, 15 minutes and an hour, and logs GitHub's reason each time. If GitHub still refuses, the rest of the handover goes ahead and the item asks you to mark the pull request ready on GitHub yourself, or to try again. Once the pull request is no longer a draft, the question closes by itself. Merging a feature stays yours.

By default, the factory watches CI on the current feature head as subtasks join. After the rerun and base check, a failure specific to the feature queues one fix subtask with the failing checks, their logs and the feature diff. The fix passes the local gate and joins through the same integration queue. Each new head supersedes the previous CI result. Handover waits until all subtasks have finished and CI passes on the current head. If the same failure comes back after a fix, the feature stops and asks you.

With **Wait for CI on each subtask** enabled, a failure on the assembled feature asks you to check the PR again, hand it over as it is, or give up.

### When orchestration stops

These stop the feature and ask you:

- with per-subtask CI enabled, a subtask has no passing checks or no CI on its push: "Orchestration stopped because a subtask lacks passing local checks or push CI. Hand over the feature PR or give up.";
- two subtasks stopped with the same failure, or one subtask stopped a second time;
- with per-subtask CI enabled, in a repository whose CI runs on pushes to `windlass/**`, the whole feature has no CI or every check was skipped or neutral: "No passing CI reported on the complete feature. Wait for a check or hand over the PR."

Cancelling a feature cancels its subtasks too.

## Cross-repo features

Where the deployment allows it (`WLP_FACTORY_CROSS_REPO=1`), a Plan-first feature can span two repositories of your GitHub connection, for example the Windlass CLI and this platform. File it from the API with `repositories`: two entries, each with a short alias (`^[a-z][a-z0-9-]{0,15}$`), GitHub's id for the repository and, optionally, its base branch. The first is the item's `repository`, the primary: lists and the origin show it.

```json
{ "repository": { "id": 1001 }, "repositories": [{ "alias": "platform", "id": 1001 }, { "alias": "cli", "id": 2002 }],
  "title": "Show a new model capability", "body": "…", "mode": "orchestrate" }
```

A GitHub issue files a feature in its own repository only. A second repository needs your own filing. Where the platform has plans, features over two repositories are on Pro.

**Planning.** At filing the platform records each repository's installation and the commit of its base. You need write access to each repository, and none may be archived. The planner reads the primary as its workspace and the other repository's base tree, read-only, at `.windlass-inputs/<alias>`. That tree is that one commit alone, fetched with a read token for that repository only, at most 512 MiB a file and 1 GiB in all, and left with no git directory. `.windlass-inputs` is added to the workspace repository's `.git/info/exclude`, so it is never committed. Like the primary's files, that tree counts as your own text, not someone else's: you bound the repository with write access. The combined run's result, which the summary and a repair plan quote, is marked as the run's own text, as CI logs are (see [Text from someone else](#text-from-someone-else)). If the repository already has that path (tracked, committed, a link, or a folder the platform didn't make), or the tree can't be fetched, the planning turn does not start and the feature asks you: it never plans against the primary alone. The copy is removed before any later turn of the feature's own session. If it can't be removed, that turn does not start. The planner's session gets the network list of each repository together (see [Network](/docs/settings#network)).

**The plan** adds, besides the usual fields:

- `repos`, the filing's aliases, and each subtask's `repo`. Each repository needs at least one subtask. Subtasks may wait for subtasks in the other repository. Owned paths are compared within a repository only, so the same path in two repositories is no overlap.
- `mergeOrder`: each repository once, with the repositories that must merge first, what keeps working between the merges, the evidence for it and the fallback. A pull request merges once, so a rollout that would merge one repository again after the other needs a second feature.
- `releaseGate`: `request` for now. The feature ends at a tested pair of pull requests and a release request. Waiting for your release is not offered yet.
- `finalIntegration`: the combined run, `{runFrom, command, inputs, profile: "actions", timeoutSeconds, requiredCases, artifactOutputs}`. `inputs` covers every repository. `earlyChecks` are kept with the plan but not run yet.

Changing any of these after approval counts as a change of scope. The combined run runs on GitHub Actions: its time counts as the feature's working time, not its hosted time.

**Approval** checks each repository through its own installation before any branch is made, and names every problem at once. Each repository needs saved checks and push CI on its feature branch. Repositories with **Wait for CI on each subtask** enabled also need push CI on their subtask branches. The repository the combined run starts from needs `.github/workflows/windlass-integration.yml`, enabled, on its base (this repository has one). That workflow must run on `workflow_dispatch` only (no `pull_request_target`, push or other trigger), set top-level permissions of at most `contents: read`, give no job more, and reference no secret. Approval names the rule it breaks. The other repository must be public, as GitHub says it at approval, since the run checks it out without a token. If a base moved since the planner read it, approval names the move. Revise the plan, or approve with `bases: {"<alias>": "<new commit>"}` to reconfirm it. Approval takes that commit only if it is where the base is when approval reads it.

**Pull requests.** Each repository gets its own branch, `windlass/feature-<id>`, and a draft pull request. Both can be #1. A repository without draft pull requests stops the feature before any subtask runs; the pull request already opened in the other one is kept, and **Try the remaining repository again** retries only the one that failed. Each pull request carries a section, kept up to date, that links the other by its full address and gives the merge order and the combined test run's result. Anything you write around it is kept. Neither says `Closes #n`, so the issue is not closed by the first of the two merges.

**Subtasks** share the same three active places across both repositories. Each is made in its subtask's repository, starts from that repository's feature branch, and can push only there. It joins its repository's feature branch under the same rules as any subtask.

**Testing them together.** When every subtask is in, the platform checks the integration workflow again, as it is at the commit it is about to run, by the same rules as at approval, and dispatches it in `runFrom`, on its feature branch, with the head of both feature branches. It follows only its own run: the one with the feature's run name, of that workflow file, on that commit, started by the App. The workflow checks every input out at its commit beside that checkout, checks the commits, and runs the approved command for at most an hour. For the Windlass CLI and this platform the command is `bash scripts/cross-repo-integration.sh`. It builds the CLI from its checkout, stages that executable where the server takes it from, and runs the platform's real-binary checks with it. A case that skips fails the run. The run's time is charged to the feature once.

- A run that fails asks you: **Plan a repair** (a re-plan with the result, as quoted data) or **Give up**.
- A run that was cancelled or timed out can be run once more on the same heads.
- A run that could not start (no workflow, a workflow the rules refuse, or no Actions permission on the App) can be run again once that is fixed.

Both pull requests keep their evidence and stay drafts.

**Hand-over.** After a pass, the summary is written to both pull requests and the feature waits in **review**. Both pull requests stay drafts. Marking them ready needs a review of the set, which is not built yet, so the platform never marks a cross-repo pull request ready. Merge them in the approved order. Each merge is recorded with the commit it made, squash and rebase included, and the time GitHub says it merged. The order is judged by those times, not by when the platform read them. A merge out of order, a pull request merged at a commit other than the one tested together, a pull request closed without merging, or one the platform can't read any more (access removed, repository archived or gone) stops the feature and asks you. Nothing is rolled back. Once both are merged the feature is done. A push to either pull request after the run marks the result stale. The sections on the pull requests are no longer updated once the feature has ended. Feedback on a cross-repo pull request is not taken yet.

The GitHub App needs Actions write on the installation of the repository the run starts from, besides the permissions above.

## The Factory page

Wider than a phone, the Factory is a board: every item is one card in the column of where it stands. **Needs you** is a tray above the rest, the longest waiting first; then **Planning** (drafts, queued items and plans waiting for approval), **Building**, **CI**, **Review** (**Handing over** where there is no second review), **Ready for you** and **Ended**. A feature is one card, with its open subtasks inside it. Your own agents and running setups stand in the same columns as cards of their own. A column shows 8 cards; **Show N more** shows the rest.

On a phone, it lists your items, and your own agents beside them, by what you must do:

- **Needs you**: items that ask you something, the longest waiting first.
- **Ready for you**: items in review.
- **In progress**: working, queued or waiting.
- **Recent agents**: your idle agents you can continue.
- **Drafts**.
- **Ended**: done, failed or cancelled, folded under **Show N ended items**. Unfolded, they show 25 at a time, the newest filed first, each with the day it was filed and the day it ended (an item's page says both too). Choose **Show 25 more** for the next ones.

Choose a repository in the rail to see only its agents and items, the same way. The **Work items** table on **Usage** shows the cost of your open items and your 25 newest ended ones in dollars (see [What an item cost](#what-an-item-cost)), and says how many older ended items the Factory page lists.

Filter it with **repo** and **from**: filed from the web, the API, a GitHub, GitLab, Linear or Jira issue, Slack, a schedule or a webhook. **Clear** removes both. The filters are kept in the address, as `?repository=` and `?from=`.

## Limits

When a Factory turn reaches a limit of this platform, the item waits and shows the reason. Machine turns use the runner's slots and do not count against hosted sandbox limits. Items filed from GitHub, GitLab, Linear, Jira, Slack, schedules and webhooks share a daily filing limit. The deployment operator can override these limits for your account, and the **Work items** section of the **Usage** page shows them under **All limits**. By default:

| Limit | Default |
| --- | --- |
| Hosted sandboxes running at once, items and your own agents together | 3 |
| Paid with API keys per item (plan turns don't count) | $5 |
| Tokens per item, cost-weighted, while a key turn can't be priced | 2,000,000 |
| Hosted sandbox time per item | 2 hours |
| Turns per item before it asks you to look, on a plan as on a key | 60 |
| A feature | its subtasks' budgets and one item's for itself |
| Items filed from GitHub, GitLab, Linear, Jira, Slack, schedules and webhooks together per UTC day, drafts among them | 20 |
| Daily model tokens across items and interactive sessions | Unlimited |

When an item reaches its own budget, it pauses and asks you for more: see [When the budget is used](#when-the-budget-is-used). The operator's item budget applies to newly created items.

When you reach your daily model token cap, admitted turns finish their current Factory step. The next turn waits until 00:00 UTC. This also applies to Windlass on paired machines because it uses the same model sign-in. See [Daily model tokens](/docs/settings#daily-model-tokens).
