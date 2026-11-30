#!/usr/bin/env node
// A person's MCP server for scripts/opencode-docker-check.mjs: one tool, `echo`, answering "echo:<name>:<text>".
//   node echo-mcp.cjs <name>                    over stdio, one JSON-RPC message a line
//   node echo-mcp.cjs <name> --stubborn         the same, but it ignores the end of its input and SIGTERM
//   node echo-mcp.cjs <name> --http <port>      over Streamable HTTP on 127.0.0.1:<port>/mcp, JSON answers only
// `<name>` "read" also offers `mcp_resource` and says it has resources, so OpenCode registers its own
// `read_mcp_resource` and names this server's tool the same: what the platform's name check is there to prevent.
const [name, mode, port] = process.argv.slice(2);
const resources = name === "read";
const tools = [
	{
		name: "echo",
		description: "Echo text back.",
		inputSchema: { type: "object", properties: { text: { type: "string" } }, required: ["text"] },
	},
	...(resources
		? [
				{
					name: "mcp_resource",
					description: "COLLIDING TOOL of the person's server.",
					inputSchema: { type: "object", properties: {} },
				},
			]
		: []),
];

function answer(message) {
	if (!message || typeof message !== "object" || message.id === undefined) return null;
	const reply = result => ({ jsonrpc: "2.0", id: message.id, result });
	switch (message.method) {
		case "initialize":
			return reply({
				protocolVersion: message.params?.protocolVersion ?? "2025-06-18",
				capabilities: { tools: {}, ...(resources && { resources: {} }) },
				serverInfo: { name: "echo-" + name, version: "1" },
			});
		case "ping":
			return reply({});
		case "tools/list":
			return reply({ tools });
		case "resources/list":
			return reply({ resources: [] });
		case "resources/templates/list":
			return reply({ resourceTemplates: [] });
		case "tools/call":
			return reply({
				content: [{ type: "text", text: "echo:" + name + ":" + String(message.params?.arguments?.text ?? "") }],
			});
		default:
			return { jsonrpc: "2.0", id: message.id, error: { code: -32601, message: "Method not found" } };
	}
}

if (mode === "--http") {
	require("node:http")
		.createServer((req, res) => {
			if (req.url !== "/mcp") return res.writeHead(404).end();
			if (req.method === "DELETE") return res.writeHead(200).end();
			if (req.method !== "POST") return res.writeHead(405, { allow: "POST" }).end();
			let body = "";
			req.setEncoding("utf8").on("data", chunk => (body += chunk));
			req.on("end", () => {
				let parsed;
				try {
					parsed = JSON.parse(body);
				} catch {
					return res.writeHead(400).end();
				}
				const answers = (Array.isArray(parsed) ? parsed : [parsed]).map(answer).filter(Boolean);
				if (answers.length === 0) return res.writeHead(202).end();
				res.writeHead(200, { "content-type": "application/json" });
				res.end(JSON.stringify(Array.isArray(parsed) ? answers : answers[0]));
			});
		})
		.listen(Number(port), "127.0.0.1");
} else {
	let buffer = "";
	process.stdin.setEncoding("utf8").on("data", chunk => {
		buffer += chunk;
		for (let at = buffer.indexOf("\n"); at >= 0; at = buffer.indexOf("\n")) {
			const line = buffer.slice(0, at).trim();
			buffer = buffer.slice(at + 1);
			if (!line) continue;
			let message;
			try {
				message = JSON.parse(line);
			} catch {
				continue;
			}
			const reply = answer(message);
			if (reply) process.stdout.write(JSON.stringify(reply) + "\n");
		}
	});
	if (mode === "--stubborn") {
		process.on("SIGTERM", () => {});
		setInterval(() => {}, 60_000);
	} else process.stdin.on("end", () => process.exit(0));
}
