-- Organizing units (models/Deputy.js).
--
-- `number` is embedded in every certificate number ([year][deputy][course][issue]),
-- so it is unique and effectively immutable. `units` is a plain string list and
-- is stored as JSON text: nothing filters into it (no $elemMatch anywhere in the
-- app), so a join table would be premature.
CREATE TABLE IF NOT EXISTS "deputies" (
  "id" TEXT PRIMARY KEY NOT NULL,
  "name" TEXT NOT NULL,
  "number" INTEGER,
  "units" TEXT NOT NULL DEFAULT '[]',
  "createdAt" INTEGER,
  "updatedAt" INTEGER
);

-- Mongo's unique index on `number` is not sparse, but the field is always
-- assigned in practice; the partial index keeps room for a legacy row without
-- a number instead of failing the migration on it.
CREATE UNIQUE INDEX IF NOT EXISTS "deputies_number"
  ON "deputies" ("number")
  WHERE "number" IS NOT NULL;
