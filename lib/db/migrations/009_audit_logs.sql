-- Audit trail (models/AuditLog.js). Append-only, newest-first reads.
--
-- Mongo expires entries after 90 days with a TTL index; SQLite has no TTL, so
-- the same window is applied by a retention delete (scripts/, Phase 12) using
-- the createdAt index below.
CREATE TABLE IF NOT EXISTS "auditlogs" (
  "id" TEXT PRIMARY KEY NOT NULL,
  "actorId" TEXT,
  "actorName" TEXT,
  "actorRole" TEXT,
  "action" TEXT NOT NULL,
  "resourceType" TEXT,
  "resourceId" TEXT,
  "metadata" TEXT NOT NULL DEFAULT '{}',
  "ip" TEXT,
  "userAgent" TEXT,
  "createdAt" INTEGER,
  "updatedAt" INTEGER,
  "__v" INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS "auditlogs_createdAt" ON "auditlogs" ("createdAt" DESC);
CREATE INDEX IF NOT EXISTS "auditlogs_actor_createdAt" ON "auditlogs" ("actorId", "createdAt" DESC);
CREATE INDEX IF NOT EXISTS "auditlogs_action_createdAt" ON "auditlogs" ("action", "createdAt" DESC);
CREATE INDEX IF NOT EXISTS "auditlogs_resource" ON "auditlogs" ("resourceType", "resourceId");
