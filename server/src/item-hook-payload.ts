import { createHash } from "node:crypto";
import { taskOfText } from "./factory/intake.js";
import { isRecord } from "./util.js";

export const hookDigest = (value: string) => createHash("sha256").update(value).digest("hex");

export interface HookHeaders {
	sentry: string | null;
	pagerduty: boolean;
	dedupe: string | null;
}

const object = (value: unknown) => (isRecord(value) ? value : {});
const text = (...values: unknown[]): string => {
	for (const value of values) {
		if (typeof value === "string" && value.trim()) return value.trim();
		if (typeof value === "number") return String(value);
	}
	return "";
};

interface Alert {
	source: string;
	title: string;
	key: string;
	fields: Record<string, string>;
}

type Preset = (payload: Record<string, unknown>, headers: HookHeaders) => Alert | undefined;
const presets: Preset[] = [
	(p, headers) => {
		const data = object(p.data),
			event = object(data.event ?? p.event),
			issue = object(data.issue ?? p.issue);
		const issueUrl = text(event.issue_url, event.web_url, issue.permalink, p.url);
		const issueNumber = /\/issues\/(\d+)(?:[/?#]|$)/.exec(issueUrl)?.[1];
		if (
			!headers.sentry &&
			!isRecord(data.issue) &&
			!event.groupID &&
			!event.issue_id &&
			!issueNumber &&
			!(p.project && p.culprit)
		)
			return;
		return {
			source: "Sentry",
			title: text(issue.title, event.title, p.title, event.message, p.message),
			key: text(issue.id, event.issue_id, event.groupID, p.issue_id, issueNumber, p.id),
			fields: {
				Project: text(object(issue.project).slug, p.project_name, p.project),
				Location: text(issue.culprit, event.culprit, p.culprit),
				Link: issueUrl,
			},
		};
	},
	(p, headers) => {
		const event = object(p.event),
			data = object(event.data);
		if (!headers.pagerduty && !text(event.event_type).startsWith("incident.")) return;
		const incident = isRecord(data.incident) ? data.incident : data;
		return {
			source: "PagerDuty",
			title: text(incident.title, incident.summary),
			key: text(incident.id),
			fields: {
				Event: text(event.event_type),
				Status: text(incident.status),
				Service: text(object(incident.service).summary),
				Link: text(incident.html_url),
			},
		};
	},
	p => {
		if (!Array.isArray(p.alerts)) return;
		const alert = object(p.alerts[0]),
			labels = object(alert.labels),
			annotations = object(alert.annotations);
		return {
			source: "Alertmanager",
			title: text(
				p.title,
				object(p.commonAnnotations).summary,
				annotations.summary,
				object(p.commonLabels).alertname,
				labels.alertname,
			),
			key: text(p.groupKey, alert.fingerprint),
			fields: {
				Status: text(p.status, alert.status),
				Receiver: text(p.receiver),
				Description: text(annotations.description, p.message),
			},
		};
	},
];

export function hookPayload(raw: string, value: unknown, headers: HookHeaders, name: string) {
	const p = object(value);
	const alert = presets.map(preset => preset(p, headers)).find(Boolean) ?? {
		source: "Webhook",
		title: text(p.title, p.summary, p.message, p.subject, value),
		key: headers.dedupe ?? "",
		fields: { Event: text(p.event, p.type), Description: text(p.description, p.text) },
	};
	const fields = Object.entries(alert.fields)
		.filter(([, v]) => v)
		.map(([k, v]) => k + ": " + v.slice(0, 500).replace(/\s+/g, " "));
	const excerpt = raw.length <= 4000 ? raw : raw.slice(0, 4000) + "\n…";
	const { task } = taskOfText({
		title: alert.title,
		fallbackTitle: name,
		body: [...fields, "", "```json", excerpt, "```"].join("\n"),
		from: `From webhook “${name}”.`,
		by: "the sender",
		tracker: alert.source,
		trusted: false,
		note: "",
	});
	return { task, key: hookDigest(JSON.stringify([alert.source, alert.key || task.title])) };
}
