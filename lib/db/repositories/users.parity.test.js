import { describe, test, expect } from "bun:test";

import User from "@/models/User";
import {
  asProfile,
  mongoUsers,
  sqliteUsers,
  withoutPassword,
} from "@/lib/db/repositories/users";
import {
  assertParity,
  loadFixture,
  paritySkipReason,
  withBothBackends,
  withParityMongoModel,
} from "@/lib/db/parity/harness";
import { normalize } from "@/lib/db/parity/normalize";
import { openSqlite, runMigrations } from "@/lib/db/sqlite";

const skipReason = paritySkipReason();
const TIMEOUT_MS = 20_000;

async function freshSqlite() {
  const db = await openSqlite(":memory:");
  runMigrations(db);
  return db;
}

async function withParityRepositories(callback) {
  await withBothBackends(async ({ sqlite }) => {
    await withParityMongoModel("User", User.schema, (model) =>
      callback({ mongo: mongoUsers(model), sqlite: sqliteUsers(sqlite) })
    );
  });
}

const baseUser = {
  personnelNumber: "9001",
  nationalId: "0012345678",
  firstName: "آزمایش",
  lastName: "کاربر",
  gender: "Male",
  email: "parity9001@example.test",
  password: "hashed-password",
};

const errorShape = (error) => ({
  code: error?.code ?? null,
  name: error?.name ?? null,
  keyValue: normalize(error?.keyValue ?? null),
});

/** Fields both stores must answer with identically; ids/timestamps excluded. */
const comparable = (doc) =>
  doc
    ? {
        personnelNumber: doc.personnelNumber,
        nationalId: doc.nationalId,
        firstName: doc.firstName,
        lastName: doc.lastName,
        gender: doc.gender,
        email: doc.email,
        role: doc.role,
        status: doc.status,
        passwordResetRequested: doc.passwordResetRequested,
        mustChangePassword: doc.mustChangePassword,
      }
    : null;

describe("sqlite users (no Mongo needed)", () => {
  test("applies schema defaults on create", async () => {
    const db = await freshSqlite();
    const repository = sqliteUsers(db);

    const created = await repository.create(baseUser);

    expect(created.role).toBe("USER");
    expect(created.status).toBe("PENDING");
    expect(created.passwordResetRequested).toBe(false);
    expect(created.mustChangePassword).toBe(false);
    expect(created.signatureImage).toBeNull();
    expect(created.__v).toBe(0);
    expect(created.createdAt instanceof Date).toBe(true);
    expect(created._id).toMatch(/^[0-9a-f]{24}$/);
    db.close?.();
  });

  test("round-trips the date and boolean columns", async () => {
    const db = await freshSqlite();
    const repository = sqliteUsers(db);
    const expires = new Date(Date.now() + 600_000);

    const created = await repository.create({
      ...baseUser,
      passwordResetRequested: true,
      passwordResetRequestedAt: new Date(1_700_000_000_000),
      resetPasswordToken: "a".repeat(64),
      resetPasswordExpires: expires,
      mustChangePassword: true,
    });

    const read = await repository.findById(created._id);
    expect(read.resetPasswordExpires.getTime()).toBe(expires.getTime());
    expect(read.passwordResetRequestedAt.getTime()).toBe(1_700_000_000_000);
    expect(read.passwordResetRequested).toBe(true);
    expect(read.mustChangePassword).toBe(true);
    expect(read.resetPasswordToken).toBe("a".repeat(64));
    db.close?.();
  });

  test("rejects duplicate personnelNumber, nationalId and email", async () => {
    const db = await freshSqlite();
    const repository = sqliteUsers(db);
    await repository.create(baseUser);

    const byNumber = await repository
      .create({ ...baseUser, nationalId: "0012345679", email: "other@example.test" })
      .catch((error) => error);
    const byEmail = await repository
      .create({ ...baseUser, personnelNumber: "9002", nationalId: "0012345680" })
      .catch((error) => error);

    expect(byNumber.code).toBe(11000);
    expect(byNumber.keyValue).toEqual({ personnelNumber: "9001" });
    expect(byEmail.code).toBe(11000);
    expect(byEmail.keyValue).toEqual({ email: "parity9001@example.test" });
    db.close?.();
  });

  test("rejects a missing required field and a bad enum with ValidationError", async () => {
    const db = await freshSqlite();
    const repository = sqliteUsers(db);

    const missing = await repository
      .create({ ...baseUser, password: undefined })
      .catch((error) => error);
    const badEnum = await repository
      .create({ ...baseUser, gender: "Other" })
      .catch((error) => error);

    expect(missing.name).toBe("ValidationError");
    expect(Object.keys(missing.errors)).toContain("password");
    expect(badEnum.name).toBe("ValidationError");
    expect(Object.keys(badEnum.errors)).toContain("gender");
    db.close?.();
  });

  test("reset-token lookup compares a Date column against Date.now()", async () => {
    const db = await freshSqlite();
    const repository = sqliteUsers(db);

    await repository.create({
      ...baseUser,
      resetPasswordToken: "live".padEnd(64, "a"),
      resetPasswordExpires: new Date(Date.now() + 600_000),
    });
    await repository.create({
      ...baseUser,
      personnelNumber: "9002",
      nationalId: "0012345679",
      email: "expired@example.test",
      resetPasswordToken: "dead".padEnd(64, "b"),
      resetPasswordExpires: new Date(Date.now() - 60_000),
    });

    const live = await repository.findOne({
      resetPasswordToken: "live".padEnd(64, "a"),
      resetPasswordExpires: { $gt: Date.now() },
    });
    const dead = await repository.findOne({
      resetPasswordToken: "dead".padEnd(64, "b"),
      resetPasswordExpires: { $gt: Date.now() },
    });

    expect(live?.personnelNumber).toBe("9001");
    expect(dead).toBeNull();
    db.close?.();
  });

  test("regex search matches either name field", async () => {
    const db = await freshSqlite();
    const repository = sqliteUsers(db);
    await repository.create(baseUser);
    await repository.create({
      ...baseUser,
      personnelNumber: "9002",
      nationalId: "0012345679",
      email: "second@example.test",
      firstName: "دیگری",
      lastName: "آزمایشی",
    });

    const rows = await repository.find(
      { $or: [{ firstName: { $regex: "آزمایش", $options: "i" } }, { lastName: { $regex: "آزمایش", $options: "i" } }] },
      { sort: { _id: 1 } }
    );

    expect(rows.map((row) => row.personnelNumber)).toEqual(["9001", "9002"]);
    db.close?.();
  });

  test("sort, skip, limit and select shape the result", async () => {
    const db = await freshSqlite();
    const repository = sqliteUsers(db);
    await repository.create({
      ...baseUser,
      personnelNumber: "9002",
      nationalId: "0012345679",
      email: "b@example.test",
    });
    await repository.create({
      ...baseUser,
      personnelNumber: "9001",
      nationalId: "0012345680",
      email: "a@example.test",
    });

    const rows = await repository.find(
      {},
      { sort: { personnelNumber: -1 }, skip: 1, limit: 1, select: "_id personnelNumber" }
    );

    expect(rows).toHaveLength(1);
    expect(rows[0].personnelNumber).toBe("9001");
    expect(Object.keys(rows[0]).sort()).toEqual(["_id", "personnelNumber"]);
    db.close?.();
  });

  test("withoutPassword / asProfile hide the credential columns", () => {
    const row = {
      _id: "a".repeat(24),
      personnelNumber: "9001",
      password: "hash",
      resetPasswordToken: "token",
      resetPasswordExpires: new Date(0),
      mustChangePassword: false,
    };

    expect(withoutPassword(row)).not.toHaveProperty("password");
    expect(withoutPassword(row).mustChangePassword).toBe(false);
    expect(asProfile(row)).not.toHaveProperty("resetPasswordToken");
    expect(asProfile(row)).not.toHaveProperty("resetPasswordExpires");
    expect(asProfile(row).personnelNumber).toBe("9001");
    expect(withoutPassword(null)).toBeNull();
    expect(asProfile(null)).toBeNull();
  });
});

describe("users parity", () => {
  test.skipIf(Boolean(skipReason))(
    "count, find and select agree on the fixture",
    async () => {
      await withParityRepositories(async ({ mongo, sqlite }) => {
        assertParity("count", await mongo.count(), await sqlite.count());
        assertParity(
          "find by createdAt desc",
          await mongo.find({}, { sort: { createdAt: -1, _id: 1 }, limit: 5 }),
          await sqlite.find({}, { sort: { createdAt: -1, _id: 1 }, limit: 5 })
        );
        assertParity(
          "select",
          await mongo.find({}, { sort: { _id: 1 }, select: "_id firstName lastName role deputy" }),
          await sqlite.find({}, { sort: { _id: 1 }, select: "_id firstName lastName role deputy" })
        );
      });
    },
    TIMEOUT_MS
  );

  test.skipIf(Boolean(skipReason))(
    "filters agree: enum, booleans, $or regex, $in, $exists, $ne",
    async () => {
      const fixture = loadFixture();
      const sample = fixture.collections.users[0];

      await withParityRepositories(async ({ mongo, sqlite }) => {
        const filters = [
          {},
          { role: "SUPERADMIN" },
          { status: "PENDING" },
          { passwordResetRequested: true },
          { mustChangePassword: false },
          { nationalId: { $in: fixture.collections.users.slice(0, 3).map((doc) => doc.nationalId) } },
          { resetPasswordToken: { $exists: true } },
          { deputy: { $ne: null } },
          { $or: [{ firstName: { $regex: sample.firstName } }, { lastName: { $regex: sample.lastName } }] },
        ];

        for (const filter of filters) {
          assertParity(
            `filter ${JSON.stringify(filter)}`,
            await mongo.find(filter, { sort: { _id: 1 } }),
            await sqlite.find(filter, { sort: { _id: 1 } })
          );
        }
      });
    },
    TIMEOUT_MS
  );

  test.skipIf(Boolean(skipReason))(
    "findById / findByIds / exists agree",
    async () => {
      const fixture = loadFixture();
      const ids = fixture.collections.users.slice(0, 2).map((doc) => doc._id.$oid);

      await withParityRepositories(async ({ mongo, sqlite }) => {
        assertParity("findById", await mongo.findById(ids[0]), await sqlite.findById(ids[0]));

        const mongoMany = await mongo.findByIds(ids);
        const sqliteMany = await sqlite.findByIds(ids);
        assertParity(
          "findByIds",
          ids.map((id) => mongoMany.get(id)),
          ids.map((id) => sqliteMany.get(id))
        );

        assertParity("exists", await mongo.exists(ids[0]), await sqlite.exists(ids[0]));
        assertParity("missing", await mongo.exists("f".repeat(24)), await sqlite.exists("f".repeat(24)));
      });
    },
    TIMEOUT_MS
  );

  test.skipIf(Boolean(skipReason))(
    "create, duplicate keys and update agree",
    async () => {
      await withParityRepositories(async ({ mongo, sqlite }) => {
        const payload = { ...baseUser, personnelNumber: "PARITY-1", nationalId: "0099999999" };

        const fromMongo = await mongo.create(payload);
        const fromSqlite = await sqlite.create(payload);
        assertParity("created user", comparable(fromMongo), comparable(fromSqlite));

        const duplicatePayload = { ...payload, nationalId: "0099999998", email: "other@example.test" };
        const mongoError = await mongo.create(duplicatePayload).catch((error) => error);
        const sqliteError = await sqlite.create(duplicatePayload).catch((error) => error);
        assertParity("duplicate personnelNumber", errorShape(mongoError), errorShape(sqliteError));

        const patch = { role: "ADMIN", status: "VERIFIED", mustChangePassword: true };
        assertParity(
          "updated user",
          comparable(await mongo.updateById(fromMongo._id, patch)),
          comparable(await sqlite.updateById(fromSqlite._id, patch))
        );
      });
    },
    TIMEOUT_MS
  );

  test.skipIf(Boolean(skipReason))(
    "reset-token expiry filter agrees",
    async () => {
      await withParityRepositories(async ({ mongo, sqlite }) => {
        const token = "f".repeat(64);
        const live = { ...baseUser, personnelNumber: "P-LIVE", nationalId: "0088888881", email: "live@example.test" };
        const dead = { ...baseUser, personnelNumber: "P-DEAD", nationalId: "0088888882", email: "dead@example.test" };

        await mongo.create({ ...live, resetPasswordToken: token, resetPasswordExpires: new Date(Date.now() + 600_000) });
        await sqlite.create({ ...live, resetPasswordToken: token, resetPasswordExpires: new Date(Date.now() + 600_000) });
        await mongo.create({ ...dead, resetPasswordToken: "e".repeat(64), resetPasswordExpires: new Date(Date.now() - 60_000) });
        await sqlite.create({ ...dead, resetPasswordToken: "e".repeat(64), resetPasswordExpires: new Date(Date.now() - 60_000) });

        const filter = { resetPasswordToken: token, resetPasswordExpires: { $gt: Date.now() } };
        assertParity(
          "live token",
          comparable(await mongo.findOne(filter)),
          comparable(await sqlite.findOne(filter))
        );
        assertParity(
          "expired token",
          comparable(await mongo.findOne({ ...filter, resetPasswordToken: "e".repeat(64) })),
          comparable(await sqlite.findOne({ ...filter, resetPasswordToken: "e".repeat(64) }))
        );
      });
    },
    TIMEOUT_MS
  );

  test.skipIf(Boolean(skipReason))(
    "delete and deleteMany agree",
    async () => {
      const fixture = loadFixture();
      const id = fixture.collections.users[0]._id.$oid;

      await withParityRepositories(async ({ mongo, sqlite }) => {
        assertParity("deleteById", await mongo.deleteById(id), await sqlite.deleteById(id));
        assertParity(
          "deleteMany",
          await mongo.deleteMany({ role: "USER" }),
          await sqlite.deleteMany({ role: "USER" })
        );
        assertParity("count after", await mongo.count(), await sqlite.count());
      });
    },
    TIMEOUT_MS
  );
});