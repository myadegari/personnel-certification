-- Sequence counters (models/Indicator.js).
--
-- `pattern` is the unique counter key ('CERT-D01', 'CERT-Y1405-D01'); lastNumber
-- starts at 1 for reserved counters (the schema default of 999 is only a
-- placeholder for documents nobody reserved yet).
CREATE TABLE IF NOT EXISTS "indicators" (
  "id" TEXT PRIMARY KEY NOT NULL,
  "pattern" TEXT NOT NULL UNIQUE,
  "lastNumber" INTEGER NOT NULL DEFAULT 999,
  "createdAt" INTEGER,
  "updatedAt" INTEGER
);
