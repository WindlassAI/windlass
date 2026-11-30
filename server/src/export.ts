/**
 * The application-level export of the platform's state: every actor's exported tables (server/src/export/specs/),
 * read through its export actions, one JSON-lines file per actor, and a manifest. It runs in the server's
 * environment, which holds what it needs: WLP_SECRET (to make the export's service tokens) and the engine's address
 * and admin token (to list the actors).
 *
 *   node --import tsx src/export.ts --out DIR        a directory
 *   node --import tsx src/export.ts --tar > x.tar    a tar stream on stdout (deploy/selfhost/export.sh)
 *
 * Options: --types user,agentSession (default: every type with exported tables), --uid U (only that user's actors
 * and the directories), --concurrency 1|2 (actors read at once, default 1), --pause-ms N (between pages and actors,
 * default 50), --max-minutes N (stop starting actors after this, default 60; the manifest then says
 * "complete": false and where it stopped), --page-rows N, --page-bytes N.
 *
 * Reading an asleep actor wakes it, and a wake does its usual recovery work. Live, transient and derived tables are
 * not exported; bucket objects are listed (bucket.jsonl), not copied; sealed values stay ciphertext.
 */

// With --tar, stdout carries the archive: whatever else would print there (RivetKit's log lines) goes to stderr. Set
// before anything else is loaded.
const stdout = process.stdout.write.bind(process.stdout);
if (process.argv.includes("--tar")) process.stdout.write = process.stderr.write.bind(process.stderr);
const { main } = await import("./export/cli.js");
await main(process.argv.slice(2), { write: (chunk, done) => stdout(chunk, done) });
process.exit(0);

export {};
