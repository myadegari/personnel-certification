import mongoose from "mongoose";
import { allSqlite } from "./db/repositories/registry";

let cached = global.mongoose;

if (!cached) {
  cached = global.mongoose = { conn: null, promise: null };
}

// Routes call this before touching a repository. On a SQLite deployment
// (`SQLITE_MODELS=*`) there is nothing to connect to: the file is opened by
// lib/db/sqlite-client.js on first use, so this is a no-op. Keeping the call
// sites untouched is what let the per-model cutover ship without editing 60
// routes (docs/sqlite-migration.md §5).
async function dbConnect() {
  if (allSqlite()) {
    return null;
  }

  if (cached.conn) {
    return cached.conn;
  }

  const MONGODB_URL = process.env.MONGODB_URL;
  if (!MONGODB_URL) {
    throw new Error(
      "Please define the MONGODB_URL environment variable inside .env.local (or set SQLITE_MODELS=* to run on SQLite)"
    );
  }

  if (!cached.promise) {
    const opts = {
      bufferCommands: false,
    };

    cached.promise = mongoose.connect(MONGODB_URL, opts).then((mongoose) => {
      return mongoose;
    });
  }
  cached.conn = await cached.promise;
  return cached.conn;
}

export default dbConnect;

/** Closes the Mongo connection if one was opened (standalone scripts only). */
export async function disconnectDb() {
  if (cached.conn || cached.promise) {
    await mongoose.disconnect();
    cached.conn = null;
    cached.promise = null;
  }
}
