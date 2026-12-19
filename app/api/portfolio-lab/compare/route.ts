import { NextRequest, NextResponse } from 'next/server';
import { requireMember } from '@/lib/portfolio-lab/access';
import { comparePortfolios } from '@/lib/portfolio-lab/analyze';
import { labErrorResponse } from '@/lib/portfolio-lab/http';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

/** Portfolio Lab (Beta): two portfolios side by side over their common history. Members only; read-only. */
export async function POST(request: NextRequest) {
  const gate = await requireMember();
  if (!gate.ok) return gate.response;
  try {
    return NextResponse.json(await comparePortfolios(await request.json()), { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    return labErrorResponse(error, 'The comparison failed. Try fewer tickers.', 'Portfolio comparison failed');
  }
}
