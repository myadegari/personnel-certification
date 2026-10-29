// Loaders that put one fixture into both backends.
//
// The fixture is the shared reference for every parity check: the same
// documents, byte for byte, in Mongo and in SQLite. If a repository method
// disagrees between them, the bug is in the translation, not in the data.

import mongoose from "mongoose";
import { decodeForMongo } from "./extended-json.js";
import { deriveTableSpec, insertCollection, tableDDL } from "./schema.js";
import { openSqlite, runMigrations } from "../sqlite.js";

/**
 * Writes the fixture into Mongo, replacing each collection's contents.
 * @param {{ collections: Record<string, object[]> }} fixture
 * @param {{ url?: string }} [options]
 * @returns {Promise<Record<string, number>>} rows written per collection
 */
export async function loadFixtureIntoMongo(fixture, options = {}) {
  // Never falls back to MONGODB_URL: this deletes the target's collections, so
  // the caller must name a throwaway database explicitly.
  const url = options.url || process.env.PARITY_MONGODB_URL;
  if (!url) {
    throw new Error("loadFixtureIntoMongo needs an explicit throwaway PARITY_MONGODB_URL");
  }

  const connection = mongoose.createConnection(url, {
    bufferCommands: false,
    serverSelectionTimeoutMS: 8000,
  });

  try {
    await connection.asPromise();
    const written = {};

    for (const [collection, docs] of Object.entries(fixture.collections)) {
      const handle = connection.db.collection(collection);
      await handle.deleteMany({});
      if (docs.length > 0) {
        await handle.insertMany(
          docs.map((doc) => decodeForMongo(doc, mongoose.Types.ObjectId))
        );
      }
      written[collection] = docs.length;
    }

    return written;
  } finally {
    await connection.close();
  }
}

/**
 * Writes the fixture into SQLite. Runs real migrations when any exist, then
 * derives a table for every collection that migrations did not create.
 * @param {import("bun:sqlite").Database} [db]
 * @param {{ collections: Record<string, object[]> }} fixture
 */
export async function loadFixtureIntoSqlite(fixture, db) {
  const database = db ?? (await openSqlite(":memory:"));
  runMigrations(database);

  const existing = new Set(
    database
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
      .all()
      .map((row) => row.name)
  );

  const written = {};

  for (const [collection, docs] of Object.entries(fixture.collections)) {
    let spec;
    if (existing.has(collection)) {
      // A real migration owns this table: reuse its columns.
      const columns = database.prepare(`PRAGMA table_info("${collection}")`).all();
      spec = {
        name: collection,
        columns: columns
          .filter((column) => column.name !== "id")
          .map((column) => ({ name: column.name, type: column.type || "TEXT" })),
      };
    } else {
      spec = deriveTableSpec(collection, docs);
      database.exec(tableDDL(spec));
    }

    written[collection] = insertCollection(database, spec, docs);
  }

  return { db: database, written };
}
