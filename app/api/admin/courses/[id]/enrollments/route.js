import { NextResponse } from 'next/server';
import dbConnect from '@/lib/dbConnect';
import { enrollmentsRepository, countByStatus } from '@/lib/db/repositories/enrollments';
import { hydrateUsers } from '@/lib/db/hydrate';
import { guestCertificatesRepository } from '@/lib/db/repositories/guest-certificates';
import { coursesRepository } from '@/lib/db/repositories/courses';
import { requireAdmin } from '@/lib/authGuard';

export async function GET(request, { params }) {
  const { error } = await requireAdmin();
  if (error) return error;

  try {
    const { id: courseId } = await params;
    const { searchParams } = new URL(request.url);
    const page = parseInt(searchParams.get('page') || '1');
    const limit = parseInt(searchParams.get('limit') || '10');
    const skip = (page - 1) * limit;
    const statusFilter = searchParams.get('status');

    await dbConnect();

    const course = await (await coursesRepository()).findById(courseId);
    if (!course) {
      return NextResponse.json({ error: 'Course not found' }, { status: 404 });
    }

    const query = { course: courseId };
    if (statusFilter && ["PENDING", "APPROVED", "REJECTED"].includes(statusFilter)) {
      query.status = statusFilter;
    }

    // Pagination is applied after merging with guest rows, so both sources
    // are fetched in full (per-course volumes are bounded by the 9999-number
    // certificate capacity).
    const enrollmentRepository = await enrollmentsRepository();
    const enrollments = await hydrateUsers(
      await enrollmentRepository.find(query, { sort: { createdAt: -1 } }),
      ["user"],
      { fields: ["firstName", "lastName", "personnelNumber"] }
    );
      
    // Certificates issued directly (admin actions / deputy issuance) for
    // persons without an account have no Enrollment; they are merged into the
    // same list so admins can see and download them here.
    const guests = await (await guestCertificatesRepository()).find(
      { course: courseId },
      { sort: { createdAt: -1 } }
    );

    const guestRows = guests.map((g) => ({
      _id: g._id,
      isGuest: true,
      status: null,
      user: {
        firstName: g.fullName,
        lastName: '',
        personnelNumber: null,
        nationalId: g.nationalId,
      },
      certificateUniqueId: g.certificateNumber,
      certificateUrl: g.certificateUrl || `/verify/${g._id}`,
      jobId: g.jobId,
      certificateStatus: g.certificateStatus,
      issuedAt: g.issuedAt,
      createdAt: g.createdAt,
    }));

    // Guest rows have no enrollment status, so the status filter only applies
    // to enrollments; guests surface under the unfiltered view only.
    const allRows = statusFilter
      ? [...enrollments]
      : [...enrollments, ...guestRows];
    allRows.sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));

    const totalEnrollments = allRows.length;
    const pageCount = Math.ceil(totalEnrollments / limit) || 1;
    const pageRows = allRows.slice(skip, skip + limit);

    // Unfiltered status breakdown for the summary stat cards.
    const statusCounts = await countByStatus(enrollmentRepository, { course: course._id });
    const counts = { PENDING: 0, APPROVED: 0, REJECTED: 0, GUEST: guests.length };
    for (const [status, count] of Object.entries(statusCounts)) {
      if (status in counts) counts[status] = count;
    }
    counts.total = counts.PENDING + counts.APPROVED + counts.REJECTED;

    return NextResponse.json({
      course,
      enrollments: pageRows,
      counts,
      pagination: {
        totalEnrollments,
        pageCount,
        currentPage: page,
      },
    });
  } catch (error) {
    return NextResponse.json({ error: 'Server error' }, { status: 500 });
  }
}
