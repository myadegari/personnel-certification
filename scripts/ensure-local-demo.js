#!/usr/bin/env bun
// Seeds the local SQLite database with the demo snapshot on first run, so
// `bun run dev` works alone with no external services. Does nothing when
// TURSO_DATABASE_URL is set or when the database already has users.

import { getSqlite, closeSqlite, resolveTurso } from "../lib/db/sqlite-client.js";
import { get } from "../lib/db/exec.js";
import { importSnapshot } from "./import-vercel-demo.js";

async function main() {
  if (resolveTurso()) {
    console.log("TURSO_DATABASE_URL is set; skipping local demo seed.");
    return;
  }

  const db = await getSqlite();
  const row = await get(db, "SELECT COUNT(*) AS n FROM users");
  const count = Number(row?.n ?? 0);
  if (count > 0) {
    return;
  }

  console.log("Local demo database is empty; importing the demo snapshot...");
  const { totalRows } = await importSnapshot();
  console.log(`Imported ${totalRows} rows. Sign in with password Demo@1234.`);
}

main()
  .catch((error) => {
    console.error(`Local demo seed failed: ${error.stack || error.message || error}`);
    process.exitCode = 1;
  })
  .finally(() => {
    closeSqlite();
  });
