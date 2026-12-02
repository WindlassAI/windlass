/**
 * Sends the landing's waitlist form without leaving the page, for the app's render of the landing.
 * The static page does the same in public/site.js; with no script at all the form posts as a plain form.
 * The form's `data-state` (sending, done, failed) decides what landing.css shows.
 */
export async function joinWaitlist(event: { preventDefault(): void; currentTarget: HTMLFormElement }) {
	event.preventDefault();
	const form = event.currentTarget;
	if (form.dataset.state === "sending") return;
	form.dataset.state = "sending";
	try {
		const response = await fetch(form.action, {
			method: "POST",
			body: new FormData(form),
			headers: { Accept: "application/json" },
		});
		form.dataset.state = response.ok ? "done" : "failed";
	} catch {
		form.dataset.state = "failed";
	}
}
