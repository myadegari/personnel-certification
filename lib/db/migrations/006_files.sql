-- Uploaded files (models/File.js): signatures, stamps and media.
--
-- `metadata` is Mixed and is queried by nested path (`metadata.job_id`), so it
-- stays JSON text and the repository compiles those filters to json_extract.
--
-- The unique index on (metadata.job_id, bucket) is not enforced here: a
-- violation would report an index name instead of columns, and the error
-- adapter needs the columns.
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
