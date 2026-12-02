# Repository setup

A setup turn first runs a read-only wiring pass over the code and its git history, then drafts `AGENTS.md` guides (and skills, when the server sets `WLP_REPO_SETUP_SKILLS=1`) for a user's repository. This code validates that filing against the repository tree, has a second turn review it and publishes it as a pull request. It also hosts the guide checker that this repository's own guides use.

## Quick commands

Run one command from the repository root.

- `cd server && npx tsx --test ../scripts/readiness-check.ts` runs the readiness, filing, guide-check, review and notes tests. It is a `node:test` file.
- `cd server && npx tsx --test --test-name-pattern='guide minimums' ../scripts/readiness-check.ts` narrows to one test by name.
- `node scripts/agents-docs-check.ts` runs `./guide-check.ts` over this repository's guides.
- `cd server && npx tsx --test ../scripts/setup-commit-git-check.ts` runs the publish's commit scripts with the machine's git on temporary repositories.

The checks are the `repo-setup` and `setup-commit-git` keys of the `rules` group in `scripts/ci-groups.json`. `FACTORY_ONLY=repo-setup` in `scripts/factory-e2e.ts` covers the actor flow in CI.

## Key files

- `./guide-check.ts` defines `checkGuide`, `guideTree`, `isGuide` and `skillPath`. Paths in backticks, links and prose must exist, and command lines are replayed for `cd`, package scripts, `npx` bins and file targets. `scripts/agents-docs-check.ts` and setup filing both use it.
- `./guide-structure.ts` requires `## Quick commands` and `## Key files` in filed guides, with a minimum line count based on how many source files a folder has. It applies only to customer filings, not to this repository's check.
- `./source-path.ts` holds `isSetupSource`, the source and generated-file patterns. `server/src/github/setup-checks.ts` uses it too.
- `./workflow-commands.ts` reads only the `run` field of each job step in a workflow, to supply command evidence.
- `./filing.ts` holds `validateDraft`, which checks the agent's filing tool arguments (files, notes, citations, limits, redaction) and returns `AcceptedDraft`. It also holds `privateLine` and `smokeCommand`; the path rule it applies is `safePath` in `server/src/github/git.ts`.
- `./publish.ts` covers `checkSetupFiling`, which validates a filing against the repository at the pinned commit (read once a turn by `scanSetupRepository`: existing guides and manifests first, then cited files) and smoke-tests skills, and `publishSetup`, which has the transport user build the commit from the accepted bytes (`server/src/github/git.ts` `buildCommit`), pushes it to a dated setup branch and opens or updates the pull request. With no setup pull request open it takes a branch name that is not there yet (`freeBranchAt`, `-2`, `-3`…), so a branch left by a closed pull request or by a push that opened none is never pushed over or built on. A push whose answer was lost counts as pushed when one read of the branch at GitHub finds it at the built commit; otherwise the run says the push may not have completed and records nothing. A push that landed on the open pull request's branch is recorded as published even when the pull request call after it fails (with a warning); one that landed on a new branch and opened no pull request is reported with its branch and not recorded. The whole publication runs under one deadline (`server/src/deadline.ts` `withDeadline`, honoured by every GitHub call and sandbox git command), so it ends within its limit (`publishLimit`, `PUBLISH_MS`) however many calls it makes; the build stops `AFTER_BUILD_MS` before it. Cleanup (token revokes, transport removal) runs outside the deadline on `CLEANUP_MS` of its own, and the turn keeps room for it (`PUBLISH_RESERVE_MS`). It publishes nothing when every file is already there, and refuses a setup branch that holds commits setup did not make.
- `./own-head.ts` holds `ownSetupHead`, which decides whether the open setup pull request's branch is setup's own: its head is the last recorded publication, or every commit from its head back to that publication or to the base is one setup's build makes as GitHub's API shows it (`setupCommitShape`: one parent, the platform's author and committer, setup's message, no signature, guide paths and the skills link only). That takes up a push whose answer was lost and a pull request the owner opened by hand from setup's branch without any recorded state. `setupBranchRefusal` runs the same check when setup is launched (`server/src/actors/user.ts` `assessRepository`), so a foreign branch is refused before the agent drafts anything; `publishSetup` checks again before it pushes.
- `./commit-check.ts` holds `setupCommitRefusal`, which refuses a setup commit unless it is one commit on the expected parent holding exactly the accepted bytes (blob ids computed on the server), plus the Claude Code skills link and restored paths, and replacing no symbolic link or submodule, and `commitObjectRefusal`, which requires the platform's author, committer and message and no other header. `publishSetup` runs both on git's listing of the built commit before the push; `scripts/setup-commit-git-check.ts` runs the real scripts against git.
- `./wiring.ts` builds the co-change history from the log `readOnlyReview` leaves beside the checkout (`historyEvidence`), runs the read-only wiring turn (`runWiring`, `WIRING_MS`) and keeps notes whose `file:line` evidence resolves.
- `./review.ts` runs the wiring pass when enough draft time is left, then the reviewer turn (`reviewSetup`, `REVIEW_MS`), and reconciles its verdicts with the revision (`reconcileReview`).
- `./phase.ts` holds `SetupPhase`, which tracks draft, review and revision state and builds the `SetupDiagnosis`.
- `./notes.ts` holds the owner's sealed setup notes and the last publication, in the user actor's SQLite (`NOTES_TABLE`, `PUBLICATION_TABLE`, 30-day `NOTE_LIFETIME`).
- `./freshness.ts` posts the guides check run (`GUIDE_CHECK`) when the repository enables it, rerunning `checkGuide` against the GitHub tree.
- `./types.ts` defines `SkillFiling`, `SetupDiagnosis`, `DraftRequest`, `SetupNote`, `NoteDecision` and `SetupPublication`.

Callers: `server/src/actors/agent-session/turn.ts` (the setup turn: filing, wiring, review, publish), `server/src/actors/user-readiness.ts` (publishing and review state), `server/src/actors/user.ts` (notes and the branch check at launch), `server/src/actors/github-repository.ts` (freshness) and `server/src/factory/readiness-filing.ts` (structure).

## Non-obvious patterns

- Changing `./guide-check.ts` changes two things: customer setup filings and the documentation check in this repository's CI. Run both quick commands above.
- Submitted commands are never executed during validation. Only path-existence checks replay against the trusted tree. A skill's smoke check is the single `test -f|-e|-d <path>` or `ls -- <path>` line under its `## Check` heading (`smokeCommand`), run in the sandbox with a 3-second timeout.
- Repo setup is off unless `WLP_REPO_SETUP=1`: platform info then carries `repoSetup`, and without it the setup actions are refused, weekly runs stop and the guide check posts a neutral run that says nothing was checked (`postGuideCheckOff`), so a branch that requires it does not wait.
- Skills are off unless `WLP_REPO_SETUP_SKILLS=1`: the draft request carries `skills: false`, the prompt asks for none and filing drops any skill filed anyway with that reason.
- A guide with an unsupported line is refused whole, and the agent must file it again. Skills are dropped instead: without a runnable check, on a failed smoke check or on the reviewer's verdict. Each drop writes its reason on the skill's preview (`dropSkill`).
- The wiring pass never fails setup. `WLP_REPO_SETUP_WIRING=0`, an "Apply answers" run or too little draft time skips it, and the diagnosis says why.
- The wiring pass is offered no platform tool and its reply is never stored. On Windlass its agent file grants only `ls` and `read`; an ACP agent (Claude Code, OpenCode, Codex) keeps its own tools, shell included, so its pass is read-only by instruction only (`readOnly` in the diagnosis), and processes are swept after it. Notes quoting the owner's notes are dropped on every agent.
- A filing is pinned to the scanned commit. If the repository moved, `checkSetupFiling` fails rather than validating against a different tree.
- Any process in the sandbox may file a draft or a review over MCP. Processes are stopped before the review and the revision, and a draft or review filed over MCP is labelled as such in the diagnosis and the pull request body.
- Nothing the sandbox's user writes is pushed: the publish runs no command as that user, and the commit, its tree and its message are made by the transport user from what the server holds.
- With notes selected, a filing's lines and skill texts are not stored or shown (the `filed` method of `SetupPhase`), and its `clean` method redacts any text quoting part of a note line. A refused line's stored reason names what is missing, not the filed token (`FilingRefusal`); the agent's reply has the precise reason.
- A requested guide at a symbolic link or submodule (a common `AGENTS.md -> CLAUDE.md`) is never written: filing it is refused with what the path is, and the other guides go on with it listed under Left out.
- `privateLine` refuses lines with saved secret values, credential-like text, home directories, email addresses or IP addresses. Notes are stored sealed.
