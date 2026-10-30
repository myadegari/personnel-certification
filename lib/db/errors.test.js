import { describe, test, expect } from "bun:test";

import { translateSqliteError } from "@/lib/db/errors";

// The repository boundary synthesizes mongoose's duplicate-key shape, because
// ten routes branch on `err.code === 11000`. The two SQLite drivers report the
// same violation differently, so both shapes are pinned here.
describe("translateSqliteError", () => {
  test("translates bun:sqlite's SQLITE_CONSTRAINT_UNIQUE", () => {
    const error = Object.assign(new Error("UNIQUE constraint failed: users.email"), {
      code: "SQLITE_CONSTRAINT_UNIQUE",
      errno: 2067,
    });

    const translated = translateSqliteError(error, { email: "a@example.test" });

    expect(translated.code).toBe(11000);
    expect(translated.name).toBe("MongoServerError");
    expect(translated.keyValue).toEqual({ email: "a@example.test" });
  });

  test("translates node:sqlite's ERR_SQLITE_ERROR", () => {
    // Exactly what node:sqlite throws inside the Next server process.
    const error = Object.assign(new Error("UNIQUE constraint failed: users.personnelNumber"), {
      code: "ERR_SQLITE_ERROR",
      errcode: 2067,
      errstr: "constraint failed",
    });

    const translated = translateSqliteError(error, { personnelNumber: "9001" });

    expect(translated.code).toBe(11000);
    expect(translated.keyValue).toEqual({ personnelNumber: "9001" });
  });

  test("keeps a compound unique index's keyValue values typed", () => {
    const error = Object.assign(new Error("UNIQUE constraint failed: indicators.pattern, indicators.number"), {
      code: "SQLITE_CONSTRAINT_UNIQUE",
    });

    const translated = translateSqliteError(error, { pattern: "C-1", number: 3 });

    expect(translated.keyValue).toEqual({ pattern: "C-1", number: 3 });
  });

  test("leaves unrelated errors untouched", () => {
    const notNull = Object.assign(new Error("NOT NULL constraint failed: users.email"), {
      code: "ERR_SQLITE_ERROR",
      errcode: 1299,
    });
    const validation = new Error("validation failed");

    expect(translateSqliteError(notNull)).toBe(notNull);
    expect(translateSqliteError(validation)).toBe(validation);
  });
});