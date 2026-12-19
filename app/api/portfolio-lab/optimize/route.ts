import { NextRequest, NextResponse } from 'next/server';
import { requireMember } from '@/lib/portfolio-lab/access';
import { OptimizerInputError, runOptimizer } from '@/lib/portfolio-lab/optimizer-service';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

/** Regime Allocation (Beta): research-selected optimizer for a stock selection or the S&P 500. Members only; nothing is booked. */
export async function POST(request: NextRequest) {
  const gate = await requireMember();
  if (!gate.ok) return gate.response;
  try {
    const result = await runOptimizer(await request.json());
    return NextResponse.json(result, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    if (error instanceof OptimizerInputError || (error instanceof Error && /infeasible|valid ticker|supported/i.test(error.message))) {
      return NextResponse.json({ error: error.message }, { status: 400 });
    }
    console.error('Regime optimizer failed:', error);
    return NextResponse.json({ error: 'The optimization failed. Try fewer tickers or the default settings.' }, { status: 500 });
  }
}
