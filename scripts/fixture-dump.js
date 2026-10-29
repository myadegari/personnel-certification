#!/usr/bin/env bun
// Dumps the current database into a frozen parity fixture.
//
//   bun run fixture:dump                       # uses MONGODB_URL
//   bun scripts/fixture-dump.js --url mongodb://localhost:27017/certification
//   bun scripts/fixture-dump.js --out /tmp/fixture.json --collections users,courses
//
// The output is deterministic (collections sorted, documents sorted by _id, no
// timestamps unless --stamp) so a re-dump against unchanged data produces a
// byte-identical file and diffs stay meaningful.

import mongoose from "mongoose";
import { mkdirSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { encode } from "../lib/db/parity/extended-json.js";
import { DEFAULT_FIXTURE_PATH } from "../lib/db/parity/harness.js";

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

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

function redact(url) {
  return url.replace(/\/\/([^@/]+)@/, "//***@");
}

function humanSize(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

const args = parseArgs(process.argv.slice(2));

if (args.help === "true") {
  console.log(
    [
      "Usage: bun scripts/fixture-dump.js [options]",
      "",
      "  --url <uri>          Mongo connection string (default: MONGODB_URL)",
      "  --out <file>         Output path (default: lib/db/parity/fixture.json)",
      "  --collections <list> Comma-separated collections (default: all)",
      "  --stamp              Include a generatedAt field (breaks byte-stability)",
      "  --dry-run            Print counts without writing",
      "",
    ].join("\n")
  );
  process.exit(0);
}

const url = args.url || process.env.MONGODB_URL || process.env.PARITY_MONGODB_URL;
if (!url) {
  console.error("No Mongo URL. Pass --url or set MONGODB_URL.");
  process.exit(2);
}

const outputPath = path.resolve(
  ROOT,
  args.out || path.relative(ROOT, DEFAULT_FIXTURE_PATH)
);

const connection = mongoose.createConnection(url, {
  bufferCommands: false,
  serverSelectionTimeoutMS: 10000,
});

try {
  await connection.asPromise();
} catch (error) {
  console.error(`Cannot reach ${redact(url)}: ${error.message}`);
  process.exit(1);
}

const database = connection.db.databaseName;
let names;

if (args.collections) {
  names = args.collections
    .split(",")
    .map((name) => name.trim())
    .filter(Boolean)
    .sort();
} else {
  names = (await connection.db.listCollections().toArray())
    .map((info) => info.name)
    .filter((name) => !name.startsWith("system."))
    .sort();
}

const collections = {};
const counts = {};
let totalDocs = 0;

for (const name of names) {
  const docs = await connection.db
    .collection(name)
    .find({})
    .sort({ _id: 1 })
    .toArray();
  collections[name] = docs.map(encode);
  counts[name] = docs.length;
  totalDocs += docs.length;
}

await connection.close();

const fixture = { database, counts, collections };
if (args.stamp === "true") fixture.generatedAt = new Date().toISOString();

const serialized = `${JSON.stringify(fixture, null, 2)}\n`;

console.log(`Database:   ${database}`);
console.log(`Source:     ${redact(url)}`);
console.log(`Collections: ${names.length}   documents: ${totalDocs}`);
console.log("");
for (const name of names) {
  console.log(`  ${name.padEnd(24)} ${String(counts[name]).padStart(6)} docs`);
}
console.log("");

if (args["dry-run"] === "true") {
  console.log("Dry run: nothing written.");
  process.exit(0);
}

mkdirSync(path.dirname(outputPath), { recursive: true });
writeFileSync(outputPath, serialized, "utf8");

const relative = path.relative(ROOT, outputPath) || outputPath;
console.log(`Wrote ${relative} (${humanSize(statSync(outputPath).size)}).`);
