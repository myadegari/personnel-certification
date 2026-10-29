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

export async function usersRepository() {
  return users.current();
}
