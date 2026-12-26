import { indicatorsRepository } from "@/lib/db/repositories/indicators";
import { indicatorUsagesRepository } from "@/lib/db/repositories/indicator-usages";
import { coursesRepository } from "@/lib/db/repositories/courses";
import { deputiesRepository, asDeputy } from "@/lib/db/repositories/deputies";
import { certificatesRepository } from "@/lib/db/repositories/certificates";
import { buildCertificateRenderData } from "@/lib/certificateRenderData";
import { clearRenderedCertificate } from "@/lib/certificateRenderCache";
import { certificateGenerationDisabled, DEMO_GENERATION_DISABLED_MESSAGE } from "@/lib/demoCertificates";
import { DateObject } from "react-multi-date-picker";
import persian from "react-date-object/calendars/persian";
// Certificate number = [year3][deputy2][course2][issue4] (11 digits)
//  - year:    last 3 digits of the Jalali issuance year (1405 -> 405)
//  - deputy:  2-digit deputy sequence (Deputy.number)
//  - course:  2-digit per-deputy course sequence (Course.courseSeq)
//  - issue:   4-digit per-deputy, per-year sequence (1..9999, resets each year)
export const DEPUTY_SEQ_MAX = 99;
export const DEPUTY_ISSUE_MAX = 9999;

/**
 * Atomically reserves the next sequence number for a counter. The counter
 * lives in the shared Indicator collection under `pattern` and is seeded so
 * the first reserved number is 1.
 */
async function reserveIndicator(pattern) {
  // The increment-or-create lives in the repository now; which store backs it
  // is decided per model by SQLITE_MODELS (docs/sqlite-migration.md §5).
  const repository = await indicatorsRepository();
  return repository.reserveNext(pattern);
}

async function releaseIndicator(pattern, number) {
  // Compare-and-set: only roll the counter back while `number` is still the
  // highest one reserved. Decrementing blindly would let the number be issued
  // again and collide with the unique {indicator, number} index on
  // IndicatorUsage (or worse, duplicate a certificate number). When another
  // reservation has already advanced the counter, the released number simply
  // becomes a permanent gap.
  const repository = await indicatorsRepository();
  await repository.release(pattern, number);
}

/**
 * Resolves the course's deputy to a document carrying a `number`. Accepts
 * either a populated deputy or a raw ObjectId (callers usually pass a lean
 * course where deputy is not populated).
 */
async function resolveDeputy(course) {
  const ref = course?.deputy;
  if (!ref) return null;
  if (typeof ref === "object" && ref.number != null) return ref;
  const repository = await deputiesRepository();
  return asDeputy(await repository.findById(typeof ref === "object" ? ref._id : ref));
}

/**
 * Returns the stable 2-digit per-deputy course sequence for `course`,
 * assigning it atomically on first use. Two concurrent first-issues for the
 * same course can't both claim a number: the loser of the findOneAndUpdate
 * race releases its reservation and re-reads the winner's value.
 */
async function ensureCourseSequence(course, deputy) {
  const courseId = course._id.toString();
  const deputyId = String(deputy._id);

  if (course.courseSeq != null && String(course.courseSeqDeputy || "") === deputyId) {
    return Number(course.courseSeq);
  }

  const pattern = `CERT-D${String(deputy.number).padStart(2, "0")}`;
  const indicator = await reserveIndicator(pattern);
  const seq = indicator.lastNumber;
  if (seq > DEPUTY_SEQ_MAX) {
    await releaseIndicator(pattern, seq);
    throw new Error(
      `ظرفیت شماره دوره‌های این معاونت (تا ۹۹) تکمیل شده است. (capacity)`
    );
  }

  const courseRepository = await coursesRepository();
  const claimed = await courseRepository.findOneAndUpdate(
    {
      _id: courseId,
      $or: [{ courseSeq: { $exists: false } }, { courseSeqDeputy: { $ne: deputyId } }],
    },
    { $set: { courseSeq: seq, courseSeqDeputy: deputy._id } }
  );

  if (claimed) return seq;

  // Lost the race (or the course already carries a number for this deputy):
  // release our reservation and reuse the stored value.
  await releaseIndicator(pattern, seq);
  const fresh = await courseRepository.findById(courseId, { select: "courseSeq" });
  if (fresh?.courseSeq != null) return Number(fresh.courseSeq);
  throw new Error("تعیین شماره دوره با خطا مواجه شد؛ دوباره تلاش کنید.");
}

/**
 * Builds the 11-digit certificate number [year][deputy][course][issue] and
 * hands the payload to the certificate microservice:
 *   - year:   last 3 digits of the Jalali issuance year (e.g. 1405 -> 405)
 *   - deputy: the course's deputy 2-digit number
 *   - course: per-deputy course sequence (stable, assigned on first issue)
 *   - issue:  per-deputy, per-year sequence, zero-padded to 4 (0001...),
 *             resets each new issuance year
 * e.g. 405 + 01 + 02 + 0042 = 40501020042
 */
export async function processCertificateGeneration({ enrollment, user, course, guestCertificate = null, issueDate = null }) {
  // Vercel demo: certificates are pre-generated and committed to the project,
  // so the generation pipeline is disabled.
  if (certificateGenerationDisabled()) {
    const error = new Error(DEMO_GENERATION_DISABLED_MESSAGE);
    error.code = "DEMO_GENERATION_DISABLED";
    throw error;
  }

  // The issue date feeds both the printed {{issue}} date and the year segment
  // of the certificate number, so back/forward-dated issuance stays coherent.
  // When not provided, issuance is dated "now".
  const nowFa = issueDate
    ? new DateObject({ date: new Date(issueDate * 1000), calendar: persian })
    : new DateObject({ calendar: persian });
  const issuedAt = nowFa.format("YYYY/MM/DD");
  const yearKey = String(nowFa.year % 1000).padStart(3, "0");

  const courseCode = String(course.courseCode || "");
  if (!/^\d{5}$/.test(courseCode)) {
    throw new Error(
      "این دوره کد ۵ رقمی معتبر ندارد. لطفاً کد دوره را با «bun run assign:course-codes» تنظیم کنید."
    );
  }

  // The certificate pipeline dereferences the signatory unconditionally, and
  // the schema keeps it optional (creation happens before signatory setup).
  // Fail BEFORE any sequence number is reserved.
  if (!course?.signatory) {
    throw new Error(
      "این دوره فاقد امضاکننده است. ابتدا امضاکننده را در ویرایش دوره تنظیم کنید."
    );
  }

  // Deputy is mandatory: it is embedded in the certificate number.
  const deputy = await resolveDeputy(course);
  if (!deputy?.number) {
    throw new Error(
      "این دوره فاقد معاونت است. ابتدا معاونت را در ویرایش دوره تنظیم کنید."
    );
  }

  const deputyPart = String(deputy.number).padStart(2, "0");

  // Stable per-deputy course sequence (assigned once; not released on later
  // failure because it is a stable attribute of the course).
  const courseSeq = await ensureCourseSequence(course, deputy);
  const coursePart = String(courseSeq).padStart(2, "0");

  // Per-deputy, per-year issue sequence (released on failure, CAS). The pattern
  // embeds the full issuance year, so a new Jalali year starts a fresh counter
  // at 1 -> the sequence resets each year while staying unique per deputy.
  const issuePattern = `CERT-Y${nowFa.year}-D${deputyPart}`;
  const issueIndicator = await reserveIndicator(issuePattern);
  const issueSeq = issueIndicator.lastNumber;
  if (issueSeq > DEPUTY_ISSUE_MAX) {
    await releaseIndicator(issuePattern, issueSeq);
    throw new Error(
      `ظرفیت شماره گواهی‌های این معاونت در سال (تا ۹۹۹۹) تکمیل شده است. (capacity)`
    );
  }

  const certNumber = `${yearKey}${deputyPart}${coursePart}${String(issueSeq).padStart(4, "0")}`;

  // certificationId must be a 24-hex ObjectId (pydantic validation). For
  // guest certificates we use the guest's own _id (which is an ObjectId).
  const certificationId = guestCertificate
    ? guestCertificate._id.toString()
    : enrollment._id.toString();

  try {
    const renderData = buildCertificateRenderData({
      user,
      course,
      certNumber,
      issuedAt,
      certificationId,
    });

    // Persist the render-data snapshot; the PDF is generated on demand from
    // this document and never stored. Upsert so a re-issue replaces the data.
    await (await certificatesRepository()).findOneAndUpdate(
      { certificationId },
      {
        $set: {
          certificationId,
          kind: guestCertificate ? "guest" : "enrollment",
          certificateNumber: certNumber,
          issuedAt,
          data: renderData,
          status: "issued",
        },
      },
      { upsert: true, new: true, setDefaultsOnInsert: true }
    );
    // Drop any cached render so the next view reflects the new snapshot.
    clearRenderedCertificate(certificationId);

    const usageData = {
      indicator: issueIndicator.id,
      number: issueSeq,
      fullCertificateId: certNumber,
    };
    if (enrollment) usageData.enrollment = enrollment._id;
    if (guestCertificate) usageData.guestCertificate = guestCertificate._id;
    await (await indicatorUsagesRepository()).create(usageData);

    return {
      jobId: certificationId,
      issuedAt,
      certificateUniqueId: certNumber,
      certificateUrl: `/verify/${certificationId}`,
    };
  } catch (error) {
    await releaseIndicator(issuePattern, issueSeq);
    throw error;
  }
}
