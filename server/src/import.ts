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
 * Options: --release (release once everything imported and matched), --keep-pairings (restored machines stay paired,
 * for a restore on the same domain; by default their owners pair them again), --resume (go on with an import begun
 * here: by default the target must be empty), --allow-incomplete (an export that stopped on its time budget),
 * --report FILE (the report as JSON; it is also the one line on stdout).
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
