/**
 * What the public pages need to know about where they are published. Read at build time: the prerender
 * (web/site-build.ts) writes these into the pages' HTML, sitemap.xml, robots.txt and llms.txt.
 *
 *   VITE_WLP_SITE_URL     the public origin the pages are canonical at (no trailing slash).
 *                         Defaults to the platform's own address.
 *   VITE_WLP_ACCESS_URL   where "Request access" leads (a form or a mailto: link). Unset, the pages
 *                         offer "Sign in" alone and say that access is by invitation.
 *   VITE_WLP_WAITLIST_URL a form service's endpoint (Formspree, formzero, ...). Set, the landing's hero
 *                         card is a waitlist form that posts there, and the sign-in buttons are at
 *                         "/signin", the address an approved person is sent.
 *                         The server must allow its origin too (WLP_WAITLIST_URL, server/src/web.ts).
 *   VITE_WLP_SHOW_PRICING "1" shows the landing's Pricing section and the plans
 *                         in llms.txt. Anything else (or unset) leaves pricing off the public pages,
 *                         so it can be turned on with a rebuild and no change to the code.
 */

export const SITE_NAME = "Windlass";

export const SITE_URL: string = (import.meta.env.VITE_WLP_SITE_URL || "https://usewindlass.com").replace(/\/+$/, "");

export const WAITLIST_URL: string | null = import.meta.env.VITE_WLP_WAITLIST_URL || null;

/** Where "Request access" leads: the landing's waitlist card when there is one. */
export const ACCESS_URL: string | null = WAITLIST_URL ? "/#sign-in" : import.meta.env.VITE_WLP_ACCESS_URL || null;

/** Whether the public pages show the plans and their prices. Off unless the build asks for it. */
export const SHOW_PRICING: boolean = import.meta.env.VITE_WLP_SHOW_PRICING === "1";

/** An absolute address on the site, for canonical links, Open Graph and the sitemap. */
export function absolute(path: string): string {
	return SITE_URL + (path.startsWith("/") ? path : `/${path}`);
}
