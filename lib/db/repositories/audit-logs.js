// AuditLog repository — append-only trail, newest-first reads.
//
// Entries older than 90 days are removed by `purgeOlderThan(days)` using the
// createdAt index.

import AuditLog from "@/models/AuditLog";
import { defineRepository } from "@/lib/db/repository";

const auditLogs = defineRepository({ model: AuditLog, table: "auditlogs" });

export const RETENTION_DAYS = 90;

export const mongoAuditLogs = auditLogs.mongo;
export const sqliteAuditLogs = auditLogs.sqlite;

/**
 * Deletes entries older than the retention window.
 * @param {number} [days]
 * @param {object} [repository] implementation override (parity tests bind one)
 * @returns {Promise<number>} rows deleted
 */
export async function purgeOlderThan(days = RETENTION_DAYS, repository = null) {
  const cutoff = Date.now() - days * 24 * 3600 * 1000;
  return (repository ?? (await auditLogs.current())).deleteMany({
    createdAt: { $lt: new Date(cutoff) },
  });
}

export async function auditLogsRepository() {
  return auditLogs.current();
}
