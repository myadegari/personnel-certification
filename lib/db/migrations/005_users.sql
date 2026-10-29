-- Users (models/User.js).
--
-- Three natural-key uniques (personnelNumber, nationalId, email) are what the
-- registration and import paths branch on via `err.code === 11000`.
-- `role`, `status` and the gender enum are CHECKed so a bad write fails the same
-- way mongoose validation would.
--
-- The schema's TTL indexes (pending users older than a week) have no SQLite
-- equivalent; docs §9 Phase 12 replaces them with a cleanup script.
CREATE TABLE IF NOT EXISTS "users" (
  "id" TEXT PRIMARY KEY NOT NULL,
  "personnelNumber" TEXT NOT NULL,
  "nationalId" TEXT NOT NULL,
  "firstName" TEXT NOT NULL,
  "lastName" TEXT NOT NULL,
  "gender" TEXT NOT NULL CHECK ("gender" IN ('Male', 'Female')),
  "email" TEXT NOT NULL,
  "password" TEXT NOT NULL,
  "signatureImage" TEXT,
  "deputy" TEXT,
  "headedDeputy" TEXT,
  "role" TEXT NOT NULL DEFAULT 'USER'
    CHECK ("role" IN ('USER', 'DEPUTY_HEAD', 'ADMIN', 'SUPERADMIN')),
  "status" TEXT NOT NULL DEFAULT 'PENDING'
    CHECK ("status" IN ('PENDING', 'NEED_TO_VERIFY', 'VERIFIED', 'REJECTED')),
  "otp" TEXT,
  "otpExpires" INTEGER,
  "resetPasswordToken" TEXT,
  "resetPasswordExpires" INTEGER,
  "passwordResetRequested" INTEGER NOT NULL DEFAULT 0,
  "passwordResetRequestedAt" INTEGER,
  "mustChangePassword" INTEGER NOT NULL DEFAULT 0,
  "createdAt" INTEGER,
  "updatedAt" INTEGER,
  "__v" INTEGER NOT NULL DEFAULT 0
);

CREATE UNIQUE INDEX IF NOT EXISTS "users_personnelNumber" ON "users" ("personnelNumber");
CREATE UNIQUE INDEX IF NOT EXISTS "users_nationalId" ON "users" ("nationalId");
CREATE UNIQUE INDEX IF NOT EXISTS "users_email" ON "users" ("email");
CREATE INDEX IF NOT EXISTS "users_role" ON "users" ("role");
CREATE INDEX IF NOT EXISTS "users_status" ON "users" ("status");
CREATE INDEX IF NOT EXISTS "users_deputy" ON "users" ("deputy");
CREATE INDEX IF NOT EXISTS "users_headedDeputy" ON "users" ("headedDeputy");
CREATE INDEX IF NOT EXISTS "users_createdAt" ON "users" ("createdAt" DESC);
CREATE INDEX IF NOT EXISTS "users_resetPasswordToken" ON "users" ("resetPasswordToken")
  WHERE "resetPasswordToken" IS NOT NULL;
CREATE INDEX IF NOT EXISTS "users_passwordResetRequested" ON "users" ("passwordResetRequested");
