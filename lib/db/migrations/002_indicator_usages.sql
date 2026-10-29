-- Sequence-consumption ledger (models/IndicatorUsage.js): which number from
-- which counter was burned by which certificate.
--
-- The two unique indexes are load-bearing, not decoration:
--   * (indicator, number) must never repeat — a duplicate would mean two
--     certificates sharing a number.
--   * enrollment must be unique *where present* — one certificate per
--     enrollment — while guest certificates (enrollment NULL) freely coexist.
--     SQLite's partial index is the equivalent of mongoose's `sparse: true`.
CREATE TABLE IF NOT EXISTS "indicatorusages" (
  "id" TEXT PRIMARY KEY NOT NULL,
  "indicator" TEXT NOT NULL,
  "number" INTEGER NOT NULL,
  "enrollment" TEXT,
  "guestCertificate" TEXT,
  "fullCertificateId" TEXT NOT NULL,
  "createdAt" INTEGER,
  "updatedAt" INTEGER
);

CREATE UNIQUE INDEX IF NOT EXISTS "indicatorusages_indicator_number"
  ON "indicatorusages" ("indicator", "number");

CREATE UNIQUE INDEX IF NOT EXISTS "indicatorusages_enrollment"
  ON "indicatorusages" ("enrollment")
  WHERE "enrollment" IS NOT NULL;
