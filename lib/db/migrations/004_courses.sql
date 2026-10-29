-- Courses (models/Course.js).
--
-- `courseCode` is the natural key the Excel importer dedupes on, so it is
-- UNIQUE (the 11000 adapter makes its violation look like mongoose's).
-- Ref columns (deputy, signatory*, unitStamp*) are plain TEXT ids: joins are
-- application-level hydration, never SQL.
CREATE TABLE IF NOT EXISTS "courses" (
  "id" TEXT PRIMARY KEY NOT NULL,
  "courseCode" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "date" INTEGER NOT NULL,
  "enrollmentDeadline" INTEGER,
  "enrollmentLimit" INTEGER,
  "duration" INTEGER NOT NULL,
  "organizingUnit" TEXT NOT NULL DEFAULT '',
  "organizingUnits" TEXT NOT NULL DEFAULT '[]',
  "organizingUnit2" TEXT NOT NULL DEFAULT '',
  "organizingUnits2" TEXT NOT NULL DEFAULT '[]',
  "deputy" TEXT,
  "courseSeq" INTEGER,
  "courseSeqDeputy" TEXT,
  "visibility" TEXT NOT NULL DEFAULT 'PUBLIC'
    CHECK ("visibility" IN ('PUBLIC', 'DEPUTY')),
  "signatory" TEXT,
  "unitStamp" TEXT,
  "signatory2" TEXT,
  "unitStamp2" TEXT,
  "createdAt" INTEGER,
  "updatedAt" INTEGER,
  "__v" INTEGER NOT NULL DEFAULT 0
);

CREATE UNIQUE INDEX IF NOT EXISTS "courses_courseCode" ON "courses" ("courseCode");
-- Catalog + admin list recency, and the signatory-scoped lookups
-- ({ $or: [{ signatory: me }, { signatory2: me }] }).
CREATE INDEX IF NOT EXISTS "courses_date" ON "courses" ("date" DESC);
CREATE INDEX IF NOT EXISTS "courses_createdAt" ON "courses" ("createdAt" DESC);
CREATE INDEX IF NOT EXISTS "courses_signatory" ON "courses" ("signatory");
CREATE INDEX IF NOT EXISTS "courses_signatory2" ON "courses" ("signatory2");
CREATE INDEX IF NOT EXISTS "courses_deputy" ON "courses" ("deputy");
