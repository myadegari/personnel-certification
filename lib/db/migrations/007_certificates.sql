-- Issued certificates (models/Certificate.js).
--
-- Append-only: the render-data snapshot is written once at issuance and read
-- by /verify and the download path. `certificationId` is the public key the QR
-- points at, so it is UNIQUE (the 11000 adapter keeps the route behaviour).
CREATE TABLE IF NOT EXISTS "certificates" (
  "id" TEXT PRIMARY KEY NOT NULL,
  "certificationId" TEXT NOT NULL,
  "kind" TEXT NOT NULL CHECK ("kind" IN ('enrollment', 'guest')),
  "certificateNumber" TEXT NOT NULL,
  "issuedAt" TEXT NOT NULL,
  "data" TEXT NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'issued' CHECK ("status" IN ('issued')),
  "createdAt" INTEGER,
  "updatedAt" INTEGER,
  "__v" INTEGER NOT NULL DEFAULT 0
);

CREATE UNIQUE INDEX IF NOT EXISTS "certificates_certificationId"
  ON "certificates" ("certificationId");
CREATE INDEX IF NOT EXISTS "certificates_certificateNumber"
  ON "certificates" ("certificateNumber");
CREATE INDEX IF NOT EXISTS "certificates_createdAt" ON "certificates" ("createdAt" DESC);
