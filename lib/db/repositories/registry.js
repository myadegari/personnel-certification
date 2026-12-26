// Storage backend selection.
//
// This standalone demo branch is SQLite-only: local SQLite file in
// development and Turso / libSQL on Vercel. The app never connects to any
// other database.

/** Always true: the app always uses SQLite. */
export function allSqlite() {
  return true;
}

/**
 * @param {string} _model e.g. "Indicator"
 * @returns {"sqlite"}
 */
export function backendFor(_model) {
  return "sqlite";
}

export function isSqliteBacked(_model) {
  return true;
}
