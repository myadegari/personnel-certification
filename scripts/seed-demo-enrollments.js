#!/usr/bin/env bun
// Adds demo enrollments for the staff accounts shown on the login page, so
// "دوره‌های من" is not empty for the account a visitor picks first.
//
// The snapshot in vercel-demo-data/seed.json only enrolled regular users. This
// script appends the same rows to the snapshot (future re-seeds keep them) and
// inserts them into the target database, skipping rows that already exist.
//
// Usage (Turso):
//   TURSO_DATABASE_URL=... TURSO_AUTH_TOKEN=... bun scripts/seed-demo-enrollments.js
// Local:
//   bun scripts/seed-demo-enrollments.js

import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { getSqlite, closeSqlite, resolveTurso, resolveSqlitePath } from "../lib/db/sqlite-client.js";
import { run as dbRun } from "../lib/db/exec.js";
import { newId } from "../lib/db/ids.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SEED_PATH = path.join(HERE, "vercel-demo-data", "seed.json");

const COURSES = {
  safety: "6af1df0dc1024b2784c47db0",
  hr: "6af1df0dc1024b2784c47db1",
  statistics: "6af1df0dc1024b2784c47db2",
  integrity: "6af1df0dc1024b2784c47db3",
  database: "6af1df0dc1024b2784c47db4",
  resolutions: "6af1df0dc1024b2784c47db5",
  research: "6af1df0dc1024b2784c47db6",
  management: "6af1df0dc1024b2784c47db7",
};

// [personnelNumber, courseId, status]
const PLAN = [
  ["1000", COURSES.safety, "APPROVED"],
  ["1000", COURSES.hr, "APPROVED"],
  ["1000", COURSES.statistics, "APPROVED"],
  ["1000", COURSES.database, "PENDING"],
  ["1001", COURSES.hr, "APPROVED"],
  ["1001", COURSES.integrity, "APPROVED"],
  ["2001", COURSES.research, "APPROVED"],
  ["3001", COURSES.statistics, "APPROVED"],
  ["3001", COURSES.management, "APPROVED"],
  // The course whose enrollment page looked empty.
  ["4001", COURSES.resolutions, "APPROVED"],
  ["4002", COURSES.resolutions, "PENDING"],
  ["4004", COURSES.resolutions, "PENDING"],
];

function buildRows(snapshot) {
  const users = snapshot.tables.users.rows;
  const existing = snapshot.tables.enrollments.rows;
  const covered = new Set(existing.map((row) => `${row.user}:${row.course}`));

  let clock = Date.now();
  const rows = [];
  for (const [personnelNumber, course, status] of PLAN) {
    const user = users.find((u) => u.personnelNumber === personnelNumber);
    if (!user) throw new Error(`Demo user ${personnelNumber} is not in the snapshot`);
    if (covered.has(`${user.id}:${course}`)) continue;
    covered.add(`${user.id}:${course}`);

    clock += 1000;
    rows.push({
      id: newId(),
      status,
      user: user.id,
      course,
      certificateUniqueId: null,
      certificateUrl: null,
      issuedAt: null,
      jobId: null,
      certificateStatus: null,
      certificateFileId: null,
      metadata: JSON.stringify({ courseStatus: "EXIST" }),
      createdAt: clock,
      updatedAt: clock,
      __v: 0,
    });
  }
  return rows;
}

async function main() {
  const snapshot = JSON.parse(readFileSync(SEED_PATH, "utf8"));
  const rows = buildRows(snapshot);
  const target = resolveTurso()?.url || resolveSqlitePath();
  console.log(`Target database: ${target}`);

  if (rows.length > 0) {
    const db = await getSqlite();
    const columns = snapshot.tables.enrollments.columns;
    const sql = `INSERT OR IGNORE INTO "enrollments" (${columns
      .map((c) => `"${c}"`)
      .join(", ")}) VALUES (${columns.map(() => "?").join(", ")})`;

    for (const row of rows) {
      await dbRun(db, sql, ...columns.map((column) => (row[column] ?? null)));
    }

    snapshot.tables.enrollments.rows.push(...rows);
    writeFileSync(SEED_PATH, `${JSON.stringify(snapshot, null, 1)}\n`);
    closeSqlite();
  }

  console.log(`Added ${rows.length} enrollment(s).`);
  for (const row of rows) console.log(`  ${row.user} → ${row.course} (${row.status})`);
}

main().catch((error) => {
  console.error(`Seed failed: ${error.stack || error.message || error}`);
  process.exitCode = 1;
});
