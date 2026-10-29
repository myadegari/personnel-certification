// Process-wide SQLite handle used by the repositories.
//
// One connection per process (SQLite is a single file, not a pool), opened
// lazily and migrated once. The file comes from SQLITE_PATH so the compose
// deployment can mount a volume; `:memory:` is honoured for tests.

import { mkdirSync } from "node:fs";
import path from "node:path";
import { openSqlite, runMigrations } from "./sqlite.js";

let handle = null;

export function resolveSqlitePath() {
  return process.env.SQLITE_PATH || path.join(process.cwd(), ".data", "app.db");
}

/** Opens (once) and migrates the application database. */
export async function getSqlite() {
  if (handle) return handle;

  const file = resolveSqlitePath();
  if (file !== ":memory:") {
    mkdirSync(path.dirname(file), { recursive: true });
  }

  const db = await openSqlite(file);
  runMigrations(db);
  handle = db;
  return db;
}

/** Test helper: drop the cached handle (optionally closing it). */
export function closeSqlite() {
  handle?.close?.();
  handle = null;
}
