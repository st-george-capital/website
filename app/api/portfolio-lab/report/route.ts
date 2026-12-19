import { promises as fs } from 'node:fs';
import path from 'node:path';
import { NextResponse } from 'next/server';
import { requireMember } from '@/lib/portfolio-lab/access';

export const dynamic = 'force-dynamic';

const FILE = path.join(process.cwd(), 'reports', 'regime-allocation', 'report.pdf');

/** The Regime Allocation research report (PDF). Members only; the file is not in public/. */
export async function GET(request: Request) {
  const gate = await requireMember();
  if (!gate.ok) return gate.response;
  let pdf: Buffer;
  try {
    pdf = await fs.readFile(FILE);
  } catch {
    return NextResponse.json({ error: 'The report PDF has not been built yet.' }, { status: 404 });
  }
  const download = new URL(request.url).searchParams.get('download') === '1';
  return new NextResponse(new Uint8Array(pdf), {
    headers: {
      'Content-Type': 'application/pdf',
      'Content-Disposition': `${download ? 'attachment' : 'inline'}; filename="sgc-regime-allocation-report.pdf"`,
      'Cache-Control': 'private, no-store',
      'X-Robots-Tag': 'noindex',
    },
  });
}

/** Lets the dashboard check whether the PDF exists without downloading it. */
export async function HEAD() {
  const gate = await requireMember();
  if (!gate.ok) return new NextResponse(null, { status: gate.response.status });
  try {
    await fs.access(FILE);
    return new NextResponse(null, { status: 200, headers: { 'Content-Type': 'application/pdf' } });
  } catch {
    return new NextResponse(null, { status: 404 });
  }
}
