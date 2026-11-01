-- Durable certificate-job statuses (docs/sqlite-migration.md §10).
--
-- Written by the Python worker (`core/storage.py`) and read by the app's
-- legacy enrollment-status fallback. The async pipeline is dormant in the demo,
-- but the table exists on both deployments so a worker can be attached without
-- a schema change.
--
-- `status` is duplicated out of `payload` because the app's fallback only
-- orders by it; everything else the worker reports stays opaque JSON.
CREATE TABLE IF NOT EXISTS "job_statuses" (
  "job_id" TEXT PRIMARY KEY NOT NULL,
  "status" TEXT NOT NULL,
  "payload" TEXT NOT NULL DEFAULT '{}',
  "createdAt" INTEGER,
  "updatedAt" INTEGER
);

CREATE INDEX IF NOT EXISTS "job_statuses_status" ON "job_statuses" ("status");
