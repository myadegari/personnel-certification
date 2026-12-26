// Which storage backs which model.
//
// `SQLITE_MODELS=Indicator,Deputy` flips exactly those models to SQLite; every
// unlisted model keeps using Mongo. `SQLITE_MODELS=*` moves the whole app to
// SQLite and is what the public demo runs (docs/sqlite-migration.md §5).
// Rollback is removing a name and restarting; the default — nothing listed — is
// Mongo for every model.

export function sqliteModels() {
  return new Set(
    String(process.env.SQLITE_MODELS || "")
      .split(",")
      .map((name) => name.trim().toLowerCase())
      .filter(Boolean)
  );
}

/** True when every model is on SQLite, so no Mongo connection is needed. */
export function allSqlite() {
  // The Turso/libSQL deployment (Vercel) is SQLite-only: TURSO_DATABASE_URL
  // alone is enough, no SQLITE_MODELS needed.
  if (process.env.TURSO_DATABASE_URL?.trim()) return true;
  return sqliteModels().has("*");
}

/**
 * @param {string} model e.g. "Indicator"
 * @returns {"sqlite" | "mongodb"}
 */
export function backendFor(model) {
  if (allSqlite()) return "sqlite";
  return sqliteModels().has(String(model).toLowerCase()) ? "sqlite" : "mongodb";
}

export function isSqliteBacked(model) {
  return backendFor(model) === "sqlite";
}
