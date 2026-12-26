// Storage backend selection.
//
// This standalone demo branch is SQLite-only: local SQLite file in
// development and Turso / libSQL on Vercel. The Mongo parity backend is kept
// only for the optional cross-backend tests; the app itself never connects to
// MongoDB.

/** Kept for scripts/tests that inspect the configured model list. */
export function sqliteModels() {
  return new Set(
    String(process.env.SQLITE_MODELS || "")
      .split(",")
      .map((name) => name.trim().toLowerCase())
      .filter(Boolean)
  );
}

/** Always true: no MongoDB connection is needed on this branch. */
export function allSqlite() {
  return true;
}

/**
 * @param {string} _model e.g. "Indicator"
 * @returns {"sqlite" | "mongodb"}
 */
export function backendFor(_model) {
  return "sqlite";
}

export function isSqliteBacked(_model) {
  return true;
}
