import { NextRequest, NextResponse } from 'next/server';
import { isPortfolioManager, requireMember } from '@/lib/portfolio-lab/access';
import { prisma } from '@/lib/prisma';

export const dynamic = 'force-dynamic';

export async function GET(_req: NextRequest, { params }: { params: { id: string } }) {
  const gate = await requireMember();
  if (!gate.ok) return gate.response;
  const p = await prisma.savedPortfolio.findFirst({ where: { id: params.id, archivedAt: null } });
  if (!p) return NextResponse.json({ error: 'Not found' }, { status: 404 });
  return NextResponse.json({ portfolio: p });
}

/** Archive (soft delete): the person who saved it, or the Portfolio Manager. */
export async function DELETE(_req: NextRequest, { params }: { params: { id: string } }) {
  const gate = await requireMember();
  if (!gate.ok) return gate.response;
  const p = await prisma.savedPortfolio.findFirst({ where: { id: params.id, archivedAt: null } });
  if (!p) return NextResponse.json({ error: 'Not found' }, { status: 404 });
  if (p.createdById !== gate.viewer.userId && !(await isPortfolioManager(gate.viewer.userId))) {
    return NextResponse.json({ error: 'Only the person who saved it or the Portfolio Manager can remove it.' }, { status: 403 });
  }
  await prisma.savedPortfolio.update({ where: { id: p.id }, data: { archivedAt: new Date() } });
  return NextResponse.json({ ok: true });
}
