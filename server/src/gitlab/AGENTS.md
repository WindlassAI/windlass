# GitLab integration

## Quick commands

Run from the repository root. These checks use the [GitLab stand-in](../../../scripts/gitlab-standin.ts), not a live account.

- `cd server && npx tsx ../scripts/gitlab-protocol-check.ts` checks the adapter, sandbox Git credentials and merge preparation over loopback HTTP.
- `cd server && npx tsx ../scripts/gitlab-check.ts connect` checks OAuth, project selection and hook registration.
- `cd server && npx tsx ../scripts/gitlab-check.ts intake refuse untrusted` checks the issue-to-merge path, rejected deliveries and third-party text.
- `cd server && npx tsx ../scripts/gitlab-check.ts webhook` checks a webhook (`server/src/hooks/`) that files on the selected project.

`scripts/gitlab-check.ts` takes section names as arguments (`connect`, `intake`, `webhook`, `refuse`, `untrusted`), exact names only; with none it runs those matching `WLP_CHECK_SECTIONS` prefixes, or all.
CI runs the protocol check and `connect` in the `rules` group, and the other sections in the `gitlab` group of `scripts/ci-groups.json`.

## Key files

- [OAuth and API client](./app.ts) holds the `api` scope, PKCE helpers, `GitlabError` (status and retry time only) and the project access token prefix `GIT_TOKEN_PREFIX`.
- [Connect route](./connect.ts) serves `/gitlab/callback` for connecting (`app`) and for a person linking their own GitLab user with a read-only sign-in (`person`). `GITLAB_RECONNECT` is the code for a grant GitLab refused.
- [Host adapter](./host.ts) is the code-host interface for GitLab (`gitlabCodeHost`): merge requests, pipeline jobs, notes and reactions. Keep GitLab IDs as decimal strings (`decimalId` in `./ids.ts`).
- [Workspace Git](./workspace.ts) clones, fetches and pushes in the sandbox with a project access token from `gitCredential` (`gitlabGitCredential` in the host adapter), revoked when each operation ends. The owner's OAuth grant never enters a sandbox.
- [Webhook parser](./webhook.ts) checks the `X-Gitlab-Token` before parsing and classifies events. [GitLab inbox](../actors/gitlab-inbox.ts) admits deliveries; [issue intake](../actors/issue-intake.ts) re-reads the issue and command note before filing.
- [User connection](../actors/user-gitlab.ts) owns OAuth credentials, the selected project and its hook secret.
- [GitLab item flows](../actors/gitlab-item.ts) read an item's CI and prepare the merge the person asks for, at the reviewed head.
