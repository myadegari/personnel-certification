// Runtime-agnostic SQLite entry point for the mongoose -> SQLite migration.
//
// The app ships on oven/bun (so `bun:sqlite` is built in, no native module to
// compile for musl), but a developer machine with real Node on PATH runs
// `next dev` under Node instead. Both runtimes expose the same tiny surface
// (`prepare(sql)` -> { run, all, get }, plus `exec`), so everything above this
// file stays runtime-agnostic and picks up whichever is available.
//
// Nothing else in lib/db should import "bun:sqlite" or "node:sqlite".

let implPromise = null;

async function detectImpl() {
  if (implPromise) return implPromise;

  implPromise = (async () => {
    if (typeof Bun !== "undefined" && Bun?.version) {
      const mod = await import("bun:sqlite");
      return { name: `bun:sqlite (Bun ${Bun.version})`, Database: mod.Database };
    }

    try {
      // Node >= 24 (stable), or 22.5+ behind --experimental-sqlite.
      const mod = await import("node:sqlite");
      return {
        name: `node:sqlite (Node ${process.versions.node})`,
        Database: mod.DatabaseSync,
      };
    } catch (cause) {
      throw new Error(
        "No SQLite driver available. Run under Bun, or use Node >= 24 " +
          "(node:sqlite). See docs/sqlite-migration.md §3.",
        { cause }
      );
    }
  })();

  return implPromise;
}

/**
 * Opens (and creates, if missing) a SQLite database file, or ":memory:".
 * The caller owns the returned handle and is responsible for closing it.
 * @param {string} path
 */
export async function openDatabase(path) {
  const { Database } = await detectImpl();
  return new Database(path);
}

/** Human-readable driver name, for parity report headers. */
export async function getRuntimeInfo() {
  const { name } = await detectImpl();
  return name;
}
