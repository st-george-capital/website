import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { requireAuth } from '@/lib/auth';
import { logPortfolioAudit, requirePortfolioManager } from '@/lib/portfolio-lab/access';

// Fields a Portfolio Manager may edit directly. Quantity and cost changes should normally go
// through a booked trade (POST /api/trades) so cash and the trade history stay consistent.
const EDITABLE_TEXT_FIELDS = ['assetType', 'notes', 'sector', 'region', 'strategyTag'] as const;

// Force dynamic rendering to prevent static generation issues
export const dynamic = 'force-dynamic';

export async function GET(
  request: NextRequest,
  { params }: { params: { id: string } }
) {
  try {
    await requireAuth();

    const holding = await prisma.holding.findUnique({
      where: { id: params.id },
      include: {
        transactions: {
          orderBy: { date: 'desc' },
        },
      },
    });

    if (!holding) {
      return NextResponse.json(
        { error: 'Holding not found' },
        { status: 404 }
      );
    }

    return NextResponse.json(holding);
  } catch (error) {
    console.error('Get holding error:', error);
    return NextResponse.json(
      { error: 'Failed to fetch holding' },
      { status: 500 }
    );
  }
}

export async function PATCH(
  request: NextRequest,
  { params }: { params: { id: string } }
) {
  try {
    const gate = await requirePortfolioManager();
    if (!gate.ok) return gate.response;

    const body = await request.json();
    const data: Record<string, unknown> = {};
    for (const field of EDITABLE_TEXT_FIELDS) {
      if (body[field] !== undefined) data[field] = body[field] === null ? null : String(body[field]);
    }
    if (typeof body.visible === 'boolean') data.visible = body.visible;
    if (body.quantity !== undefined && body.quantity !== '') data.quantity = parseFloat(body.quantity);
    if (body.costBasis !== undefined && body.costBasis !== '') data.costBasis = parseFloat(body.costBasis);
    if (body.entryDate) data.entryDate = new Date(body.entryDate);
    if (Object.values(data).some((v) => typeof v === 'number' && !Number.isFinite(v))) {
      return NextResponse.json({ error: 'Quantity and cost basis must be numbers' }, { status: 400 });
    }

    const before = await prisma.holding.findUnique({ where: { id: params.id } });
    if (!before) return NextResponse.json({ error: 'Holding not found' }, { status: 404 });

    const holding = await prisma.holding.update({ where: { id: params.id }, data });

    await logPortfolioAudit(prisma, gate.viewer, {
      action: 'holding.update',
      entity: 'Holding',
      entityId: holding.id,
      payload: JSON.parse(JSON.stringify({ ticker: holding.ticker, changes: data, before: { quantity: before.quantity, costBasis: before.costBasis } })),
    });

    return NextResponse.json(holding);
  } catch (error) {
    console.error('Update holding error:', error);
    return NextResponse.json(
      { error: 'Failed to update holding' },
      { status: 500 }
    );
  }
}

export async function DELETE(
  request: NextRequest,
  { params }: { params: { id: string } }
) {
  try {
    const gate = await requirePortfolioManager();
    if (!gate.ok) return gate.response;

    const removed = await prisma.holding.delete({
      where: { id: params.id },
    });

    await logPortfolioAudit(prisma, gate.viewer, {
      action: 'holding.delete',
      entity: 'Holding',
      entityId: removed.id,
      payload: { ticker: removed.ticker, quantity: removed.quantity, costBasis: removed.costBasis },
    });

    return NextResponse.json({ success: true });
  } catch (error) {
    console.error('Delete holding error:', error);
    return NextResponse.json(
      { error: 'Failed to delete holding' },
      { status: 500 }
    );
  }
}

