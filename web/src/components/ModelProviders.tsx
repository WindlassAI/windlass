/**
 * The Connections page's API keys: one per provider, which every agent that can use that provider
 * uses (`KeyRow`). A key is sent once, when it is saved, and only its last four characters come back.
 * `KeyDialog` is also opened from the first-run setup.
 */
import type { ModelProvider, ModelProviderCheck, ModelProviderStatus } from "@contract";
import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from "react";
import { absoluteTime, day, relativeTime } from "../lib/format";
import { useApp, useAuth } from "../state/app";
import { PROVIDERS_CHANGED, useNow } from "../state/hooks";
import { ConnectionRow } from "./ConnectionRow";
import { Dialog } from "./Dialog";
import { AnthropicLogo, GeminiLogo, OpenAILogo, OpenRouterLogo } from "./AgentLogos";
import { ExternalIcon } from "./Icons";
import { Failure } from "./ui/Failure";
import { StatusTag } from "./ui/StatusTag";

const PROVIDERS: Record<ModelProvider, { name: string; placeholder: string; keysUrl: string; logo?: ReactNode }> = {
	openai: {
		name: "OpenAI",
		placeholder: "sk-proj-…",
		keysUrl: "https://platform.openai.com/api-keys",
		logo: <OpenAILogo />,
	},
	anthropic: {
		name: "Anthropic",
		placeholder: "sk-ant-api03-…",
		keysUrl: "https://console.anthropic.com/settings/keys",
		logo: <AnthropicLogo />,
	},
	google: {
		name: "Google Gemini",
		placeholder: "AIza…",
		keysUrl: "https://aistudio.google.com/apikey",
		logo: <GeminiLogo />,
	},
	openrouter: {
		name: "OpenRouter",
		placeholder: "sk-or-v1-…",
		keysUrl: "https://openrouter.ai/settings/keys",
		logo: <OpenRouterLogo />,
	},
};

function ProviderName({ provider, kind }: { provider: ModelProvider; kind?: string }) {
	const { name, logo } = PROVIDERS[provider];
	return (
		<span className="provider-name">
			{logo}
			{kind ? (
				<span>
					{name} <span className="provider-kind">{kind}</span>
				</span>
			) : (
				name
			)}
		</span>
	);
}

function GetKey({ provider }: { provider: ModelProvider }) {
	const { name, keysUrl } = PROVIDERS[provider];
	return (
		<a className="provider-get" href={keysUrl} target="_blank" rel="noopener noreferrer">
			Get a key<span className="visually-hidden"> from {name} (opens in a new tab)</span>
			<ExternalIcon size={11} />
		</a>
	);
}

export function KeyDialog({
	provider,
	replacing,
	onClose,
	onSaved,
}: {
	provider: ModelProvider;
	replacing: boolean;
	onClose(): void;
	onSaved(status: ModelProviderCheck): void;
}) {
	const { client, explain } = useApp();
	const auth = useAuth();
	const [key, setKey] = useState("");
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const ids = { form: useId(), key: useId() };
	const { name, placeholder } = PROVIDERS[provider];

	const save = async (event: FormEvent) => {
		event.preventDefault();
		if (!key.trim() || busy) return;
		setBusy(true);
		setError(null);
		try {
			onSaved(await client.user(auth).saveModelProvider({ provider, key: key.trim() }));
			onClose();
		} catch (failure) {
			setError(explain(failure));
			setBusy(false);
		}
	};

	return (
		<Dialog
			title={
				<span className="provider-name">
					{PROVIDERS[provider].logo}
					{`${replacing ? "Replace" : "Add"} the ${name} key`}
				</span>
			}
			lede={
				<>
					It is checked with the provider when it is saved, and never shown again: only its last four characters are.{" "}
					<GetKey provider={provider} />
				</>
			}
			onClose={onClose}
			dismissable={!busy}
			footer={
				<>
					<button type="button" className="button button-quiet" onClick={onClose} disabled={busy}>
						Cancel
					</button>
					<button type="submit" form={ids.form} className="button button-primary" disabled={!key.trim() || busy}>
						{busy ? "Saving…" : "Save key"}
					</button>
				</>
			}
		>
			<form id={ids.form} className="item-form" onSubmit={save}>
				<div>
					<label className="label" htmlFor={ids.key}>
						API key
					</label>
					<input
						id={ids.key}
						className="input"
						type="password"
						autoComplete="off"
						spellCheck={false}
						value={key}
						placeholder={placeholder}
						onChange={event => setKey(event.target.value)}
						readOnly={busy}
						data-autofocus
					/>
				</div>
				<Failure error={error} />
			</form>
		</Dialog>
	);
}

function RemoveDialog({
	provider,
	onClose,
	onRemoved,
}: {
	provider: ModelProvider;
	onClose(): void;
	onRemoved(): void;
}) {
	const { client, explain } = useApp();
	const auth = useAuth();
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const { name } = PROVIDERS[provider];
	const remove = async () => {
		setBusy(true);
		setError(null);
		try {
			await client.user(auth).removeModelProvider(provider);
			onRemoved();
			onClose();
		} catch (failure) {
			setError(explain(failure));
			setBusy(false);
		}
	};
	return (
		<Dialog
			title={`Remove the ${name} key?`}
			size="small"
			onClose={onClose}
			dismissable={!busy}
			footer={
				<>
					<button type="button" className="button button-quiet" onClick={onClose} disabled={busy}>
						Keep it
					</button>
					<button type="button" className="button button-danger" onClick={remove} disabled={busy}>
						{busy ? "Removing…" : "Remove key"}
					</button>
				</>
			}
		>
			<p>Removing the key blocks new requests. A request already running may finish.</p>
			<Failure error={error} />
		</Dialog>
	);
}

/**
 * One provider's key as a row of the Connections list: its last four characters and checks, what it is used for
 * (`uses`), and its actions. A key not saved is one plain action. `saved` comes from the page, which reads the keys
 * again whenever one changes (`PROVIDERS_CHANGED`); what the last check said stays with the row for this visit.
 */
export function KeyRow({
	provider,
	saved,
	uses,
	target = false,
	idle = false,
}: {
	provider: ModelProvider;
	saved: ModelProviderStatus | undefined;
	uses?: ReactNode;
	/** Whether a link names this row (`/connections#key-openai`): it is marked. */
	target?: boolean;
	/** Saved and checked, but paying for nothing now: its state is said quietly. */
	idle?: boolean;
}) {
	const { client, explain } = useApp();
	const auth = useAuth();
	const now = useNow(60_000);
	const [last, setLast] = useState<{ busy?: boolean; message?: string }>({});
	const [editing, setEditing] = useState<{ replacing: boolean } | null>(null);
	const [removing, setRemoving] = useState(false);
	const addRef = useRef<HTMLButtonElement>(null);
	/** Set once the key is removed: focus goes to Add key… when the row shows it. */
	const focusAdd = useRef(false);
	useEffect(() => {
		if (saved || !focusAdd.current || !addRef.current) return;
		focusAdd.current = false;
		addRef.current.focus();
	});
	const { name } = PROVIDERS[provider];
	const changed = (status: ModelProviderCheck | null) => {
		setLast(status?.message ? { message: status.message } : {});
		window.dispatchEvent(new Event(PROVIDERS_CHANGED));
	};
	const check = async () => {
		setLast({ busy: true });
		try {
			changed(await client.user(auth).checkModelProvider(provider));
		} catch (failure) {
			setLast({ message: explain(failure) });
		}
	};
	const failed =
		last.message ?? (saved && saved.checkedAt !== null && !saved.ok ? "The last check failed." : undefined);
	return (
		<ConnectionRow
			id={`key-${provider}`}
			provider={provider}
			state={saved ? (saved.ok ? "on" : "bad") : "off"}
			target={target}
			title={<ProviderName provider={provider} kind="API key" />}
			meta={
				saved ? (
					<>
						<span className="provider-last4">…{saved.last4}</span>
						<span>added {day(saved.addedAt)}</span>
						{saved.checkedAt !== null ? (
							<span title={absoluteTime(saved.checkedAt)}>checked {relativeTime(saved.checkedAt, now)}</span>
						) : null}
					</>
				) : null
			}
			uses={saved?.ok ? uses : null}
			tag={
				saved ? (
					<StatusTag tone={!saved.ok ? "bad" : idle ? "quiet" : "good"} className="provider-state">
						{!saved.ok ? "Check failed" : idle ? "Not in use" : "Connected"}
					</StatusTag>
				) : (
					<span className="provider-state" />
				)
			}
			actions={
				saved ? (
					<>
						<button
							type="button"
							className="button button-outline button-small"
							onClick={() => void check()}
							disabled={last.busy}
						>
							<span>
								{last.busy ? "Checking…" : saved.needsWindlassCheck ? "Recheck" : "Check"}
								<span className="visually-hidden"> {name}</span>
							</span>
						</button>
						<button
							type="button"
							className="button button-outline button-small"
							onClick={() => setEditing({ replacing: true })}
						>
							<span>
								Replace<span className="visually-hidden"> {name}</span>…
							</span>
						</button>
						<button type="button" className="button button-outline button-small" onClick={() => setRemoving(true)}>
							<span>
								Remove<span className="visually-hidden"> {name}</span>…
							</span>
						</button>
					</>
				) : (
					<button
						ref={addRef}
						type="button"
						className="button button-outline button-small"
						onClick={() => setEditing({ replacing: false })}
					>
						<span>
							Add key<span className="visually-hidden"> for {name}</span>…
						</span>
					</button>
				)
			}
		>
			{saved?.needsWindlassCheck && (
				<p className="field-note">Recheck this key to find its Windlass-compatible models.</p>
			)}
			{failed ? (
				<p className="field-note tone-bad" role="status">
					{failed}
				</p>
			) : null}
			{editing ? (
				<KeyDialog
					provider={provider}
					replacing={editing.replacing}
					onClose={() => setEditing(null)}
					onSaved={changed}
				/>
			) : null}
			{removing ? (
				<RemoveDialog
					provider={provider}
					onClose={() => setRemoving(false)}
					onRemoved={() => {
						// The row becomes "Add key…": focus goes to that button, not to the page.
						focusAdd.current = true;
						changed(null);
					}}
				/>
			) : null}
		</ConnectionRow>
	);
}
