import { NextRequest, NextResponse } from 'next/server';
import { requireMember } from '@/lib/portfolio-lab/access';
import { describeSymbols, searchSymbols } from '@/lib/portfolio-lab/symbols';

export const dynamic = 'force-dynamic';

/**
 * Ticker search by symbol or company name (typo-tolerant), or names for a list of tickers:
 *   GET /api/portfolio-lab/search?q=royal bank
 *   GET /api/portfolio-lab/search?describe=AAPL,RY.TO
 * Members only.
 */
export async function GET(request: NextRequest) {
  const gate = await requireMember();
  if (!gate.ok) return gate.response;
  const q = (request.nextUrl.searchParams.get('q') ?? '').slice(0, 60);
  const describe = request.nextUrl.searchParams.get('describe');
  try {
    if (describe !== null) {
      const tickers = describe.split(',').map((t) => t.trim()).filter(Boolean).slice(0, 600);
      return NextResponse.json({ names: await describeSymbols(tickers) }, { headers: { 'Cache-Control': 'private, max-age=3600' } });
    }
    return NextResponse.json({ results: await searchSymbols(q, 10) }, { headers: { 'Cache-Control': 'private, max-age=300' } });
  } catch (error) {
    console.error('Ticker search failed:', error);
    return NextResponse.json({ error: 'Search is unavailable.' }, { status: 500 });
  }
}
