import { NextResponse } from 'next/server';
import { requireMember } from '@/lib/portfolio-lab/access';
import { loadModelState, loadUniverse, regimeStats } from '@/lib/portfolio-lab/optimizer-service';

export const dynamic = 'force-dynamic';

/** S&P 500 universe for the stock filter, with each stock's regime-model expected return. Members only. */
export async function GET() {
  const gate = await requireMember();
  if (!gate.ok) return gate.response;
  try {
    const [universe, { state }] = await Promise.all([loadUniverse(), loadModelState()]);
    const stats = regimeStats(state, universe.rows, 'current');
    return NextResponse.json(
      {
        asOf: universe.asOf, holdingsAsOf: universe.holdingsAsOf, loadingsWindowEnd: universe.loadingsWindowEnd, sources: universe.sources,
        regime: state.currentRegime, modelAsOf: state.asOf, factors: state.factors,
        screen: (state as unknown as { screen?: { weights: Record<string, Record<string, number>>; pick: string } }).screen ?? null,
        rows: universe.rows.map((r, i) => ({ ...r, ...stats[i] })),
      },
      { headers: { 'Cache-Control': 'private, max-age=300' } }
    );
  } catch (error) {
    console.error('Universe load failed:', error);
    return NextResponse.json({ error: 'The S&P 500 universe has not been built yet.' }, { status: 404 });
  }
}
