// User repository — the last model in the phase plan, but needed early: Course
// and Enrollment hydrate their signatory/user refs through it.
//
// `asUser()` returns the mongoose document shape callers already expect. The
// password hash is part of the document (the credentials provider reads it),
// so it is never stripped here — hydration projects only the fields it was
// asked for.

import User from "@/models/User";
import { defineRepository } from "@/lib/db/repository";

const users = defineRepository({ model: User, table: "users" });

export const mongoUsers = users.mongo;
export const sqliteUsers = users.sqlite;

/** Repository row -> mongoose-document-like shape. */
export function asUser(row) {
  if (!row) return null;
  const { id, ...rest } = row;
  return { _id: row.id ?? id, ...rest };
}

/**
 * Repository row -> the shape a response may carry. The password hash is part
 * of the document (the credentials provider reads it), so every route that
 * serialises a user strips it here rather than relying on a `select`:
 * SQLite's projection is inclusion-only, and both stores must answer alike.
 */
export function withoutPassword(row) {
  if (!row) return null;
  const { password, ...rest } = row;
  return rest;
}

/** Profile payload: also hides the reset-token columns the old select hid. */
export function asProfile(row) {
  const safe = withoutPassword(row);
  if (!safe) return null;
  delete safe.resetPasswordToken;
  delete safe.resetPasswordExpires;
  return safe;
}

export async function usersRepository() {
  return users.current();
}
