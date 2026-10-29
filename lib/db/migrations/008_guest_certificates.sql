-- Certificates issued to people without an account (models/GuestCertificate.js).
--
-- The record's own id doubles as the certificate `certificationId`/`jobId`, so
-- /verify/<id> resolves it with no special-casing — which is also why ids must
-- keep the ObjectId shape (see lib/db/ids.js).
--
-- `certificateNumber` is unique but only set after the microservice returns it,
-- so its index is partial: the exact equivalent of mongoose's `sparse: true`,
-- with the same "missing, not null" semantics the parity tests caught on
-- IndicatorUsage.
CREATE TABLE IF NOT EXISTS "guestcertificates" (
  "id" TEXT PRIMARY KEY NOT NULL,
  "certificateNumber" TEXT,
  "fullName" TEXT NOT NULL,
  "nationalId" TEXT NOT NULL,
  "gender" TEXT NOT NULL CHECK ("gender" IN ('Male', 'Female')),
  "course" TEXT NOT NULL,
  "issuedBy" TEXT NOT NULL,
  "jobId" TEXT,
  "fileId" TEXT,
  "certificateStatus" TEXT NOT NULL DEFAULT 'pending'
    CHECK ("certificateStatus" IN ('pending', 'processing', 'completed', 'failed')),
  "issuedAt" TEXT,
  "certificateUrl" TEXT,
  "createdAt" INTEGER,
  "updatedAt" INTEGER,
  "__v" INTEGER NOT NULL DEFAULT 0
);

CREATE UNIQUE INDEX IF NOT EXISTS "guestcertificates_certificateNumber"
  ON "guestcertificates" ("certificateNumber")
  WHERE "certificateNumber" IS NOT NULL;
CREATE INDEX IF NOT EXISTS "guestcertificates_nationalId_course"
  ON "guestcertificates" ("nationalId", "course");
CREATE INDEX IF NOT EXISTS "guestcertificates_course_status"
  ON "guestcertificates" ("course", "certificateStatus");
CREATE INDEX IF NOT EXISTS "guestcertificates_jobId" ON "guestcertificates" ("jobId");
CREATE INDEX IF NOT EXISTS "guestcertificates_createdAt"
  ON "guestcertificates" ("createdAt" DESC);
