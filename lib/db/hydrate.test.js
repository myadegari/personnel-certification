import { describe, test, expect, mock } from "bun:test";

import { hydrateDeputies, refId } from "@/lib/db/hydrate";

const DEPUTY_A = { id: "aaaaaaaaaaaaaaaaaaaaaaaa", name: "معاونت الف", number: 1, units: ["واحد ۱"] };
const DEPUTY_B = { id: "bbbbbbbbbbbbbbbbbbbbbbbb", name: "معاونت ب", number: 2, units: [] };
const MISSING = "cccccccccccccccccccccccc";

function fakeRepository(rows = [DEPUTY_A, DEPUTY_B]) {
  const byId = new Map(rows.map((row) => [row.id, row]));
  return {
    findByIds: mock(async (ids) => {
      const found = new Map();
      for (const id of ids) if (byId.has(id)) found.set(id, byId.get(id));
      return found;
    }),
  };
}

describe("refId", () => {
  test("accepts ids, populated docs and ObjectId-like values", () => {
    expect(refId("aaaaaaaaaaaaaaaaaaaaaaaa")).toBe("aaaaaaaaaaaaaaaaaaaaaaaa");
    expect(refId({ _id: "bbbbbbbbbbbbbbbbbbbbbbbb" })).toBe("bbbbbbbbbbbbbbbbbbbbbbbb");
    expect(refId({ toHexString: () => "AB".repeat(12) })).toBe("ab".repeat(12));
    expect(refId(null)).toBeNull();
    expect(refId(undefined)).toBeNull();
  });
});

describe("hydrateDeputies", () => {
  test("replaces a direct reference with the populated shape", async () => {
    const repository = fakeRepository();
    const course = { name: "دوره", deputy: DEPUTY_A.id };

    await hydrateDeputies(course, ["deputy"], { repository });

    expect(course.deputy).toEqual({
      _id: DEPUTY_A.id,
      name: DEPUTY_A.name,
      number: DEPUTY_A.number,
      units: DEPUTY_A.units,
    });
  });

  test("hydrates nested references through a parent document", async () => {
    const repository = fakeRepository();
    const courses = [
      { signatory: { firstName: "علی", deputy: DEPUTY_A.id } },
      { signatory: { firstName: "رضا", deputy: DEPUTY_B.id } },
    ];

    await hydrateDeputies(courses, ["signatory.deputy"], {
      fields: ["name", "units"],
      repository,
    });

    expect(courses[0].signatory.deputy).toEqual({ _id: DEPUTY_A.id, name: DEPUTY_A.name, units: ["واحد ۱"] });
    expect(courses[1].signatory.deputy).toEqual({ _id: DEPUTY_B.id, name: DEPUTY_B.name, units: [] });
  });

  test("only keeps the requested fields", async () => {
    const repository = fakeRepository();
    const course = { deputy: DEPUTY_A.id };

    await hydrateDeputies(course, ["deputy"], { fields: ["name"], repository });

    expect(course.deputy).toEqual({ _id: DEPUTY_A.id, name: DEPUTY_A.name });
  });

  test("fetches each deputy once for many records", async () => {
    const repository = fakeRepository();
    const courses = [
      { deputy: DEPUTY_A.id },
      { deputy: DEPUTY_A.id },
      { deputy: DEPUTY_B.id },
    ];

    await hydrateDeputies(courses, ["deputy"], { repository });

    expect(repository.findByIds.mock.calls.length).toBe(1);
    expect(repository.findByIds.mock.calls[0][0].sort()).toEqual([DEPUTY_A.id, DEPUTY_B.id].sort());
  });

  test("leaves a dead reference as the original id", async () => {
    const repository = fakeRepository();
    const course = { deputy: MISSING };

    await hydrateDeputies(course, ["deputy"], { repository });

    expect(course.deputy).toBe(MISSING);
  });

  test("ignores paths under an unpopulated parent (null signatory)", async () => {
    const repository = fakeRepository();
    const courses = [{ signatory: null }, {}];

    await hydrateDeputies(courses, ["signatory.deputy"], { repository });

    expect(courses[0].signatory).toBeNull();
    expect(repository.findByIds.mock.calls.length).toBe(0);
  });

  test("tolerates already-populated deputies", async () => {
    const repository = fakeRepository();
    const course = { deputy: { _id: DEPUTY_A.id, name: "نام قدیمی" } };

    await hydrateDeputies(course, ["deputy"], { repository });

    expect(course.deputy.name).toBe(DEPUTY_A.name);
  });
});
