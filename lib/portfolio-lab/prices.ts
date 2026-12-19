import { prisma } from '@/lib/prisma';
import { fetchFullOhlcv, fetchRecentOhlcv } from '@/lib/macro-engine/providers/alpha-vantage';
import type { AlignedReturns } from './backtest';

/**
 * Daily total-return series for the Portfolio Lab.
 *
 * Prices come from ohlcv_daily and are topped up from Alpha Vantage (TIME_SERIES_DAILY_ADJUSTED)
 * when stale. Returns are built from the raw close, dividend and split columns:
 *   r_t = s_t · (close_t + div_t) / close_{t-1} − 1
 * rather than from Alpha Vantage's adjusted close, because AV re-adjusts the whole adjusted-close
 * history after every dividend, so appending new adjusted closes to stored ones would create a
 * false jump at the seam. Raw closes, dividends and splits never change.
 */

export type Currency = 'USD' | 'CAD';

export interface TotalReturnSeries {
  ticker: string;
  currency: Currency;
  dates: string[];
  /** Total-return index, 1 at the first date. */
  index: number[];
  /** Last raw (unadjusted) close, in the listing currency. */
  lastClose: number;
  source: 'database' | 'alpha_vantage' | 'database+alpha_vantage';
}

export interface LoadResult {
  series: Record<string, TotalReturnSeries>;
  errors: Record<string, string>;
  fetched: string[];
}

const TICKER_RE = /^[A-Z0-9][A-Z0-9.\-]{0,14}$/;
const STALE_DAYS = 5;
const FULL_REFETCH_GAP_DAYS = 120;
const AV_STAGGER_MS = 850;

const ymd = (d: Date) => d.toISOString().slice(0, 10);
const daysBetween = (a: Date, b: Date) => (b.getTime() - a.getTime()) / 86_400_000;

/** Upper-case a user-entered ticker and map Yahoo-style TSX suffixes to Alpha Vantage's (.TO → .TRT, .V → .TRV). */
export function normalizeTicker(raw: string): string {
  const t = String(raw ?? '').trim().toUpperCase().replace(/\.TO$/, '.TRT').replace(/\.V$/, '.TRV');
  if (!TICKER_RE.test(t)) throw new Error(`"${raw}" is not a valid ticker.`);
  if (/\.(LON|L|PA|DE|HK|T)$/.test(t)) throw new Error(`${t}: only US and Canadian (TSX) listings are supported.`);
  return t;
}

export function currencyOf(ticker: string): Currency {
  return /\.(TRT|TRV)$/.test(ticker) ? 'CAD' : 'USD';
}

export interface RawRow {
  date: Date;
  close: number;
  dividendAmt: number;
  splitCoeff: number;
}

export function buildIndex(rows: RawRow[]): { dates: string[]; index: number[] } {
  const dates: string[] = [];
  const index: number[] = [];
  let prev: RawRow | null = null;
  for (const row of rows) {
    if (!(row.close > 0)) continue;
    if (!prev) {
      dates.push(ymd(row.date));
      index.push(1);
    } else {
      const split = row.splitCoeff > 0 ? row.splitCoeff : 1;
      const r = (split * (row.close + (row.dividendAmt || 0))) / prev.close - 1;
      dates.push(ymd(row.date));
      index.push(index[index.length - 1] * (1 + r));
    }
    prev = row;
  }
  return { dates, index };
}

async function readRows(ticker: string): Promise<RawRow[]> {
  return prisma.ohlcvDaily.findMany({
    where: { ticker },
    select: { date: true, close: true, dividendAmt: true, splitCoeff: true },
    orderBy: { date: 'asc' },
  });
}

async function saveRows(rows: Awaited<ReturnType<typeof fetchFullOhlcv>>) {
  for (let i = 0; i < rows.length; i += 1000) {
    await prisma.ohlcvDaily.createMany({
      data: rows.slice(i, i + 1000).map((r) => ({
        ticker: r.ticker,
        date: r.date,
        open: r.open,
        high: r.high,
        low: r.low,
        close: r.close,
        adjClose: r.adjClose,
        volume: r.volume,
        dividendAmt: r.dividendAmt,
        splitCoeff: r.splitCoeff,
      })),
      skipDuplicates: true,
    });
  }
}

/**
 * Loads total-return series for each ticker. When `topUp` is set, tickers missing from the
 * database or more than a few days stale are fetched from Alpha Vantage (sequentially, within
 * the premium rate limit) and the new rows are stored for next time.
 */
// PORTFOLIO_LAB_OFFLINE=1 (local testing against the production database): prices missing from the
// database are still downloaded, but kept in this process's memory instead of being saved.
const memoryRows = new Map<string, { at: number; rows: RawRow[] }>();

export async function loadTotalReturnSeries(
  tickers: string[],
  opts: { topUp?: boolean; now?: Date } = {}
): Promise<LoadResult> {
  const now = opts.now ?? new Date();
  const series: Record<string, TotalReturnSeries> = {};
  const errors: Record<string, string> = {};
  const fetched: string[] = [];
  let calls = 0;

  for (const ticker of tickers) {
    try {
      let rows = await readRows(ticker);
      let source: TotalReturnSeries['source'] = 'database';
      const noWrite = process.env.PORTFOLIO_LAB_OFFLINE === '1';
      const remembered = noWrite ? memoryRows.get(ticker) : undefined;
      if (remembered && now.getTime() - remembered.at < 6 * 3600e3) {
        const lastStored = rows.length ? rows[rows.length - 1].date.getTime() : 0;
        rows = [...rows, ...remembered.rows.filter((r) => r.date.getTime() > lastStored)];
        if (remembered.rows.length) source = lastStored ? 'database+alpha_vantage' : 'alpha_vantage';
      }
      const last = rows.length ? rows[rows.length - 1].date : null;
      const stale = !last || daysBetween(last, now) > STALE_DAYS;
      if (stale && !remembered && opts.topUp !== false && process.env.ALPHA_VANTAGE_API_KEY) {
        if (calls > 0) await new Promise((r) => setTimeout(r, AV_STAGGER_MS));
        calls += 1;
        try {
          const full = !last || daysBetween(last, now) > FULL_REFETCH_GAP_DAYS;
          const fresh = full ? await fetchFullOhlcv(ticker) : await fetchRecentOhlcv(ticker);
          const newer = fresh.filter((r) => !last || r.date > last).sort((a, b) => a.date.getTime() - b.date.getTime());
          if (newer.length) {
            const raw = newer.map((r) => ({ date: r.date, close: r.close, dividendAmt: r.dividendAmt, splitCoeff: r.splitCoeff }));
            if (noWrite) memoryRows.set(ticker, { at: now.getTime(), rows: raw });
            else await saveRows(newer);
            rows = [...rows, ...raw];
            source = last ? 'database+alpha_vantage' : 'alpha_vantage';
            fetched.push(ticker);
          }
        } catch (err) {
          if (!rows.length) throw err;
          // Stale but usable: keep the stored history and say so.
          errors[ticker] = `Using stored prices through ${ymd(last!)}; refresh failed: ${err instanceof Error ? err.message : String(err)}`;
        }
      }
      if (rows.length < 2) throw new Error('No price history found.');
      const { dates, index } = buildIndex(rows);
      series[ticker] = { ticker, currency: currencyOf(ticker), dates, index, source, lastClose: rows[rows.length - 1].close };
    } catch (err) {
      errors[ticker] = err instanceof Error ? err.message : String(err);
    }
  }
  return { series, errors, fetched };
}

/** Value of a series on each calendar date, carrying the last known value forward (NaN before the first). */
export function forwardFill(dates: string[], values: number[], calendar: string[]): number[] {
  const out = new Array<number>(calendar.length).fill(NaN);
  let j = -1;
  for (let i = 0; i < calendar.length; i += 1) {
    while (j + 1 < dates.length && dates[j + 1] <= calendar[i]) j += 1;
    if (j >= 0) out[i] = values[j];
  }
  return out;
}

/**
 * Converts each series to the base currency and to daily returns on the benchmark's trading
 * calendar. `usdcad` is CAD per USD on the same calendar. The aligned window starts on the first
 * calendar date on which every ticker has a price.
 */
export function alignReturns(
  tickers: string[],
  series: Record<string, TotalReturnSeries>,
  calendar: string[],
  base: Currency,
  usdcad: number[] | null
): AlignedReturns & { startIndex: number; limitingTicker: string | null } {
  const levels = tickers.map((t) => {
    const s = series[t];
    const filled = forwardFill(s.dates, s.index, calendar);
    if (s.currency === base) return filled;
    if (!usdcad) throw new Error('USD/CAD rates are needed to convert currencies.');
    // USD asset in CAD: × CAD-per-USD. CAD asset in USD: ÷ CAD-per-USD.
    return filled.map((v, i) => (s.currency === 'USD' ? v * usdcad[i] : v / usdcad[i]));
  });
  let start = 0;
  let limiting: string | null = null;
  levels.forEach((lv, k) => {
    const first = lv.findIndex((v) => Number.isFinite(v));
    if (first > start) {
      start = first;
      limiting = tickers[k];
    }
  });
  const dates: string[] = [];
  const values: number[][] = [];
  for (let i = start + 1; i < calendar.length; i += 1) {
    dates.push(calendar[i]);
    values.push(levels.map((lv) => lv[i] / lv[i - 1] - 1));
  }
  return { tickers, dates, values, startIndex: start + 1, limitingTicker: limiting };
}
