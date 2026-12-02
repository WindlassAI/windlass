/**
 * The web app's built files, served by the server itself where WLP_WEB_DIR names them: one deploy and
 * one address for the whole platform, and the web app and the server's routes share an origin. Nothing
 * here is per user, so any server answers, and a deployment that hosts the web app elsewhere leaves
 * WLP_WEB_DIR unset.
 *
 * The web app keeps its place in the address (`/agents/<id>`, web/src/lib/router.ts), so an address
 * that names no file and has no extension is a page: a public page where the build prerendered one
 * (`<path>/index.html`, the landing at `/`; web/src/site/pages.tsx lists them), and otherwise the app's
 * shell, `app.html` (`index.html` in a build from before there were public pages). Vite names the
 * files under `assets/` after their content, so those may be kept for ever; everything else is asked
 * for again each time. Source maps are built but not served: they hold the source.
 */

import { readFile, stat } from "node:fs/promises";
import { extname, resolve, sep } from "node:path";

const TYPES: Record<string, string> = {
	".html": "text/html; charset=utf-8",
	".js": "text/javascript; charset=utf-8",
	".css": "text/css; charset=utf-8",
	".json": "application/json; charset=utf-8",
	".svg": "image/svg+xml",
	".png": "image/png",
	".jpg": "image/jpeg",
	".ico": "image/x-icon",
	".woff2": "font/woff2",
	".woff": "font/woff",
	".txt": "text/plain; charset=utf-8",
	".xml": "application/xml; charset=utf-8",
	".webmanifest": "application/manifest+json",
};

interface Found {
	body: Buffer;
	type: string;
}

/**
 * A handler for the files under `directory`: a response for a GET or HEAD that names one of them or a
 * page of the app, and null for everything else, which the caller answers itself.
 */
export function webFiles(
	directory: string,
	{ endpoint, publicUrl, waitlistUrl }: { endpoint?: string | null; publicUrl?: string; waitlistUrl?: string } = {},
): (request: Request) => Promise<Response | null> {
	const root = resolve(directory);
	const connect = ["'self'"];
	if (endpoint) {
		const engine = new URL(endpoint);
		connect.push(engine.origin);
		engine.protocol = engine.protocol === "https:" ? "wss:" : "ws:";
		connect.push(engine.origin);
	}
	// The form service the landing's waitlist form sends to from the page (web/src/site/waitlist.ts).
	if (waitlistUrl) connect.push(new URL(waitlistUrl).origin);
	const csp = [
		"default-src 'self'",
		"script-src 'self'",
		"connect-src " + connect.join(" "),
		"img-src 'self' data: https:",
		"style-src 'self' 'unsafe-inline'",
		"frame-ancestors 'none'",
		"base-uri 'none'",
		"object-src 'none'",
	].join("; ");
	const https = publicUrl && URL.canParse(publicUrl) && new URL(publicUrl).protocol === "https:";
	// The files of an image never change while it runs, so each is read once. A path that names no file
	// is not kept: anyone may ask for any number of them, and the files there are cannot grow.
	const read = new Map<string, Promise<Found | null>>();

	const file = (path: string): Promise<Found | null> => {
		let found = read.get(path);
		if (found === undefined) {
			found = (async () => {
				try {
					if (!(await stat(path)).isFile()) return null;
					return { body: await readFile(path), type: TYPES[extname(path).toLowerCase()] ?? "application/octet-stream" };
				} catch {
					return null;
				}
			})();
			read.set(path, found);
			void found.then(result => {
				if (result === null) read.delete(path);
			});
		}
		return found;
	};

	return async request => {
		if (request.method !== "GET" && request.method !== "HEAD") return null;
		let pathname: string;
		try {
			pathname = decodeURIComponent(new URL(request.url).pathname);
		} catch {
			return null;
		}
		if (pathname.includes("\0") || pathname.endsWith(".map")) return null;
		const path = resolve(root, `.${pathname}`);
		// `resolve` has taken the `..` out: what is left must still be inside the directory.
		if (path !== root && !path.startsWith(root + sep)) return null;

		let found = path === root ? null : await file(path);
		let page = false;
		if (found === null && extname(pathname) === "") {
			found =
				(await file(resolve(path, "index.html"))) ??
				(await file(resolve(root, "app.html"))) ??
				(await file(resolve(root, "index.html")));
			page = true;
		}
		if (found === null) return null;

		const immutable = !page && pathname.startsWith("/assets/");
		return new Response(request.method === "HEAD" ? null : new Uint8Array(found.body), {
			status: 200,
			headers: {
				"content-type": found.type,
				"content-length": String(found.body.length),
				"cache-control":
					pathname === "/signin" ? "no-store" : immutable ? "public, max-age=31536000, immutable" : "no-cache",
				"x-content-type-options": "nosniff",
				"referrer-policy": "no-referrer",
				"content-security-policy": csp,
				...(https ? { "strict-transport-security": "max-age=31536000" } : {}),
			},
		});
	};
}
