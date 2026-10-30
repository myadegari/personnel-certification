import { NextResponse } from 'next/server';
import dbConnect from '@/lib/dbConnect';
import { usersRepository } from '@/lib/db/repositories/users';
import { hydrateDeputies } from '@/lib/db/hydrate';
import { requireStaffOrDeputyHead } from '@/lib/authGuard';
import { escapeRegex } from '@/lib/utils';

// GET: Search users by name (staff + deputy heads, for signatory pickers)
export async function GET(request) {
  const { error } = await requireStaffOrDeputyHead();
  if (error) return error;

  try {
    const { searchParams } = new URL(request.url);
    const query = escapeRegex((searchParams.get('q') || '').trim()).slice(0, 100);

    if (!query) {
      return NextResponse.json([]);
    }

    await dbConnect();

    const users = await (await usersRepository()).find(
      {
        $or: [
          { firstName: { $regex: query, $options: 'i' } },
          { lastName: { $regex: query, $options: 'i' } },
        ],
      },
      { select: 'firstName lastName deputy', limit: 10 }
    );

    await hydrateDeputies(users, ['deputy'], { fields: ['name', 'units'] });

    return NextResponse.json(users);
  } catch (err) {
    return NextResponse.json({ error: 'Server error' }, { status: 500 });
  }
}
