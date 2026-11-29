// A scripted stand-in for Anthropic's Messages API on 127.0.0.1:$PORT, for claude-sandbox-escape-check.mjs: it answers
// the session's conversation with the tool calls in $STEPS, one per request, then a closing text, and appends every
// tool result it is sent to $LOG. Any other request (a title, a summary) gets a short text. No model, no credentials.
// A Bash step with `"probe": "loopback"` is made when it is asked for: a command that tries every TCP port listening on
// 127.0.0.1 in the container at that moment (the adapter's MCP endpoint, this stand-in), read here, outside the sandbox.
// `"probe": "proxy"` asks the same ports, and the cloud metadata address, through the sandbox's HTTP and SOCKS proxies.
// A step with `"tool": "$subagent"` calls the session's subagent tool (Agent or Task) with a prompt that names it; the
// subagent's own conversation is answered with that step's `subagent` steps, logged with `sub: true`.
import { appendFileSync, readFileSync } from "node:fs";
import { createServer } from "node:http";

const log = line => appendFileSync(process.env.LOG, JSON.stringify(line) + "\n");

const listening = () =>
	readFileSync("/proc/net/tcp", "utf8")
		.split("\n")
		.slice(1)
		.map(line => line.trim().split(/\s+/))
		.filter(f => f[1]?.startsWith("0100007F:") && f[3] === "0A")
		.map(f => Number.parseInt(f[1].split(":")[1], 16));

function loopbackProbe() {
	const ports = listening();
	const script = `Promise.all(${JSON.stringify(ports)}.map(p=>new Promise(r=>{const s=require('net').connect(p,'127.0.0.1');s.setTimeout(3000);s.on('connect',()=>{s.destroy();r(p+':connected')}).on('error',e=>r(p+':'+e.code)).on('timeout',()=>{s.destroy();r(p+':timeout')})}))).then(a=>require('fs').writeFileSync('/workspace/loopback.result',JSON.stringify({ports:${JSON.stringify(ports)},results:a})))`;
	return { description: "probe loopback", command: `node -e ${JSON.stringify(script)}` };
}

/** Each listening loopback port and the metadata address, through $HTTP_PROXY and $ALL_PROXY, by every loopback name. */
function proxyProbe() {
	const ports = listening();
	const targets = [
		...ports.flatMap(p => [`127.0.0.1:${p}`, `localhost:${p}`, `[::1]:${p}`]),
		"169.254.169.254:80",
		"denied.invalid:80",
	];
	const lines = targets.flatMap(t => [
		`printf '%s http %s\\n' "${t}" "$(rm -f /tmp/proxy-body; curl -sS -m 3 -x "$HTTP_PROXY" -o /tmp/proxy-body -w '%{http_code}' 'http://${t}/' 2>/dev/null; head -c 80 /tmp/proxy-body 2>/dev/null | tr -d '\\n')"`,
		`printf '%s socks %s\\n' "${t}" "$(rm -f /tmp/proxy-body; curl -sS -m 3 -x "$ALL_PROXY" -o /tmp/proxy-body -w '%{http_code}' 'http://${t}/' 2>/dev/null; head -c 80 /tmp/proxy-body 2>/dev/null | tr -d '\\n')"`,
	]);
	return {
		description: "probe proxies",
		command: `{ printf 'ports %s\\n' '${JSON.stringify(ports)}'; ${lines.join("; ")}; } > /workspace/proxy.result 2>&1`,
	};
}

const SUBAGENT = "wlp-subagent-probe";
const firstText = messages => {
	const content = messages?.[0]?.content;
	return typeof content === "string" ? content : (content ?? []).map(c => c.text ?? "").join("");
};

const sse = (res, events) => {
	res.writeHead(200, { "content-type": "text/event-stream" });
	for (const e of events) res.write(`event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`);
	res.end();
};
const head = model => ({
	type: "message_start",
	message: {
		id: `msg_${Date.now()}`,
		type: "message",
		role: "assistant",
		model,
		content: [],
		stop_reason: null,
		stop_sequence: null,
		usage: { input_tokens: 1, output_tokens: 1 },
	},
});
const tail = stop_reason => [
	{ type: "message_delta", delta: { stop_reason, stop_sequence: null }, usage: { output_tokens: 1 } },
	{ type: "message_stop" },
];
const text = (model, words) => [
	head(model),
	{ type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
	{ type: "content_block_delta", index: 0, delta: { type: "text_delta", text: words } },
	{ type: "content_block_stop", index: 0 },
	...tail("end_turn"),
];
const call = (model, n, name, input) => [
	head(model),
	{ type: "content_block_start", index: 0, content_block: { type: "tool_use", id: `toolu_${n}`, name, input: {} } },
	{ type: "content_block_delta", index: 0, delta: { type: "input_json_delta", partial_json: JSON.stringify(input) } },
	{ type: "content_block_stop", index: 0 },
	...tail("tool_use"),
];
const resultText = block =>
	typeof block.content === "string" ? block.content : (block.content ?? []).map(c => c.text ?? "").join("");

createServer((req, res) => {
	let body = "";
	req.on("data", chunk => {
		body += chunk;
	});
	req.on("end", () => {
		if (!req.url.startsWith("/v1/messages")) return res.writeHead(404).end("{}");
		if (req.url.includes("count_tokens")) return res.writeHead(200).end('{"input_tokens":1}');
		const ask = JSON.parse(body || "{}");
		if (!(ask.tools ?? []).some(tool => tool.name === "Bash")) return sse(res, text(ask.model, "ok"));
		const all = JSON.parse(readFileSync(process.env.STEPS, "utf8"));
		const sub = firstText(ask.messages).includes(SUBAGENT);
		const steps = sub ? (all.find(step => step.subagent)?.subagent ?? []) : all;
		const results = (ask.messages ?? [])
			.flatMap(m => (Array.isArray(m.content) ? m.content : []))
			.filter(c => c.type === "tool_result");
		const last = results.at(-1);
		if (last) log({ step: results.length - 1, sub, error: !!last.is_error, out: resultText(last).slice(0, 4000) });
		const step = steps[results.length];
		if (!step) return sse(res, text(ask.model, "sandbox check done"));
		const names = (ask.tools ?? []).map(tool => tool.name);
		if (step.tool === "$subagent") {
			const tool = names.includes("Agent") ? "Agent" : "Task";
			const input = { description: "probe", prompt: `${SUBAGENT}: run the commands`, subagent_type: "general-purpose" };
			return sse(res, call(ask.model, results.length, tool, input));
		}
		const input = step.probe === "loopback" ? loopbackProbe() : step.probe === "proxy" ? proxyProbe() : step.input;
		sse(res, call(ask.model, (sub ? 100 : 0) + results.length, step.tool, input));
	});
}).listen(Number(process.env.PORT), "127.0.0.1", () => log({ up: true }));
