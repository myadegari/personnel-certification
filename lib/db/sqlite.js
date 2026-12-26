import { readdirSync, existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { openDatabase } from "./driver.js";
import { MIGRATIONS } from "./migrations-embedded.js";

const MIGRATIONS_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), "migrations");

// WAL + busy_timeout matter from the moment two processes (the Next app and
// the FastAPI render service) share one file — see docs/sqlite-migration.md §10.
const PRAGMAS = [
  "PRAGMA journal_mode = WAL",
  "PRAGMA busy_timeout = 5000",
  "PRAGMA foreign_keys = ON",
  "PRAGMA synchronous = NORMAL",
];

/**
 * Opens a SQLite database with the pragmas the migration relies on.
 * WAL is a no-op for ":memory:" and harmless there.
 * @param {string} [file]
 */
export async function openSqlite(file = ":memory:") {
  const db = await openDatabase(file);
  for (const pragma of PRAGMAS) {
    try {
      db.exec(pragma);
    } catch {
      // :memory: databases reject journal_mode switches in some drivers.
    }
  }
  return db;
}

const MIGRATIONS_TABLE =
  "CREATE TABLE IF NOT EXISTS _migrations (name TEXT PRIMARY KEY, applied_at INTEGER NOT NULL)";

/**
 * Applies `lib/db/migrations/*.sql` in filename order, recording each in a
 * `_migrations` table so re-runs are cheap. Returns the filenames applied.
 * A missing directory is not an error: Phase 0 has no schema yet.
 *
 * Works with both handles:
 *   - synchronous raw driver (bun:sqlite / node:sqlite) — returns the list;
 *   - async libSQL/Turso adapter (`__async`) — returns a Promise of the list.
 *     The SQL comes from migrations-embedded.js, so serverless bundles do not
 *     need the .sql files to be traced into the function.
 *
 * @param {import("bun:sqlite").Database | object} db
 * @param {string} [dir]
 */
export function runMigrations(db, dir = MIGRATIONS_DIR) {
  if (db?.__async) return runMigrationsAsync(db, dir);

  db.exec(MIGRATIONS_TABLE);

  if (!existsSync(dir)) return [];

  const applied = new Set(
    db.prepare("SELECT name FROM _migrations").all().map((row) => row.name)
  );
  const pending = readdirSync(dir)
    .filter((file) => file.endsWith(".sql"))
    .sort()
    .filter((file) => !applied.has(file));

  const insert = db.prepare("INSERT INTO _migrations (name, applied_at) VALUES (?, ?)");
  for (const file of pending) {
    const sql = readFileSync(path.join(dir, file), "utf8");
    db.exec("BEGIN");
    try {
      db.exec(sql);
      insert.run(file, Date.now());
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw new Error(`Migration ${file} failed: ${error.message}`, { cause: error });
    }
  }

  return pending;
}

async function runMigrationsAsync(db, dir) {
  await db.exec(MIGRATIONS_TABLE);

  const useEmbedded = dir === MIGRATIONS_DIR || !existsSync(dir);
  const files = useEmbedded
    ? MIGRATIONS.map((migration) => migration.name)
    : readdirSync(dir)
        .filter((file) => file.endsWith(".sql"))
        .sort();

  const sqlFor = (file) => {
    if (useEmbedded) {
      const found = MIGRATIONS.find((migration) => migration.name === file);
      if (!found) throw new Error(`Embedded migration not found: ${file}`);
      return found.sql;
    }
    return readFileSync(path.join(dir, file), "utf8");
  };

  const applied = new Set(
    (await db.all("SELECT name FROM _migrations")).map((row) => row.name)
  );
  const pending = files.filter((file) => !applied.has(file));

  for (const file of pending) {
    try {
      await db.exec(sqlFor(file));
      await db.run("INSERT INTO _migrations (name, applied_at) VALUES (?, ?)", [
        file,
        Date.now(),
      ]);
    } catch (error) {
      throw new Error(`Migration ${file} failed: ${error.message}`, { cause: error });
    }
  }

  return pending;
}

export { MIGRATIONS_DIR };
