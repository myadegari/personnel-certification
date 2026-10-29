#!/usr/bin/env bun
// Copies one model's documents from Mongo into SQLite.
//
//   bun run migrate:model -- --model Indicator
//   bun run migrate:model -- --model Indicator --out .data/app.db
//
// Idempotent: documents are upserted by id, so re-running after a rollback is
// safe. Do this immediately before adding the model to SQLITE_MODELS — the
// cutover is atomic per model (reads *and* writes move together), so the copied
// rows are exactly what the SQLite side starts from.

import mongoose from "mongoose";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { encode } from "../lib/db/parity/extended-json.js";
import { loadFixtureIntoSqlite } from "../lib/db/parity/loaders.js";
import { openSqlite, runMigrations } from "../lib/db/sqlite.js";

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

// Mongoose pluralizes model names (Deputy -> deputies), and Mongo collections in
// this app use those names. Kept explicit rather than guessing.
const MODEL_COLLECTIONS = {
  Indicator: "indicators",
  IndicatorUsage: "indicatorusages",
  Deputy: "deputies",
  Course: "courses",
  File: "files",
  Certificate: "certificates",
  GuestCertificate: "guestcertificates",
  Enrollment: "enrollments",
  AuditLog: "auditlogs",
  User: "users",
};

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (!token.startsWith("--")) continue;
    const key = token.slice(2);
    const value = argv[i + 1] && !argv[i + 1].startsWith("--") ? argv[++i] : "true";
    args[key] = value;
  }
  return args;
}

const args = parseArgs(process.argv.slice(2));

if (args.help === "true" || !args.model) {
  console.log(
    [
      "Usage: bun scripts/migrate-model.js --model <Model> [options]",
      "",
      "  --model <name>     One of: " + Object.keys(MODEL_COLLECTIONS).join(", "),
      "  --url <uri>        Mongo connection string (default: MONGODB_URL)",
      "  --out <file>       SQLite file (default: SQLITE_PATH or .data/app.db)",
      "",
    ].join("\n")
  );
  process.exit(args.model ? 0 : 2);
}

const model = args.model;
const collection = MODEL_COLLECTIONS[model];
if (!collection) {
  console.error(`Unknown model "${model}". Known: ${Object.keys(MODEL_COLLECTIONS).join(", ")}`);
  process.exit(2);
}

const url = args.url || process.env.MONGODB_URL;
if (!url) {
  console.error("No Mongo URL. Pass --url or set MONGODB_URL.");
  process.exit(2);
}

const sqliteFile = path.resolve(
  ROOT,
  args.out || process.env.SQLITE_PATH || path.join(".data", "app.db")
);

const connection = mongoose.createConnection(url, {
  bufferCommands: false,
  serverSelectionTimeoutMS: 10000,
});

try {
  await connection.asPromise();
} catch (error) {
  console.error(`Cannot reach Mongo: ${error.message}`);
  process.exit(1);
}

const docs = await connection.db.collection(collection).find({}).sort({ _id: 1 }).toArray();
await connection.close();

if (docs.length === 0) {
  console.error(`Nothing to copy: ${collection} is empty (wrong database?).`);
  process.exit(1);
}

mkdirSync(path.dirname(sqliteFile), { recursive: true });
const db = await openSqlite(sqliteFile);
runMigrations(db);

const before = db.prepare(`SELECT COUNT(*) AS n FROM "${collection}"`).get().n;
const { written } = await loadFixtureIntoSqlite(
  { collections: { [collection]: docs.map(encode) } },
  db
);
const after = db.prepare(`SELECT COUNT(*) AS n FROM "${collection}"`).get().n;

console.log(`Model:      ${model}`);
console.log(`Collection: ${collection}`);
console.log(`Source:     ${docs.length} documents in Mongo`);
console.log(`Target:     ${sqliteFile}`);
console.log(`Rows:       ${before} -> ${after} (upserted ${written?.[collection] ?? 0})`);

// A count mismatch means ids did not round-trip; refuse to pretend it worked.
if (after < docs.length) {
  console.error(`Count mismatch: Mongo has ${docs.length}, SQLite has ${after}. Refusing.`);
  db.close?.();
  process.exit(1);
}

db.close?.();
console.log("Done. Add the model to SQLITE_MODELS to cut it over.");
