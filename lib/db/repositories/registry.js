// Which storage backs which model.
//
// `SQLITE_MODELS=Indicator,Deputy` flips exactly those models to SQLite; every
// unlisted model keeps using Mongo. Rollback is removing a name and restarting
// (docs/sqlite-migration.md §5). The default — nothing listed — is the app's
// existing behaviour, byte for byte.

export function sqliteModels() {
  return new Set(
    String(process.env.SQLITE_MODELS || "")
      .split(",")
      .map((name) => name.trim().toLowerCase())
      .filter(Boolean)
  );
}

/**
 * @param {string} model e.g. "Indicator"
 * @returns {"sqlite" | "mongodb"}
 */
export function backendFor(model) {
  return sqliteModels().has(String(model).toLowerCase()) ? "sqlite" : "mongodb";
}

export function isSqliteBacked(model) {
  return backendFor(model) === "sqlite";
}
