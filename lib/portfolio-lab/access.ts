import { NextResponse } from 'next/server';
import { getServerSession } from 'next-auth/next';
import type { Prisma, PrismaClient } from '@prisma/client';
import { authOptions } from '@/lib/auth';
import { prisma } from '@/lib/prisma';

/**
 * Access rules for the fund portfolio and the Portfolio Lab (Beta).
 *
 * - Members (user / editor / admin) may view the Lab and run backtests.
 * - Only a Portfolio Manager may book trades or change holdings. Portfolio Manager is held in
 *   addition to User.role and lives in portfolio_manager_grants, which is written only by
 *   scripts/portfolio-lab/grant-pm.cjs. Being an admin does not make someone a PM.
 * - The grant is read from the database on every request (not from the session token), so a
 *   revoke takes effect immediately. Any error reading it denies access.
 */

export const MEMBER_ROLES = new Set(['user', 'editor', 'admin']);
export const PM_SCOPE_FUND = 'fund';

export interface PortfolioViewer {
  userId: string;
  email: string;
  name: string | null;
  role: string;
}

export type Gate = { ok: true; viewer: PortfolioViewer } | { ok: false; response: NextResponse };

export const isMemberRole = (role: string | null | undefined) => MEMBER_ROLES.has(role ?? '');

async function currentViewer(): Promise<PortfolioViewer | null> {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return null;
  return {
    userId: session.user.id,
    email: session.user.email,
    name: session.user.name ?? null,
    role: session.user.role,
  };
}

/** True when the user holds an active Portfolio Manager grant for the scope. Fails closed. */
export async function isPortfolioManager(userId: string, scope: string = PM_SCOPE_FUND): Promise<boolean> {
  try {
    const grant = await prisma.portfolioManagerGrant.findFirst({
      where: { userId, scope, revokedAt: null },
      select: { id: true },
    });
    return !!grant;
  } catch (error) {
    console.error('Portfolio Manager check failed; denying access:', error);
    return false;
  }
}

export async function requireMember(): Promise<Gate> {
  const viewer = await currentViewer();
  if (!viewer) return { ok: false, response: NextResponse.json({ error: 'Sign in required' }, { status: 401 }) };
  if (!isMemberRole(viewer.role)) {
    return { ok: false, response: NextResponse.json({ error: 'Members only' }, { status: 403 }) };
  }
  return { ok: true, viewer };
}

export async function requirePortfolioManager(scope: string = PM_SCOPE_FUND): Promise<Gate> {
  const viewer = await currentViewer();
  if (!viewer) return { ok: false, response: NextResponse.json({ error: 'Sign in required' }, { status: 401 }) };
  if (!(await isPortfolioManager(viewer.userId, scope))) {
    return {
      ok: false,
      response: NextResponse.json({ error: 'Only the Portfolio Manager can do this' }, { status: 403 }),
    };
  }
  return { ok: true, viewer };
}

type AuditClient = PrismaClient | Prisma.TransactionClient;

export async function logPortfolioAudit(
  client: AuditClient,
  viewer: PortfolioViewer,
  entry: { action: string; entity?: string; entityId?: string | null; payload?: Prisma.InputJsonValue }
) {
  await client.portfolioAuditLog.create({
    data: {
      actorId: viewer.userId,
      actorEmail: viewer.email,
      action: entry.action,
      entity: entry.entity ?? null,
      entityId: entry.entityId ?? null,
      payload: entry.payload ?? {},
    },
  });
}
