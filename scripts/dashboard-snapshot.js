#!/usr/bin/env bun
// Snapshots every dashboard API response for a few demo accounts.
//
// Purpose (docs/sqlite-migration.md §8b): prove that a storage change does not
// alter what a human sees. Run it against the Mongo-backed deployment, then
// again after cutting a model over, and diff the two files — ideally unchanged.
//
//   bun run dashboard:snapshot -- --out /tmp/before.json
//   # flip SQLITE_MODELS, restart, then:
//   bun run dashboard:snapshot -- --out /tmp/after.json --compare /tmp/before.json
//
// Bodies are canonicalized (sorted keys, normalized ids/dates) so the files diff
// cleanly. Exit code is non-zero when any route returns 5xx, or (with --compare)
// when the two snapshots disagree.

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { canonicalize, normalize } from "../lib/db/parity/normalize.js";

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

// Demo accounts from scripts/seed-demo.js / components/demo-accounts-card.jsx.
// Every seeded account shares this password; it is public by design.
const DEFAULT_PASSWORD = "Demo@1234";

// /api/dashboard/stats filters by course date between two epoch-ms bounds. A
// fixed wide window keeps the snapshot deterministic while still covering every
// seeded course (the UI passes the selected year instead).
const STATS_WINDOW = "startTimestamp=0&endTimestamp=4102444800000";

const DEFAULT_PLAN = {
  "1000": ["/api/auth/session", "/api/admin/dashboard"],
  "4001": [`/api/dashboard/stats?${STATS_WINDOW}`],
  "3001": ["/api/dashboard/signatory", "/api/dashboard/signatory/certificates"],
  "2001": ["/api/dashboard/deputy"],
};

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (!token.startsWith("--")) continue;
    const key = token.slice(2);
    const value = argv[i + 1] && !argv[i + 1].startsWith("--") ? argv[++i] : "true";
    args[key] = value;
  }
  return args;
}

// Values that change between two identical requests and would make every diff
// noisy. Presigned URLs are reduced to their path: the signature and expiry are
// expected to differ, the target object is what we actually want to compare.
const VOLATILE_KEYS = new Set(["expires", "iat", "jti"]);

function scrub(value) {
  if (typeof value === "string") {
    return value.includes("X-Amz-") ? value.split("?")[0] : value;
  }
  if (Array.isArray(value)) return value.map(scrub);
  if (value && typeof value === "object") {
    const out = {};
    for (const [key, entry] of Object.entries(value)) {
      if (VOLATILE_KEYS.has(key) && typeof entry === "string") continue;
      out[key] = scrub(entry);
    }
    return out;
  }
  return value;
}

class CookieJar {
  constructor() {
    this.cookies = new Map();
  }

  absorb(response) {
    const header = response.headers;
    const list =
      typeof header.getSetCookie === "function"
        ? header.getSetCookie()
        : header.get("set-cookie")
          ? [header.get("set-cookie")]
          : [];

    for (const entry of list) {
      for (const part of entry.split(/,(?=[^;]+?=)/)) {
        const pair = part.split(";")[0].trim();
        const index = pair.indexOf("=");
        if (index > 0) this.cookies.set(pair.slice(0, index), pair.slice(index + 1));
      }
    }
  }

  get header() {
    return [...this.cookies.entries()].map(([key, value]) => `${key}=${value}`).join("; ");
  }
}

async function jsonRequest(url, options = {}) {
  const response = await fetch(url, { redirect: "manual", ...options });
  const text = await response.text();
  let body = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = text.slice(0, 400);
  }
  return { response, body };
}

/**
 * Signs in through NextAuth's credentials provider (v4 csrf + form post).
 * @returns {Promise<object|null>} the session user, or null when sign-in failed
 */
async function login(base, jar, personnelNumber, password) {
  const csrf = await jsonRequest(`${base}/api/auth/csrf`, {
    headers: { cookie: jar.header },
  });
  jar.absorb(csrf.response);

  const csrfToken = csrf.body?.csrfToken;
  if (!csrfToken) throw new Error("no csrfToken from /api/auth/csrf");

  const form = new URLSearchParams({
    csrfToken,
    personnelNumber,
    password,
    callbackUrl: base,
    json: "true",
  });

  const attempt = await fetch(`${base}/api/auth/callback/credentials`, {
    method: "POST",
    redirect: "manual",
    headers: {
      "content-type": "application/x-www-form-urlencoded",
      cookie: jar.header,
    },
    body: form.toString(),
  });
  jar.absorb(attempt);

  const session = await jsonRequest(`${base}/api/auth/session`, {
    headers: { cookie: jar.header },
  });
  jar.absorb(session.response);

  const user = session.body?.user;
  if (!user) return null;
  return { id: user.id, name: user.name, role: user.role, status: user.status };
}

const args = parseArgs(process.argv.slice(2));

if (args.help === "true") {
  console.log(
    [
      "Usage: bun scripts/dashboard-snapshot.js [options]",
      "",
      "  --base <url>       App origin (default: http://localhost:3000)",
      "  --out <file>       Snapshot path (default: lib/db/parity/dashboard.json)",
      "  --compare <file>   Diff against an earlier snapshot; exit 1 on mismatch",
      "  --accounts <list>  Personnel numbers (default: 1000,3001,2001)",
      "  --paths <list>     Override routes for every account",
      "  --password <pass>  Demo password (default: Demo@1234)",
      "  --stamp            Include generatedAt (breaks byte-stability)",
      "",
    ].join("\n")
  );
  process.exit(0);
}

const base = (args.base || process.env.SNAPSHOT_BASE_URL || "http://localhost:3000").replace(
  /\/+$/,
  ""
);
const outputPath = path.resolve(ROOT, args.out || "lib/db/parity/dashboard.json");
const password = args.password || process.env.DEMO_PASSWORD || DEFAULT_PASSWORD;
const accounts = (args.accounts || Object.keys(DEFAULT_PLAN).join(","))
  .split(",")
  .map((value) => value.trim())
  .filter(Boolean);

const routesFor = (account) =>
  args.paths
    ? args.paths.split(",").map((value) => value.trim())
    : DEFAULT_PLAN[account] || [];

const snapshot = { base, accounts: {} };
let failures = 0;

for (const account of accounts) {
  const jar = new CookieJar();
  let session = null;

  try {
    session = await login(base, jar, account, password);
  } catch (error) {
    console.error(`[${account}] sign-in failed: ${error.message}`);
    failures += 1;
    continue;
  }

  if (!session) {
    console.error(`[${account}] sign-in rejected (wrong password or account not seeded)`);
    failures += 1;
    continue;
  }

  const routes = {};
  console.log(`${account} (${session.role})`);

  for (const route of routesFor(account)) {
    const { response, body } = await jsonRequest(`${base}${route}`, {
      headers: { cookie: jar.header },
    });
    routes[route] = { status: response.status, body: scrub(body) };
    if (response.status >= 500) failures += 1;

    const size = typeof body === "string" ? body.length : JSON.stringify(body ?? null).length;
    console.log(`  ${String(response.status).padEnd(4)} ${route}  ${size} B`);
  }

  snapshot.accounts[account] = { session, routes };
}

if (args.stamp === "true") snapshot.generatedAt = new Date().toISOString();

const serialized = `${JSON.stringify(snapshot, null, 2)}\n`;
mkdirSync(path.dirname(outputPath), { recursive: true });
writeFileSync(outputPath, serialized, "utf8");
console.log(`\nWrote ${path.relative(ROOT, outputPath) || outputPath}`);

if (args.compare) {
  const previousPath = path.resolve(ROOT, args.compare);
  const previous = JSON.parse(readFileSync(previousPath, "utf8"));
  const differences = [];

  for (const [account, entry] of Object.entries(snapshot.accounts)) {
    const before = previous.accounts?.[account];
    if (!before) {
      differences.push(`${account}: account missing from ${args.compare}`);
      continue;
    }

    const beforeRoutes = Object.keys(before.routes).sort();
    const afterRoutes = Object.keys(entry.routes).sort();
    if (beforeRoutes.join("|") !== afterRoutes.join("|")) {
      differences.push(`${account}: route set differs (${beforeRoutes} vs ${afterRoutes})`);
    }

    for (const route of afterRoutes) {
      const left = canonicalize(before.routes[route]?.body ?? null);
      const right = canonicalize(entry.routes[route]?.body ?? null);
      const leftStatus = before.routes[route]?.status;
      const rightStatus = entry.routes[route]?.status;

      if (leftStatus !== rightStatus) {
        differences.push(`${account} ${route}: status ${leftStatus} -> ${rightStatus}`);
      } else if (left !== right) {
        differences.push(`${account} ${route}: body differs`);
      }
    }
  }

  if (differences.length === 0) {
    console.log(`Compare: identical to ${args.compare}`);
  } else {
    failures += differences.length;
    console.log(`\nCompare: ${differences.length} difference(s) vs ${args.compare}`);
    for (const line of differences) console.log(`  - ${line}`);
  }
}

// Normalized shape is what future diffs rely on; print a hint when the body
// still carries live values (ids/dates) that a caller may want to normalize.
if (process.env.SNAPSHOT_DEBUG === "1") {
  console.log(JSON.stringify(normalize(snapshot), null, 2));
}

if (failures > 0) {
  console.error(`\n${failures} problem(s) detected.`);
  process.exit(1);
}
