# Gradual migration: mongoose → SQLite

**Status:** phases 0–11 done (every model behind a repository); Phase 12 (decommission) remains
**Goal:** move persistence from MongoDB to SQLite **one model at a time**, with every step reversible, without changing the HTTP API or breaking the dashboards.

---

## 1. Why gradual is hard here (read this first)

The obvious plan — "add a repository layer, swap models one by one" — breaks on one detail: **models are joined in the database today, not in application code.**

| Mechanism | Sites | Where |
|---|---|---|
| `.populate()` | 31 | 15+ files (courses, dashboards, certificates list, verify meta, user search) |
| `$lookup` aggregation stages | 2 | `app/api/dashboard/stats/route.js`, `app/api/admin/dashboard/route.js` |
| cross-model `ref:` fields | 48 | across 10 schemas |

While `Enrollment` lives in SQLite and `Course` still lives in Mongo, no query can join them. So the enabling refactor is:

> **Phase 1 replaces every cross-model join with application-level hydration through repositories.**
> JS can union two stores; SQL cannot.

After that, each model's cutover is a genuinely local change, and "one at a time" becomes true instead of aspirational.

---

## 2. Measured baseline (the real scope)

Collected from the current `demo` branch:

| Metric | Value |
|---|---|
| mongoose models | 10 |
| files importing mongoose | 29 |
| query call sites (find / update / create / aggregate / …) | 195 |
| aggregation pipelines | 12 across 6 files |
| `.populate()` sites | 31 |
| `.lean()` / `.select()` uses | 67 |
| chained `.sort()/.limit()/.skip()` lines | 50 across 23 files |
| duplicate-key handlers (`err.code === 11000`) | 10 |
| `ObjectId` / `isValidObjectId` files | 12 |
| regex queries (`$regex`, `new RegExp`) | 4 |
| `$in` / `$or` / `$nin` / `$ne` / `$exists` / `$elemMatch` | 22 / 10 / 5 / 3 / 3 / **0** |
| mongoose pre/post hooks, validators | **0** |
| transactions (`startSession`, `withTransaction`) | **0** |
| `$text` / `$where` | **0** |

Call sites per model (drives the phase order):

| Model | Call sites | Notes |
|---|---|---|
| `User` | 52 | auth path, roles, last-superadmin invariant |
| `Enrollment` | 42 | 12 pipelines, every dashboard number |
| `Course` | 42 | unique `courseCode`, refs Deputy/User/File |
| `File` | 18 | S3 metadata, shared with the Python service |
| `GuestCertificate` | 14 | guest issuance |
| `Deputy` | 11 | master data |
| `Certificate` | 10 | issued-certificate index |
| `AuditLog` | 6 | 90-day retention |
| `Indicator` | 5 | sequence counters, unique `{indicator, number}` |
| `IndicatorUsage` | 2 | refs Enrollment + GuestCertificate |

Two facts that make this much cheaper than it looks: **no mongoose middleware** (no hidden pre-save hooks to reimplement) and **no transactions** (no multi-statement atomicity contract to preserve).

---

## 3. Runtime driver — verified, not assumed

The Next app in `certificate-system/web:demo` runs on **Bun 1.4.4**; `node` resolves to `/usr/local/bun-node-fallback-bin/node` (Bun's Node shim), so `next start` executes under Bun, and **`bun:sqlite` works in the image today** (verified: created an in-memory DB inside the shipped image).

But a developer machine with real Node on `PATH` will run `next dev` under **Node**, where `bun:sqlite` does not exist. So the driver is a thin two-implementation adapter:

```js
// lib/db/driver.js
let openDatabase;
if (globalThis.Bun && Bun.version) {
  const { Database } = await import("bun:sqlite");
  openDatabase = (path) => new Database(path, { create: true });
} else {
  const { DatabaseSync } = await import("node:sqlite"); // Node >= 24, or 22.5+ with --experimental-sqlite
  openDatabase = (path) => new DatabaseSync(path);
}
```

Both expose `prepare(sql)` → `{ run, all, get }`, which is the entire surface the repositories need. Nothing above this file knows which runtime it is on.

**Synchronous by design.** SQLite calls block the event loop for microseconds; with 22 users, 23 certificates and indexes in place, that is irrelevant — and it removes a whole class of connection-pool bugs. Repositories stay `async` anyway so call sites don't change shape when they later move.

---

## 4. Target architecture

```
lib/db/
  driver.js              # bun:sqlite | node:sqlite adapter (§3)
  sqlite.js              # singleton connection, PRAGMAs, migration runner
  mongo.js               # existing lib/dbConnect.js, moved
  ids.js                 # newId(), isValidId()
  errors.js              # SQLITE_CONSTRAINT -> mongoose-shaped { code: 11000, keyValue }
  hydrate.js             # hydrate(rows, { user: users.byIds, course: courses.byIds })
  query.js               # the small filter compiler (§6)
  repositories/
    index.js             # registry: which backend backs which model (SQLITE_MODELS)
    users.js  courses.js  enrollments.js  files.js  deputies.js
    certificates.js  guest-certificates.js  audit-logs.js
    indicators.js  indicator-usage.js
  migrations/001_init.sql
  parity/                # fixture + cross-backend assertion suite (§8)
```

### Repository contract

Two tiers, deliberately:

**Tier 1 — generic CRUD** (covers ~150 of the 195 call sites mechanically):

```js
findMany(filter, { sort, limit, skip, select })
findOne(filter, opts)
findById(id, opts)
count(filter)
insert(doc)                  // returns the stored doc
updateById(id, patch)        // returns the updated doc ({ new: true } semantics)
updateOne(filter, patch)     // returns { matchedCount, modifiedCount }
deleteById(id)
deleteMany(filter)
```

**Tier 2 — named domain queries** (the 12 pipelines + anything with a join). These are reviewable, testable, and hand-translated to SQL:

```js
// repositories/enrollments.js
monthlyCounts({ since })          // dashboard stats: $dateToString + $group
countByStatus()                   // admin dashboard
topCourses({ limit })             // $group + $sort + $limit  (no $lookup — see §7)
groupCountByCourse({ match })     // signatory + deputy dashboards
```

Rule: **no SQL string is ever passed to a route.** If a route needs a new shape, it gets a named method with a parity test.

### Data conventions

| Mongo | SQLite | Rationale |
|---|---|---|
| `_id: ObjectId` | `id TEXT PRIMARY KEY`, 24 hex chars, **time-prefixed** | keeps `isValidObjectId` valid (12 files), keeps `_id` sort ≈ insertion order, keeps API JSON unchanged |
| `Date` | `INTEGER` epoch ms | exact range comparisons, no timezone ambiguity |
| `Boolean` | `INTEGER` 0/1 | mapped back in the row mapper |
| `Number` | `INTEGER` or `REAL` per field | counters must not become `1.0` in JSON |
| `enum: [...]` | `TEXT CHECK (x IN (...))` | parity with mongoose validation |
| `Mixed` / `{}` | `TEXT` JSON | `AuditLog.metadata`, snapshots |
| `[String]`, `[ObjectId]` | `TEXT` JSON array | safe: `$elemMatch` count is **0**, nothing filters into an array |
| `ref: "User"` | `TEXT` + index | `populate` becomes hydration |
| `index: true`, `unique: true` | `CREATE INDEX`, `UNIQUE` | |
| AuditLog 90-day retention | periodic `DELETE WHERE created_at < ?` | no TTL index in SQLite |

ID generator — same shape as an ObjectId, so ordering-based sorts keep working:

```js
// 4-byte seconds + 16 random hex; lexicographic order == chronological order
export const newId = () =>
  Math.floor(Date.now() / 1000).toString(16).padStart(8, "0") +
  crypto.randomUUID().replace(/-/g, "").slice(0, 16);
```

### Error compatibility

Ten routes branch on `err.code === 11000` and two read `err.keyValue.courseCode`. Rather than touch ten error handlers, the boundary translates:

```js
// errors.js — called by every write path
if (String(err.code).startsWith("SQLITE_CONSTRAINT")) {
  const m = /UNIQUE constraint failed: (\w+)\.(\w+)/.exec(err.message);
  if (m) throw Object.assign(new Error("duplicate key"), {
    code: 11000,
    keyValue: { [columnToField(repo, m[2])]: m[1] },
  });
}
throw err;
```

---

## 5. Cutover mechanism — one model at a time, switchable per model

```bash
SQLITE_MODELS=Indicator,IndicatorUsage,Deputy     # only these read/write SQLite
```

Copy a model's rows across before flipping it: `bun run migrate:model -- --model Indicator`
(idempotent upsert by id; prints Mongo count vs SQLite rows and refuses on a mismatch).

**Rollback is not lossless.** Removing a model from `SQLITE_MODELS` switches it
back to the Mongo rows as they were at copy time; anything written while the
model was cut over lives only in SQLite and is not replayed. On a demo-sized
dataset the honest recovery is re-seeding; for real data, copy the table back
(Mongo direction) before flipping.

`repositories/registry.js` resolves each model to its backend at call time. Unknown names default to Mongo, so the default deployment is byte-for-byte today's behaviour.

Consequences:

- **Rollback for one model** = delete its name from the env var and restart. Data stays in Mongo, untouched, because Mongo is never written to after a model's cutover — each model switches *reads and writes atomically*, so there is no dual-write and no divergence to reconcile.
- **Cross-model reads still work** because they go through `hydrate()`, which calls each model's repository — some on SQLite, some on Mongo, in the same request.
- Data for a newly cut-over model is copied once by `scripts/migrate-collection.js <model>` (idempotent upsert by id, prints row counts before/after).

---

## 6. Query capability the compiler must support

Built from actual usage, so it stays tiny:

```js
// supported filter keys
{ field: value }                       // equality
{ field: { $in: [...] } }              // 22 uses
{ field: { $nin: [...] } }             // 5
{ field: { $ne: value } }              // 3
{ field: { $exists: true } }           // 3
{ field: { $gte: x, $lte: y } }        // dashboards
{ $or: [ ... ] }                       // 10
{ field: { $regex: s, $options: "i" } }// 4 — user/media search
// options
{ sort: { createdAt: -1 }, limit, skip, select }
```

`$regex` is the only subtle one: Persian has no letter case, so `"i"` is a no-op for names; for Latin strings, compare `lower(col) LIKE lower(?)` to keep parity. Never expose `RegExp` objects to the compiler — the 4 call sites pass already-escaped strings (`escapeRegex`), which is what makes LIKE safe here.

---

## 7. The aggregation translations (all 12)

| Mongo | SQL |
|---|---|
| `$match: { createdAt: { $gte } }` | `WHERE created_at >= ?` |
| `$group: { _id: { $dateToString: { format: "%Y-%m" } }, count: { $sum: 1 } }` | `GROUP BY strftime('%Y-%m', created_at/1000, 'unixepoch')` — UTC on both sides |
| `$group: { _id: "$status", count: { $sum: 1 } }` | `GROUP BY status` |
| `$group: { _id: "$course" }` + `$sort` + `$limit` | `GROUP BY course_id ORDER BY count DESC LIMIT ?` |
| `$lookup` + `$unwind` + `$project` | **removed** — returns `{ courseId, count }`, names hydrated in JS (§8) |
| `$match: { course: { $in: ids }, status: "APPROVED", ...LIVE_ENROLLMENT_FILTER }` | composed `WHERE` with `IN (?,?,…)` |
| `File.aggregate` in `scripts/dedupe-certificate-files.js` | `GROUP BY key HAVING COUNT(*) > 1` |

**Every `LIMIT` needs a deterministic `ORDER BY`.** Mongo's `$sort` on a non-unique key (`count`) returns ties in arbitrary order — the dashboard snapshot caught exactly that on the first run. SQLite's `GROUP BY`/`ORDER BY` has the same freedom, so every translated ranking carries a unique tiebreaker (`_id`/id) as its last sort key.

`$lookup` + `$unwind` is an **inner** join (`$unwind` drops non-matching rows), so any SQL side that keeps the join must use `JOIN`, not `LEFT JOIN`. Since we're removing it, the rule becomes: no query method may return fields owned by another model.

---

## 8. How "without breaking the dashboards" is actually enforced

The existing suite cannot do it: all 32 tests `mock.module` the models (see `lib/userService.test.js` — it even reimplements mongoose's sync-thenable query so `.select()` chains). They test `lib/` logic, never the database. They will stay green through any query bug.

Three new layers:

**a) Parity suite** — `lib/db/parity/*.test.js`, `bun test`, skipped when `MONGODB_URL` is unset:

1. load a frozen fixture (a dump of `seed:demo` output — 22 users, 23 certificates) into Mongo,
2. load the same fixture into `:memory:` SQLite via the migrations,
3. for every repository method: `deepEqual(normalize(mongo), normalize(sqlite))`.

`normalize()` maps `ObjectId` → hex, `Date` → ms, collapses `1`/`1.0`, sorts rows by id. This is the single most valuable artifact of the whole migration — every translated pipeline is proven before it serves a request.

**b) Dashboard snapshot diff** — `scripts/dashboard-snapshot.js` logs in with a demo account, hits `/api/dashboard/*` and `/api/admin/dashboard`, and writes normalized JSON. Run once with `SQLITE_MODELS=` empty (Mongo), once with the migrated models listed, then `diff`. Empty diff = the numbers a human sees are unchanged.

**c) Per-model manual pass** — the routes touching that model, clicked once. For a demo box this is minutes, and it catches what JSON diffs cannot (500s, empty tables, broken pagination).

---

## 9. Phase plan

### Phase 0 — Harness (before touching anything) ✅ done
- [x] `scripts/fixture-dump.js` — snapshot `seed:demo` data to `lib/db/parity/fixture.json`
- [x] `lib/db/parity/harness.js` — load fixture into Mongo and into `:memory:` SQLite
- [x] `scripts/dashboard-snapshot.js` — normalized dashboard JSON
- [x] record the baseline snapshot on Mongo (`lib/db/parity/dashboard.json`)

**What exists now** (all committed; `fixture.json` is 10 collections / 135 documents from a real `seed:demo` run):

```bash
# 1. freeze the current database as the parity fixture
bun run fixture:dump -- --url mongodb://localhost:27017/certification

# 2. prove the fixture loads into both backends (no Mongo needed for the SQLite half)
bun test lib/db/parity

# 3. capture what the dashboards serve, then diff before/after a cutover
bun run dashboard:snapshot -- --out /tmp/before.json
#   ... flip SQLITE_MODELS, restart ...
bun run dashboard:snapshot -- --out /tmp/after.json --compare /tmp/before.json
```

`dashboard:snapshot` signs in through the real NextAuth credentials flow for the seeded demo accounts (`1000`, `4001`, `3001`, `2001`), so it exercises the same session/role guards a browser does. It canonicalizes bodies (sorted keys, ids/dates normalized, `expires` and presigned-URL signatures scrubbed) and exits non-zero on any 5xx or on a `--compare` mismatch.

Two defects surfaced on the first run, both fixed:

- `app/api/dashboard/deputy/route.js` 500'd with `MissingSchemaError` — it populates `headedDeputy` without ever registering `models/Deputy`. Fixed with a side-effect import; the route also had to work before its parity check in Phase 9 could mean anything.
- `app/api/admin/dashboard/route.js` sorted top courses by `{ count: -1 }` with no tiebreaker, so courses sharing a count appeared in a different order on every request. Now `{ count: -1, _id: 1 }` — and the SQL translation must use `ORDER BY count DESC, course_id ASC`, or the snapshots will flap.

### Phase 1 — Repository layer over mongoose, zero behaviour change
- [ ] `lib/db/repositories/*` — Tier 1 + Tier 2 implemented **against mongoose first**
- [ ] refactor the 195 call sites to the repository API (mechanical; also kills the 50 chained `.find().sort().lean()` sites — options object instead of chaining)
- [ ] `hydrate.js` replaces all 31 `.populate()` calls and both `$lookup` stages
- [ ] done when: no route imports a model directly, dashboard snapshot diff vs baseline is empty, `bun test` green

This phase is the whole risk of the project, and it lands **with Mongo still serving every byte**. If it goes wrong, `git revert` returns to a known-good tree with no data movement involved.

### Phases 2–11 — one model each

Order is chosen by coupling, not size: start where a mistake is cheap, end with the auth path.

| # | Model | Sites | Why here |
|---|---|---|---|
| 2 | `Indicator` ✅ | 5 | smallest; proves the UNIQUE-constraint translation |
| 3 | `IndicatorUsage` ✅ | 2 | depends on Enrollment/GuestCertificate only by id, no reads |
| 4 | `Deputy` ✅ | 11 | isolated master data; first model read through `.populate()` |
| 5 | `Course` ✅ | 42 | first big one; unique `courseCode` exercises the `11000` adapter |
| 6 | `File` ✅ | 18 | shared with the Python service (§10) |
| 7 | `Certificate` ✅ | 10 | append-only index |
| 8 | `GuestCertificate` ✅ | 14 | guest issuance path |
| 9 | `Enrollment` ✅ | 42 | **all 12 pipelines**; dashboards proven here |
| 10 | `AuditLog` ✅ | 6 | append-only; retention cleanup script replaces TTL |
| 11 | `User` ✅ | 52 | auth, roles, last-superadmin invariant — last, when the plumbing is boring |

**Indicator + IndicatorUsage slice (done)** — the first two models carry the whole pattern end to end:

```
lib/db/repositories/indicators.js        mongoIndicators() · sqliteIndicators(db) · indicatorsRepository()
lib/db/repositories/indicator-usages.js  the issue ledger, same three-part shape
lib/db/repositories/registry.js          backendFor(model) reads SQLITE_MODELS
lib/db/sqlite-client.js                  one lazily-opened, migrated connection per process
lib/db/errors.js                         SQLITE_CONSTRAINT -> { code: 11000, keyValue }
lib/db/migrations/001_indicators.sql     the real tables (not the Phase 0 derived scaffold)
lib/db/migrations/002_indicator_usages.sql
lib/db/repositories/*.parity.test.js     one per model
scripts/migrate-model.js                 bun run migrate:model -- --model Indicator
```

Two traps the ledger's parity tests caught, both worth remembering for every
model with a `sparse` index or a compound unique key:

- **mongoose `sparse` skips missing fields, not explicit nulls.** Writing
  `enrollment: null` for a guest certificate puts a value in the index, so the
  *second* guest certificate dies with E11000 — while SQLite's
  `WHERE enrollment IS NOT NULL` partial index allows it. The Mongo write must
  omit the field (`undefined`); SQLite stores NULL. Reads normalise both to
  `null` so comparisons still line up.
- **`keyValue` keeps its types.** mongoose reports `keyValue.number` as `1`, so
  the SQLite translation must not stringify to `"1"` — otherwise any handler
  comparing `keyValue` sees a different shape per store.

**Deputy slice (done)** — the first model that other models *join* to, so it is
where `populate()` had to go:

```
lib/db/repositories/deputies.js    mongoDeputies() · sqliteDeputies(db) · deputiesRepository() · asDeputy()
lib/db/hydrate.js                  hydrateDeputies(records, ["deputy", "signatory.deputy"])
lib/db/migrations/003_deputies.sql units as JSON text; partial UNIQUE index on number
```

`populate()` cannot cross stores, so the seven sites that populated a deputy
(three of them *nested* inside a signatory user) now leave the id in place and
`hydrateDeputies()` resolves it through the Deputy repository — one query per
request for all ids at the path, not one per row. `asDeputy()` keeps the
mongoose document shape (`_id`, …) so no consumer changed.

Three traps this slice added:

- **A duplicate-key error has a `name`, not just a code.** Parity compares
  `error.shape`, and Mongo reports `MongoServerError` while a bare `Error`
  reports `Error`. `translateSqliteError` now sets `name` as well as `code`/
  `keyValue`; without it a route that branches on `err.name` would behave
differently per store.
- **`mock.module` is process-global in Bun.** Mocking the Deputy repository in
  `userService.test.js` leaked the mock into the parity and hydration suites
  (which then compared a fake against SQLite). Those tests now inject the
  repository as an argument instead of mocking the module.
- **Hydration must not add fields `populate()` did not return.** Including
  timestamps by default made every snapshot differ; the default projection is
  `_id, name, number, units`, with `fields` for the call sites that ask for more.

What the contract looks like in SQL rather than `$inc`:

| Mongo | SQLite |
|---|---|
| `findOneAndUpdate({pattern}, {$inc:{lastNumber:1}}, {new:true})` | `BEGIN IMMEDIATE` → `SELECT` → `UPDATE … lastNumber + 1` → `COMMIT` |
| `create({pattern, lastNumber:1})` (first reservation) | `INSERT` inside the same transaction |
| E11000 race → retry increment | `BEGIN IMMEDIATE` serialises writers, so the race cannot happen |
| `updateOne({pattern, lastNumber:n}, {$inc:{lastNumber:-1}})` | `UPDATE … SET lastNumber = lastNumber - 1 WHERE pattern = ? AND lastNumber = ?` (CAS preserved) |

Rollout order is: **copy → flip → compare**. `migrate:model` upserts the collection into SQLite (idempotent), then restart with the model listed in `SQLITE_MODELS`, then diff dashboard snapshots taken before and after against the *same* data. Re-seeding between the two snapshots is invalid — it mints new ObjectIds and timestamps, which shows up as a false diff (observed, and the reason the copy step exists).

Verified for Deputy on the frozen fixture (same data both sides, no re-seed):
`bun test` green (74 pass, 17 parity skips without Mongo; all 12 Deputy parity
tests pass against a real Mongo), `migrate:model --model Deputy` copied 5/5 rows,
and `dashboard:snapshot --compare` was **identical** before/after the flip for
`/api/admin/dashboard`, `/api/dashboard/deputy`, `/api/dashboard/signatory[/certificates]`,
`/api/dashboard/stats` and `/api/admin/deputies`. Admin CRUD was then exercised
against the flipped app (create → auto number 6, update, delete) and the rows
landed in SQLite only — Mongo stayed at 5.

**User slice (done)** — the auth path, and the last model cut over:

```
lib/db/repositories/users.js   usersRepository() · asUser() · withoutPassword() · asProfile()
lib/userService.js             create/update/delete + signatures through the repository
lib/db/migrations/005_users.sql three natural-key UNIQUE indexes; TTL has no SQLite equivalent
lib/db/repositories/users.parity.test.js  CRUD, enums, regex, reset-token expiry
```

Every route and helper that read `User` directly now goes through the
repository: the credentials and impersonation providers, `userService`, the
password endpoints, the admin user list/search/export/import/status/temp-password
routes, both dashboards, deputy access, certificate issuance, and the
enrollments bulk/approve paths. `user.save()` became `updateById(id, patch)`; a
field mongoose used to set to `undefined` (an `$unset`) is written as `null`,
and both stores read it back as `null`.

Three traps this slice added:

- **SQLite's projection is inclusion-only, so exclusion selects cannot move.**
  Five call sites used `.select("-password")` or
  `.select("-password -resetPasswordToken -resetPasswordExpires")`;
  `withoutPassword()` / `asProfile()` do the same job as an explicit field
  strip, which is what `parseSelect` can express on either backend.
- **A user list needs an `_id` tiebreaker.** The seeded accounts share a
  `createdAt` millisecond, and Mongo and SQLite ordered those ties differently —
  the same flap the top-courses fix caught. The admin users route (pagination),
  the admin dashboard (recent users) and the export now sort with `_id: 1`.
- **`node:sqlite` reports unique violations differently.** `next dev` runs the
  server on Node (26 here), so the driver falls back to `node:sqlite`, whose
  error is `ERR_SQLITE_ERROR` with `errcode: 2067` — not bun's
  `SQLITE_CONSTRAINT_UNIQUE`. `translateSqliteError` recognised only the bun
  shape, so a duplicate personnel number reached the 500 handler instead of the
  409 duplicate-key branch. It now accepts both shapes, pinned by
  `lib/db/errors.test.js`; the SQLite-only parity tests had hidden it because
  they run under Bun.

Verified for User on the demo seed (same data both sides, no re-seed between
snapshots): `bun test` green (**149 pass, 0 fail**; the User parity file runs all
14 tests against a real Mongo), `migrate:model --model User` copied 22/22 rows,
and `dashboard:snapshot --compare` was **identical** before/after the flip. A
25-check pass over the flipped app exercised login, profile, admin
list/search/sort/export/reset-badges, impersonation, create → duplicate (409) →
request reset → temp password → delete, and the password endpoints' rejections.
Mongo stayed at 22 users throughout — reads and writes landed in SQLite only.

**Definition of done per model** (all ten, no exceptions):
1. Tier 1/2 methods used by its call sites exist and are tested
2. SQLite implementation + parity tests green
3. `scripts/migrate-collection.js <model>` copies data, counts match
4. model added to `SQLITE_MODELS` in staging; dashboard snapshot diff empty
5. routes touching the model clicked once
6. rollback rehearsed: remove from `SQLITE_MODELS`, restart, data still in Mongo

### Phase 12 — Decommission
- [x] `scripts/seed-demo.js`, `seed-superadmin.js`, maintenance scripts → repositories (28 + ~25 sites)
- [ ] delete `models/*.js`, `lib/dbConnect.js`, drop `mongoose` from `package.json`
- [x] compose: remove `mongo` service, healthcheck, `mongodb_data`, `MONGO_ROOT_*`; add `app_db` volume + `SQLITE_PATH`
- [x] `.env.demo.example`: `MONGODB_URL`/`MONGO_ROOT_*` → nothing (SQLite needs no credentials)
- [x] README + demo docs (`demo/README.md`)

**Status:** the demo deployment runs fully on SQLite (`SQLITE_MODELS=*`,
`SQLITE_PATH=/data/app.db` on the shared `app_db` volume, Python reads the same
file). What remains unchecked is deleting the Mongo *code*: the dev stack
(`docker-compose.yml`) still uses Mongo, and every backend resolves through
`backendFor()`, so dropping mongoose now would delete a working, tested path
for no demo gain. Removing the `mongo:8` image from the demo stack saves the
image's ~800 MB on the VPS disk and its ~250–300 MB of RAM at runtime.

Image effect: `mongo:8` disappears → **3.28 GB → 2.13 GB** (−35%), and ~250–300 MB of RAM freed on an 814 MB box.

---

## 10. The Python service (`certificate-service`)

Smaller, but it shares data with the web app — `fileId` in Mongo is an `ObjectId` the Next app wrote.

`core/storage.py` uses motor for two collections:

| Collection | Used by | Note |
|---|---|---|
| `files` | `get_file_bytes()` — **live `/render` path** via `services/certification_generator.py` | must read what the web app writes |
| `job_statuses` | `/generate/`, worker | dormant in the demo (no RabbitMQ) |

Design — **implemented** (`core/storage.py`):
- **same SQLite file** as the web app, mounted at `/data/app.db` in both containers, `PRAGMA journal_mode=WAL` (set by the app) + `PRAGMA busy_timeout=5000` (set by both), two processes on one host — fine; never on NFS
- backend chosen by `SQLITE_PATH`: set → stdlib `sqlite3` (each call opened, committed and **closed** in `asyncio.to_thread`; no new dependency), empty → the old motor client, so the dev stack is untouched
- `_as_object_id()` is only called in the Mongo branch; SQLite ids are already 24-hex TEXT (`{seconds:08x}{16 random hex}`, same shape as the app's `newId()`)
- `files` rows are written with the camelCase column names from `001_files.sql` (`userId`, `originalName`, `presignedUrl`, …) with integer epoch-ms timestamps, and upserted on `json_extract(metadata,'$.job_id')` + `bucket` — the same key as the Mongo `{metadata.job_id, bucket}` upsert
- `job_statuses` gets a real table (`011_job_statuses.sql`: `job_id` PK, `status`, `payload` JSON) instead of a schemaless collection; the JSON payload merges back into the status dict the API returns
- `bulk_sync_redis_to_mongo()` renamed `bulk_sync_redis_to_db()` (`app.py` scheduler id updated; a back-compat alias remains); it now runs every 24 h over SQLite too, not only Mongo
- `MONGODB_URI`/`MONGODB_DB_NAME` stay in `core/config.py` (dev stack) alongside `SQLITE_PATH`; `motor`/`pymongo` therefore stay in `requirements.txt`

Done alongside `File` (Phase 6), because `files` is the only table both services touch.

---

## 11. Risk register

| Risk | Count | Mitigation |
|---|---|---|
| Query chaining breaks `.sort().limit()` | 50 sites / 23 files | options object; mechanical, covered by snapshot diffs |
| `$lookup` across stores mid-migration | 2 | removed in Phase 1 (hydration) |
| `populate` across stores | 31 | same |
| Duplicate-key behaviour changes | 10 handlers | `errors.js` synthesizes `{code:11000, keyValue}` |
| `isValidObjectId` rejects new ids | 12 files | 24-hex time-prefixed ids |
| `_id` sort no longer chronological | few | time-prefixed ids |
| Documents vs plain objects | 2 `.toObject()` | repositories return POJOs; edit those 2 lines |
| `1.0` vs `1` in JSON | counters | INTEGER columns + normalize() in tests |
| Regex search semantics | 4 | `lower() LIKE lower(?)`, Persian case is a no-op |
| Sync DB calls block the loop | — | sub-ms with indexes at this scale; revisit only if a route gets slow |
| Seed script drift | 53 sites | Phase 12, after all models are proven |
| Two services writing one file | `files` | WAL + busy_timeout; single-writer-ish by design |

**Explicitly out of scope:** schema redesign, TypeScript conversion, ORM adoption (Drizzle/Prisma), changing the JSON API, and any change to auth/session semantics.

---

## 12. Effort

| Phase | Work | Estimate |
|---|---|---|
| 0 | harness + fixture + snapshot | 0.5 day |
| 1 | repository layer + hydration + 195 call sites | 2–3 days |
| 2–4 | Indicator, IndicatorUsage, Deputy | 0.5 day |
| 5–8 | Course, File, Certificate, GuestCertificate | 1.5 days |
| 9 | Enrollment + 12 pipelines | 1–1.5 days |
| 10–11 | AuditLog, User | 1 day |
| 12 | seeds, scripts, compose, docs | 0.5 day |
| | **total** | **~7–9 focused days** |

Roughly half of it is Phase 1, and Phase 1 delivers value even if you never reach SQLite: a repository layer with cross-backend hydration is exactly what makes future storage changes cheap.

---

## 13. Decision log

- **No ORM.** The app is plain JS; a 40-line query compiler plus hand-written SQL is smaller and more debuggable than adopting a schema toolchain.
- **No dual-write.** Per-model atomic cutover keeps exactly one writer per row.
- **Mongoose stays until Phase 12.** Phase 1's repository implementations use mongoose, so the refactor is provable in isolation.
- **`bun:sqlite` first, `node:sqlite` fallback.** Verified in the shipped image; the adapter covers developer machines running real Node.
