import { NextRequest, NextResponse } from 'next/server';
import { requireMember } from '@/lib/portfolio-lab/access';
import { labErrorResponse } from '@/lib/portfolio-lab/http';
import { OptimizerInputError } from '@/lib/portfolio-lab/optimizer-service';
import { proposeRebalance } from '@/lib/portfolio-lab/rebalance';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

/**
 * Proposed re-weighting of the fund (or a sample basket) under the current regime's research optimizer.
 * Members only. A proposal: nothing is booked.
 */
export async function POST(request: NextRequest) {
  const gate = await requireMember();
  if (!gate.ok) return gate.response;
  try {
    return NextResponse.json(await proposeRebalance(await request.json()), { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    if (error instanceof OptimizerInputError) return NextResponse.json({ error: error.message }, { status: 400 });
    return labErrorResponse(error, 'The proposal failed. Try again in a minute.', 'Regime rebalance failed');
  }
}
