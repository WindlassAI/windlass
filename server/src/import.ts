/**
 * Imports an export of src/export.ts into this stack (server/src/import/): each actor created with its own key and
 * held, its rows written by its export spec and read back, counts and hashes compared. It runs in the server's
 * environment, which holds the import's needs: WLP_SECRET (the import's service tokens and the actors' create grants),
 * the sealing ring (WLP_SIGNIN_KEYS or its fallbacks: it must hold every key id the manifest lists) and the engine's
 * address and admin token.
 *
 *   node --import tsx src/import.ts --from DIR          an export directory
 *   node --import tsx src/import.ts --tar < x.tar       a tar stream on stdin (deploy/selfhost/import-drill.sh)
 *   node --import tsx src/import.ts --release-only X    release every actor held for export X
 *
 * A partial restore takes one part of the export: --uid U[,U2] (the users' own actors, and their rows in the shared
 * directories, merged by key; their API tokens are left out) or --session U/S (repeatable: a session and its row in
 * its account's index; the account must be in the target). By default it too goes only into an empty stack;
 * --into-live lets it into a live one (support only), where it never overwrites an actor and keeps the target's
 * directory rows over the export's. With --release-only, --uid or --session narrows the release to those actors.
 *
 * Options: --release (release once everything imported and matched), --keep-pairings (restored machines stay paired,
 * for a restore on the same domain; by default their owners pair them again), --resume (go on with an import begun
 * here: by default the target must be empty), --allow-incomplete (an export that stopped on its time budget),
 * --report FILE (the report as JSON; it is also the one line on stdout). Index rows that name an actor the export
 * lacks are left out and reported.
 *
 * Exits 0 when every actor was imported and read back as written ("IMPORT PASS" on stderr), 1 otherwise.
 */
const { main } = await import("./import/cli.js");
const stdin = async () => {
	const chunks: Buffer[] = [];
	for await (const chunk of process.stdin) chunks.push(chunk as Buffer);
	return Buffer.concat(chunks);
};
process.exit(await main(process.argv.slice(2), stdin));

export {};
