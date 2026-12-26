// Routes call this before touching a repository. On this branch the database
// is always SQLite (local file or Turso), opened lazily by
// lib/db/sqlite-client.js, so there is nothing to connect here.

async function dbConnect() {
  return null;
}

export default dbConnect;

/** Kept for standalone scripts that call it on shutdown. */
export async function disconnectDb() {}
