// Async libSQL / Turso adapter.
//
// @libsql/client speaks to:
//   - Turso Cloud (`libsql://...` or `https://...`) with TURSO_AUTH_TOKEN;
//   - a local SQLite file (`file:...`), which is how the demo snapshot is
//     pushed from a developer machine.
//
// It returns a tiny handle with the same shape the synchronous drivers had
// (`all/get/run/exec`), wrapped in promises. lib/db/exec.js lets repositories
// work with either handle.

import { createClient } from "@libsql/client";

function normalizeArgs(args = []) {
  return args.map((value) => {
    if (value === undefined) return null;
    if (typeof value === "boolean") return value ? 1 : 0;
    return value;
  });
}

function normalizeValue(value) {
  if (typeof value === "bigint") {
    return Number.isSafeInteger(Number(value)) ? Number(value) : value.toString();
  }
  return value ?? null;
}

function rowsOf(resultSet) {
  const { columns = [], rows = [] } = resultSet;
  return rows.map((row) => {
    const out = {};
    for (let index = 0; index < columns.length; index += 1) {
      out[columns[index]] = normalizeValue(row[index]);
    }
    return out;
  });
}

/**
 * Creates an async database handle backed by libSQL.
 * @param {{ url: string, authToken?: string }} options
 */
export function createLibsqlDb({ url, authToken }) {
  const client = createClient({ url, authToken: authToken || undefined });

  return {
    __async: true,
    kind: "libsql",
    url,
    client,

    async all(sql, params = []) {
      const result = await client.execute({ sql, args: normalizeArgs(params) });
      return rowsOf(result);
    },

    async get(sql, params = []) {
      const result = await client.execute({ sql, args: normalizeArgs(params) });
      return rowsOf(result)[0] ?? null;
    },

    async run(sql, params = []) {
      const result = await client.execute({ sql, args: normalizeArgs(params) });
      return {
        changes: Number(result.rowsAffected ?? 0),
        lastInsertRowid: Number(result.lastInsertRowid ?? 0),
      };
    },

    async exec(sql) {
      await client.executeMultiple(sql);
    },

    /** Runs statements atomically (one write transaction) in a single request. */
    async batch(statements, mode = "write") {
      await client.batch(
        statements.map((statement) => ({
          sql: statement.sql,
          args: normalizeArgs(statement.args ?? []),
        })),
        mode
      );
    },

    async close() {
      client.close();
    },
  };
}
