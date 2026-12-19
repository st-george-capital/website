import { NextRequest, NextResponse } from 'next/server';
import { requireMember } from '@/lib/portfolio-lab/access';
import { InputError } from '@/lib/portfolio-lab/analyze';
import { listSaved, parseSavedPortfolio } from '@/lib/portfolio-lab/saved';
import { prisma } from '@/lib/prisma';

export const dynamic = 'force-dynamic';

/** Saved portfolios (research only, never booked). Members can list and save. */
export async function GET() {
  const gate = await requireMember();
  if (!gate.ok) return gate.response;
  try {
    return NextResponse.json({ portfolios: await listSaved() }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    console.error('Saved portfolios unavailable:', error);
    return NextResponse.json({ portfolios: [], unavailable: true });
  }
}

export async function POST(request: NextRequest) {
  const gate = await requireMember();
  if (!gate.ok) return gate.response;
  try {
    const data = parseSavedPortfolio(await request.json());
    const saved = await prisma.savedPortfolio.create({
      data: { ...data, params: data.params as object, dataVersion: data.dataVersion as object, holdings: data.holdings as object,
        createdById: gate.viewer.userId, createdByName: gate.viewer.name ?? gate.viewer.email },
    });
    return NextResponse.json({ portfolio: saved }, { status: 201 });
  } catch (error) {
    if (error instanceof InputError) return NextResponse.json({ error: error.message }, { status: 400 });
    console.error('Save portfolio failed:', error);
    return NextResponse.json({ error: 'Saving failed. The saved-portfolio table may not exist yet.' }, { status: 500 });
  }
}
