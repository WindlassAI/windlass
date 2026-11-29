/**
 * What a webhook makes of a payload: which sender it is (by its headers and shape), a title, a few named fields,
 * and the id that tells a repeat of the same alert from a new one. One record per sender; anything else is `generic`.
 *
 * Pure. Every value read here is the sender's text: the caller bounds it, strips hidden text and files it as
 * untrusted (task.ts).
 */

import type { HookPreset } from "../contract.js";
import { isRecord } from "../util.js";

/** One line of the task's text: a name the platform chose and the sender's value. */
export type HookField = [label: string, value: string];

export interface HookReading {
	preset: HookPreset;
	/** Why this delivery files nothing (an alert that resolved, an event that only updates), or null. */
	skip: string | null;
	title: string;
	fields: HookField[];
	/** The sender's id for the alert; null when the payload has none. */
	id: string | null;
}

type Json = Record<string, unknown>;
type Headers = (name: string) => string | null;

/** The value at a path of object keys and array indexes, when it is text or a number. */
function at(payload: unknown, path: string): string {
	let value: unknown = payload;
	for (const key of path.split(".")) {
		value = Array.isArray(value) ? value[Number(key)] : isRecord(value) ? value[key] : undefined;
	}
	if (typeof value === "string") return value.trim();
	return typeof value === "number" && Number.isFinite(value) ? String(value) : "";
}

/** The first of `paths` that has a value. */
const first = (payload: unknown, ...paths: string[]) => paths.map(path => at(payload, path)).find(Boolean) ?? "";

/** The named fields that have a value, in the order given. */
const fields = (payload: unknown, list: Array<[label: string, ...paths: string[]]>): HookField[] =>
	list.flatMap(([label, ...paths]) => {
		const value = first(payload, ...paths);
		return value ? [[label, value] as HookField] : [];
	});

interface Preset {
	id: Exclude<HookPreset, "generic">;
	/** Whether the delivery is this sender's. */
	matches(payload: Json, header: Headers): boolean;
	/** Why it files nothing; null files it. */
	skip(payload: Json, header: Headers): string | null;
	title: string[];
	/** Where the sender's id for the alert is. */
	alert: string[];
	fields: Array<[label: string, ...paths: string[]]>;
}

/** Sentry sends `resolved`, `assigned` and the like for an issue it already reported. */
const SENTRY_FILES = new Set(["created", "triggered", "unresolved", "critical", "warning"]);

const PRESETS: Preset[] = [
	{
		// An internal integration's issue, event-alert and metric-alert webhooks, and the legacy "WebHooks" plugin.
		id: "sentry",
		matches: (payload, header) =>
			header("sentry-hook-resource") !== null ||
			!!at(payload, "data.issue.id") ||
			!!at(payload, "data.event.issue_id") ||
			(!!at(payload, "project_slug") && isRecord(payload.event) && !!at(payload, "id")),
		skip: payload => {
			const action = at(payload, "action");
			return !action || SENTRY_FILES.has(action) ? null : `Sentry sent “${action}”, which reports nothing new.`;
		},
		title: [
			"data.issue.title",
			"data.event.title",
			"data.description_title",
			"data.metric_alert.alert_rule.name",
			"message",
			"event.title",
			"culprit",
		],
		alert: ["data.issue.id", "data.event.issue_id", "data.metric_alert.id", "id"],
		fields: [
			["Level", "data.issue.level", "data.event.level", "level"],
			["Where", "data.issue.culprit", "data.event.culprit", "culprit"],
			["Project", "data.issue.project.slug", "data.event.project", "project_slug", "project"],
			["Rule", "data.triggered_rule", "data.issue_alert.title", "triggering_rules.0"],
			["What", "data.description_text", "data.event.message", "data.issue.metadata.value"],
			["Link", "data.issue.web_url", "data.event.web_url", "data.web_url", "data.issue.permalink", "url"],
		],
	},
	{
		// PagerDuty's v3 webhooks: only a triggered incident is new work.
		id: "pagerduty",
		matches: (payload, header) =>
			header("x-pagerduty-signature") !== null ||
			(at(payload, "event.resource_type") === "incident" && !!at(payload, "event.event_type")),
		skip: payload => {
			const type = at(payload, "event.event_type");
			return type === "incident.triggered" ? null : `PagerDuty sent “${type}”, which reports nothing new.`;
		},
		title: ["event.data.title", "event.data.summary"],
		alert: ["event.data.id"],
		fields: [
			["Incident", "event.data.number"],
			["Urgency", "event.data.urgency"],
			["Priority", "event.data.priority.summary"],
			["Service", "event.data.service.summary"],
			["Link", "event.data.html_url"],
		],
	},
	{
		// Prometheus Alertmanager's webhook, which Grafana alerting sends too (with `title` and `message`).
		id: "alertmanager",
		matches: payload => Array.isArray(payload.alerts) && (!!at(payload, "groupKey") || isRecord(payload.commonLabels)),
		skip: payload => (at(payload, "status") === "resolved" ? "The alert resolved, which reports nothing new." : null),
		title: [
			"title",
			"commonAnnotations.summary",
			"alerts.0.annotations.summary",
			"commonLabels.alertname",
			"alerts.0.labels.alertname",
		],
		alert: ["groupKey", "alerts.0.fingerprint"],
		fields: [
			["Alert", "commonLabels.alertname", "alerts.0.labels.alertname"],
			["Severity", "commonLabels.severity", "alerts.0.labels.severity"],
			["Summary", "commonAnnotations.summary", "alerts.0.annotations.summary"],
			["Description", "commonAnnotations.description", "alerts.0.annotations.description", "message"],
			["Started", "alerts.0.startsAt"],
			["Link", "alerts.0.generatorURL", "externalURL"],
		],
	},
];

const GENERIC = {
	title: ["title", "summary", "subject", "name", "message", "text"],
	fields: [
		["Message", "message", "description", "body", "text"],
		["Link", "url", "link", "html_url"],
	] as Array<[label: string, ...paths: string[]]>,
};

/** What the delivery says, by the first preset it matches. `header` reads a request header by its lower-case name. */
export function readPayload(payload: unknown, header: Headers): HookReading {
	const body: Json = isRecord(payload) ? payload : {};
	const preset = PRESETS.find(candidate => candidate.matches(body, header));
	if (!preset)
		return {
			preset: "generic",
			skip: null,
			title: first(body, ...GENERIC.title),
			fields: fields(body, GENERIC.fields),
			id: null,
		};
	return {
		preset: preset.id,
		skip: preset.skip(body, header),
		title: first(body, ...preset.title),
		fields: fields(body, preset.fields),
		id: first(body, ...preset.alert) || null,
	};
}

/** Each preset as the task names the sender. */
export const PRESET_NAMES: Record<HookPreset, string> = {
	sentry: "Sentry",
	pagerduty: "PagerDuty",
	alertmanager: "Alertmanager",
	generic: "",
};
