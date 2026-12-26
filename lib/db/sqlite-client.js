// Process-wide database handle used by the repositories.
//
// Two modes:
//   - TURSO_DATABASE_URL set  -> Turso / libSQL Cloud (the Vercel deployment).
//     The async adapter in ./libsql.js is used and migrated once on first use.
//   - otherwise               -> the local SQLite file (SQLITE_PATH), used by
//     Docker Compose and tests, opened with bun:sqlite / node:sqlite via the
//     synchronous driver exactly as before.
//
// Repositories go through lib/db/exec.js, so they do not care which one is
// active.

import { mkdirSync } from "node:fs";
import path from "node:path";
import { openSqlite, runMigrations } from "./sqlite.js";
import { createLibsqlDb } from "./libsql.js";

let handle = null;

export function resolveSqlitePath() {
  return process.env.SQLITE_PATH || path.join(process.cwd(), ".data", "app.db");
}

export function resolveTurso() {
  const url = process.env.TURSO_DATABASE_URL?.trim();
  if (!url) return null;
  return { url, authToken: process.env.TURSO_AUTH_TOKEN?.trim() || undefined };
}

/** Opens (once) and migrates the application database. */
export async function getSqlite() {
  if (handle) return handle;

  const turso = resolveTurso();
  if (turso) {
    const db = createLibsqlDb(turso);
    await runMigrations(db);
    handle = db;
    return db;
  }

  const file = resolveSqlitePath();
  if (file !== ":memory:") {
    mkdirSync(path.dirname(file), { recursive: true });
  }

  const db = await openSqlite(file);
  runMigrations(db);
  handle = db;
  return db;
}

/** Test/script helper: drop the cached handle (optionally closing it). */
export function closeSqlite() {
  handle?.close?.();
  handle = null;
}
