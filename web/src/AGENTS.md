# Web client

Screens use one platform client for live actors and for the in-memory mock.

## Quick commands

Run one command from the repository root.

- `cd web && npx tsc --noEmit -p .` checks the UI and the server modules it imports.
- `cd web && pnpm test src/api/rivet.test.ts` selects the live adapter's tests.
- `cd web && pnpm test src/docs/docs.test.ts` selects documentation checks. Substitute the adjacent test file for other edits.

## Key files

- `./App.tsx` selects screens from the current route.
- `./api/client.ts` defines the actions and live feeds that screens consume.
- `./api/rivet.ts` adapts actor calls, connections and snapshots to that interface.
- `./api/mock.ts` implements the client used without a backend.
- `./docs/pages.ts` lists the user documentation in reading order.

## Folder map

- `./App.tsx` routes to a screen; `./main.tsx` mounts it.
- `./api/` is the platform client: `./api/client.ts` (the interface), `./api/rivet.ts` (live actors), `./api/connection.ts` (the platform's HTTP routes and the gateway connection), `./api/mock.ts` with `./api/mock-items.ts`, `./api/mock-environments.ts`, `./api/mock-scenarios.ts`, `./api/mock-schedules.ts`, `./api/mock-hooks.ts` and `./api/mock-time.ts` (the in-memory backend), `./api/feed.ts` with `./api/fixtures.ts` and `./api/acp-fixtures.ts` (recorded agent runs the mock replays), `./api/errors.ts` (error codes and refusal wording).
- `./state/` holds app-wide state and hooks: `./state/app.tsx` (auth and client context), `./state/items.ts` (`useItems`), `./state/machines.ts` (`useMachines`), `./state/hooks.ts` (catalogs and other shared hooks), `./state/sessionStore.ts` (one session's live view), `./state/connections.ts` (keys and plans for Connections and the first-run setup), `./state/github.ts` (the GitHub connection), `./state/run.ts` (the account as `decideRun` reads it).
- `./lib/` is pure logic with no React: formatting (`./lib/format.ts`), item labels (`./lib/items.ts`), the timeline reducer (`./lib/timeline.ts`), harness names and display order (`./lib/acp.ts`), models and modes (`./lib/models.ts`, `./lib/modes.ts`), placement and machines (`./lib/placement.ts`, `./lib/machines.ts`), what will run and why (`./lib/run.ts`, from the server's `decideRun`), the Connections page (`./lib/connections-page.ts`, `./lib/connection-rows.ts`).
- `./components/` holds reusable pieces; `./components/ui/` holds primitives (`Button`, `Menu`, `Popover`, `Sheet`, `Failure`), exported from `./components/ui/index.ts`.
- `./screens/` holds one file per page plus its tests.
- `./docs/` renders the in-app user docs; `./site/` is the public landing site with its waitlist form (`./site/waitlist.ts`), prerendered by `../site-build.ts` and also drawn by the app at `/` for a signed-out visitor. Sign-in is its own page, `/signin` (`./screens/SignIn.tsx`).
- `./styles/` has one CSS file per area, with tokens in `./styles/tokens.css`.

## Layering

- Screens import components, state and lib. Components import state and lib, never screens. lib imports neither.
- A hook or label two screens share goes in `./state/` or `./lib/`, not in the screen that wrote it first.
- Web imports some server modules directly (for example `../../server/src/sandbox/harnesses.ts`, `../../server/src/factory/decide-run.ts`, `../../server/src/item-pages.ts`) so that both sides share one rule. Those files must stay browser-safe: no `node:` imports. The web typecheck runs them under stricter flags, so server can pass while web fails.
- Choose agent behaviour by the harness records' capabilities (`capabilitiesOf`, `machineHarness`), not by comparing a harness id.
- Never decide what runs in the web app. Ask `decideRun` (`server/src/factory/decide-run.ts`) through `./lib/run.ts` so the page says what the launch will do.

## Naming pitfalls

"Plan" means four things: `./components/Plan.tsx` is billing, `./screens/Plans.tsx` the upgrade page, `./screens/FeaturePlan.tsx` the work plan, and the `Plan` block in `./components/Blocks.tsx` the agent's plan.
`Block` is both the timeline type in `./lib/timeline.ts` and a component in `./components/ReviewBlocks.tsx`.

## Non-obvious patterns

- Change the client interface and both adapters together when adding an action. [Contract](../../server/src/contract.ts) supplies the shared shapes.
- Rebuild a feed from a fresh snapshot after reconnect. Events broadcast during the disconnect are lost.
- Add behaviour pages under [docs content](./docs/content/) and register them in the page list so the UI can find them.
- What pays for each agent lives on the Connections page (`./screens/Connections.tsx`): a row per plan and key (`credentialRows` in `./lib/connection-rows.ts`), the line saying what runs work with nothing chosen, each machine's agents, and the Pay-with choices (`server/src/pay-with.ts`) where a plan and a key of one provider meet. What pays comes from the server's own function (`whatPays` in `server/src/paying.ts`, which the launch check and the turn's payer are built from); only the row behind the run line says "Used by". A machine's agent with `ownMachineLogin` (Claude Code, Codex) also offers the login kept on that machine only (`OWN_LOGIN_COMMANDS` in `server/src/contract/machine-setup.ts`) and the way back (`removeMachineLogin`). Settings → Runs (`DefaultRuns` in `./components/RunSettings.tsx`) keeps every run default, with the agent's Pay with card from Connections (`LimitCards`); a repository's overrides (`RepositoryOverrides`) use the same fields. A link names a row, a machine's agent or a limit card as the fragment (`/connections#plan-openai`, `#claude-<machineId>`, `#pay-claude`); an agent's Hosted anchor (`cellId`, `#claude-hosted`) lands on the plan or key that pays or would pay for it.
- The first-run setup on the Factory's empty page (`./components/Onboarding.tsx`) opens by the rule in `./lib/onboarding.ts` and keeps its step in `localStorage`. The mock's `fresh` option (the address's fresh=1) is a new account that opens it.
- The connect page (`./screens/Connect.tsx`), opened by the CLI with the code in its query, is the one page that brings a signed-out visitor back after sign-in (`returnAfterSignIn` in `./lib/router.ts`).

## See also

[Web image check](../../scripts/web-stage-check.ts) checks which imported files the Docker build copies. [Actors](../../server/src/actors/AGENTS.md) own the live data.
