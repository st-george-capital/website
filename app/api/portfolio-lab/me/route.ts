import { NextResponse } from 'next/server';
import { getServerSession } from 'next-auth/next';
import { authOptions } from '@/lib/auth';
import { isMemberRole, isPortfolioManager } from '@/lib/portfolio-lab/access';

export const dynamic = 'force-dynamic';

/** Tells the dashboard what the signed-in user may do with the fund portfolio. Read-only. */
export async function GET() {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: 'Sign in required' }, { status: 401 });
  const portfolioManager = await isPortfolioManager(session.user.id);
  return NextResponse.json(
    { role: session.user.role, isMember: isMemberRole(session.user.role), isPortfolioManager: portfolioManager },
    { headers: { 'Cache-Control': 'no-store' } }
  );
}
