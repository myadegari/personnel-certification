-- Enrollments (models/Enrollment.js): the table every dashboard counts.
--
-- (user, course) is UNIQUE — the duplicate-enrollment guard relies on E11000.
-- `metadata.courseStatus` is the soft-delete marker written when a course is
-- deleted; reads filter on it through a JSON path (LIVE_ENROLLMENT_FILTER), and
-- the repository compiles that to json_extract.
CREATE TABLE IF NOT EXISTS "enrollments" (
  "id" TEXT PRIMARY KEY NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'PENDING'
    CHECK ("status" IN ('PENDING', 'APPROVED', 'REJECTED')),
  "user" TEXT NOT NULL,
  "course" TEXT NOT NULL,
  "certificateUniqueId" TEXT,
  "certificateUrl" TEXT,
  "issuedAt" TEXT,
  "jobId" TEXT,
  "certificateStatus" TEXT
    CHECK ("certificateStatus" IS NULL
      OR "certificateStatus" IN ('pending', 'processing', 'completed', 'failed')),
  "certificateFileId" TEXT,
  "metadata" TEXT NOT NULL DEFAULT '{}',
  "createdAt" INTEGER,
  "updatedAt" INTEGER,
  "__v" INTEGER NOT NULL DEFAULT 0
);

CREATE UNIQUE INDEX IF NOT EXISTS "enrollments_user_course"
  ON "enrollments" ("user", "course");
CREATE INDEX IF NOT EXISTS "enrollments_jobId" ON "enrollments" ("jobId");
CREATE INDEX IF NOT EXISTS "enrollments_course_status" ON "enrollments" ("course", "status");
CREATE INDEX IF NOT EXISTS "enrollments_user_status" ON "enrollments" ("user", "status");
CREATE INDEX IF NOT EXISTS "enrollments_certificateStatus" ON "enrollments" ("certificateStatus");
CREATE INDEX IF NOT EXISTS "enrollments_createdAt" ON "enrollments" ("createdAt" DESC);
