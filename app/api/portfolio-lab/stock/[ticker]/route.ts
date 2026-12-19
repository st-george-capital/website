import { NextRequest, NextResponse } from 'next/server';
import { requireMember } from '@/lib/portfolio-lab/access';
import { labErrorResponse } from '@/lib/portfolio-lab/http';
import { stockDetail } from '@/lib/portfolio-lab/stock-detail';

export const dynamic = 'force-dynamic';
export const maxDuration = 30;

/** Stock detail: multiples, performance vs SPY, factor loadings and news. Members only. */
export async function GET(_req: NextRequest, { params }: { params: { ticker: string } }) {
  const gate = await requireMember();
  if (!gate.ok) return gate.response;
  try {
    return NextResponse.json(await stockDetail(decodeURIComponent(params.ticker)), { headers: { 'Cache-Control': 'private, max-age=300' } });
  } catch (error) {
    return labErrorResponse(error, 'Could not load this stock.', 'Stock detail failed');
  }
}
