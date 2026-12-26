// Small await-able query helpers shared by the SQLite repositories.
//
// Two handles exist in this codebase:
//   - a raw synchronous driver handle (bun:sqlite / node:sqlite) used by the
//     parity tests and local development, which exposes `.prepare(sql)`;
//   - the async adapter in lib/db/libsql.js (Turso / libSQL, and the local-file
//     wrapper), which exposes `all/get/run/exec` and sets `__async: true`.
//
// Everything above this file calls these helpers, so no repository needs to
// know which one it was handed.

export function isAsyncHandle(db) {
  return Boolean(db && db.__async);
}

/** Runs a SELECT and returns every row. */
export async function all(db, sql, ...params) {
  if (isAsyncHandle(db)) return db.all(sql, params);
  return db.prepare(sql).all(...params);
}

/** Runs a SELECT and returns the first row, or null. */
export async function get(db, sql, ...params) {
  if (isAsyncHandle(db)) return db.get(sql, params);
  return db.prepare(sql).get(...params) ?? null;
}

/** Runs a write statement and returns `{ changes, lastInsertRowid }`. */
export async function run(db, sql, ...params) {
  if (isAsyncHandle(db)) return db.run(sql, params);
  const info = db.prepare(sql).run(...params);
  return {
    changes: Number(info?.changes ?? 0),
    lastInsertRowid: Number(info?.lastInsertRowid ?? 0),
  };
}

/** Runs one or more statements without returning rows (DDL, migrations). */
export async function exec(db, sql) {
  if (isAsyncHandle(db)) return db.exec(sql);
  return db.exec(sql);
}
