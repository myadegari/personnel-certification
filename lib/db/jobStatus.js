import { getSqlite } from "./sqlite-client";
import { get as dbGet } from "./exec";

/**
 * Reads a certificate-job status row from the `job_statuses` table (legacy
 * records only; the demo serves pre-rendered certificates). Returns null when
 * unknown.
 *
 * @param {string} jobId
 * @returns {Promise<{job_id: string, status: string, [key: string]: unknown} | null>}
 */
export async function findJobStatus(jobId) {
  if (!jobId) return null;

  const db = await getSqlite();
  const row = await dbGet(
    db,
    "SELECT job_id, status, payload FROM job_statuses WHERE job_id = ?",
    String(jobId)
  );
  if (!row) return null;
  let payload = {};
  try {
    payload = JSON.parse(row.payload || "{}");
  } catch {
    payload = {};
  }
  return { ...payload, job_id: row.job_id, status: row.status };
}
