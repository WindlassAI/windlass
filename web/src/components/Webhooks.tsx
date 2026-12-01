/**
 * Settings' webhooks: an address another system (Sentry, PagerDuty, Grafana, a script) posts JSON to, which files a
 * work item on one repository. The list is the user actor's (`hooks`), read when the card opens and sent again
 * after every change and filing (`UserEvents.hooks`). A webhook's address and its Windlass signing secret are shown
 * once, in the dialog that made it, with what to do at the sender; the platform keeps only a digest of the address.
 * Shown only where the deployment has webhooks (`PlatformInfo.items.webhooks`).
 */
import {
	type CreatedHook,
	type Hook,
	type HookSigner,
	type ItemMode,
	MAX_HOOK_NAME_CHARS,
	MAX_HOOKS,
	type SessionRepository,
} from "@contract";
import { useId, useState, type FormEvent, type ReactNode } from "react";
import { hostCaps } from "../../../server/src/codehost/capabilities.js";
import { absoluteTime, relativeTime } from "../lib/format";
import { ITEM_MODE_WORDS } from "../lib/feature";
import { useApp, useAuth } from "../state/app";
import { useNow } from "../state/hooks";
import { useLiveList } from "../state/liveList";
import { Command } from "./Command";
import { Dialog } from "./Dialog";
import { WarnIcon } from "./Icons";
import { CardHead } from "./IntegrationCard";
import { ItemModeCost, ItemModePicker } from "./ItemModePicker";
import { ProviderIcon } from "./ProviderIcon";
import { RepositoryChoice, type RepositoryValue } from "./RepositoryChoice";
import { Failure } from "./ui/Failure";
import { LoadError } from "./ui/LoadError";
import { Loading, SkeletonLines } from "./ui/Skeleton";
import { StatusTag } from "./ui/StatusTag";

type SignerChoice = HookSigner | "none";

/** Who signs a webhook's deliveries, and what each choice means for its owner. */
export const SIGNERS: ReadonlyArray<{ signer: SignerChoice; name: string; means: string; by: string }> = [
	{
		signer: "windlass",
		name: "Windlass signature",
		means:
			"For your own scripts and tools that can sign. Windlass gives you a secret once; each delivery carries a timestamp and a signature made with it.",
		by: "Signed with a Windlass secret",
	},
	{
		signer: "sentry",
		name: "Sentry",
		means: "Sentry signs each delivery with your integration's Client Secret.",
		by: "Signed by Sentry",
	},
	{
		signer: "pagerduty",
		name: "PagerDuty",
		means: "PagerDuty signs each delivery with your webhook subscription's secret.",
		by: "Signed by PagerDuty",
	},
	{
		signer: "none",
		name: "No signing",
		means:
			"For Grafana, Alertmanager and other tools that cannot sign. Each delivery files a draft that waits for you to start it.",
		by: "Not signed: files drafts",
	},
];
const signerOf = (signing: Hook["signing"]) => SIGNERS.find(one => one.signer === (signing ?? "none"))!;

/** Where the sender's own secret comes from, for the field that takes it. */
const SENDER_SECRET: Record<"sentry" | "pagerduty", { label: string; where: string }> = {
	sentry: {
		label: "Sentry Client Secret",
		where:
			"On your Sentry internal integration's page (Settings › Developer Settings › Custom Integrations), under Credentials.",
	},
	pagerduty: {
		label: "PagerDuty signing secret",
		where:
			"PagerDuty shows it once, when you save the webhook subscription. You can add it after you set up the address there.",
	},
};

const UNSIGNED_WORDS =
	"Anyone who learns this address can file work items with it, so each delivery files a draft that waits for you to start it.";

/** The curl example for a delivery signed with the webhook's Windlass secret (docs/work-items.md, Sending to a webhook). */
export const WINDLASS_CURL = `body='{"title":"Nightly export failed","message":"Exit code 2 in export.sh"}'
timestamp=$(date +%s)
signature=$(printf '%s.%s' "$timestamp" "$body" | openssl dgst -sha256 -hmac "$WINDLASS_WEBHOOK_SECRET" -r | cut -d' ' -f1)
curl -X POST "$WINDLASS_WEBHOOK_URL" -H "content-type: application/json" \\
  -H "X-Windlass-Timestamp: $timestamp" -H "X-Windlass-Signature: sha256=$signature" -d "$body"`;

const UNSIGNED_CURL = `curl -X POST "$WINDLASS_WEBHOOK_URL" -H "content-type: application/json" \\
  -H "X-Windlass-Dedupe: nightly-export" \\
  -d '{"title":"Nightly export failed","message":"Exit code 2 in export.sh"}'`;

const readHooks = (api: { hooks(): Promise<Hook[]> }) => api.hooks();

function Unsigned({ children = UNSIGNED_WORDS }: { children?: ReactNode }) {
	return (
		<p className="callout callout-warn automation-warning" role="note">
			<WarnIcon />
			<span>{children}</span>
		</p>
	);
}

/** The sender's own secret, as `sentry` and `pagerduty` signing take it. */
function SenderSecret({
	signer,
	value,
	onChange,
	disabled,
	optional,
}: {
	signer: "sentry" | "pagerduty";
	value: string;
	onChange(value: string): void;
	disabled: boolean;
	optional: boolean;
}) {
	const id = useId();
	const words = SENDER_SECRET[signer];
	return (
		<div>
			<label className="label" htmlFor={id}>
				{words.label}
				{optional ? <span className="label-optional"> (you can add it later)</span> : null}
			</label>
			<input
				id={id}
				className="input input-mono"
				value={value}
				autoComplete="off"
				spellCheck={false}
				onChange={event => onChange(event.target.value)}
				readOnly={disabled}
			/>
			<p className="field-note">{words.where}</p>
		</div>
	);
}

/** What to do at the sender with the new address, by who signs. */
function SenderSteps({ signer }: { signer: SignerChoice }) {
	if (signer === "sentry")
		return (
			<ol className="automation-steps">
				<li>
					In Sentry, open Settings › Developer Settings › Custom Integrations and make (or open) an internal
					integration.
				</li>
				<li>
					Paste the address as its <strong>Webhook URL</strong> and turn on the <code>issue</code> resource, or add the
					integration as an action of an issue alert rule.
				</li>
				<li>Copy its Client Secret into this webhook, so Windlass can check each delivery came from Sentry.</li>
			</ol>
		);
	if (signer === "pagerduty")
		return (
			<ol className="automation-steps">
				<li>In PagerDuty, open Integrations › Generic Webhooks (v3) and add a subscription.</li>
				<li>
					Paste the address as its URL and choose the <code>incident.triggered</code> event.
				</li>
				<li>PagerDuty shows the subscription's secret once, when you save it: paste it into this webhook.</li>
			</ol>
		);
	if (signer === "none")
		return (
			<>
				<p className="field-note">
					Add the address as a webhook contact point in Grafana, or a <code>webhook_configs</code> receiver in
					Alertmanager. Any tool that posts JSON works:
				</p>
				<Command text={UNSIGNED_CURL} label="Example request" />
			</>
		);
	return (
		<>
			<p className="field-note">
				Sign each delivery: an HMAC-SHA256 of the timestamp, a dot and the body, made with the secret. A timestamp more
				than 5 minutes off is refused.
			</p>
			<Command text={WINDLASS_CURL} label="Signed example request" />
		</>
	);
}

/** Adding the sender's secret to a webhook made without it: `setHookSigning`. */
function AddSenderSecret({
	hook,
	signer,
	onSigned,
}: {
	hook: Hook;
	signer: "sentry" | "pagerduty";
	onSigned(hook: Hook): void;
}) {
	const { client, explain } = useApp();
	const auth = useAuth();
	const [secret, setSecret] = useState("");
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [done, setDone] = useState(false);
	if (done)
		return (
			<p className="automation-saved tone-good" role="status">
				Saved. Deliveries signed by {signer === "sentry" ? "Sentry" : "PagerDuty"} now file items that start at once.
			</p>
		);
	const save = async (event: FormEvent) => {
		event.preventDefault();
		setBusy(true);
		setError(null);
		try {
			const changed = await client.user(auth).setHookSigning(hook.id, { signing: signer, secret: secret.trim() });
			onSigned(changed.hook);
			setDone(true);
		} catch (failure) {
			setError(explain(failure));
		} finally {
			setBusy(false);
		}
	};
	return (
		<form className="automation-secret-form" onSubmit={save}>
			<SenderSecret signer={signer} value={secret} onChange={setSecret} disabled={busy} optional={false} />
			<div className="automation-secret-submit">
				<button type="submit" className="button button-outline button-small" disabled={busy || secret.trim() === ""}>
					{busy ? "Saving…" : "Save secret"}
				</button>
			</div>
			<p className="field-note">
				Until you add it, this webhook refuses {signer === "sentry" ? "Sentry's" : "PagerDuty's"} deliveries.
			</p>
			<Failure error={error} />
		</form>
	);
}

/** The webhook just made: its address and Windlass secret, this once, and what to do at the sender. */
function MadeHook({ made, signer, onSigned }: { made: CreatedHook; signer: SignerChoice; onSigned(hook: Hook): void }) {
	// Made for Sentry or PagerDuty without their secret: it is Windlass-signed until the secret is added.
	const waitsForSecret = (signer === "sentry" || signer === "pagerduty") && made.hook.signing !== signer;
	return (
		<div className="automation-made">
			<div>
				<span className="label">Address</span>
				<Command text={made.url} label="The webhook's address" />
			</div>
			{made.signingSecret && signer === "windlass" ? (
				<div>
					<span className="label">Signing secret</span>
					<Command text={made.signingSecret} label="The signing secret" />
				</div>
			) : null}
			{signer === "none" ? <Unsigned>{made.warning ?? UNSIGNED_WORDS}</Unsigned> : null}
			<div className="automation-sender">
				<h3 className="automation-sender-title">
					{signer === "sentry"
						? "Point Sentry's alert webhook here"
						: signer === "pagerduty"
							? "Point PagerDuty here"
							: signer === "none"
								? "Send to it"
								: "Send a signed delivery"}
				</h3>
				<SenderSteps signer={signer} />
				{waitsForSecret ? (
					<AddSenderSecret hook={made.hook} signer={signer as "sentry" | "pagerduty"} onSigned={onSigned} />
				) : null}
			</div>
		</div>
	);
}

/** The signing choice as radio rows, each with what it means. */
function SignerField({
	value,
	onChange,
	disabled,
	choices,
}: {
	value: SignerChoice;
	onChange(signer: SignerChoice): void;
	disabled: boolean;
	choices: readonly SignerChoice[];
}) {
	const name = useId();
	return (
		<fieldset className="automation-signers">
			<legend className="label">Who signs its deliveries</legend>
			{SIGNERS.filter(one => choices.includes(one.signer)).map(one => (
				<label
					key={one.signer}
					className={`automation-signer${value === one.signer ? " automation-signer-chosen" : ""}`}
				>
					<input
						className="secret-radio"
						type="radio"
						name={name}
						value={one.signer}
						checked={value === one.signer}
						onChange={() => onChange(one.signer)}
						disabled={disabled}
					/>
					<span className="automation-signer-pick" aria-hidden="true" />
					<span className="automation-signer-text">
						<span className="automation-signer-name">{one.name}</span>
						<span className="automation-signer-means"> — {one.means}</span>
					</span>
				</label>
			))}
		</fieldset>
	);
}

/** Making a webhook: its name, repository, mode and signer; then its address, this once. */
function NewHookDialog({
	gitlabProject,
	onClose,
	onMade,
}: {
	gitlabProject: SessionRepository | null;
	onClose(): void;
	onMade(hook: Hook): void;
}) {
	const { client, explain, platform } = useApp();
	const auth = useAuth();
	const [name, setName] = useState("");
	const [repository, setRepository] = useState<RepositoryValue | null>(null);
	const [mode, setMode] = useState<ItemMode>("single");
	const [signer, setSigner] = useState<SignerChoice>("windlass");
	const [secret, setSecret] = useState("");
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [made, setMade] = useState<CreatedHook | null>(null);
	const ids = { form: useId(), name: useId(), cost: useId() };
	const planFirstHere = repository === null || hostCaps(repository.provider).planFirst;
	const planFirst = platform.info?.items?.orchestrate !== false;
	const asked = planFirstHere ? mode : "single";
	const ready = name.trim() !== "" && repository !== null && !busy;

	const make = async (event: FormEvent) => {
		event.preventDefault();
		if (!ready || !repository) return;
		setBusy(true);
		setError(null);
		const sender = signer === "sentry" || signer === "pagerduty";
		try {
			const result = await client.user(auth).createHook({
				name: name.trim(),
				repository: { provider: repository.provider, id: repository.id },
				...(repository.branch && { branch: repository.branch }),
				mode: asked,
				// The sender's secret often exists only once the address is set up there: until it is added, Windlass signs.
				...(sender && secret.trim() === ""
					? { signing: "windlass" as const }
					: { signing: signer, ...(sender && { secret: secret.trim() }) }),
			});
			onMade(result.hook);
			setMade(result);
		} catch (failure) {
			setError(explain(failure));
		} finally {
			setBusy(false);
		}
	};

	if (made)
		return (
			<Dialog
				title={`“${made.hook.name}” is made`}
				lede="Copy its address now. It is not shown again: the platform keeps only a digest of it. Treat it as a password."
				onClose={onClose}
				footer={
					<button type="button" className="button button-primary" onClick={onClose} data-autofocus>
						Done
					</button>
				}
			>
				<MadeHook made={made} signer={signer} onSigned={onMade} />
			</Dialog>
		);

	return (
		<Dialog
			title="New webhook"
			lede="An address another tool posts JSON to. Each delivery files a work item on the repository you choose."
			onClose={onClose}
			dismissable={!busy}
			footer={
				<>
					<button type="button" className="button button-quiet" onClick={onClose} disabled={busy}>
						Cancel
					</button>
					<button type="submit" form={ids.form} className="button button-primary" disabled={!ready}>
						{busy ? "Making…" : "Make webhook"}
					</button>
				</>
			}
		>
			<form id={ids.form} className="item-form automation-form" onSubmit={make}>
				<div>
					<label className="label" htmlFor={ids.name}>
						Name
					</label>
					<input
						id={ids.name}
						className="input"
						value={name}
						maxLength={MAX_HOOK_NAME_CHARS}
						placeholder="Sentry prod"
						onChange={event => setName(event.target.value)}
						readOnly={busy}
						data-autofocus
					/>
					<p className="field-note">Items it files say they came from it, by this name.</p>
				</div>
				<RepositoryChoice
					value={repository}
					onChange={setRepository}
					disabled={busy}
					github={!!platform.info?.github}
					gitlabProject={gitlabProject}
					emptyNote="A webhook needs a GitHub repository you can push to, or the GitLab project chosen above."
				/>
				{planFirst ? (
					<div>
						<span className="label">How its items run</span>
						<ItemModePicker value={asked} onChange={setMode} disabled={busy || !planFirstHere} costId={ids.cost} />
						{planFirstHere ? (
							<ItemModeCost id={ids.cost} mode={asked} />
						) : (
							<p className="field-note" id={ids.cost}>
								GitLab projects take Quick items only.
							</p>
						)}
					</div>
				) : null}
				<SignerField
					value={signer}
					onChange={setSigner}
					disabled={busy}
					choices={["windlass", "sentry", "pagerduty", "none"]}
				/>
				{signer === "sentry" || signer === "pagerduty" ? (
					<SenderSecret signer={signer} value={secret} onChange={setSecret} disabled={busy} optional />
				) : null}
				{signer === "none" ? <Unsigned /> : null}
				<Failure error={error} />
			</form>
		</Dialog>
	);
}

/** Changing who signs a webhook's deliveries: a new Windlass secret, or the sender's own. */
function SigningDialog({ hook, onClose, onSigned }: { hook: Hook; onClose(): void; onSigned(hook: Hook): void }) {
	const { client, explain } = useApp();
	const auth = useAuth();
	const [signer, setSigner] = useState<HookSigner>(hook.signing ?? "windlass");
	const [secret, setSecret] = useState("");
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [shown, setShown] = useState<string | null>(null);
	const ids = { form: useId() };
	const sender = signer === "sentry" || signer === "pagerduty";
	const ready = !busy && (!sender || secret.trim() !== "");

	const save = async (event: FormEvent) => {
		event.preventDefault();
		if (!ready) return;
		setBusy(true);
		setError(null);
		try {
			const changed = await client
				.user(auth)
				.setHookSigning(hook.id, sender ? { signing: signer, secret: secret.trim() } : { signing: signer });
			onSigned(changed.hook);
			if (changed.signingSecret) setShown(changed.signingSecret);
			else onClose();
		} catch (failure) {
			setError(explain(failure));
			setBusy(false);
		}
	};

	if (shown !== null)
		return (
			<Dialog
				title={`A new secret for “${hook.name}”`}
				lede="Copy it now. It is not shown again. Deliveries signed with the old one are refused from now on."
				onClose={onClose}
				footer={
					<button type="button" className="button button-primary" onClick={onClose} data-autofocus>
						Done
					</button>
				}
			>
				<div className="automation-made">
					<Command text={shown} label="The signing secret" />
					<SenderSteps signer="windlass" />
				</div>
			</Dialog>
		);

	return (
		<Dialog
			title={`Signing for “${hook.name}”`}
			lede="The change takes effect at once: deliveries signed the old way are refused from then on."
			onClose={onClose}
			dismissable={!busy}
			footer={
				<>
					<button type="button" className="button button-quiet" onClick={onClose} disabled={busy}>
						Cancel
					</button>
					<button type="submit" form={ids.form} className="button button-primary" disabled={!ready}>
						{busy ? "Saving…" : signer === "windlass" ? "Make a new secret" : "Save secret"}
					</button>
				</>
			}
		>
			<form id={ids.form} className="item-form automation-form" onSubmit={save}>
				<SignerField
					value={signer}
					onChange={next => next !== "none" && setSigner(next)}
					disabled={busy}
					choices={["windlass", "sentry", "pagerduty"]}
				/>
				{sender ? (
					<SenderSecret signer={signer} value={secret} onChange={setSecret} disabled={busy} optional={false} />
				) : null}
				<Failure error={error} />
			</form>
		</Dialog>
	);
}

function RevokeDialog({ hook, onClose, onRevoked }: { hook: Hook; onClose(): void; onRevoked(list: Hook[]): void }) {
	const { client, explain } = useApp();
	const auth = useAuth();
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const revoke = async () => {
		setBusy(true);
		setError(null);
		try {
			onRevoked(await client.user(auth).revokeHook(hook.id));
			onClose();
		} catch (failure) {
			setError(explain(failure));
			setBusy(false);
		}
	};
	return (
		<Dialog
			title={`Revoke “${hook.name}”?`}
			size="small"
			onClose={onClose}
			dismissable={!busy}
			footer={
				<>
					<button type="button" className="button button-quiet" onClick={onClose} disabled={busy}>
						Keep it
					</button>
					<button type="button" className="button button-danger" onClick={revoke} disabled={busy}>
						{busy ? "Revoking…" : "Revoke webhook"}
					</button>
				</>
			}
		>
			<p>Its address stops working at once: whatever posts to it is refused from then on. Work items it filed stay.</p>
			<Failure error={error} />
		</Dialog>
	);
}

function HookRow({ hook, now, onSigning, onRevoke }: { hook: Hook; now: number; onSigning(): void; onRevoke(): void }) {
	const { repository } = hook;
	const signer = signerOf(hook.signing);
	return (
		<li className="mapping-row automation-row">
			<div className="mapping-line automation-line">
				<span className="automation-main">
					<span className="automation-title">
						<span className="mapping-from-name">{hook.name}</span>
						{hook.signing === null ? <StatusTag tone="warn">Unsigned</StatusTag> : null}
					</span>
					<span className="automation-meta">
						<span className="automation-repo">
							<ProviderIcon id={repository.provider} size={11} />
							{repository.owner}/{repository.name}
							{hook.branch ? ` · ${hook.branch}` : ""}
						</span>
						<span>{ITEM_MODE_WORDS[hook.mode].name}</span>
						<span>{signer.by}</span>
					</span>
					<span className="automation-when-line" title={hook.usedAt === null ? undefined : absoluteTime(hook.usedAt)}>
						{hook.usedAt === null ? "No delivery yet" : `Last delivery ${relativeTime(hook.usedAt, now)}`}
					</span>
					{hook.problem ? <span className="automation-last tone-warn">Filed nothing: {hook.problem}</span> : null}
				</span>
				<span className="mapping-actions automation-actions">
					<button type="button" className="button button-quiet button-small" onClick={onSigning}>
						<span>
							Signing<span className="visually-hidden"> for {hook.name}</span>…
						</span>
					</button>
					<button type="button" className="button button-quiet button-small token-revoke" onClick={onRevoke}>
						<span>
							Revoke<span className="visually-hidden"> {hook.name}</span>…
						</span>
					</button>
				</span>
			</div>
		</li>
	);
}

export function Webhooks({ gitlabProject = null }: { gitlabProject?: SessionRepository | null }) {
	const now = useNow(60_000);
	const { list, error, reload, replace } = useLiveList<Hook>(readHooks, "onHooks");
	const [making, setMaking] = useState(false);
	const [signing, setSigning] = useState<Hook | null>(null);
	const [revoking, setRevoking] = useState<Hook | null>(null);
	const full = list !== null && list.length >= MAX_HOOKS;
	const put = (hook: Hook) => {
		const current = list ?? [];
		replace(
			current.some(one => one.id === hook.id)
				? current.map(one => (one.id === hook.id ? hook : one))
				: [hook, ...current],
		);
	};

	return (
		<section className="usage-section integration automations webhooks" aria-labelledby="settings-webhooks">
			<CardHead
				titleId="settings-webhooks"
				mark={<ProviderIcon id="webhook" size={18} />}
				name="Webhooks"
				badge={list && list.length > 0 ? <span className="usage-count">{`${list.length} of ${MAX_HOOKS}`}</span> : null}
				what="File a work item when another tool sends an alert."
				action={
					<button
						type="button"
						className="button button-outline button-small"
						onClick={() => setMaking(true)}
						disabled={list === null || full}
						title={full ? `An account can keep ${MAX_HOOKS} webhooks: revoke one first` : undefined}
					>
						New webhook…
					</button>
				}
			/>
			<div className="integration-body">
				{full ? (
					<p className="usage-note tone-warn">An account can keep {MAX_HOOKS} webhooks: revoke one to make another.</p>
				) : null}
				{list !== null && error ? <LoadError inline stale error={error} reload={reload} /> : null}
				{list === null ? (
					error ? (
						<LoadError subject="Your webhooks" error={error} reload={reload} />
					) : (
						<Loading label="Loading your webhooks">
							<SkeletonLines title={false} lines={[58]} />
						</Loading>
					)
				) : list.length === 0 ? (
					<div className="automation-empty">
						<p className="usage-empty">No webhook yet.</p>
						<p className="field-note">
							For alerts that should become work: point Sentry's alert webhook here, or PagerDuty, Grafana or a script.
							Each delivery files a work item, and repeats of an open alert only add a line to it.
						</p>
					</div>
				) : (
					<ul className="mapping-list" aria-label="Your webhooks">
						{list.map(hook => (
							<HookRow
								key={hook.id}
								hook={hook}
								now={now}
								onSigning={() => setSigning(hook)}
								onRevoke={() => setRevoking(hook)}
							/>
						))}
					</ul>
				)}
			</div>
			{making ? <NewHookDialog gitlabProject={gitlabProject} onClose={() => setMaking(false)} onMade={put} /> : null}
			{signing ? <SigningDialog hook={signing} onClose={() => setSigning(null)} onSigned={put} /> : null}
			{revoking ? <RevokeDialog hook={revoking} onClose={() => setRevoking(null)} onRevoked={replace} /> : null}
		</section>
	);
}
