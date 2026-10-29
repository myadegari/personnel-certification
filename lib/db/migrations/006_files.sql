-- Uploaded files (models/File.js): signatures, stamps, media and the render
-- snapshots the Python service reads from the same database.
--
-- `metadata` is Mixed and is queried by nested path (`metadata.job_id`), so it
-- stays JSON text and the repository compiles those filters to json_extract.
--
-- Deviation from Mongo, deliberate: models/File.js declares a UNIQUE index on
-- (metadata.job_id, bucket). SQLite can express that as an expression index,
-- but a violation would then report an index name instead of columns, and the
-- error adapter (which synthesizes mongoose's `keyValue`) needs the columns.
-- The constraint is therefore not enforced here; scripts/dedupe-certificate-files.js
-- is the repair path, and Mongo still enforces it for the rows it holds.
CREATE TABLE IF NOT EXISTS "files" (
  "id" TEXT PRIMARY KEY NOT NULL,
  "userId" TEXT NOT NULL,
  "courseId" TEXT,
  "bucket" TEXT NOT NULL
    CHECK ("bucket" IN ('signature', 'stamp', 'certificate', 'media')),
  "objectName" TEXT NOT NULL,
  "originalName" TEXT NOT NULL,
  "title" TEXT NOT NULL DEFAULT '',
  "alt" TEXT NOT NULL DEFAULT '',
  "mimeType" TEXT NOT NULL,
  "size" INTEGER NOT NULL,
  "presignedUrl" TEXT NOT NULL,
  "expiresAt" INTEGER NOT NULL,
  "uploadedAt" INTEGER,
  "metadata" TEXT NOT NULL DEFAULT '{}',
  "createdAt" INTEGER,
  "updatedAt" INTEGER,
  "__v" INTEGER NOT NULL DEFAULT 0
);

-- Admin media list pages by bucket + recency; upload dedupe looks up
-- objectName; the verify endpoint resolves metadata.job_id.
CREATE INDEX IF NOT EXISTS "files_bucket_createdAt" ON "files" ("bucket", "createdAt" DESC);
CREATE INDEX IF NOT EXISTS "files_objectName" ON "files" ("objectName");
CREATE INDEX IF NOT EXISTS "files_job_id" ON "files" (json_extract("metadata", '$.job_id'));
CREATE INDEX IF NOT EXISTS "files_userId" ON "files" ("userId");
