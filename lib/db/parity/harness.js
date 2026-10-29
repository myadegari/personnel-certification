// Cross-backend parity harness.
//
// Phase 0 deliverable: a fixture, loaders for both backends, and assertions
// that report *where* two implementations disagree. From Phase 2 on, every
// repository gets a parity test shaped like:
//
//   test("enrollments.monthlyCounts", async () => {
//     await withBothBackends(async ({ sqlite, mongo }) => {
//       const expected = await mongoRepo.monthlyCounts({ since });
//       const actual   = await sqliteRepo.monthlyCounts({ since });
//       assertParity("monthlyCounts", expected, actual);
//     });
//   });

import { readFileSync, existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import mongoose from "mongoose";
import { diff, normalize } from "./normalize.js";
import { loadFixtureIntoMongo, loadFixtureIntoSqlite } from "./loaders.js";
import { openSqlite } from "../sqlite.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));

export const DEFAULT_FIXTURE_PATH = path.join(HERE, "fixture.json");

/** @param {string} [file] */
export function fixtureExists(file = DEFAULT_FIXTURE_PATH) {
  return existsSync(file);
}

/**
 * Loads the frozen fixture produced by `bun run fixture:dump`.
 * @param {string} [file]
 */
export function loadFixture(file = DEFAULT_FIXTURE_PATH) {
  if (!existsSync(file)) {
    throw new Error(
      `Parity fixture not found at ${file}. Generate it with: bun run fixture:dump`
    );
  }
  const fixture = JSON.parse(readFileSync(file, "utf8"));
  if (!fixture?.collections) {
    throw new Error(`${file} is not a parity fixture (missing "collections")`);
  }
  return fixture;
}

/**
 * Why cross-backend tests would be skipped, or null when they can run.
 *
 * Deliberately requires PARITY_MONGODB_URL and does NOT fall back to
 * MONGODB_URL: loading the fixture replaces every collection's contents, so the
 * target must be a throwaway database. Bun auto-loads .env, which in this repo
 * points at the developer's real database.
 */
export function paritySkipReason() {
  if (!process.env.PARITY_MONGODB_URL) {
    return "no PARITY_MONGODB_URL set (point it at a throwaway database)";
  }
  if (!fixtureExists()) {
    return "no parity fixture (run: bun run fixture:dump)";
  }
  return null;
}

/**
 * Gives the callback a SQLite database loaded with the fixture. Always
 * available — no Mongo required.
 */
export async function withSqliteBackend(callback, options = {}) {
  const fixture = options.fixture ?? loadFixture(options.fixturePath);
  const { db } = await loadFixtureIntoSqlite(fixture, await openSqlite(":memory:"));
  try {
    return await callback({ sqlite: db, fixture });
  } finally {
    db.close?.();
  }
}

/**
 * Loads the fixture into Mongo *and* SQLite and hands both to the callback.
 * Throws when Mongo is not configured: callers should gate on paritySkipReason.
 */
export async function withBothBackends(callback, options = {}) {
  const fixture = options.fixture ?? loadFixture(options.fixturePath);
  const url = options.url || process.env.PARITY_MONGODB_URL;
  if (!url) throw new Error("withBothBackends needs PARITY_MONGODB_URL");

  const written = await loadFixtureIntoMongo(fixture, { url });
  const { db } = await loadFixtureIntoSqlite(fixture, await openSqlite(":memory:"));

  try {
    return await callback({
      sqlite: db,
      fixture,
      mongoUrl: url,
      written,
      normalize,
    });
  } finally {
    db.close?.();
  }
}

/**
 * Binds a model to the throwaway parity database, so tests never touch the
 * application connection (MONGODB_URL from .env).
 * @param {string} modelName
 * @param {import("mongoose").Schema} schema
 * @param {(model: import("mongoose").Model) => Promise<unknown>} callback
 */
export async function withParityMongoModel(modelName, schema, callback) {
  const url = process.env.PARITY_MONGODB_URL;
  if (!url) throw new Error("withParityMongoModel needs PARITY_MONGODB_URL");

  const connection = mongoose.createConnection(url, {
    bufferCommands: false,
    serverSelectionTimeoutMS: 8000,
  });

  try {
    await connection.asPromise();
    const model = connection.models[modelName] ?? connection.model(modelName, schema);
    return await callback(model);
  } finally {
    await connection.close();
  }
}

/**
 * Fails with a path-by-path report when the two backends disagree.
 * @param {string} label
 * @param {unknown} expected value from the Mongo implementation
 * @param {unknown} actual value from the SQLite implementation
 */
export function assertParity(label, expected, actual) {
  const differences = diff(expected, actual);
  if (differences.length === 0) return;

  const shown = differences.slice(0, 20);
  const more = differences.length > shown.length ? `\n… ${differences.length - shown.length} more` : "";
  throw new Error(
    `Parity failure in ${label}: ${differences.length} difference(s)\n` +
      shown.map((line) => `  - ${line}`).join("\n") +
      more
  );
}
