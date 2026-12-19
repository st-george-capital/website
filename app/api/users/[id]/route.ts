import { NextRequest, NextResponse } from 'next/server';
import { getServerSession } from 'next-auth/next';
import { authOptions } from '@/lib/auth';
import { prisma } from '@/lib/prisma';

const ALLOWED_ROLES = new Set(['visitor', 'user', 'editor', 'admin']);


export async function PATCH(
  req: NextRequest,
  { params }: { params: { id: string } }
) {
  try {
    const session = await getServerSession(authOptions);
    if (!session || session.user.role !== 'admin') {
      return NextResponse.json(
        { error: 'Unauthorized' },
        { status: 401 }
      );
    }

    // Only tags and role can change here. Portfolio Manager is not a role value and cannot be
    // granted through this route; see scripts/portfolio-lab/grant-pm.cjs.
    const { tags, role } = await req.json();
    if (role !== undefined && !ALLOWED_ROLES.has(role)) {
      return NextResponse.json({ error: 'Unknown role' }, { status: 400 });
    }
    if (tags !== undefined && (!Array.isArray(tags) || tags.some((t: unknown) => typeof t !== 'string'))) {
      return NextResponse.json({ error: 'Tags must be a list of strings' }, { status: 400 });
    }

    // Build update object
    const updateData: any = {};
    if (tags !== undefined) {
      updateData.tags = tags;
    }
    if (role !== undefined) {
      updateData.role = role;
    }

    if (Object.keys(updateData).length === 0) {
      return NextResponse.json(
        { error: 'No valid fields to update' },
        { status: 400 }
      );
    }

    const user = await prisma.user.update({
      where: { id: params.id },
      data: updateData,
      select: {
        id: true,
        email: true,
        name: true,
        role: true,
        tags: true,
        emailVerified: true,
        createdAt: true,
      },
    });

    return NextResponse.json(user);
  } catch (error) {
    console.error('Error updating user:', error);
    return NextResponse.json(
      { error: 'Failed to update user' },
      { status: 500 }
    );
  }
}