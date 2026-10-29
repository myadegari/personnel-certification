// The filter compiler behind the SQLite repositories (docs §6).
//
// It understands exactly what the application actually asks for — no more —
// and throws on anything else, so an unsupported query fails at the repository
// boundary instead of silently returning the wrong rows.
//
//   compileFilter(spec, { course: id, status: "APPROVED" })
//   -> { sql: '("course" = ? AND "status" = ?)', params: [id, "APPROVED"] }

import { columnFor, encodeValue } from "./model-schema.js";

/** Escapes a LIKE pattern's own wildcards when they came from a literal. */
function likeEscape(value) {
  return String(value).replace(/[\\%_]/g, (char) => `\\${char}`);
}

/**
 * Turns an already-escaped regex source into a LIKE pattern. The call sites
 * pass `escapeRegex(input)`, so a literal `.` arrives as `\.`; LIKE has no such
 * escaping, so the backslashes are removed here and `%`/`_` re-escaped.
 * Leading `^` / trailing `$` still anchor, because Mongo honours them.
 */
export function regexToLike(source) {
  let value = String(source ?? "");
  let anchoredStart = false;
  let anchoredEnd = false;

  if (value.startsWith("^")) {
    anchoredStart = true;
    value = value.slice(1);
  }
  // A trailing `$` is an anchor only when it is not escaped.
  if (/(^|[^\\])\$$/.test(value)) {
    anchoredEnd = true;
    value = value.slice(0, -1);
  }

  let out = "";
  for (let index = 0; index < value.length; index += 1) {
    const char = value[index];
    if (char === "\\" && index + 1 < value.length) {
      const next = value[index + 1];
      out += next === "%" || next === "_" ? `\\${next}` : next;
      index += 1;
    } else if (char === "%" || char === "_") {
      out += `\\${char}`;
    } else {
      out += char;
    }
  }

  return `${anchoredStart ? "" : "%"}${out}${anchoredEnd ? "" : "%"}`;
}

/** SQL expression for a field, including JSON paths like metadata.job_id. */
function expression(spec, field) {
  const column = columnFor(spec, field);
  if (!column) {
    throw new Error(`[db] ${spec.name}: unsupported query field "${field}"`);
  }

  if (column.nested) {
    const path = `$.${column.nested}`;
    return { sql: `json_extract("${column.column}", '${path}')`, column };
  }

  return { sql: `"${column.column}"`, column };
}

function encodeFor(column, value) {
  if (value === null || value === undefined) return null;
  if (column.nested) {
    // Nested JSON values are compared after extraction, so keep their type.
    if (value instanceof Date) return value.getTime();
    if (typeof value === "boolean") return value ? 1 : 0;
    return value;
  }
  return encodeValue(column.kind, value);
}

function compileValue(spec, field, condition) {
  const { sql, column } = expression(spec, field);

  // A bare value (or null) means equality.
  if (condition === null || condition === undefined || typeof condition !== "object" || condition instanceof Date || Array.isArray(condition)) {
    if (condition === null) return { sql: `${sql} IS NULL`, params: [] };
    if (Array.isArray(condition)) {
      return compileValue(spec, field, { $in: condition });
    }
    return { sql: `${sql} = ?`, params: [encodeFor(column, condition)] };
  }

  const clauses = [];
  const params = [];

  if (condition instanceof RegExp) {
    return compileValue(spec, field, { $regex: condition.source, $options: condition.flags });
  }

  for (const [operator, raw] of Object.entries(condition)) {
    switch (operator) {
      case "$eq":
        clauses.push(raw === null ? `${sql} IS NULL` : `${sql} = ?`);
        if (raw !== null) params.push(encodeFor(column, raw));
        break;

      case "$ne":
        // Mongo's $ne also matches documents where the field is missing, so the
        // SQL side must include NULLs explicitly (SQL `<>` never matches them).
        clauses.push(
          raw === null ? `${sql} IS NOT NULL` : `(${sql} IS NULL OR ${sql} <> ?)`
        );
        if (raw !== null) params.push(encodeFor(column, raw));
        break;

      case "$gt":
      case "$gte":
      case "$lt":
      case "$lte": {
        const sqlOperator = { $gt: ">", $gte: ">=", $lt: "<", $lte: "<=" }[operator];
        clauses.push(`${sql} ${sqlOperator} ?`);
        params.push(encodeFor(column, raw));
        break;
      }

      case "$in":
      case "$nin": {
        const values = [...(raw ?? [])];
        const hasNull = values.some((value) => value === null || value === undefined);
        const encoded = values
          .filter((value) => value !== null && value !== undefined)
          .map((value) => encodeFor(column, value));

        const inSql = encoded.length
          ? `${sql} ${operator === "$in" ? "IN" : "NOT IN"} (${encoded.map(() => "?").join(", ")})`
          : operator === "$in"
            ? "0 = 1"
            : "1 = 1";

        params.push(...encoded);

        if (operator === "$in") {
          // $in with null matches missing/null fields too.
          clauses.push(hasNull ? `(${inSql} OR ${sql} IS NULL)` : inSql);
        } else if (hasNull) {
          // $nin: [null, ...] excludes nulls *and* missing fields.
          clauses.push(`(${inSql} AND ${sql} IS NOT NULL)`);
        } else {
          // $nin without null matches missing fields, exactly like $ne.
          clauses.push(`(${inSql} OR ${sql} IS NULL)`);
        }
        break;
      }

      case "$exists":
        clauses.push(raw ? `${sql} IS NOT NULL` : `${sql} IS NULL`);
        break;

      case "$not": {
        // Used by the media library: { mimeType: { $not: /^image\// } }.
        const inner = compileValue(spec, field, raw);
        clauses.push(`NOT (${inner.sql})`);
        params.push(...inner.params);
        break;
      }

      case "$regex": {
        const pattern = regexToLike(typeof raw === "string" ? raw : raw?.source);
        clauses.push(`LOWER(${sql}) LIKE LOWER(?) ESCAPE '\\'`);
        params.push(pattern);
        break;
      }

      case "$options":
        // Handled together with $regex; a standalone $options is invalid.
        break;

      case "$size":
      case "$elemMatch":
        throw new Error(
          `[db] ${spec.name}.${field}: "${operator}" is not supported (nothing in the app uses it)`
        );

      default:
        throw new Error(`[db] ${spec.name}.${field}: unsupported operator "${operator}"`);
    }
  }

  if (clauses.length === 0) return { sql: "1 = 1", params: [] };
  return {
    sql: clauses.length === 1 ? clauses[0] : `(${clauses.join(" AND ")})`,
    params,
  };
}

/**
 * Compiles a mongoose-style filter to a WHERE fragment.
 * @param {object} spec from describeModel()
 * @param {object} [filter]
 * @returns {{ sql: string, params: unknown[] }}
 */
export function compileFilter(spec, filter = {}) {
  const clauses = [];
  const params = [];

  for (const [field, condition] of Object.entries(filter ?? {})) {
    if (field === "$or" || field === "$and") {
      const parts = (condition ?? []).map((entry) => compileFilter(spec, entry));
      if (parts.length === 0) {
        clauses.push(field === "$or" ? "0 = 1" : "1 = 1");
        continue;
      }
      const joiner = field === "$or" ? " OR " : " AND ";
      clauses.push(`(${parts.map((part) => part.sql).join(joiner)})`);
      for (const part of parts) params.push(...part.params);
      continue;
    }

    if (field === "$nor") {
      const parts = (condition ?? []).map((entry) => compileFilter(spec, entry));
      clauses.push(`NOT (${parts.map((part) => part.sql).join(" OR ") || "0 = 1"})`);
      for (const part of parts) params.push(...part.params);
      continue;
    }

    if (field.startsWith("$")) {
      throw new Error(`[db] ${spec.name}: unsupported top-level operator "${field}"`);
    }

    const compiled = compileValue(spec, field, condition);
    clauses.push(compiled.sql);
    params.push(...compiled.params);
  }

  return {
    sql: clauses.length === 0 ? "1 = 1" : clauses.join(" AND "),
    params,
  };
}

/**
 * `{ createdAt: -1, name: 1 }` -> `"createdAt" DESC, "name" ASC`.
 * Mongo also accepts a string or a [field, direction] pair; both appear here.
 */
export function compileSort(spec, sort) {
  if (!sort) return "";

  let entries = [];
  if (typeof sort === "string") {
    entries = sort
      .split(/\s+/)
      .filter(Boolean)
      .map((field) => [field.replace(/^-/, ""), field.startsWith("-") ? -1 : 1]);
  } else if (Array.isArray(sort)) {
    entries = sort;
  } else {
    entries = Object.entries(sort);
  }

  if (entries.length === 0) return "";

  const compiled = entries.map(([field, direction]) => {
    const { sql } = expression(spec, field);
    return `${sql} ${Number(direction) < 0 ? "DESC" : "ASC"}`;
  });

  return ` ORDER BY ${compiled.join(", ")}`;
}

/**
 * `"firstName lastName"` / `{ firstName: 1 }` -> Set(fields), or null for all.
 */
export function parseSelect(spec, select) {
  if (!select) return null;

  const fields = new Set();
  if (typeof select === "string") {
    for (const field of select.split(/\s+/).filter(Boolean)) {
      fields.add(field.startsWith("-") ? field.slice(1) : field);
    }
  } else {
    for (const [field, included] of Object.entries(select)) {
      if (included) fields.add(field);
    }
  }

  for (const field of fields) {
    if (!columnFor(spec, field)) {
      throw new Error(`[db] ${spec.name}: select references unknown field "${field}"`);
    }
  }

  // mongoose always includes _id unless it is explicitly excluded.
  fields.add("_id");
  return fields;
}

/**
 * Translates a mongoose update document into column writes.
 * Supports plain patches, `$set`, `$unset` and `$inc` — the only update forms
 * this application uses (verified by grep, not assumed).
 *
 * @returns {{ sets: Array<[string, unknown, object]>, incs: Array<[string, number, object]> }}
 */
export function compilePatch(spec, update) {
  const sets = [];
  const incs = [];

  const assign = (field, value) => {
    const column = columnFor(spec, field);
    if (!column) {
      throw new Error(`[db] ${spec.name}: update references unknown field "${field}"`);
    }
    sets.push([column.column, encodeFor(column, value), column]);
  };

  let touched = false;

  for (const [key, value] of Object.entries(update ?? {})) {
    if (key === "$set") {
      touched = true;
      for (const [field, entry] of Object.entries(value ?? {})) assign(field, entry);
    } else if (key === "$unset") {
      touched = true;
      for (const field of Object.keys(value ?? {})) assign(field, null);
    } else if (key === "$inc") {
      touched = true;
      for (const [field, entry] of Object.entries(value ?? {})) {
        const column = columnFor(spec, field);
        if (!column) {
          throw new Error(`[db] ${spec.name}: $inc references unknown field "${field}"`);
        }
        incs.push([column.column, Number(entry), column]);
      }
    } else if (key.startsWith("$")) {
      throw new Error(`[db] ${spec.name}: unsupported update operator "${key}"`);
    } else {
      touched = true;
      assign(key, value);
    }
  }

  if (!touched && incs.length === 0) {
    throw new Error(`[db] ${spec.name}: empty update document`);
  }

  return { sets, incs };
}
