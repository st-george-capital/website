import { NextRequest, NextResponse } from 'next/server';
import { requireMember } from '@/lib/portfolio-lab/access';
import { analyze, applyShortHistory, factorContext, prepareInputs, withProxies } from '@/lib/portfolio-lab/analyze';
import { labErrorResponse } from '@/lib/portfolio-lab/http';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

/** Portfolio Lab (Beta): backtest, risk metrics, factor exposures and allocation. Members only; read-only for the fund. */
export async function POST(request: NextRequest) {
  const gate = await requireMember();
  if (!gate.ok) return gate.response;
  try {
    const { req, prepared } = await prepareInputs(await request.json());
    const [withSectors, ctx] = await Promise.all([withProxies(prepared), factorContext().catch(() => null)]);
    const { inputs, info } = applyShortHistory(withSectors, req.start, req.shortHistory);
    const result = analyze(inputs, {
      start: req.start, rebalance: req.rebalance, costBps: req.costBps, factorModel: req.factorModel,
      classes: ctx?.classes, tiltScale: ctx?.tiltScale, shortHistory: info,
    });
    return NextResponse.json(result, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    return labErrorResponse(error, 'The analysis failed. Try again, or use fewer tickers.', 'Portfolio Lab analyze failed');
  }
}
