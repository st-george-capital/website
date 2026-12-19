import { NextRequest, NextResponse } from 'next/server';
import { requireMember } from '@/lib/portfolio-lab/access';
import { prepareInputs, stressTest } from '@/lib/portfolio-lab/analyze';
import { labErrorResponse } from '@/lib/portfolio-lab/http';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

/** Portfolio Lab (Beta): historical crisis replays vs the S&P 500 and hypothetical factor shocks. Members only. */
export async function POST(request: NextRequest) {
  const gate = await requireMember();
  if (!gate.ok) return gate.response;
  try {
    const { prepared } = await prepareInputs(await request.json());
    const report = await stressTest(prepared);
    return NextResponse.json({ ...report, warnings: prepared.warnings }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    return labErrorResponse(error, 'The stress test failed. Try again, or use fewer tickers.', 'Portfolio Lab stress test failed');
  }
}
