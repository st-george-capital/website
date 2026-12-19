import { promises as fs } from 'node:fs';
import path from 'node:path';
import { NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { requireMember } from '@/lib/portfolio-lab/access';

export const dynamic = 'force-dynamic';

const FILE = path.join(process.cwd(), 'reports', 'regime-allocation', 'dashboard.json');

/**
 * Regime Allocation (Beta): the latest research run and the paper track. Members only.
 * Prefers the newest run uploaded to the database (monthly refreshes); falls back to the run
 * committed with the report in reports/regime-allocation/dashboard.json.
 */
export async function GET() {
  const gate = await requireMember();
  if (!gate.ok) return gate.response;

  let run: unknown = null;
  let source: 'database' | 'file' | null = null;
  let paperTrack: unknown[] = [];
  try {
    // Development only: REGIME_RUN_SOURCE=file previews the committed run before it is uploaded.
    const fileOnly = process.env.NODE_ENV !== 'production' && process.env.REGIME_RUN_SOURCE === 'file';
    const latest = fileOnly ? null : await prisma.regimeAllocationRun.findFirst({ where: { status: 'completed' }, orderBy: { createdAt: 'desc' } });
    if (latest) {
      run = latest.payload;
      source = 'database';
    }
    paperTrack = await prisma.regimeAllocationPaperTrack.findMany({ orderBy: { asOfDate: 'asc' } });
  } catch {
    // Tables not created yet: use the committed run only.
  }
  if (!run) {
    try {
      run = JSON.parse(await fs.readFile(FILE, 'utf8'));
      source = 'file';
    } catch {
      return NextResponse.json({ error: 'No research run has been published yet.' }, { status: 404 });
    }
  }
  return NextResponse.json({ source, run, paperTrack }, { headers: { 'Cache-Control': 'no-store' } });
}
