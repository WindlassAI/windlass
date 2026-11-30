import type { ExportSpec } from "../spec.js";
import { agentSessionSpec } from "./agent-session.js";
import {
	accountIdentitiesSpec,
	billingCustomersSpec,
	connectCodesSpec,
	loginSpec,
	machinePairingSpec,
	pairingDirectorySpec,
} from "./directories.js";
import {
	githubAccountSpec,
	githubHooksSpec,
	githubInboxSpec,
	githubRepositorySpec,
	gitlabInboxSpec,
	jiraSiteSpec,
	linearWorkspaceSpec,
	slackWorkspaceSpec,
	surfaceAccountsSpec,
	userGitlabSpec,
} from "./integrations.js";
import { machineSpec } from "./machine.js";
import { userSpec } from "./user.js";
import { workItemSpec } from "./work-item.js";

/** One spec per registered actor type, by registry name. */
export const EXPORT_SPECS: Readonly<Record<string, ExportSpec>> = Object.fromEntries(
	[
		loginSpec,
		accountIdentitiesSpec,
		billingCustomersSpec,
		userSpec,
		agentSessionSpec,
		machineSpec,
		machinePairingSpec,
		pairingDirectorySpec,
		connectCodesSpec,
		workItemSpec,
		githubInboxSpec,
		githubAccountSpec,
		githubRepositorySpec,
		githubHooksSpec,
		linearWorkspaceSpec,
		userGitlabSpec,
		gitlabInboxSpec,
		jiraSiteSpec,
		slackWorkspaceSpec,
		surfaceAccountsSpec,
	].map(spec => [spec.type, spec]),
);
