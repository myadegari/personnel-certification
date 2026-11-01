import mongoose from "mongoose";
import dbConnect from "@/lib/dbConnect";
import { getSqlite } from "./sqlite-client";
import { allSqlite } from "./repositories/registry";

/**
 * Reads a durable certificate-job status written by the Python worker.
 *
 * On a Mongo deployment that is the `job_statuses` collection it always used;
 * with `SQLITE_MODELS=*` it is the `job_statuses` table the worker writes into
 * the same file (docs/sqlite-migration.md §10). Returns null when unknown.
 *
 * @param {string} jobId
 * @returns {Promise<{job_id: string, status: string, [key: string]: unknown} | null>}
 */
export async function findJobStatus(jobId) {
  if (!jobId) return null;

  if (allSqlite()) {
    const db = await getSqlite();
    const row = db
      .prepare("SELECT job_id, status, payload FROM job_statuses WHERE job_id = ?")
      .get(String(jobId));
    if (!row) return null;
    let payload = {};
    try {
      payload = JSON.parse(row.payload || "{}");
    } catch {
      payload = {};
    }
    return { ...payload, job_id: row.job_id, status: row.status };
  }

  await dbConnect();
  return mongoose.connection.collection("job_statuses").findOne({ job_id: jobId });
}
