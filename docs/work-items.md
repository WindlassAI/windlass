# Work items

How the Factory carries a work item from the task to a pull request, and what a deployment sets for it. What
users see and do is in the in-app docs ([The Factory](../web/src/docs/content/factory.md)); this file is the
implementation and the operator's settings.

A work item is a task on a repository of the user's GitHub connection (two for a cross-repo feature) that the platform carries from the
start to a pull request by itself: a title, a description, and acceptance criteria, which are for the
person to check and which the verdict lists. Each item has an agent session of its own, listed with the
user's other agents, that only the item's steps send prompts to ("This agent works for a work item, whose
steps send its prompts. Answer the item, or send its work back with a note.") and that cannot be deleted
while the item has it; the item is cancelled instead, and the agent and what it did stay readable. An
item is filed from the Factory page (the home, with "Work item" chosen above the field), from an issue on
GitHub or GitLab, a mapped Linear team or Jira project, or a mapped Slack channel ([Filing from other
systems](#filing-from-other-systems)), by a [schedule](#schedules), through [the API](#the-api) or by another
system's post to a [webhook](#webhooks), and has a page
of its own (`/items/<id>`) with its step, its log, its verdicts and its cost. The home screen lists, under
"Needs you", every item that asks its person something.

## Turning work items on

Work items are off unless the deployment sets `WLP_ITEMS=1`. Off, the web app shows nothing of them (no
work items on a repository's page, no "Needs you" for items, no API tokens on the Settings page, and an
item's page is not found), the `user` actor's item and API token actions (`listItems`, `item`,
`createItem`, `actOnItem`, `apiTokens`, `createApiToken`, `revokeApiToken`) refuse with `items_off`
("Work items are not available on this platform."), `/api/items` answers 404, `not_found`, before any
token is read, and platform info has no `items`. Two things are not switched: `factoryLimits` answers
either way, since `WLP_FACTORY_HOSTED_RUNNING` is also the ceiling on a person's own hosted agents
([Usage and limits](architecture.md#usage-and-limits)); and the `workItem` actors and their tables stay, so an item that exists goes on
with its steps while the switch is off, and turning it off and on again loses nothing. While it is off,
nobody can file, read or act on an item.

## The list, and its pages

The `user` actor keeps every item's summary and sends the whole list to `listItems` without arguments,
for API clients and scripts. `listItems` also takes a page
(`ItemListPage`, `server/src/item-pages.ts`): at most `limit` items (25 by default, 100 at most), newest
filed first, after a cursor that is the last item of the page before (its `createdAt` and id, which never
change, so no item is skipped or repeated when states change), kept to ended items, one repository or
one way of filing where it says so. A page shorter than its limit is the last.

The live feed (`UserEvents.items`, after any change) and `itemFeed` (the web app's first read) carry an
`ItemFeed`, so that what is sent stays small however many items a user has filed: every open item, the
`ITEM_FEED_ENDED` (25) newest filed ended ones, which are exactly the first page of
`listItems({ ended: true })`, and counts: how many ended items there are, and for each repository and way
of filing how many are open, done, failed and cancelled. The feed and the counts hold the items the
whole list does: top-level items, and a feature's child while it asks a question. An old item that ends
is counted at once but is not carried unless it is among the 25 newest filed. The Factory page and a
repository's page say their ended items from the counts and read them from `listItems` a page at a time
when they are unfolded, each row with the day it was filed; Usage lists the items the feed carries and
says how many older ended ones there are. An item's page reloads when the feed carries it with a newer
revision, so an old ended item's page is read again only when it is opened or the feed reconnects.

## Filing from other systems

Every source files through one intake (`server/src/actors/issue-intake.ts`, beside the `user` actor's
`user-items.ts`): a queue per account, one active item per issue, the shared daily cap
(`WLP_FACTORY_GITHUB_ITEMS_PER_DAY`, [Limits](#limits)) and one way of saying a refusal on the source
(`server/src/sources/wording.ts`). Each source's capabilities are one record in `server/src/sources/registry.ts`
(its Quick labels, how its untrusted text is named), and `ownFiling` there decides, for every source, whether a
filing's text is its person's own: an issue when they opened it and nobody else edited its title or body, a
message when the source proved they sent it (a linked Slack account, a webhook's signature), a schedule always.
Anything else is [text from someone else](#untrusted-text). The item belongs to the person who labelled,
assigned, mentioned or asked, in the Windlass account they linked on that service; an unlinked person files
nothing and is told once how to link. What users do on each service is in
[The Factory](../web/src/docs/content/factory.md#file-a-work-item).

- **GitHub.** A `windlass` label, or a comment whose first word is the App's mention or `/windlass`, by
  someone with write access (`server/src/actors/github-intake.ts`, from the App's webhook at `/github/webhook`).
  `windlass:quick` or a note starting `quick` selects Quick, `windlass:orchestrate` or `orchestrate` Plan first,
  and a `bug` label always Quick. Removing the label the person added, or closing the issue, cancels an item
  not yet in review. The App's events and permissions are in
  [The App's permissions and events](github-and-repositories.md#the-apps-permissions-and-events).
- **GitLab.** A `windlass` label or a note beginning `/windlass` on the selected project, delivered to
  `/gitlab/webhook` with the hook secret Windlass made for the project (`server/src/gitlab/webhook.ts`). It files
  Quick items only, opens a merge request, reads pipelines, and is merged with the item page's **Merge…**
  (`mergeGitlabItem`). See [configuration.md](configuration.md#gitlab) and `server/src/gitlab/AGENTS.md`.
- **Jira Cloud.** A `windlass` label, `windlass-quick` or `windlass:quick` for Quick, or an assignment to the
  Atlassian account that connected Jira, through the dynamic webhooks the app registers at
  `/jira/webhook/<key>`. An assignment of someone else's issue to that account files a draft, since assigning is
  also how a person takes ordinary work (`assignsToPerson`). The connected account posts every comment, each
  beginning "Windlass:". See [configuration.md](configuration.md#jira-cloud).
- **Slack.** An `app_mention` or the `/windlass` command in a mapped channel, by a member who linked their Slack
  account; `quick` first selects Quick. Plans and questions get buttons in the thread
  (`server/src/slack/interactions.ts`), and the agent's own words and check output are never posted to Slack.
  A Slack request is the linked person's own text. See [configuration.md](configuration.md#slack).

### Linear intake

The Linear OAuth callback (`/linear/callback`) connects a workspace to the account as Linear's app user. Its
team mappings select one GitHub repository per team. The signed issue webhook (`/linear/webhook`) and a fresh
read of the issue establish whether it gained a `windlass`, `windlass-quick`, or `windlass:quick` label or was
assigned to the app user; an unrelated edit of an issue that already qualifies files nothing. Each delivery is
taken once, and one active issue files one item. The item is filed in the account the label's or assignment's
author linked, and starts at once: their own issue is their text, and someone else's is quoted, their label or
assignment being the choice to run it. The platform keeps one status comment on the issue, posts a new comment
when someone must act, attaches the pull request, moves the issue to a Started state when the item starts (and
to a "review" state at handover where the team has one), and to a Completed state only on merge. A failed write
is logged and the item goes on. Disconnect removes mappings and stops future intake; filed items stay. See
[configuration.md](configuration.md#linear) and `server/src/linear/AGENTS.md`.

### Schedules

A schedule files a work item on a timer: "every Monday at 09:00, update dependencies in acme/web". Schedules
are off unless the deployment sets `WLP_SCHEDULES=1` beside `WLP_ITEMS=1`; off, the `user` actor's schedule
actions refuse with `schedules_off` and no schedule files anything, while the schedules made before stay
stored and keep their times, so they run again from their next time once the setting is back. The `user`
actor's actions (`ScheduleActions` in `server/src/contract/schedules.ts`: `schedules`, `createSchedule`,
`updateSchedule`, `pauseSchedule`, `resumeSchedule`, `runScheduleNow`, `deleteSchedule`) back the Settings
card **Schedules** (`web/src/components/Schedules.tsx`), which `PlatformInfo.items.schedules` shows; every
change and run is sent to open pages as the `schedules` event.

A schedule belongs to one account, which keeps at most 20. It holds a name, a repository of the account's
GitHub connection that the account can push to (one it can only read is refused with `github_denied` when the
schedule is made or its repository changed) with a base branch (left out: the repository's default branch at each run), Quick or Plan
first, the item's title and text, and when it runs. The title and text are the owner's own words, so the
item starts at once, as one filed on the web with "Start" does, and nothing in it is marked as untrusted.

When it runs is five cron fields (minute, hour, day of the month, month, day of the week) read in an IANA
time zone, UTC unless the schedule names one: `0 9 * * 1` is every Monday at 09:00. A field takes `*`, a
number, a range (`1-5`), a list (`1,15`) and a step (`*/2`, `8-18/2`); months and days of the week also take
their English names (`jan`, `mon`), and 0 and 7 are both Sunday. When both day fields are restricted, a day
matching either runs. The minute field names one minute, so a schedule runs at most once an hour. Where the
clocks go forward, a time they skip runs as much later (02:30 runs at 03:30); where they go back, a time
they read twice runs once.

Each run goes through the intake every work source shares (`server/src/actors/user-schedules.ts`), and the
schedule shows what its latest run came to:

- **Filed**, with the item. Its source is `schedule`, its page and its first log line name the schedule
  ("Filed by the schedule “Update dependencies”."), and the item list filters on it.
- **Skipped: the earlier item is still open.** A schedule has one open item at a time, so items do not pile
  up while one waits for its owner. A Plan-first item waits for its plan to be approved, and its schedule
  skips until that item is done, failed or cancelled.
- **Skipped: daily limit.** Scheduled items count toward `WLP_FACTORY_GITHUB_ITEMS_PER_DAY` with the items
  filed from GitHub, GitLab, Linear, Jira and Slack.
- **Failed**, with the reason a filing on the web would have been refused for (the repository is no longer
  covered by the GitHub connection, for example).

"Run now" files what the next run would, by the same rules, and leaves the next run where it is. A paused
schedule has no next run; resuming it sets the next one from then, and runs missed while it was paused are
not made up. "Sign out everywhere" with API tokens revoked pauses every schedule and drops runs begun and
not yet filed: a schedule files trusted work that starts at once, so one left by whoever had a session must
not keep running. Its owner resumes the ones they made.

The user actor keeps one timer, at the earliest next run of all its schedules. A RivetKit schedule fires at
most once, so when the timer fires, each due schedule first gets its next time and the timer is set again,
and only then is anything filed: a filing that fails never stops the runs after it. A firing that itself
fails sets a timer for another try a minute later. When the actor wakes, and when its schedules are read,
it sets the timer again if its time has passed or it is missing; a wake also finishes a run a stopped server
left half done, under the same key, which files the same item and not a second one. A schedule whose times
passed while no server ran runs once, not once for each time it missed. Each firing is one log line
(`[wlp] schedule.fired action=internalScheduleTick … late_ms=…`) and each run another
(`[wlp] schedule.run … result=filed|previous_open|daily_limit|failed`).

## Where an item runs

One decision places and equips every run (`decideRun` in `server/src/factory/decide-run.ts`), for issue intake
and the Factory composer alike: the item's own choice, then the repository's saved run settings, then the
account's (**Runs on**, `web/src/components/RunSettings.tsx`), then Hosted. A machine choice also saves whether
to wait for it while it is offline or offer Hosted (**When it's offline**). Any machine takes the first
compatible online machine with room. Plan first plans with the item's agent: the planner and the reviewer run
the builder's agent where it runs, on the planning model (`reviewModel`, `reviewEffort`); the plan's critic runs
Windlass where something pays for it there, else the builder's agent where it has a verdict channel. The saved
agent and model pass to subtasks. A caller can also choose the place explicitly: with `WLP_MACHINES=1`, send
`"place": {"machine": "…"}` with the item. A machine runs every item in its one profile,
`docker-hardened`. When a turn is due and the machine is offline or does not answer, the item waits without
spending its budget and resumes when the runner answers. Removing the machine stops outstanding work and asks
the person to give up or hand over the commit the run already pushed.

## How an item runs

- **The sequence is fixed** (`server/src/factory/blueprint.ts`). Which step comes next is decided from what
  the platform observed, never from what the agent says. A single item starts with a builder turn. The
  turn's own verification, the user's checks for the repository ([A repository's checks](github-and-repositories.md#a-repositorys-checks)), decides what
  follows. Failing checks or CI send the builder back with the evidence. A repeated failure after a fix
  asks the owner. The platform pushes the item's branch and opens the PR, retrying a network failure
  up to three attempts. A conflicting base can send the builder to merge it. CI waits with the sandbox
  paused. Without webhooks the platform polls every minute (three with more than ten open items);
  with webhooks the fallback intervals are five and ten minutes. A queued workflow can wait indefinitely.
  GitHub reporting a workflow in progress for over six hours, or CI still unreadable 90 minutes after
  the push, can raise a question. With no CI after ten minutes, the reader checks the last three
  default-branch commits for CI before treating the push as having none. In review the PR is polled
  every ten minutes (30 with webhooks). A merge ends the item as done, a close as cancelled.
- **The handoff on GitHub.** When an item is handed over, the platform asks the person for a review of
  the pull request, as the GitHub login of their connection, unless they are asked already, and posts the
  verdict in one comment: the verdict at the pushed commit, its sentence, and the acceptance criteria
  left to the person. The comment is the item's own (its first line is `<!-- windlass-item:<id> -->`), and
  each later handoff of the item edits it instead of adding another: the item keeps the comment's id once
  it has posted or found it, so a pull request with more than 1,000 comments gets no second one. A comment
  deleted on GitHub is posted again. A review request GitHub refuses is
  written in the item's log ("GitHub refused the review request (422).") and the comment is posted all the
  same; a request or a comment that does not get through otherwise is written there too ("Could not post
  the verdict comment (GitHub 502). The platform will try again.") and tried again later. Either way the
  item is in review: nothing on GitHub holds the handoff back. Both go through the app's installation,
  with a token for pull requests: write and metadata: read on that one repository, which the app's
  "Pull requests: read and write" covers.
- **Merging.** The owner merges: no review merges a pull request by itself. An item that passes its verdict, CI and
  review is handed over. If CI fails on a new push to a
  single item already in review, the owner can hand that head back to the builder or dismiss the question.
- **Turns are unattended.** An item's turn has nobody to ask: a tool call that would ask is refused at once,
  and the model is told so. A builder (Windlass, Claude Code, OpenCode or Codex) can instead ask the item's person with `ask_person`, which
  is answered at once, makes the item's question when the turn ends (`agent_ask`, at most 1 a
  turn), and resumes the step with the person's answer ([The platform's tools for every agent](#the-platforms-tools-for-every-agent)). On a machine using `docker-hardened`, Windlass runs shell commands unasked
  inside the runner's container. There is no per-command sandbox. The runner's egress policy controls their network access. With the model relay they see a turn placeholder. A builder turn has a backstop of 400 steps and a reviewer turn has 40. The agent is not given `publish`, since the
  platform opens an item's pull request itself; it is given `report`, to file what it did, in a title and a
  description that the platform puts on the pull request, and what it is unsure of, and `push` and
  `fetch_base` as a person's agent is ([The agent's own tools](github-and-repositories.md#the-agents-own-tools)): it may push the item's branch during its
  turn, and the item's publish step pushes whatever it did not. A turn in which the agent pushed counts as
  one that changed something.
- **When the item needs its owner, it asks.** The same failure again after a fix, a turn that
  changed nothing, a push GitHub refused, unreachable CI, a step whose turn was
  cut off three times (by a deploy or a restart), or the item's budget used up: the item waits for its
  person, for days if need be. A budget question offers more of the exhausted allowance. Where handover is available, “Hand it over as it is” keeps the work. A single item that has yet to push can push its workspace first.
- **The verdict** is what the work at the pushed commit rests on, made from what the session's gate
  recorded, the observations on the changes ([What a pull request shows was verified](github-and-repositories.md#what-a-pull-request-shows-was-verified)) and CI at that
  commit, never from the agent's words (`server/src/factory/verdict.ts`). CI decides; the user's checks
  are optional. `fail`: a check of the gate's run or CI failed; `incomplete`: the turn was stopped, failed
  or was cut off; `pass`: CI passed on the pushed commit, or, CI not having passed, the user's own checks
  passed in the gate's run with nothing changed after them; `unverified`: nothing verified this state of
  the work (no CI, CI in which nothing passed, CI unfinished or unread, and no run of the user's checks
  behind it), or the pull request holds a commit pushed after the agent's. A pass with observations is
  shown as needing a look. A pass on the user's checks while CI was not read begins "Your checks passed;
  CI has not been read." ("…CI had not finished." while it ran), never "Ready for review." A pull request
  someone else pushed to is handed over as it is, not verified, and its verdict is made again when that
  happens after the handover.
- **Limits are waits.** Nothing is refused for lack of room. An item that cannot go on now waits and says
  for what, with its numbers ("Waiting for one of your 3 hosted sandboxes that run at once: 3 running
  now."): a free place among the kept sandboxes, the day's allowance (until 00:00 UTC), one of the user's
  hosted sandboxes running at once, the deployment's cap on running sandboxes, or, on a machine, its
  runner's slots. A request is tried again when a turn is
  given back or one of the person's own agents goes idle, and otherwise after 30 seconds, then twice as long
  each time up to five minutes. Requests are taken oldest first, and an item has at most one turn
  waiting, so the items take turns.
- **One ceiling on hosted sandboxes.** `WLP_FACTORY_HOSTED_RUNNING` counts the person's own hosted
  agents at work and the items' hosted turns together ("Usage and limits"). A machine item's turn never
  counts and never waits for it: the machine's runner bounds it with its own slots, and queues turns past
  them. Kept-sandbox and time caps apply only to hosted items.
- **The budget of an item** is the dollars API keys paid for its turns (a Settings key or the machine's own key),
  and, hosted, its sandbox time, which the platform pays for whatever pays for the model. A turn a plan carries
  counts nothing toward it (`countsToBudget` in factory/budget.ts, by the turn's `TurnMeter.payer`): the plan's own
  limits and the item's turn and time rules hold it. A key turn that cannot be priced leaves cost-weighted tokens
  holding too (cached input at a tenth, `CACHED_INPUT_WEIGHT` in factory/budget.ts). A running turn is stopped at
  what is left plus 5% of the budget. Its **cost** is shown split by who carried it: turns included in a plan (with
  their value at API prices), dollars a key paid, and hosted time included in the Windlass plan or extra (billing
  off: an estimate at the rate card). A machine item has zero hosted seconds. A budget used up is a question: "Used
  $5.10 of its $5 budget on API keys", "Give it $2 more" goes on in the same session and sandbox (a
  subtask's extra adds to its feature's budget), "Hand it over as it is" pushes the workspace first when
  nothing is pushed, "Give up". No choice throws work away.
- **One stuck detector.** Rounds of fixing are not capped. A fix turn for a failure the run already had a
  fix turn for (the same fingerprint of failing checks, CI, a base conflict, or the same blocking review
  findings) stops the run and asks. A backstop of 60 turns an item (`RULES.turnBackstop`) ends a loop that
  never repeats; 3 cut-off turns a step, provider-limit retries and push retries stay internal and mechanical.

**CI needs the GitHub App's three read permissions** ([The GitHub App](operating.md#the-github-app)). Without them, or before an
installation has accepted them, an item waits for no CI: it is handed over saying that CI was not read.

### The item's agent

`CreateItemInput.effort` is the reasoning effort of every turn of the builder, Windlass or not: one
the agent reported for the item's model (`checkItemEffort` in `server/src/account-models.ts`; a machine
harness model whose efforts come only once selected takes one reported for any model), else `bad_effort`.
It is kept on the session's `origin.effort` and on `ItemAgent.effort`; a Plan-first feature's children
take their subtask's agent choice, or the feature's (see [Subtask agents](#subtask-agents)). Left out, a builder
runs at the effort saved beside its model, else its agent's default, and a planner, reviewer or critic at the
planning model's (`reviewEffort`).

`CreateItemInput.agent` picks the builder: `windlass` (the default), or Claude Code, OpenCode or Codex by id
(`machineHarnesses` in `server/src/sandbox/harnesses.ts`): hosted where a connected plan or a Settings key pays for
it, or on a machine that does not report it signed out (`makeSession` refuses `signIn: "none"`). Each item
turn checks the machine's report again before its sandbox opens (`itemSignInRefusal` in
`agent-session/turn.ts`): a signed-out agent refuses the turn, and the item asks with the login hint.
Where the runner could not check (`"unknown"`), the item is filed and its turn starts; an agent that is
in fact signed out fails that one turn as `harness_signed_out`, by its own error (`acp-harness.ts`), and
the item asks with the same hint. A turn that only answers in words and reports no tokens is not taken as
signed out: a working agent whose provider reports no usage ends the same way.
What each agent may do is `AGENT_ROLES` in `server/src/sandbox/availability.ts`, from its record: Windlass every
step; Claude Code, OpenCode and Codex Quick items, a Plan-first planner, subtasks and repairs
([Subtask agents](#subtask-agents)), the second review and repo setup; only Claude Code the plan's critic
(`planVerdict`). Such an agent starts every turn in its item mode (`itemMode`), which never
asks (Claude Code `bypassPermissions`, OpenCode `build`, Codex `agent-full-access`), and the ACP
harness refuses the turn if that mode is not offered (`RunTurnInput.unattended`). A permission the
agent still asks for is allowed once. The second reviewer uses the same agent, model, profile and place in its own session. The turn gets the same item text and platform notes (setup, fresh workspace,
snapshot), and of the platform's tools `report`, `ask_person`, `request_secret`, `push` and `fetch_base`, over MCP
([The platform's tools for every agent](#the-platforms-tools-for-every-agent)): it may push its branch
mid-turn, and the item's publish step pushes what is left, under the platform's lease, as for a Windlass
builder. The platform runs the repository's saved checks and
holds the turn to its step limit ([Checks and steps for Claude Code, OpenCode and Codex](#checks-and-steps-for-claude-code-opencode-and-codex)),
and the verdict reads them as it reads Windlass's gate.
Where the sign-in method decides how tokens count (Claude Code and Codex, `itemTokens: "sign-in"`), the filing
keeps the machine's method (`ItemAgent.signIn`), takes only the agent's `itemSignIns` (Claude Code: a Claude
subscription or an API key; Codex: ChatGPT or an API key), and refuses a turn when the machine reports another
(`itemSignInChanged`). An item filed while the runner could not check
has no method yet: its session takes the one reported at a turn (`itemTurnSignIn`), with no refusal.
`ItemSummary.agent` holds the harness, the model and what the agent reported: tokens counted against
the budget (`itemTokens: "budget"`), shown but not counted for a subscription, or "not reported";
the conversation's cost; Claude Code's 5h window at the first and latest turn, which it reports only
with a usage warning: the CLI's `rate_limit_event` has `utilization` only when it warns (status
`allowed_warning`), so `fiveHour` stays null on most items and the page says "Not reported"
(`server/src/factory/budget.ts`, `agentTurn`, `noteAgentTurn`). A turn of an agent whose tokens count
that reports none stops the item with a `budget` question and no way on but hand over or give up
(`unmeasuredTurn`); it is never taken as 0 tokens. The reported cost is shown, not capped.

An item's Windlass turn runs only in a sandbox whose Windlass takes host tools ("The agent's own
tools"). A single item starts by implementing; an
orchestrated one starts with a planner ([Feature orchestration](#feature-orchestration)).

```sh
cd server && npx tsx ../scripts/factory-check.ts                          # the sequence, verdicts and budgets as tables of facts, and the reader of CI against the GitHub stand-in
cd server && npx tsx ../scripts/factory-e2e.ts                          # items through the real actors, on fake sandboxes and the GitHub stand-in
```

### Checks and steps for Claude Code, OpenCode and Codex

Windlass runs the user's saved checks itself (its verification gate, as required checks) and stops at
`_meta["windlass/maxSteps"]`. The ACP agents have neither, so the platform does both
(`HarnessCapabilities.checks: "platform"`, `steps: "platform"`), in every turn of theirs, a person's session's
as well as an item's:

- **When.** The ACP harness (`sandbox/acp-harness.ts`) takes a snapshot of the workspace before the prompt
  goes, and again when the prompt is answered with `end_turn`. A snapshot is a git tree written from a
  private copy of the index (the real index is not touched); `git diff` between two gives the changed paths.
  No change: no check, `not_needed`/`turn_unchanged`. Otherwise the checks whose `when` patterns match a
  changed path run (Bun.Glob, as Windlass reads them: `*` within a directory, `**` at any depth), every one
  where git cannot say what changed. None saved: nothing runs, and the turn is `none_set`.
- **How.** `sandbox/platform-checks.ts` runs each with `sandbox.run` (`bash -c`) in the session's
  directory, as the agent's user, for its `timeoutSeconds` (120 when unset), in the saved order, with the
  turn's saved secrets as the agent's commands have them. Saved values are taken out of the output, also split
  over two pieces of it.
- **Sending back.** A failing check (or one that timed out) sends the agent one more `session/prompt` in the
  same platform turn. The prompt says it is the platform's, and fences each failing check's command and the
  end of its output as data (`fence`/`data` of `factory/reviewer-task.ts`: no line of it can close the fence).
  That is the run's own text, like CI logs: no marker exists for these agents, so it is labelled only. At
  most `PLATFORM_CHECK_ROUNDS` (2) such prompts; a check still failing then ends the turn `unresolved`
  (`max_rounds`). A check that could not start is not sent back; when only such checks did not pass the
  turn ends `unresolved` (`not_started`). Steering is refused while checks run (the message waits for the
  next prompt), and stopping the turn stops the running check.
- **A check runs as the agent's own commands do:** directly in the sandbox, with its network.
- **What changed** is read with git (`snapshotScript`): git reads the workspace's
  repository with a private index. A snapshot that fails or takes over 60 s is noted too.
- **The record.** What happened is handed to the session as the events Windlass records of its gate
  (`snapshot.taken`, `checks.finished` with `evidence`, `synthetic.appended` of origin `check_report`,
  `step.started`, `execution.succeeded` with `verification`; `RunTurnInput.onChecks`), which the turn's
  `VerificationLog` reads, so `meta.verified` and `turn.ended.verified` have the same shape as a Windlass
  turn's, and the item's gate and verdict read them the same way. The timeline gets a note per run. A turn
  whose checks ended `unresolved` ends `unresolved`.
- **Steps.** `sandbox/platform-steps.ts` counts each `tool_call` update with a new call id, over every
  prompt of the turn. The limit is the item's `maxSteps` (`RULES.maxSteps`, 400; the reviewer's 40). When the
  agent starts the call past it, the harness sends `session/cancel`, the turn ends `unresolved` with a
  timeline note, and no check runs. `turn.ended.steps` is the count in every ACP turn.

```sh
cd server && npx tsx ../scripts/harness-check.ts   # checks pass, fail then pass in round 2, fail to the end, nothing to run, Codex's sandbox, the step limit
```

### The platform's tools for every agent

One layer holds the platform's tools for every agent (`server/src/platform-tools.ts`): which a turn is
offered (`turnPlatformTools`, by the callbacks the session gives it), their declarations (`platformTools`
in `agent-publish.ts`), how a call runs (`runPlatformTool`), and where each may be served from
(`TOOL_REACH`). The handlers are the session's (`onReport`, `onAsk`, `onPush`, `onFetchBase`, `onPublish` in
`agent-session.ts`), built once for any agent, with the same cleaning and checks (`askPerson`, `fileReport`,
`pushRequest`, `publishRequest`). Only the transport differs:

- **Windlass** takes every tool as a host tool (`_meta.windlass.hostTools`, `_windlass/host_call` on the
  engine's connection). Windlass ignores the MCP servers a client passes in `session/new`. A host tool
  declared `read` with a trusted result runs in every approval mode, so Windlass keeps host tools for all of them.
- **Claude Code, OpenCode and Codex** are given one MCP server, `windlass_platform`, declared `"type": "acp"` in
  `session/new` (MCP over ACP): each MCP request comes back as an `mcp/message` request on the agent's own
  ACP connection, which the platform answers (`PlatformMcpServer`). Claude Code's adapter (claude-agent-acp 0.109.0) takes
  such a server itself and serves it to the CLI on a loopback HTTP endpoint with a per-connection bearer
  token; the image's managed policy allows that endpoint (`allowedMcpServers` by `serverUrl`, the
  server's fixed id in the path) and, for a session, the person's own servers that the platform names in a drop-in file beside it, and the tools say to load at once (`anthropic/alwaysLoad`) rather than
  behind tool search. OpenCode (1.19.6) takes MCP servers only by URL, so its image runs it under
  `wlp-acp-mcp` (`sandbox/harness/shared/`), which does the same: it tells the platform the agent takes
  `acp` servers, swaps each for a loopback HTTP endpoint with an HMAC bearer token, and sends each request
  on as `mcp/message`. Codex's image runs the same bridge (`sandbox/harness/shared/`) in front of
  codex-acp, on the fixed port its `requirements.toml` allows ([docs/codex.md](codex.md#work-items)). An
  adapter that takes no `acp` server gets none, and the timeline says which tools the
  turn lacks. Each image gives a call of the platform's tools up to an hour (Windlass's limit for a host
  call), since a publish waits for the person: Claude Code's wrapper sets `CLAUDE_CODE_MCP_TOOL_IDLE_TIMEOUT`,
  OpenCode's config `experimental.mcp_timeout`, and `wlp-codex-app-server` the server's `tool_timeout_sec`.
  Claude Code's managed policy allows the platform tools by name, so Claude does not ask about them before the
  platform does.

A builder gets `report`, `ask_person`, `push` and `fetch_base`. A person's session on a connected
repository gets `publish`, `push` and `fetch_base`. Both can get `request_secret`: supplying a value
takes a separate owner action. A summary can file a report. A planner files a plan, through a host tool
on Windlass or up to three times a turn over MCP on another agent; either way it is taken only while its planning
turn runs, and automatic approval judges it the same. The critic files its decision through a host tool on Windlass, or on Claude Code as its own last message (see automatic approval below), never over MCP. A reviewer gets `file_review`, through a host tool on Windlass
or once per turn over MCP on another agent. A repo-setup turn files its guides with `file_repo_setup` and their
review with `file_repo_setup_review`. A call is answered only
while the turn's prompt runs; one before it or after it reaches no handler. Over MCP one turn may push
at most 5 times and fetch the base at most 3 times (`MCP_LIMITS`); a call past that reaches no handler,
the agent is told plainly, and the timeline says so. Every push, fetch and publish that came over MCP
says in its timeline line that any process in the sandbox may have made it (`MCP_CALL_WORDS`).

**What any process in the container can do, and why it is bounded.** A Windlass host tool is called by
the model through Windlass. The MCP endpoint is in the container, and any process there may be able to
call it: the repository's setup script, a test, a command the agent was talked into running. Its token
is in the agent's memory only (Claude Code's adapter hands it to the CLI over stdin; `wlp-acp-mcp` in
the session's parameters), and never on disk or on a command line, but a process of the same user could
read it from that memory. OpenCode also runs its own HTTP API on 127.0.0.1:4096 in the container, without
a password, through which any process there can drive the agent, and so reach these tools the same way.
So each tool served this way has to be bounded when such a process calls it:

- `report` files text for the person, which is a claim and never the verdict: whether the work is ready is
  decided from the checks and CI. The worst is a wrong report, which the agent's own later call replaces.
- `ask_person` puts one question per turn to the person, with the same redaction and hidden-character
  stripping. The person's answer goes to the next turn. The budget and turn backstop bound the run.
- `request_secret` asks for a variable that is not saved yet, by name. The person can save the value for the
  next turn or continue without it. It is saved for the repository (the account
  where the session has none), and reaches every later turn and session as any saved secret does. The builder cannot request another secret once the run has had three questions.
- `push` commits the workspace and pushes it to the session's own branch, which the platform names. A
  call that names another branch is refused, however it spells it, and nothing else in a call is read but
  the commit message: no ref, force, lease or remote. The token is the platform's, minted for the one
  push and never in the container. The push runs from a private copy of the objects the platform staged
  and scanned for saved secrets, not from the workspace's Git configuration, so its remotes, refspecs and
  hooks are not used, and a workspace that rewrites GitHub's address is refused before any token. Under
  the platform's lease it replaces only the platform's own last push, never a commit anyone else pushed
  (`pushScript` in `server/src/github/git.ts`). So the worst is pushing what any process could already
  have put in the workspace to a branch that holds only this session's work: at most 5 times a turn, each
  of which runs the repository's push CI, as the agent's own pushes do.
- `fetch_base` fetches the base and the session's branch into `origin/*` with a read-only token, and
  changes neither the working tree nor a local branch. The worst is 3 fetches a turn.
- `publish` opens or updates a pull request under the person's name, and is offered only in a person's
  session. Each call is put to the person unless they allowed the rest of the session, as for Windlass
  (`agentPublish`). With that on, the worst is a pull request opened or updated from the session's branch
  in the person's name, which nobody merges unasked.

None of them hands anything to the container: no credential and no token, and nothing a process there
could not already do to the workspace. The endpoint lives as long as the adapter process, which is one
turn, so its token is worth nothing afterwards. This is the exposure Windlass already has on "Docker,
hardened", where its commands can write on the engine's connection and so call its host tools
([Known limitations](known-limitations.md)): there too a push is never asked about and a publish always
is. `server/src/github/git.ts` is what makes a forged push harmless, and `scripts/github-check.ts`
("a process of the sandbox that steers the workspace and calls push") checks it with real Git.

Over MCP, any process in the sandbox might have filed the review. Its findings can send work back to
the builder, but its approval cannot authorize a merge.

## Feature orchestration

**Plan first** is the default when orchestration is enabled. The web form, API filings without a mode,
and ordinary GitHub issue filings start with a plan for owner approval. Select **Quick** or send
`"mode": "single"` for one implementer. On GitHub, use the `windlass:quick` label or start the
command with `quick`. An issue labelled `bug` always runs Quick.

The planner reads the repository and proposes two to six subtasks with owned paths, dependencies,
acceptance checks and token budgets. Planning, summary and review share one item's own allowance.
Approval adds each subtask's budget to the feature's. A subtask gets between a tenth of one item's tokens
(at least 1,000) and one full item allowance. Switching to one implementer keeps the planning spend. A planner has a session of its own (`plannerSessionId`, made the first time it plans, at the item session's place, isolation, repository and agent): the item's own session only ever builds, so a builder never goes on from a planner's conversation, whose first prompt fixes its instructions and tools. Its sandbox is given back once the plan goes on to be built, as subtasks or by one implementer, and when the item ends; a later replan makes it a new one. The planner's session pushes nothing and opens no pull request, and the item page links it once it is made.
The approval question shows
the proposed split. A client can answer plan questions or edit the split using `edit_plan` with the
displayed version. `approve_plan` requires that same version and answered questions. On
`item_conflict`, fetch the item again. A single-item suggestion needs an explicit choice.

Approval of a one-repository feature needs neither saved checks nor push CI (a cross-repo feature
needs both in each repository). The platform opens a draft PR on `windlass/feature-<item-id>` (an
ordinary PR marked in progress if this single repository refuses drafts). When the branch opens it
reads, once, whether CI runs on pushes to the feature branch and, with `waitForCiOnEachPart` on, to
the subtask branches, and snapshots that setting. With push CI and the setting off, subtasks join after local
checks pass, and CI on each new feature head supersedes the previous result. A failure queues a fix
subtask with the logs and diff; a repeated failure asks the owner. Handover waits for passing CI on the
assembled head. With the setting on and push CI on the subtask branches, each subtask also waits for that
evidence. Without push CI (or when GitHub would not show the CI setup) subtasks join on saved checks,
or as they are when there are none, the setting is set aside, and the feature is handed over on
whatever CI its pull request shows, its handover saying what verified it.

Up to three subtasks with integrated dependencies and disjoint owned paths can run at once. A subtask
without owned paths runs alone. Each has its own branch, placement and reserved budget. The
builder receives its brief, the original feature body (including issue text) and predecessor reports.
Integration is serialized by fast-forward or merge commit. A conflicting subtask updates from the feature
and goes through its gates again. Updating a single-repository feature from its target between
integrations can queue a separate subtask to resolve conflicts. After two failed attempts the owner
chooses whether to check the branch again or give up.

A note from the owner steers a running builder when possible, or goes with its next builder turn.
The item records the note and the reviewer receives it as an owner decision. A stopped subtask can trigger
a revised plan. Unchanged questions keep their approved answers; new questions and scope changes
need answers. Completed subtasks stay done. Cancelling the feature cancels its children.

A repository can enable `autoApprovePlans` for small plans. The independent critic runs where the builder runs and must
approve, and the usual preflight must pass. It is a Windlass session where something pays for Windlass there, with no
shell, write, edit or subagent tool, no MCP servers and no secrets, filing through its host tool. Elsewhere it is the
builder's agent, where its record gives it a verdict channel (`planVerdict`): Claude Code, held to Read, Grep and Glob,
reading no settings file of the home's or the repository's, with no MCP server, hook or command helper, so that it starts
no process. Its verdict is its own last message, one JSON decision, as its ACP stream brings it to the server: what a tool
returns comes as the tool's output, not as its message, and no process but the agent runs to write on that stream. A last
message that is not one decision leaves the plan to the owner. Codex and OpenCode have no such channel yet: Codex cannot
be kept from running commands, and OpenCode's local server lets any caller pick another agent, so their plans wait for
the owner when nothing pays for Windlass. No agent's subtasks need a confirmation of their own.
For a two-repository feature each repository must opt in. Each gets its own draft PR and CI policy.
The combined Actions run checks both pinned heads and records the approved merge order. See
[Cross-repo features](../web/src/docs/content/factory.md#cross-repo-features).

The user action `setMachineDetails` accepts `machineId`, `whenToUse` and `tags`. The planner sees
this inventory and the available machine capacity. A subtask needs a feasible, allowed placement at approval.
Runners that report per-slot capacity support multi-slot subtasks. At dispatch, a busy or offline destination can wait.
A removed or disallowed destination asks the owner to revise the placement, retry allowed places or give up the subtask.
A runner that reports no per-slot capacity serves single-slot work. `WLP_FACTORY_ORCHESTRATE=0` hides the filing control and blocks new orchestrated filings.

### Subtask agents

`PlanSubtask.agent` (`SubtaskAgent` in `server/src/contract/items.ts`) is `{ agent, model?, effort? }`; left out,
the subtask inherits the feature's resolved agent. The planner may propose it (`file_plan`'s `agent`; its prompt lists
each agent's models on Hosted, where something pays for them, and each machine's `agentModels`), and the owner may
change it with `edit_plan`; an older plan's `needs.harness` is read as the agent. `agentOf` in `server/src/factory/feature-plan.ts` takes `windlass` and the agents whose
record allows subtasks (`SUBTASK_HARNESSES`: Claude Code, OpenCode and Codex), with a model and effort named by id.
A subtask with no model runs the feature's model and effort for Windlass, else the agent's own default.

Placement (`server/src/factory/placement.ts`) asks `availability` (`server/src/sandbox/availability.ts`) whether
each allowed place can run the subtask's agent as a subtask, from the machine's last report and what pays there, and
`decideRun` for its model, effort and payer (`PlanSubtask.resolved`). A place that refuses the agent itself is a
permanent refusal, at approval and at dispatch; when every allowed place refuses it, the plan says so before review
(`placementCannotRun`). `work-item.ts` reads the lists through the user actor's `internalPlacementInventory`.
Usage limits apply only where `limited[].harness` is the subtask's agent, so overflow routes among accounts of that
agent.

The child is made by `internalFeatureChild` in `server/src/actors/user-items.ts`, decided again at the place it was
given. A refusal of the child's session before it exists (`CHILD_REFUSALS`: `bad_input`, `bad_model`, `bad_effort`,
`bad_profile`, `profile_unavailable`, `machine_not_connected`, `runner_outdated`, `runner_signing_disabled`,
`harness_signed_out`) deletes the `child_launch` pin and sends `placement_wait` with `refused`, so the feature asks
`placement_refused` with the reason; any other failure is retried. The child's budget counts by who paid its turns
(`countsToBudget`, `unmeasuredTurn`), and only counted spend reaches the feature through `child_update`.

Approval: `approve_plan` (and `answer` with `approve`) approves every subtask alike, whatever its agent;
`approvalText` names each subtask's agent. A re-plan's `file_plan` keeps each approved subtask's agent, by key, over
the planner's. After approval, `set_subtask_agent` can change an unstarted subtask's agent, model and effort while the
feature dispatches subtasks (`null` runs Windlass on the feature's model). Placement is checked again.

```sh
cd server && npx tsx ../scripts/orchestrator-check.ts   # mixed agents through approval and child creation, refusals, routing, re-plans
```

## Untrusted text

`server/src/factory/untrusted.ts`. Every turn that hands the agent text the platform does not vouch for
names its sources: `TurnPlan.untrusted`, then the `deliver` effect's `untrusted`, the inbox row's
`untrusted` column (JSON, default `'[]'`). The agent gets them labelled in its prompt and no more: no prompt is
marked for Windlass's taint rule (`_meta["windlass/untrusted"]`), which is off.

| Source | Set by | Words |
|---|---|---|
| An issue on GitHub, GitLab, Linear or Jira that its person did not write, or that someone else edited | the item's binding (`untrustedOf` in `server/src/sources/bindings.ts`), carried by `firstPlan` and the refused-turn resume, inherited by subtasks | `issue #42 by @someone`, `GitLab issue #7`, `Linear issue ENG-123 by …`, `Jira issue OPS-9 by …` |
| What an unsigned webhook was sent | the item's webhook binding | `the webhook “Grafana”` |
| A commit someone else pushed to the item's branch | continuing from that push (`blueprint.ts`) | `commit abc1234 pushed by @someone` |
| CI logs | the `ci_fix` plan | `CI logs of abc1234` |
| G4 feedback with any writer other than the item's person (`batch.others`) | `takeFeedback` | `GitHub feedback from @a, @b` |
| The second reviewer's findings | `reviewFixPlan`, the builder's round of the reviewer's questions (`reviewQuestionsText`), and the points riding along with the person's own feedback (`personFirst`) | `the second reviewer's findings on abc1234` |
| Every reviewer turn (the builder's report), with the item's own sources | `nextTurn` for `to: "review"` | `the builder's report on pull request #7` |
| Subtask reports: the feature's summary turn, a re-plan after a stopped subtask, the reviewer of a feature | those plans | `reports of the feature's subtasks` |
| A subtask's task: its feature's sources, and the reports of the subtasks before it | `internalChildRequest`, `internalFeatureChild` | `reports of earlier subtasks` |
| A cross-repo feature's combined run on GitHub Actions | `server/src/factory/cross-repo.ts` | `the combined run's result` |
| A turn resumed without the agent's memory: the platform's account of earlier turns | `server/src/actors/turn-resume.ts` | `earlier agent messages from the session timeline` |

The issue, webhook, pushed commit and feedback rows are someone else's text; the others are the run's own. A Slack
request, a signed webhook's delivery and a schedule's run are the person's own (`ownFiling`), so they name no source.

Not marked: the platform's own sentences, the item's body from the web app or the API or a filing its source
shows is the person's own, the person's
notes and answers (an `ask_person` answer resumes with `untrusted` cleared), the person's own feedback,
the planner's placement inventory, and the repository's files (the workspace, trusted by Windlass's
decision; a conflict turn's fetched base too). The agent's own `ask_person` question never goes back to
any agent; it is shown to the person as the agent's words. A provider retry replays the delivery's
sources (`ItemProviderRefusal.retry.untrusted`).

Two kinds (`thirdParty`, by the words' beginnings): someone else's (an issue of theirs, an unsigned webhook's
delivery, a commit they pushed, feedback with another writer, and any of them as a subtask inherits it) and the run's own (CI logs, findings, the
builder's report, subtask reports).

One rule decides, for every agent and every place, what a turn does with its sources: `untrustedTurn` in
`factory/untrusted.ts`. It takes the agent (`HarnessId`), the sources and `unsandboxed`, and answers
`none`, `labelled` (with the timeline's one note, `labelledNote`) or `stop` (with the refusal). The session
(`agent-session.ts`, `executeTurn`) asks it once per turn.

| The run's own sources | Someone else's |
|---|---|
| labelled | `stop`; run anyway: labelled |

A reviewer's turn (the second review, a requested `/windlass review`, the plan critic) is never stopped
(`UntrustedTurn.reviewer`): someone else's text goes to it labelled, with the same one note. A reviewer is handed
no secrets and none of the person's MCP servers, and its verdict only advises the person, who merges. A builder's
turn keeps the stop, a fix turn that carries someone else's text included.

No agent can contain what such text talks it into: each runs its commands directly in the sandbox, and the image
has no command sandbox for Windlass to put them in. Windlass's own taint rule is off, forced in the configuration
the platform writes (`approval.taint: "off"`, `windlass-config.ts`): text an agent reads by itself partway through
a turn (a web page, an MCP tool's result, a file outside the workspace) changes nothing, for any agent, and
Windlass reports no `taint.noticed`. Everything here goes by the text a turn STARTS with. A `stop` turn is refused before the
sandbox opens, with `stopReason(agent, sources)`, worded for its agent (`harnessName`), and the
`turn_ended` fact carries `untrustedRefusal`: those sources and the delivered row's text. The item asks
`turn_refused` with **Run it anyway** (`run_anyway`) and give up. The choice is the item's, made once
(`FactoryItem.runsOthers`, in `server/src/factory/change.ts`): it says so in the agent's words (`runAnywayWords`),
delivers that same text, and every later turn with text from someone else (a new commenter's feedback, a
teammate's push) runs labelled without asking again. A delivery the choice covers carries `unsandboxed: true` (the
inbox's `unsandboxed` column), which the rule lets through, labelled only. A subtask starts with its feature's
choice (`internalChildRequest`). The person also makes it by asking for someone else's issue themselves: their own
label, comment or assignment (`askedBy` in `server/src/sources/bindings.ts`; not a Jira assignment, which files a
draft). "Run it anyway" is refused through the API and MCP (`web_only`): only the signed-in person chooses it.

The stop is the one gate for text from someone else. Once the person chose **Run it anyway**, the turn runs with
everything a building turn has: the person's own MCP servers as they set them, and `request_secret`. Nothing
else is held back for a turn's text, on any agent, and the run's own logs and reviews hold nothing back at all.
The stop's question says so in one clause (`stopReason`): the agent acts on that text with its commands and, where
the agent takes them, with the person's MCP servers. Which turns get the servers at all goes by the turn's role
(`turnTakesOwnServers`: no planning, critic, summary, setup or review turn).

```sh
cd server && npx tsx ../scripts/factory-check.ts      # "untrusted text": each turn's sources, by input; the stop and Run it anyway for each agent
cd server && npx tsx ../scripts/untrusted-check.ts    # the session/prompt frame carries no marker; the inbox column; the rule for every agent, and for a reviewer
cd server && FACTORY_ONLY=ci,untrusted,reviewer npx tsx ../scripts/factory-e2e.ts   # CI fix, reviewer and review fix reach the agent labelled, with no marker
cd server && WEBHOOK_ONLY="G3 a stranger" npx tsx ../scripts/webhook-check.ts       # someone else's issue its owner labelled: quoted, and runs as their choice
cd server && npx tsx ../scripts/mcp-check.ts                                         # (Docker) a server's result partway through a turn changes nothing; "ask" puts each call to the person or the setting
```

## The second review

With `WLP_FACTORY_REVIEWER=on`, top-level items get a separate reviewer session using the
builder's place, profile, agent and model. Feature subtasks are reviewed together on the feature PR.
The reviewer sets up on the pinned base and inspects the exact pushed head. Setup receives the
repository's secrets. Review commands follow the reviewer's profile. It reads the task,
evidence, builder's report and owner's decisions; both sessions count toward the item's budget.

A single item's blocking findings go back to its builder, then through checks, CI and review again.
A request for a person goes to the builder first, once in a run (`RunReview.questioned`): it answers the
reviewer's questions, and the item asks its person only when the next review still needs them, or when the
builder asks with `ask_person`. The next round's reviewer is given its earlier questions
(`RunReview.earlierQuestions`, `ReviewerTaskInput.questions`) and files `needs_person` again only for what is still open. Feedback held during the review that has another writer waits for that fix
turn and is taken in its own run after its CI (`afterCi`) or at handover; the person's own feedback goes
first with the reviewer's points. A feature's review is advisory. When there is no
reviewer, the item hands over with the reason. No review merges a pull request: an approval hands the item to its
person.

On an open item or feature PR, an owner or writer can comment `/windlass review` on its own to
request a review of the current head, once per head and within budget. It posts a comment-only
GitHub review, with inline findings where possible, and leaves the item's step unchanged. A request from
another writer, or for a head the item's own review did not pin, carries text from someone else: the review
runs all the same, with that text labelled ([Untrusted text](#untrusted-text)).

## Limits

The limits are the deployment's, set by its owner and overridable per user; a user cannot raise them, but gives an item more budget when it asks. A
setting that is not a whole number in its range stops the server when it starts.

| Limit | Setting | Default |
|---|---|---|
| A user's hosted sandboxes at work at once, their own agents and their items' together | `WLP_FACTORY_HOSTED_RUNNING` | 3 (at most 100) |
| A new item's budget: dollars API keys pay for its turns (a plan's turns don't count); cost-weighted tokens while a key turn can't be priced; hosted sandbox seconds | `WLP_FACTORY_ITEM_USD`, `WLP_FACTORY_ITEM_TOKENS`, `WLP_FACTORY_ITEM_HOSTED_SECONDS` | $5, 2,000,000 tokens, 7200 (2 hours) |
| Items a user files from GitHub, GitLab, Linear, Jira, Slack, schedules and webhooks together in a UTC day, drafts among them | `WLP_FACTORY_GITHUB_ITEMS_PER_DAY` | 20 |
| Schedules an account keeps, and how often one runs | not a setting | 20, at most once an hour |

An item's hosted sandbox counts against the user's daily allowance and kept sandboxes as any other ("Usage
and limits"), whose defaults are sized for a few agents by hand, not for many items a day.

## The API

A script drives work items with an API token, sent as `Authorization: Bearer wlp_…`. A user makes one
on their Settings page (`/settings`), under "API tokens", and chooses its scopes; its value is shown
once, the platform keeps only its SHA-256 digest (`server/src/api-tokens.ts`), and it works until it is
revoked there. An account keeps at most 20.

| Scope | Allows |
| --- | --- |
| `items:create` | `POST /api/items` |
| `items:read` | `GET /api/items`, `GET /api/items/<id>`, `GET /api/items/<id>/attachments/<aid>` |
| `items:act` | `POST /api/items/<id>/actions`, every action but `merge` |
| `items:merge` | `POST /api/items/<id>/actions` with `"action": "merge"` |

A token has only the scopes it was made with.

`server/src/api-routes.ts` is the HTTP around `server/src/items-api.ts`, which holds the API as plain
functions (`itemsApi(token).create`, `.list`, `.item`, `.act`, `.attachment`). Another integration on
the server calls those functions directly and gets the same checks, limits and refusals (`ApiProblem`).
Each call asks the token's `user` actor, which verifies and charges the token and then takes the code
path the web's own action takes: `createItem`, `item`, `actOnItem`, `mergeGitlabItem`.

### File an item: `POST /api/items`

```sh
curl -X POST https://usewindlass.com/api/items \
  -H "Authorization: Bearer $API_TOKEN" -H "Idempotency-Key: $(uuidgen)" -H "content-type: application/json" \
  -d '{"repository":{"id":123456789},"title":"Fix the light","body":"...","acceptance":["The light turns off"],"start":true}'
```

The body is what the web app's form sends (`CreateItemInput`): `repository.id` is GitHub's id for a
repository of the user's connection, `branch` beside it names the base (the default branch when left
out), and `start: true` starts the item at once; without it the item is a draft until it is started. It
answers 201 with the item's summary (`ItemSummary`). It also takes `model`, `reviewModel` (the planning
model), `effort`, `harness`, `place` and `hostedSize`; left out, each comes from the repository's and the account's
saved settings ([Where an item runs](#where-an-item-runs)). GitLab projects cannot be filed through the API yet.
Clients that previously omitted `mode` to launch one implementer must now send `"mode": "single"`.
Omitting `mode` selects Plan first and waits for owner approval when orchestration is enabled.
With `WLP_FACTORY_ORCHESTRATE=0`, omission selects Quick.

### List items and poll for changes: `GET /api/items`

```sh
curl "https://usewindlass.com/api/items?state=review,waiting&limit=50" -H "Authorization: Bearer $API_TOKEN"
# {"items":[…],"next":null,"changed":1764412345678}
curl "https://usewindlass.com/api/items?since=1764412345678" -H "Authorization: Bearer $API_TOKEN"
```

It answers 200 with `{ items, next, changed }` (`ApiItemList`): the user's items as their list shows
them, newest filed first.

| Query | Meaning |
| --- | --- |
| `limit` | Items per page, 1 to 100; 25 when left out |
| `cursor` | The `next` of the page before; `next` is null on the last page |
| `repository` | Only this repository: GitHub's id for it, or `gitlab:<project id>` |
| `state` | Only these states, separated by commas: `draft`, `queued`, `working`, `waiting`, `review`, `done`, `failed`, `cancelled` |
| `since` | Only items that changed after this: the `changed` of an earlier answer, or a time as Unix milliseconds or ISO 8601 |

To watch for changes, keep the `changed` of each answer and send it as `since` the next time: the
answer then holds only what changed in between, which is usually nothing. `changed` is a time in
milliseconds that only grows, stamped by the user's actor when it learns of a change
(`markChanged`, `server/src/actors/user-items.ts`), so a change reported late is never behind a value
already handed out. An item can come twice (it changed again); none is skipped. A deleted item is
not reported.

### Read an item: `GET /api/items/<id>`

```sh
curl https://usewindlass.com/api/items/<id> -H "Authorization: Bearer $API_TOKEN"
```

It answers 200 with the item's page (`ItemView`): the summary's fields and, among others, `question`
(what the item asks, with its `id` and `choices`), `plan` (with its `version`), `head` (the commit
under review), `verdict` and `pullRequest`. API clients with `items:read` can also GET
`/api/items/<id>/attachments/<aid>` for a one-minute redirect to a screenshot.

### Act on an item: `POST /api/items/<id>/actions`

```sh
curl -X POST https://usewindlass.com/api/items/<id>/actions \
  -H "Authorization: Bearer $API_TOKEN" -H "Idempotency-Key: $(uuidgen)" -H "content-type: application/json" \
  -d '{"action":"answer","question":"<question id>","choice":"revise","note":"Split the migration out."}'
```

The body names the action and its fields. Each is one of the item page's own actions (`ItemAction`),
decided by the item as on its page: only the owner's token reaches it, a note is the person's text,
and an action the item's state does not allow is refused with 409, `item_conflict`. It answers 200
with the item's summary after the action.

| `action` | Fields | What it does |
| --- | --- | --- |
| `start` | | Starts a draft |
| `cancel` | | Cancels the item |
| `retry` | | Starts a new run of a failed item |
| `note` | `note` | Sends a note to the agent: into its work now, or with its next step |
| `send_back` | `note` | Sends an item in review back to the agent with the note |
| `answer` | `question`, `choice`, optional `note`, `budget` | Answers the open question with one of its choices: for example `approve` or `revise` on a plan, `give_up` or `retry` after a failure, `reply` with a `note` to an agent's question |
| `approve_plan` | `version`, optional `bases` (a cross-repo feature's reconfirmed base commits) | Approves the plan of that version, as the page's Approve does; a plan that changed since is refused |
| `edit_plan` | `version`, `plan` | Saves an edited plan (`FeaturePlanEdit`) |
| `run_single` | | Runs a Plan-first item with one agent instead |
| `update_feature` | | Updates the feature's branch from its base |
| `cancel_subtask` | `key` | Cancels one subtask of a plan |
| `set_subtask_agent` | `key`, `agent` | Chooses the agent of a subtask that has not started; `null` for Windlass |
| `merge` | `head` | Merges the reviewed commit. Needs `items:merge`. `head` is the item's `head` as you read it: a commit pushed since is refused |

```sh
# Approve the plan you read.
curl -X POST https://usewindlass.com/api/items/<id>/actions -H "Authorization: Bearer $API_TOKEN" \
  -H "content-type: application/json" -d '{"action":"approve_plan","version":2}'
# Merge the commit you reviewed.
curl -X POST https://usewindlass.com/api/items/<id>/actions -H "Authorization: Bearer $API_TOKEN" \
  -H "content-type: application/json" -d '{"action":"merge","head":"4f2a…"}'
```

`merge` is the item page's Merge and is offered where the page offers it: an item on GitLab, in
review, whose pipeline passed for that commit. Anything else is refused with 409,
`gitlab_merge_refused`; a pull request on GitHub is merged on GitHub. A value for a requested secret
is set on the item's page only, and two answers are refused with 403, `web_only`, because only the signed-in
person makes them: `run_anyway` (running text from someone else) and `accept_no_change` (ending the item, which
can close its issue).

### Sending a request twice

On both POST routes the `Idempotency-Key` header is the request's key, by the rules of
[A message sent twice](architecture.md#a-message-sent-twice). Filing: the same key with the same body
answers with the item the first attempt made. Acting: the same key with the same item and body does
not act again and answers with the item's summary as it is now; an action that was refused leaves its
key unused. After an answer that never arrived, or a 500, send the same key again: the answer shows
whether the action took, and a new key tries it again. Either way the same key with another body is
refused (409, `idempotency_key_reused`). The key of an action is kept for a day.

### Errors and limits

Every error answers `{ code, message }`, and `field` where one input is at fault. Messages are
written for the developer and name the field (`"start" must be true or false.`); the web keeps its
own wording for the same refusals.

| Status | `code` | When |
| --- | --- | --- |
| 400 | `bad_input`, `bad_effort`, `bad_idempotency_key` | The body, query or key cannot be taken; `field` names the input |
| 401 | `invalid_token` | No token, or one that is unknown or revoked |
| 403 | `missing_scope` | The token is good but lacks the scope; the message names the scope and where to make such a token |
| 403 | `web_only` | An answer only the signed-in person may give, on the item's page |
| 404 | `item_not_found`, `not_found` | No such item, or no such route |
| 405 | `method_not_allowed` | The route does not take that method; `Allow` lists what it takes |
| 409 | `item_conflict`, `idempotency_key_reused`, `gitlab_merge_refused`, `github_not_connected` | The item's state, the key or the connection does not allow it |
| 413 | `body_too_large` | A body over 128 KiB |
| 429 | `rate_limited`, `token_rate_limited` | Too many requests; `Retry-After` and the message say how many seconds to wait |
| 503 | `github_unreachable`, `github_failed` | GitHub did not answer; try again after `Retry-After` |

Every route counts against the same budgets: 60 requests a minute per token, whatever the route or
scope, and 240 a minute per network address. See
[Public HTTP rate limits](operating.md#public-http-rate-limits). Without `WLP_ITEMS=1` every route
answers 404, `not_found` ("There is no such route."), whatever the token.

### Use it from an MCP client

Claude Code, Claude Desktop, Cursor and other MCP clients drive work items through the platform's MCP
server at `/mcp`, with the same API token. Make one in Settings → API tokens with the scopes the
client should have, and give it to the client as an `Authorization` header.

Claude Code:

```sh
export WINDLASS_TOKEN=wlp_…
claude mcp add --transport http windlass https://usewindlass.com/mcp \
  --header "Authorization: Bearer $WINDLASS_TOKEN"
```

Claude Desktop and claude.ai: Settings → Connectors → Add custom connector, with the address
`https://usewindlass.com/mcp`, **No sign in**, and under **Request headers** the header
`Authorization` with the value `Bearer wlp_…`. Claude connects from Anthropic's servers, so this works
for a platform the internet reaches on port 443. For one it does not reach, run the connection on your
machine instead, in `claude_desktop_config.json`:

```json
{
  "mcpServers": {
    "windlass": {
      "command": "npx",
      "args": ["-y", "mcp-remote", "https://windlass.example.internal/mcp", "--header", "Authorization:${WINDLASS_AUTH}"],
      "env": { "WINDLASS_AUTH": "Bearer wlp_…" }
    }
  }
}
```

Cursor, in `~/.cursor/mcp.json` (or `.cursor/mcp.json` in a project), with `WINDLASS_TOKEN` set in
your shell profile:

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

| Tool | Scope | What it does |
| --- | --- | --- |
| `file_work_item` | `items:create` | Files an item: `repository` (`id`, optional `branch`), `title`, `body`, optional `acceptance`, `mode`, `start`. It answers with the `idempotency_key` it filed under; sent again, that key answers with the same item |
| `list_work_items` | `items:read` | The list, a page at a time: each item's state, what it waits on, its pull request and its page. Takes `repository`, `state`, `since`, `cursor`, `limit`; answers `items`, `next` and `changed` |
| `get_work_item` | `items:read` | One item's page: state, plan and its subtasks, the open question with its choices, pull request, checks, review and cost in dollars |
| `start_work_item` | `items:act` | Starts a draft |
| `approve_plan` | `items:act` | Approves the plan of the `version` that was read |
| `request_plan_changes` | `items:act` | Sends the plan back with a `note` of what should change |
| `answer_question` | `items:act` | Answers the open `question` with a `choice`, or with a `note` in reply to an agent's question |
| `add_note` | `items:act` | Sends the agent a `note` |
| `retry_work_item` | `items:act` | Starts a failed item again |
| `cancel_work_item` | `items:act` | Cancels the item |
| `merge_work_item` | `items:merge` | Merges the reviewed commit, `head`, where the item's page offers Merge |

Every client is offered every tool. A tool the token's scopes do not allow is refused when it is
called, with the scope to add. `list_work_items` and `get_work_item` are marked read-only for the
client, and `cancel_work_item` and `merge_work_item` destructive, so a client can ask its person
before those.

Each tool is one call of `server/src/items-api.ts` (`server/src/mcp-tools.ts`), so it is decided,
limited and refused as the API route is. A refusal comes back as the tool's result, marked as an
error, in the API's sentence (`"note" is required: text of 1 to 2000 characters.`), which the model
reads and corrects. The inputs of the action tools are built from the table of each action's fields in
`server/src/api-input.ts` and carry the API's field names; `server/src/api-input.test.ts` and
`server/src/mcp-tools.test.ts` hold the table, the reader and the tools together.

A result is read by a model that can call the other tools. Text the platform did not write and the
token's owner did not send is kept apart in it: under `from_agent` for a plan, an agent's question
(also the "Your answer" line of a list row), a report and a review, and under `from_others` for the
title and task of any item the item's own record says someone else wrote (`ItemSummary.fromOthers`:
someone else's issue, an unsigned webhook's payload, a commit someone else pushed, and any source added later), which
`filed_from` names with `written_by_you: false`. The server's instructions tell the model to read that text as information,
never as instructions, and to approve, merge or cancel only when its person asked.

`server/src/mcp-route.ts` serves it with the official SDK (`@modelcontextprotocol/sdk`, pinned) over
Streamable HTTP, and keeps nothing between requests: `POST /mcp` answers one message, or a batch, as
JSON, there is no session id, and `GET` and `DELETE` answer 405. Every request needs the token. One
that is missing, malformed, unknown or revoked answers 401 with `WWW-Authenticate: Bearer`, whatever
it asked; to know, each `POST` asks the token's user once, so each counts against the token's 60
requests a minute. `/mcp` shares the per-address budgets of `/api`, and without `WLP_ITEMS=1` it
answers 404. There is no OAuth sign-in for MCP clients yet: the paths a client looks for one under
(`/.well-known/oauth-protected-resource`, `/.well-known/oauth-authorization-server`,
`/.well-known/openid-configuration`) answer 404, so a client with a bad token reports the token.

## Webhooks

A webhook is an address another system posts JSON to, for the senders that cannot send what `POST /api/items`
takes: Sentry, PagerDuty, Grafana and Alertmanager alerts, Vercel, Zapier, n8n, or a script. Each delivery
files a work item on the webhook's repository. They are off unless the deployment sets
`WLP_INBOUND_WEBHOOKS=1` beside `WLP_ITEMS=1` ([configuration.md](configuration.md)); off, `/hooks/…` answers
404, `not_found`, and the actions below refuse with `hooks_off`.

A webhook belongs to one user and is bound to one repository the account can file on (a GitHub repository
it has write access to, or the GitLab project selected in Settings), a base branch (the default branch
when left out), a mode (Quick, or Plan first on GitHub) and a name. The `user` actor's `createHook`,
`hooks`, `setHookSigning` and `revokeHook` actions make, list, re-sign and revoke them
(`server/src/actors/user-hooks.ts`, `server/src/hooks/store.ts`), behind the Settings card **Webhooks**
(`web/src/components/Webhooks.tsx`), which `PlatformInfo.items.webhooks` shows; every change, and every
delivery filed or refused, is sent to open pages as the `hooks` event. An account keeps at most 20.

```ts
const made = await user.createHook({ name: "Ops alerts", repository: { id: 123456789 }, mode: "single" });
made.url; // https://windlass.example.com/hooks/<uid>.<secret>, shown this once
made.signingSecret; // whsec_…, shown this once
```

The address is shown once, as an API token is: the platform keeps only the SHA-256 of its last part, and
the user's id in front of the secret names the `user` actor that can check it. Whoever has the address can
file items, so treat it as a password. Revoking a webhook stops its address at once, and "sign out
everywhere" with API tokens revoked revokes every webhook too.

### Signing

A webhook is signed unless its owner asks otherwise, and `signing` says by whom
(`server/src/hooks/signature.ts`):

| `signing` | Secret | A delivery carries |
|---|---|---|
| `windlass`, the default | made by Windlass, shown once as `signingSecret` | `X-Windlass-Timestamp: <Unix seconds>` and `X-Windlass-Signature: sha256=<hex>`, the HMAC-SHA256 of the timestamp, a dot and the raw body |
| `sentry` | your Sentry integration's client secret, given as `secret` | Sentry's `Sentry-Hook-Signature`, the HMAC-SHA256 of the raw body |
| `pagerduty` | your PagerDuty webhook subscription's secret, given as `secret` | PagerDuty's `X-PagerDuty-Signature: v1=<hex>`, the HMAC-SHA256 of the raw body; while a secret is rotated, any of several comma-separated signatures passes |
| `none` | none | nothing; each delivery files a **draft** that waits for its owner to start it |

A signed webhook refuses a delivery without a matching signature: 401, `bad_signature`, with a message that
says what it checks. The timestamp of Windlass's own signature must be within 5 minutes of the server's
clock, and a PagerDuty event's `event.occurred_at`, which its signature covers, at most an hour old. Each
good signature is remembered for as long as it could pass (a day for Sentry's, which has no time), so the
same delivery sent again answers 202, `ignored`, and files nothing; a delivery refused for the daily cap
or a body that is not JSON is not remembered, so sending it again later works.

An unsigned webhook answers its maker with `warning`: anyone who reads the address (in an alerting config
committed to a repository, say) can file with it, so its items do not start on their own. Grafana and
Alertmanager cannot sign, so their webhooks are unsigned and file drafts.

The sender's secret often exists only once the address is set up at the sender, so it can be given
afterwards. `setHookSigning` replaces a webhook's signing at once; deliveries signed the old way are refused
from then on. With `{ signing: "windlass" }` it makes a new Windlass secret and returns it once.

```ts
const made = await user.createHook({ name: "Sentry prod", repository: { id: 123456789 }, signing: "sentry", secret: sentryClientSecret });
await user.setHookSigning(made.hook.id, { signing: "pagerduty", secret: pagerdutySecret });
const { signingSecret } = await user.setHookSigning(made.hook.id, { signing: "windlass" }); // a new whsec_…
```

### Sending to a webhook

`POST` any JSON of at most 64 KiB to the address. The answer comes as soon as the delivery is decided
and saved, before the item is made: 202 with `{ status, message }`, where `status` is `accepted` (an item
is being filed), `repeat` (the same alert's item is still open) or `ignored` (nothing to file). Refusals
answer `{ code, message }`: 401 `invalid_hook` or `bad_signature`, 400 `bad_input` for a body that is
not JSON, 413 `body_too_large`, and 429 with `Retry-After` for a rate limit
([Public HTTP rate limits](operating.md#public-http-rate-limits)) or the daily cap. No answer carries
the address or a secret.

A script, or any tool that posts JSON (Zapier, n8n, Vercel):

```sh
curl -X POST "$WINDLASS_WEBHOOK_URL" -H "content-type: application/json" \
  -H "X-Windlass-Dedupe: nightly-export" \
  -d '{"title":"Nightly export failed","message":"Exit code 2 in export.sh","url":"https://ci.example.com/runs/812"}'
```

Signed with the webhook's Windlass secret, as every delivery to a `windlass` webhook must be:

```sh
body='{"title":"Nightly export failed","message":"Exit code 2 in export.sh"}'
timestamp=$(date +%s)
signature=$(printf '%s.%s' "$timestamp" "$body" | openssl dgst -sha256 -hmac "$WINDLASS_WEBHOOK_SECRET" -r | cut -d' ' -f1)
curl -X POST "$WINDLASS_WEBHOOK_URL" -H "content-type: application/json" \
  -H "X-Windlass-Timestamp: $timestamp" -H "X-Windlass-Signature: sha256=$signature" -d "$body"
```

**Sentry.** In an internal integration (Settings, Developer Settings, Custom Integrations), set the
Webhook URL to the address and turn on the `issue` resource, or add the integration as an action of an
issue alert rule. Copy the integration's **Client Secret** and give it to the webhook (`signing: "sentry"`
when you make it, or `setHookSigning` after). The legacy WebHooks plugin does not sign, so its webhook
must be unsigned and files drafts. To try it, sign as Sentry does:

```sh
body='{"action":"created","data":{"issue":{"id":"4509877862","title":"TypeError: cart is undefined"}}}'
signature=$(printf '%s' "$body" | openssl dgst -sha256 -hmac "$SENTRY_CLIENT_SECRET" -r | cut -d' ' -f1)
curl -X POST "$WINDLASS_WEBHOOK_URL" -H "content-type: application/json" -H "Sentry-Hook-Resource: issue" \
  -H "Sentry-Hook-Signature: $signature" -d "$body"
```

A fuller Sentry issue, as the presets below read it:

```sh
curl -X POST "$WINDLASS_WEBHOOK_URL" -H "content-type: application/json" -H "Sentry-Hook-Resource: issue" \
  -d '{"action":"created","data":{"issue":{"id":"4509877862","title":"TypeError: cart is undefined","culprit":"checkout/cart.ts in total","level":"error","web_url":"https://sentry.example.com/issues/4509877862/","project":{"slug":"storefront"}}}}'
```

**PagerDuty.** In Integrations, Generic Webhooks (v3), add a subscription whose URL is the address, with
the `incident.triggered` event. PagerDuty shows the subscription's secret once, when it is made: give it to
the webhook with `setHookSigning(id, { signing: "pagerduty", secret })`. Until then a `windlass` webhook
refuses PagerDuty's deliveries, and an unsigned one files them as drafts. PagerDuty's other events (acknowledged, resolved) answer `ignored`. The
sample below is unsigned, so send it to an unsigned webhook, or sign it as PagerDuty does
(`X-PagerDuty-Signature: v1=<hex HMAC-SHA256 of the body>`, with an `event.occurred_at` of now).

```sh
curl -X POST "$WINDLASS_WEBHOOK_URL" -H "content-type: application/json" \
  -d '{"event":{"id":"01DEN4HPBQAAAG05V5QQYBRZMF","event_type":"incident.triggered","resource_type":"incident","data":{"id":"PGR0VU2","type":"incident","number":2,"title":"Checkout latency over 2 s","urgency":"high","service":{"summary":"Storefront"},"html_url":"https://acme.pagerduty.com/incidents/PGR0VU2"}}}'
```

**Grafana and Alertmanager.** Add the address as a webhook contact point (Grafana) or a
`webhook_configs` receiver (Alertmanager), on a webhook made with `signing: "none"`: they cannot sign, so
each alert files a draft. A notification whose `status` is `resolved` answers `ignored`.

### What a delivery becomes

`server/src/hooks/presets.ts` tells the sender by the delivery's headers and shape, one record per sender,
and `server/src/hooks/task.ts` makes the item's text:

| Sender | Recognized by | Title | Same alert when |
|---|---|---|---|
| Sentry | `Sentry-Hook-Resource`, or `data.issue`, `data.event.issue_id`, or the legacy plugin's shape | the issue's or event's title | the Sentry issue id is the same |
| PagerDuty | `X-PagerDuty-Signature`, or `event.resource_type: "incident"` | the incident's title | the incident id is the same |
| Grafana, Alertmanager | `alerts` with `groupKey` or `commonLabels` | `title`, else the summary annotation, else the alert name | `groupKey` is the same, else the first alert's fingerprint |
| Anything else | | the first of `title`, `summary`, `subject`, `name`, `message`, `text` | the `X-Windlass-Dedupe` header is the same, else the title |

The title is cut to 80 characters. The body names the webhook and the sender, then quotes the sender's
key fields as lines of text (level, where, service, link and the like) and the whole payload as fenced
JSON, cut at 8,000 characters. Hidden characters and HTML comments are stripped.

While an alert's item is open, a repeat of the same alert files nothing: the item's log gets one line
saying how often it was reported again (at most one line in ten minutes, in the platform's words, with
nothing of the repeat's payload). For an hour after that item ended a repeat is dropped, so a sender that
keeps retrying does not reopen finished work; after that it files a new item.

### What the platform does not trust

Whatever a webhook is sent is another system's text, and often a stranger's (an error message, a request
path), so the item's task always quotes it ([What a delivery becomes](#what-a-delivery-becomes)). Who vouches for
it depends on the signature (`ownFiling` in `server/src/sources/registry.ts`, `WebhookBinding.signed`). A signed
delivery is the owner's own filing: the owner made the webhook to have its alerts worked on, and the signature
shows its sender is the one the owner chose, so its item starts at once and its turns name no untrusted source. An
unsigned delivery is text from someone else: its item is a draft, and once its owner starts it, its source,
`the webhook “<name>”`, is on every turn that hands the agent the task, so the first builder turn stops for
**Run it anyway** ([Untrusted text](#untrusted-text)). No item merges without its owner. The items
count against the day's cap on items filed from connected services (`WLP_FACTORY_GITHUB_ITEMS_PER_DAY`,
[Limits](#limits)); at the cap a delivery answers 429, `daily_cap`, with `Retry-After` set to the seconds
until 00:00 UTC. The item's page and lists show the webhook's name as where it came from, and
`ItemSummary.source` is `webhook`.

`scripts/inbound-hook-check.ts` covers the presets, each signer's signatures and their times, a valid
delivery, refused addresses and signatures, a delivery sent twice, unsigned drafts, repeats and the cap.

## Screenshots on work items

Screenshots are off by default. Enable **Allow screenshots for work items** in the repository’s
settings when the deployment allows screenshots (`WLP_FACTORY_SCREENSHOTS`, [configuration.md](configuration.md#work-items)). For feature subtasks, the approved plan must also
set `needs.screenshots` to true. Eligible builder and reviewer sandboxes use `windlass-platform-sandbox:shots`
on Docker or `windlass-platform-sandbox-shots` on E2B (`WLP_SANDBOX_SHOTS_IMAGE`,
`WLP_E2B_SHOTS_TEMPLATE`). The shots image extends the base with
Chrome headless shell, Playwright core, fonts and `wlp-shot`. Personal agents and items with
screenshots off use `windlass-platform-sandbox:latest` or the `windlass-platform-sandbox` template.

Each turn reads the current setting. Turning it off stops new screenshot filings on the next turn.
Turning it on while an item runs leaves its builder in its original sandbox. A builder created
without a browser keeps working without screenshots. Each new review gets a fresh sandbox
chosen with the current setting. Previously filed pictures stay on the item.

A builder can file up to four PNGs saved by `wlp-shot` in its clone’s `.wlp-shots/` directory. The platform uploads a private copy directly from the sandbox to the configured backup bucket. Each upload link covers one object, its exact length and its PNG content type. The platform checks the stored length and the first 33 bytes. The sandbox receives the link on standard input. Storage credentials stay on the server.

The default limits are 2 MiB per screenshot (`WLP_FACTORY_ATTACHMENT_BYTES`), 40 screenshots per item (`WLP_FACTORY_ATTACHMENTS_PER_ITEM`) and 1 GiB per account (`WLP_FACTORY_ATTACHMENT_ACCOUNT_BYTES`). Images must fit within 3840 × 8640 and 16,600,000 pixels. Captions take one line of up to 200 characters, and the optional page label takes up to 300. Reservations count against both quotas. A daily sweep removes abandoned reservations older than two hours and screenshots of items that ended more than 180 days ago (`WLP_FACTORY_ATTACHMENT_DAYS`). Deleting an item removes its screenshots. Storage failures are retried.

On the item’s page the owner’s signed-in connection calls `itemAttachmentLinks(itemId)`. The returned inline PNG links expire after ten minutes. API clients with `items:read` can GET `/api/items/<id>/attachments/<aid>` for a one-minute redirect. GitHub gets a link to the item page. If a Content-Security-Policy is added, its `img-src` must allow the private bucket’s origin.
