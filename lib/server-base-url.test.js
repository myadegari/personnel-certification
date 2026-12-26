import { describe, test, expect } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";

import { serverBaseUrl } from "./server-base-url";

// Server pages that fetch their own API on the server. They must never fall
// back to localhost:3000 on a deployment.
const SERVER_PAGES = [
  "app/dashboard/page.jsx",
  "app/admin/courses/[id]/enrollments/page.jsx",
  "app/admin/users/page.jsx",
];

const ROOT = path.join(import.meta.dir, "..");

describe("serverBaseUrl", () => {
  test("uses the Vercel production host", () => {
    process.env.VERCEL_PROJECT_PRODUCTION_URL = "govahyar.example.ir";
    expect(serverBaseUrl()).toBe("https://govahyar.example.ir");
    delete process.env.VERCEL_PROJECT_PRODUCTION_URL;
  });

  test("falls back to the local dev server without that variable", () => {
    const previous = process.env.VERCEL_PROJECT_PRODUCTION_URL;
    delete process.env.VERCEL_PROJECT_PRODUCTION_URL;
    expect(serverBaseUrl()).toBe("http://localhost:3000");
    if (previous !== undefined) process.env.VERCEL_PROJECT_PRODUCTION_URL = previous;
  });
});

describe("server pages take the origin from the environment", () => {
  for (const page of SERVER_PAGES) {
    test(page, () => {
      const source = readFileSync(path.join(ROOT, page), "utf8");
      expect(source).toContain("serverBaseUrl()");
      expect(source).not.toContain("localhost:3000");
    });
  }
});
