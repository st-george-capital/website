import { prisma } from '@/lib/prisma';

/**
 * USD/CAD for the Portfolio Lab's currency toggle and for converting TSX listings to USD.
 * Source: FRED DEXCAUS (Canadian dollars per 1 U.S. dollar, noon buying rates), via FRED's public
 * CSV download, cached in fx_rate_daily as pair "USDCAD".
 */

export const USDCAD = 'USDCAD';
const FRED_CSV = 'https://fred.stlouisfed.org/graph/fredgraph.csv?id=';
const STALE_DAYS = 6;

export interface FxSeries {
  dates: string[];
  rates: number[];
}

/** Parses FRED's CSV download (header "observation_date,ID" or "DATE,ID"; a missing value is "." or empty). */
export function parseFredCsv(text: string): { date: string; value: number }[] {
  const out: { date: string; value: number }[] = [];
  for (const line of text.trim().split(/\r?\n/).slice(1)) {
    const [date, raw] = line.split(',');
    const value = Number(raw);
    if (/^\d{4}-\d{2}-\d{2}$/.test(date) && raw !== undefined && raw.trim() !== '' && raw !== '.' && Number.isFinite(value)) {
      out.push({ date, value });
    }
  }
  return out;
}

export async function fetchFredSeries(id: string): Promise<{ date: string; value: number }[]> {
  const res = await fetch(`${FRED_CSV}${encodeURIComponent(id)}`, { cache: 'no-store' });
  if (!res.ok) throw new Error(`FRED ${id}: HTTP ${res.status}`);
  const rows = parseFredCsv(await res.text());
  if (!rows.length) throw new Error(`FRED ${id}: no observations`);
  return rows;
}

/** Loads USD/CAD (CAD per USD), refreshing from FRED when the cache is stale. */
export async function loadUsdCad(opts: { topUp?: boolean } = {}): Promise<FxSeries> {
  let cached: { date: Date; rate: number }[] = [];
  let tableReady = true;
  try {
    cached = await prisma.fxRateDaily.findMany({
      where: { pair: USDCAD },
      select: { date: true, rate: true },
      orderBy: { date: 'asc' },
    });
  } catch {
    tableReady = false; // Migration not applied yet: fall back to FRED without caching.
  }
  const last = cached.length ? cached[cached.length - 1].date : null;
  const stale = !last || (Date.now() - last.getTime()) / 86_400_000 > STALE_DAYS;
  if (stale && opts.topUp !== false) {
    const rows = await fetchFredSeries('DEXCAUS');
    const newer = rows.filter((r) => !last || r.date > last.toISOString().slice(0, 10));
    if (tableReady && newer.length) {
      for (let i = 0; i < newer.length; i += 2000) {
        await prisma.fxRateDaily.createMany({
          data: newer.slice(i, i + 2000).map((r) => ({ pair: USDCAD, date: new Date(`${r.date}T00:00:00Z`), rate: r.value, source: 'fred' })),
          skipDuplicates: true,
        });
      }
    }
    if (!tableReady || !cached.length) return { dates: rows.map((r) => r.date), rates: rows.map((r) => r.value) };
    cached = [...cached, ...newer.map((r) => ({ date: new Date(`${r.date}T00:00:00Z`), rate: r.value }))];
  }
  return { dates: cached.map((r) => r.date.toISOString().slice(0, 10)), rates: cached.map((r) => r.rate) };
}
