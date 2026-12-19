import { NextResponse } from 'next/server';
import { getServerSession } from 'next-auth';
import { revalidatePath } from 'next/cache';
import { prisma } from '@/lib/prisma';
import { authOptions } from '@/lib/auth';
import { isPortfolioManager, logPortfolioAudit } from '@/lib/portfolio-lab/access';

// Settings that change the fund's books; only the Portfolio Manager may set them.
const PORTFOLIO_MANAGER_KEYS = new Set(['initialCash']);

// Force dynamic rendering to prevent static generation issues
export const dynamic = 'force-dynamic';

export async function GET() {
  try {
    // Keys starting with "internal:" hold app data (e.g. Our Take draft authors) and are never returned here.
    const settings = await prisma.settings.findMany({ where: { NOT: { key: { startsWith: 'internal:' } } } });
    
    // Convert to key-value object
    const settingsObj: Record<string, string> = {};
    settings.forEach(setting => {
      settingsObj[setting.key] = setting.value;
    });
    
    return NextResponse.json(settingsObj);
  } catch (error) {
    console.error('Error fetching settings:', error);
    return NextResponse.json({ error: 'Failed to fetch settings' }, { status: 500 });
  }
}

export async function POST(request: Request) {
  try {
    const session = await getServerSession(authOptions);
    
    if (!session || session.user?.role !== 'admin') {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const data = await request.json();
    const { key, value } = data;
    if (typeof key !== 'string' || key.startsWith('internal:')) {
      return NextResponse.json({ error: 'This setting cannot be changed here.' }, { status: 400 });
    }
    if (PORTFOLIO_MANAGER_KEYS.has(key)) {
      if (!(await isPortfolioManager(session.user.id))) {
        return NextResponse.json({ error: 'Only the Portfolio Manager can change this setting.' }, { status: 403 });
      }
      await logPortfolioAudit(prisma, {
        userId: session.user.id, email: session.user.email, name: session.user.name ?? null, role: session.user.role,
      }, { action: 'settings.update', entity: 'Settings', entityId: key, payload: { key, value: String(value) } });
    }

    const setting = await prisma.settings.upsert({
      where: { key },
      update: { value },
      create: { key, value },
    });

    revalidatePath('/');
    revalidatePath('/charity');
    revalidatePath('/dashboard/settings');

    return NextResponse.json(setting);
  } catch (error) {
    console.error('Error updating setting:', error);
    return NextResponse.json({ error: 'Failed to update setting' }, { status: 500 });
  }
}
