import { NextRequest, NextResponse } from 'next/server';
import { requireMember } from '@/lib/portfolio-lab/access';
import { labErrorResponse } from '@/lib/portfolio-lab/http';
import { OptimizerInputError } from '@/lib/portfolio-lab/optimizer-service';
import { runModel } from '@/lib/portfolio-lab/run-model';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

/** Runs a portfolio model (regime optimizer, equal weight, inverse volatility) on tickers. Members only; nothing is saved. */
export async function POST(request: NextRequest) {
  const gate = await requireMember();
  if (!gate.ok) return gate.response;
  try {
    return NextResponse.json(await runModel(await request.json()), { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    if (error instanceof OptimizerInputError) return NextResponse.json({ error: error.message }, { status: 400 });
    return labErrorResponse(error, 'The model run failed. Try fewer tickers.', 'Run model failed');
  }
}
