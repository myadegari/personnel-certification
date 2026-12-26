#!/usr/bin/env bun
// Loads the standalone demo snapshot (scripts/vercel-demo-data/seed.json) into
// a Turso / libSQL database (or the local SQLite file when TURSO_DATABASE_URL
// is not set).
//
// The snapshot is the exact demo dataset used to pre-render the 23 committed
// certificate PDFs in public/certificates/<certificationId>.pdf, so the ids in
// the database and the files in the project always match.
//
// Usage (with the Vercel project linked):
//   vercel env pull .env.local        # provides TURSO_DATABASE_URL / TURSO_AUTH_TOKEN
//   bun run seed:vercel-demo
//
// Local test:
//   TURSO_DATABASE_URL=file:.data/vercel-demo.db bun run seed:vercel-demo
//   (or just `bun run seed:vercel-demo` to seed .data/app.db)

import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { getSqlite, closeSqlite, resolveTurso, resolveSqlitePath } from "../lib/db/sqlite-client.js";
import { run as dbRun } from "../lib/db/exec.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SEED_PATH = path.join(HERE, "vercel-demo-data", "seed.json");

const TABLES = [
  "deputies",
  "users",
  "courses",
  "enrollments",
  "certificates",
  "guestcertificates",
  "files",
  "auditlogs",
  "indicators",
  "indicatorusages",
];

function quote(identifier) {
  return `"${String(identifier).replace(/"/g, '""')}"`;
}

/** Wipes the demo tables and imports the snapshot. Returns `{ totalRows, counts }`. */
export async function importSnapshot() {
  const snapshot = JSON.parse(readFileSync(SEED_PATH, "utf8"));
  const db = await getSqlite();

  // Children first so no reference outlives its target.
  const statements = [];
  for (const table of [...TABLES].reverse()) {
    statements.push({ sql: `DELETE FROM ${quote(table)}`, args: [] });
  }
  try {
    statements.push({ sql: "DELETE FROM job_statuses", args: [] });
  } catch {
    // table may not exist yet — migrations always create it, so ignore
  }

  let totalRows = 0;
  const counts = {};
  for (const table of TABLES) {
    const data = snapshot.tables?.[table];
    if (!data || !Array.isArray(data.rows)) continue;
    const columns = data.columns;
    const placeholders = columns.map(() => "?").join(", ");
    const sql = `INSERT INTO ${quote(table)} (${columns.map(quote).join(", ")}) VALUES (${placeholders})`;
    counts[table] = data.rows.length;
    totalRows += data.rows.length;
    for (const row of data.rows) {
      // seed.json stores every row as an object keyed by column name; libSQL
      // needs positional args in the same order as `columns`.
      const args = Array.isArray(row)
        ? row
        : columns.map((column) => (row[column] === undefined ? null : row[column]));
      statements.push({ sql, args });
    }
  }

  if (db.__async) {
    // One HTTP round-trip: the whole wipe + load runs in a write transaction.
    await db.batch(statements, "write");
  } else {
    db.exec("BEGIN");
    try {
      for (const statement of statements) {
        await dbRun(db, statement.sql, ...statement.args);
      }
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }

  return { totalRows, counts };
}

async function main() {
  const target = resolveTurso()?.url || resolveSqlitePath();
  console.log(`Target database: ${target}`);
  const { totalRows, counts } = await importSnapshot();
  console.log(`Imported ${totalRows} rows:`, JSON.stringify(counts));
  console.log("Done. Users can sign in with the demo accounts shown on the login page (password Demo@1234).");
}

if (import.meta.main) {
  main()
    .catch((error) => {
      console.error(`Import failed: ${error.stack || error.message || error}`);
      process.exitCode = 1;
    })
    .finally(() => {
      closeSqlite();
    });
}
