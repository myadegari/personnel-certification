// scripts/seed-demo.js
//
// Seeds the public portfolio demo (govahyar.mehyad.ir) with enough data to
// exercise every feature of the platform:
//   - 5 deputies, 21 users covering all four roles + every account status
//     (VERIFIED / PENDING / NEED_TO_VERIFY / REJECTED / must-change-password /
//     password-reset-requested)
//   - 8 courses (PUBLIC catalog + DEPUTY-private, concluded + open for
//     enrollment + one at capacity pressure)
//   - enrollments in every state: pending, approved, rejected, issued
//   - 17 issued enrollment certificates + 6 guest certificates, all reachable
//     on the public /verify/<id> surface (their QR codes point there) — every
//     one of them is a single-signature certificate with no stamp, signed
//     with the one demo signature image
//   - signature/stamp images uploaded to object storage — the real render
//     inputs the PDF pipeline reads back
//   - audit-log history for the audit viewer
//
// Issuance runs through the REAL code path (lib/certificateIssuance), so the
// Certificate snapshots, Indicator counters and 11-digit certificate numbers
// are produced exactly as in production.
//
// Guarded: refuses to run unless DEMO_SEED=1 so a production container can
// never wipe real data. reset-demo.sh passes it explicitly:
//
//   docker compose … exec -T -e DEMO_SEED=1 nextjs bun run seed:demo
//
// Requires the STORAGE_* variables (it uploads the demo signature/stamp
// assets). Every write goes through the repositories, so the same script seeds
// a Mongo deployment or a SQLite one (`SQLITE_MODELS=*`, which is what the
// public demo runs). Demo assets live in scripts/demo-assets/ and are copied
// into the image by the Dockerfile.
//
// All demo accounts share the password below — it is intentionally public and
// shown on the login page when built with NEXT_PUBLIC_DEMO_MODE=true.

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import bcrypt from "bcrypt";

import { deputiesRepository, asDeputy } from "../lib/db/repositories/deputies.js";
import { usersRepository } from "../lib/db/repositories/users.js";
import { coursesRepository } from "../lib/db/repositories/courses.js";
import { enrollmentsRepository } from "../lib/db/repositories/enrollments.js";
import { guestCertificatesRepository } from "../lib/db/repositories/guest-certificates.js";
import { certificatesRepository } from "../lib/db/repositories/certificates.js";
import { filesRepository } from "../lib/db/repositories/files.js";
import { auditLogsRepository } from "../lib/db/repositories/audit-logs.js";
import { indicatorsRepository } from "../lib/db/repositories/indicators.js";
import { indicatorUsagesRepository } from "../lib/db/repositories/indicator-usages.js";
import { hydrateDeputies, hydrateUsers } from "../lib/db/hydrate.js";
import { RENDER_USER_FIELDS } from "../lib/certificateRenderData.js";
import { allSqlite } from "../lib/db/repositories/registry.js";
import { getSqlite, closeSqlite } from "../lib/db/sqlite-client.js";
import { disconnectDb } from "../lib/dbConnect.js";

import { ensureBucket, putBuffer, getPresignedUrl } from "../lib/storage.js";
import { PRESIGN_EXPIRY_SECONDS } from "../lib/uploadService.js";
import { issueForExistingUser, issueForGuest } from "../lib/certificateIssuance.js";
import { AUDIT_ACTIONS, AUDIT_RESOURCE_TYPES } from "../lib/auditConstants.js";

const DEMO_PASSWORD = "Demo@1234";
const DEMO_EMAIL_DOMAIN = "govahyar.mehyad.ir";
const ASSETS_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), "demo-assets");

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Opens whichever backend the repositories resolve and proves it answers.
// SQLite needs no waiting; the retries cover a Mongo deployment still starting.
async function connectWithRetry({ attempts = 15, delayMs = 3000 } = {}) {
  let lastError;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      await (await usersRepository()).count();
      return;
    } catch (error) {
      lastError = error;
      if (!allSqlite()) {
        console.warn(`Database not ready (attempt ${attempt}/${attempts}): ${error.message || error}`);
      }
      if (attempt < attempts) await sleep(delayMs);
    }
  }
  throw lastError;
}

// ---------------------------------------------------------------------------
// Demo data definitions
// ---------------------------------------------------------------------------

const DEPUTIES = [
  { name: "معاونت پژوهش و فناوری", units: ["دفتر همکاری‌های پژوهشی", "واحد فناوری اطلاعات"] },
  { name: "معاونت آموزشی", units: ["دفتر آموزش‌های کوتاه‌مدت", "واحد سنجش و ارزشیابی"] },
  { name: "معاونت اداری و مالی", units: ["دفتر منابع انسانی", "واحد امور مالی"] },
  { name: "معاونت فرهنگی و دانشجویی", units: ["دفتر فرهنگی", "واحد مشاوره"] },
  { name: "دفتر ریاست و روابط عمومی", units: ["واحد روابط عمومی"] },
];

// personnelNumber -> account. Statuses cover every branch the auth guards and
// middleware handle, so a visitor can see each gate live.
//   deputy/headed: index into DEPUTIES ( deputy = org affiliation,
//   headedDeputy = what a DEPUTY_HEAD leads )
const USERS = [
  // Superadmin
  { p: "1000", first: "سمیرا", last: "نیک‌رو", gender: "Female", role: "SUPERADMIN", status: "VERIFIED" },

  // Admins
  { p: "1001", first: "امیر", last: "توکلی", gender: "Male", role: "ADMIN", status: "VERIFIED", deputy: 0 },
  { p: "1002", first: "رعنا", last: "قاسمی", gender: "Female", role: "ADMIN", status: "VERIFIED", deputy: 2 },

  // Deputy heads
  { p: "2001", first: "کاوه", last: "هاشمی", gender: "Male", role: "DEPUTY_HEAD", status: "VERIFIED", deputy: 0, headed: 0 },
  { p: "2002", first: "الناز", last: "فرشاد", gender: "Female", role: "DEPUTY_HEAD", status: "VERIFIED", deputy: 1, headed: 1 },
  { p: "2003", first: "بهرام", last: "مرادی", gender: "Male", role: "DEPUTY_HEAD", status: "VERIFIED", deputy: 2, headed: 2 },

  // Signatories — certificates render THEIR signature images. Both share the
  // one demo signature asset so every certificate looks the same.
  { p: "3001", first: "محمد", last: "رضایی", gender: "Male", role: "USER", status: "VERIFIED", deputy: 0, signature: "signature.png" },
  { p: "3002", first: "زهرا", last: "احمدی", gender: "Female", role: "USER", status: "VERIFIED", deputy: 1, signature: "signature.png" },

  // Staff users (catalog, enrollments, profile, offline password reset)
  { p: "4001", first: "علی", last: "محمدی", gender: "Male", role: "USER", status: "VERIFIED", deputy: 0 },
  { p: "4002", first: "فاطمه", last: "کریمی", gender: "Female", role: "USER", status: "VERIFIED", deputy: 0 },
  { p: "4003", first: "رضا", last: "موسوی", gender: "Male", role: "USER", status: "VERIFIED", deputy: 1 },
  { p: "4004", first: "مریم", last: "نوری", gender: "Female", role: "USER", status: "VERIFIED", deputy: 1 },
  { p: "4005", first: "حسین", last: "سعیدی", gender: "Male", role: "USER", status: "VERIFIED", deputy: 2 },
  { p: "4006", first: "سارا", last: "توکلی", gender: "Female", role: "USER", status: "VERIFIED", deputy: 2 },
  { p: "4007", first: "امیر", last: "بهرامی", gender: "Male", role: "USER", status: "VERIFIED", deputy: 0 },
  { p: "4008", first: "نرگس", last: "شریفی", gender: "Female", role: "USER", status: "VERIFIED", deputy: 1 },
  { p: "4009", first: "مجید", last: "مرادی", gender: "Male", role: "USER", status: "VERIFIED", deputy: 2 },
  // Offline password-reset flow: user flagged "I forgot my password"
  { p: "4010", first: "شیدا", last: "احمدی", gender: "Female", role: "USER", status: "VERIFIED", deputy: 0, resetRequested: true },
  // Login gate demos:
  { p: "4011", first: "پارسا", last: "نوری", gender: "Male", role: "USER", status: "NEED_TO_VERIFY", deputy: 1 },
  { p: "4012", first: "مهسا", last: "رضایی", gender: "Female", role: "USER", status: "VERIFIED", deputy: 1, mustChangePassword: true },
  { p: "4013", first: "آرش", last: "کریمی", gender: "Male", role: "USER", status: "PENDING", deputy: 2 },
  { p: "4014", first: "الهام", last: "موسوی", gender: "Female", role: "USER", status: "REJECTED", deputy: 0 },
];

// Course catalog. daysAgo / daysInFuture keep the demo coherent no matter
// when the weekly reset runs: concluded courses AND open enrollments always
// exist.
//
// No course sets secondSignatory or unitStamp, so every seeded certificate
// renders from the single-signature template with no stamp.
const COURSES = [
  { code: "48213", name: "آموزش ایمنی و بهداشت حرفه‌ای", daysAgo: 64, hours: 16, deputy: 0, visibility: "PUBLIC" },
  { code: "51907", name: "مدیریت منابع انسانی", daysAgo: 45, hours: 24, deputy: 1, visibility: "PUBLIC" },
  { code: "63042", name: "آمار و اطلاعات‌رسانی", daysAgo: 30, hours: 12, deputy: 2, visibility: "PUBLIC" },
  { code: "77518", name: "سلامت اداری و مبارزه با فساد", daysAgo: 12, hours: 8, deputy: 0, visibility: "PUBLIC" },
  { code: "84265", name: "بانک اطلاعاتی و گزارش‌گیری", daysInFuture: 21, hours: 20, deputy: 1, visibility: "PUBLIC", deadlineInFuture: 7, limit: 25 },
  { code: "90731", name: "اصول تدوین و تهیه مصوبات", daysInFuture: 40, hours: 12, deputy: 2, visibility: "PUBLIC" },
  { code: "35690", name: "دوره‌های تخصصی معاونت پژوهش", daysAgo: 20, hours: 16, deputy: 0, visibility: "DEPUTY" },
  { code: "47125", name: "ارتقای شایستگی‌های مدیریتی", daysAgo: 8, hours: 24, deputy: 1, visibility: "DEPUTY" },
];

// Enrollment matrix keyed by course index:
//   issued   -> APPROVED + certificate issued (real code path)
//   pending  -> awaiting admin approval (a visitor approves these live and a
//               certificate is issued through the real flow)
//   rejected -> rejected
const ENROLLMENTS = {
  0: { issued: ["4001", "4002", "4003", "4004", "4005", "4006"], rejected: ["4007"] },
  1: { issued: ["4004", "4005", "4006", "4007", "4008", "4012"] },
  2: { issued: ["4001", "4002", "4009", "4010"], pending: ["4003"] },
  3: { issued: ["4009"], pending: ["4010", "4011"] },
  4: { pending: ["4001", "4002"], rejected: ["4003"] },
  5: { pending: ["4005"] },
  6: {},
  7: {},
};

// Guest certificates (people with no account) — bulk issuance demo, keyed by
// course index. National ids come from the same checksum-valid generator as
// the user accounts.
const GUESTS = {
  0: [
    { firstName: "فرشته", lastName: "قاسمی", gender: "Female" },
    { firstName: "هوشنگ", lastName: "اکبری", gender: "Male" },
    { firstName: "مرضیه", lastName: "صادقی", gender: "Female" },
  ],
  2: [{ firstName: "عبداله", lastName: "زارعی", gender: "Male" }],
  6: [
    { firstName: "شیرین", lastName: "دستگیر", gender: "Female" },
    { firstName: "کامران", lastName: "نبوی", gender: "Male" },
  ],
};

// ---------------------------------------------------------------------------
// Utilities
// ---------------------------------------------------------------------------

// Deterministic Iranian national ids with a valid weighted mod-11 checksum
// (the same validation the import/issuance routes apply).
const nationalIdGenerator = (() => {
  let n = 124_567_890;
  const used = new Set();
  return () => {
    for (;;) {
      n += 1;
      const digits = String(n).padStart(10, "0").split("").map(Number);
      const sum = digits.slice(0, 9).reduce((acc, d, i) => acc + d * (10 - i), 0);
      const rem = sum % 11;
      const check = rem < 2 ? rem : 11 - rem;
      if (check === digits[9] && !used.has(digits.join(""))) {
        used.add(digits.join(""));
        return digits.join("");
      }
    }
  };
})();

function daysFromNow(days) {
  return Math.floor(Date.now() / 1000) + days * 24 * 60 * 60;
}

/**
 * Uploads a demo asset and creates its File record, mirroring the app's
 * uploadService contract (presigned URL + expiry required by the schema).
 * The File model's unique {metadata.job_id, bucket} index is NOT sparse —
 * two records in one bucket with no job_id collide on null — so each seeded
 * asset carries a unique synthetic job id (only the `certificate` bucket's
 * job_id is ever queried, by the legacy verify fallback).
 */
async function registerAsset({ assetFile, bucket, objectName, userId, title }) {
  const buffer = readFileSync(path.join(ASSETS_DIR, assetFile));
  await ensureBucket(bucket);
  await putBuffer({ bucket, objectName, buffer, contentType: "image/png" });
  const presignedUrl = await getPresignedUrl({
    bucket,
    objectName,
    expiresInSeconds: PRESIGN_EXPIRY_SECONDS,
  });
  return (await filesRepository()).create({
    userId,
    bucket,
    objectName,
    originalName: assetFile,
    title,
    alt: title,
    mimeType: "image/png",
    size: buffer.length,
    presignedUrl,
    expiresAt: new Date(Date.now() + PRESIGN_EXPIRY_SECONDS * 1000),
    metadata: { job_id: `demo-${objectName}` },
  });
}

async function main() {
  if (process.env.DEMO_SEED !== "1") {
    console.error(
      "Refusing to run: this script wipes and recreates all demo data.\n" +
        "Set DEMO_SEED=1 explicitly (reset-demo.sh does this) to proceed."
    );
    process.exitCode = 1;
    return;
  }

  for (const name of ["STORAGE_ENDPOINT", "STORAGE_ACCESS_KEY", "STORAGE_SECRET_KEY"]) {
    if (!process.env[name]) throw new Error(`${name} is not set (demo assets need object storage).`);
  }

  await connectWithRetry();
  console.log("Connected. Wiping previous demo data…");

  const userRepository = await usersRepository();
  const courseRepository = await coursesRepository();
  const enrollmentRepository = await enrollmentsRepository();
  const guestRepository = await guestCertificatesRepository();
  const certificateRepository = await certificatesRepository();
  const fileRepository = await filesRepository();
  const auditLogRepository = await auditLogsRepository();

  // Children first so no reference outlives its target.
  await Promise.all([
    auditLogRepository.deleteMany({}),
    certificateRepository.deleteMany({}),
    guestRepository.deleteMany({}),
    enrollmentRepository.deleteMany({}),
    courseRepository.deleteMany({}),
    fileRepository.deleteMany({}),
    userRepository.deleteMany({}),
  ]);
  if (allSqlite()) {
    // Statuses are opaque worker bookkeeping; the legacy Mongo probe has no
    // equivalent row to leave behind once the pipeline is dormant.
    (await getSqlite()).prepare("DELETE FROM job_statuses").run();
  }
  // Counters go through the repository so the wipe also clears them when the
  // Indicator model is cut over to SQLite (SQLITE_MODELS).
  await (await indicatorsRepository()).clear();
  await (await indicatorUsagesRepository()).clear();
  await (await deputiesRepository()).clear();

  // --- Deputies -----------------------------------------------------------
  const deputyRepository = await deputiesRepository();
  const deputies = [];
  for (const [index, deputy] of DEPUTIES.entries()) {
    deputies.push(
      asDeputy(
        await deputyRepository.create({
          name: deputy.name,
          number: index + 1,
          units: deputy.units,
        })
      )
    );
  }
  console.log(`Deputies: ${deputies.length}`);

  // --- Users --------------------------------------------------------------
  const passwordHash = await bcrypt.hash(DEMO_PASSWORD, 10);
  const users = await userRepository.createMany(
    USERS.map((u) => ({
      personnelNumber: u.p,
      nationalId: nationalIdGenerator(),
      firstName: u.first,
      lastName: u.last,
      gender: u.gender,
      email: `demo${u.p}@${DEMO_EMAIL_DOMAIN}`,
      password: passwordHash,
      role: u.role,
      status: u.status,
      deputy: u.deputy != null ? deputies[u.deputy]._id : undefined,
      headedDeputy: u.headed != null ? deputies[u.headed]._id : undefined,
      passwordResetRequested: Boolean(u.resetRequested),
      passwordResetRequestedAt: u.resetRequested ? new Date(Date.now() - 3 * 86400_000) : undefined,
      mustChangePassword: Boolean(u.mustChangePassword),
    }))
  );
  const byNumber = Object.fromEntries(users.map((u) => [u.personnelNumber, u]));
  console.log(`Users: ${users.length}`);

  // --- Signatures (render inputs) ----------------------------------------
  // Every signatory gets the same demo signature image, so all demo
  // certificates carry one identical (real-looking) signature.
  const signatures = {};
  for (const def of USERS.filter((u) => u.signature)) {
    const owner = byNumber[def.p];
    const file = await registerAsset({
      assetFile: def.signature,
      bucket: "signature",
      objectName: `demo/signature-${def.p}.png`,
      userId: owner._id,
      title: `امضای ${def.first} ${def.last}`,
    });
    signatures[def.p] = file;
    await userRepository.updateById(owner._id, { signatureImage: file._id });
    owner.signatureImage = file._id;
  }

  // --- Stamps (one per teaching deputy, cycle the two generated seals) ----
  // Uploaded to the media library so the asset feature is demonstrable, but
  // NOT attached to any course: demo certificates are stamp-free.
  const stamps = {};
  for (const deputyIndex of [0, 1, 2]) {
    const assetFile = deputyIndex % 2 === 0 ? "stamp-01.png" : "stamp-02.png";
    const file = await registerAsset({
      assetFile,
      bucket: "stamp",
      objectName: `demo/stamp-deputy-${deputies[deputyIndex].number}.png`,
      userId: byNumber["1000"]._id,
      title: `مهر ${DEPUTIES[deputyIndex].name}`,
    });
    stamps[deputyIndex] = file;
  }

  // --- Courses ------------------------------------------------------------
  const primarySignatory = byNumber["3001"];
  const courses = await courseRepository.createMany(
    COURSES.map((c) => {
      const deputy = deputies[c.deputy];
      const date = c.daysAgo != null ? daysFromNow(-c.daysAgo) : daysFromNow(c.daysInFuture);
      const primaryUnit = DEPUTIES[c.deputy].units[0];
      return {
        courseCode: c.code,
        name: c.name,
        date,
        enrollmentDeadline: c.deadlineInFuture != null ? daysFromNow(c.deadlineInFuture) : undefined,
        enrollmentLimit: c.limit,
        duration: c.hours,
        organizingUnit: primaryUnit,
        organizingUnits: [primaryUnit],
        deputy: deputy._id,
        visibility: c.visibility,
        signatory: primarySignatory._id,
        // No signatory2 / unitStamp: single-signature, stamp-free demo course.
      };
    })
  );
  console.log(`Courses: ${courses.length}`);

  // Signatory-scoped fields must be resolved for issuance/render. populate()
  // cannot cross stores, so hydration does the join through the repositories.
  const coursesWithPopulated = await courseRepository.find({});
  await hydrateDeputies(coursesWithPopulated, ["deputy"]);
  await hydrateUsers(coursesWithPopulated, ["signatory", "signatory2"], {
    fields: RENDER_USER_FIELDS,
  });
  // Keyed by course code: SQLite ids sort like insertion order only within a
  // second, so array position is not a safe way to find the created course.
  const courseByCode = Object.fromEntries(coursesWithPopulated.map((c) => [c.courseCode, c]));

  // --- Enrollments + certificates ----------------------------------------
  let issued = 0;
  for (const [indexText, plan] of Object.entries(ENROLLMENTS)) {
    const course = courseByCode[COURSES[Number(indexText)].code];
    if (!course) continue;

    for (const p of plan.issued || []) {
      const result = await issueForExistingUser(byNumber[p], course);
      if (!result.skipped) issued += 1;
    }
    for (const p of plan.pending || []) {
      await enrollmentRepository.create({
        user: byNumber[p]._id,
        course: course._id,
        status: "PENDING",
        metadata: { courseStatus: "EXIST" },
      });
    }
    for (const p of plan.rejected || []) {
      await enrollmentRepository.create({
        user: byNumber[p]._id,
        course: course._id,
        status: "REJECTED",
        metadata: { courseStatus: "EXIST" },
      });
    }
  }
  console.log(`Enrollment certificates issued: ${issued}`);

  // --- Guest certificates -------------------------------------------------
  let guestIssued = 0;
  for (const [indexText, guests] of Object.entries(GUESTS)) {
    const course = courseByCode[COURSES[Number(indexText)].code];
    if (!course) continue;
    // Public courses are issued by staff; DEPUTY courses by that deputy's head.
    const actor =
      course.visibility === "DEPUTY"
        ? { id: users.find((u) => u.role === "DEPUTY_HEAD" && String(u.headedDeputy) === String(course.deputy._id))._id }
        : { id: byNumber["1001"]._id };
    for (const guest of guests) {
      const result = await issueForGuest(
        { ...guest, nationalId: nationalIdGenerator() },
        course,
        actor
      );
      if (!result.skipped) guestIssued += 1;
    }
  }
  console.log(`Guest certificates issued: ${guestIssued}`);

  // --- Audit history ------------------------------------------------------
  const loginActor = (p) => ({
    actorId: byNumber[p]._id,
    actorName: `${byNumber[p].firstName} ${byNumber[p].lastName}`,
    actorRole: byNumber[p].role,
    ip: "127.0.0.1",
    userAgent: "Demo Seed",
  });
  await auditLogRepository.createMany([
    { ...loginActor("1000"), action: AUDIT_ACTIONS.LOGIN, resourceType: AUDIT_RESOURCE_TYPES.AUTH },
    { ...loginActor("1001"), action: AUDIT_ACTIONS.LOGIN, resourceType: AUDIT_RESOURCE_TYPES.AUTH },
    { ...loginActor("1001"), action: AUDIT_ACTIONS.USER_CREATE, resourceType: AUDIT_RESOURCE_TYPES.USER, metadata: { name: "پرسنل نمونه", role: "USER", personnelNumber: "4001" } },
    { ...loginActor("1001"), action: AUDIT_ACTIONS.COURSE_CREATE, resourceType: AUDIT_RESOURCE_TYPES.COURSE, metadata: { courseName: COURSES[0].name, courseCode: COURSES[0].code } },
    { ...loginActor("1001"), action: AUDIT_ACTIONS.COURSE_CREATE, resourceType: AUDIT_RESOURCE_TYPES.COURSE, metadata: { courseName: COURSES[3].name, courseCode: COURSES[3].code } },
    { ...loginActor("1001"), action: AUDIT_ACTIONS.ENROLLMENT_APPROVE, resourceType: AUDIT_RESOURCE_TYPES.ENROLLMENT, metadata: { status: "APPROVED" } },
    { ...loginActor("1001"), action: AUDIT_ACTIONS.ENROLLMENT_REJECT, resourceType: AUDIT_RESOURCE_TYPES.ENROLLMENT, metadata: { status: "REJECTED" } },
    { ...loginActor("1001"), action: AUDIT_ACTIONS.CERTIFICATE_ISSUED, resourceType: AUDIT_RESOURCE_TYPES.CERTIFICATE, metadata: { courseId: String(courses[0]._id), courseName: COURSES[0].name } },
    { ...loginActor("1000"), action: AUDIT_ACTIONS.IMPERSONATE_START, resourceType: AUDIT_RESOURCE_TYPES.USER, metadata: { targetName: `${byNumber["4001"].firstName} ${byNumber["4001"].lastName}`, targetRole: "USER" } },
    { ...loginActor("1000"), action: AUDIT_ACTIONS.IMPERSONATE_END, resourceType: AUDIT_RESOURCE_TYPES.USER, metadata: { targetName: `${byNumber["4001"].firstName} ${byNumber["4001"].lastName}`, targetRole: "USER" } },
    { ...loginActor("4010"), action: AUDIT_ACTIONS.PASSWORD_RESET_REQUEST, resourceType: AUDIT_RESOURCE_TYPES.AUTH },
    { ...loginActor("1001"), action: AUDIT_ACTIONS.ADMIN_SET_TEMP_PASSWORD, resourceType: AUDIT_RESOURCE_TYPES.USER, metadata: { targetName: `${byNumber["4012"].firstName} ${byNumber["4012"].lastName}`, generated: true } },
  ]);

  const finalCounts = {
    deputies: await deputyRepository.count(),
    users: await userRepository.count(),
    courses: await courseRepository.count(),
    enrollments: await enrollmentRepository.count(),
    certificates: await certificateRepository.count(),
    guestCertificates: await guestRepository.count(),
    files: await fileRepository.count(),
    auditLogs: await auditLogRepository.count(),
  };
  console.log("Demo seed complete:", JSON.stringify(finalCounts, null, 2));
  console.log(`Login password for every demo account: ${DEMO_PASSWORD}`);
}

main()
  .catch((error) => {
    console.error(`Demo seed failed: ${error.stack || error.message || error}`);
    process.exitCode = 1;
  })
  .finally(async () => {
    await disconnectDb();
    closeSqlite();
  });
