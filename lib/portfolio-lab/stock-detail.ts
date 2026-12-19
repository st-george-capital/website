import { Matrix, solve } from 'ml-matrix';
import { InputError } from './analyze';
import { loadFactorData } from './factors';
import { forwardFill, loadTotalReturnSeries, normalizeTicker } from './prices';
import { loadUniverse } from './optimizer-service';
import { describeSymbols } from './symbols';

/**
 * Everything the stock detail panel shows: multiples, recent performance vs SPY, factor loadings and news.
 * Fundamentals come from the S&P 500 universe file when the stock is a member, otherwise from Alpha Vantage
 * OVERVIEW (cached for a day). News: Alpha Vantage NEWS_SENTIMENT (cached for an hour; US listings only).
 */
const display = (t: string) => t.replace(/\.TRT$/, '.TO').replace(/\.TRV$/, '.V');
const cache = new Map<string, { at: number; value: unknown }>();
async function cached<T>(key: string, ttlMs: number, fn: () => Promise<T>): Promise<T> {
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < ttlMs) return hit.value as T;
  const value = await fn();
  if (cache.size > 400) cache.clear();
  cache.set(key, { at: Date.now(), value });
  return value;
}

const num = (v: unknown) => {
  const x = typeof v === 'string' ? parseFloat(v) : typeof v === 'number' ? v : NaN;
  return Number.isFinite(x) ? x : null;
};

async function av(params: Record<string, string>) {
  const key = process.env.ALPHA_VANTAGE_API_KEY;
  if (!key) return null;
  const url = `https://www.alphavantage.co/query?${new URLSearchParams({ ...params, apikey: key })}`;
  const res = await fetch(url, { signal: AbortSignal.timeout(8000) });
  return res.json() as Promise<Record<string, unknown>>;
}

const FACTORS = ['mktRf', 'smb', 'hml', 'rmw', 'cma', 'mom'] as const;
const FACTOR_LABELS: Record<string, string> = { mktRf: 'Market', smb: 'Size', hml: 'Value', rmw: 'Profitability', cma: 'Investment', mom: 'Momentum' };

export async function stockDetail(raw: string) {
  let t: string;
  try {
    t = normalizeTicker(raw);
  } catch (e) {
    throw new InputError(e instanceof Error ? e.message : 'Not a valid ticker.');
  }
  const d = display(t);
  const universe = await loadUniverse().catch(() => null);
  const row = universe?.rows.find((r) => r.ticker === d || r.ticker === t) as Record<string, unknown> | undefined;
  const names = await describeSymbols([d]);

  // Multiples and company facts.
  let fundamentals: Record<string, unknown> = {};
  let source = 'S&P 500 universe file';
  if (row) {
    fundamentals = {
      name: row.name, sector: row.sector, industry: row.subIndustry, marketCap: row.marketCap, pe: row.pe, forwardPe: row.forwardPe, peg: row.peg,
      pb: row.pb, evEbitda: row.evEbitda, dividendYield: row.dividendYield, profitMargin: row.profitMargin, roe: row.roe,
      revenueGrowth: row.revenueGrowth, earningsGrowth: row.earningsGrowth, analystTarget: row.analystTarget, capmBeta: row.capmBeta,
    };
  } else {
    source = 'Alpha Vantage company overview';
    const o = await cached(`ov:${t}`, 86400e3, () => av({ function: 'OVERVIEW', symbol: t })).catch(() => null);
    if (o && o.Symbol) {
      fundamentals = {
        name: o.Name, sector: o.Sector, industry: o.Industry, marketCap: num(o.MarketCapitalization), pe: num(o.PERatio), forwardPe: num(o.ForwardPE),
        peg: num(o.PEGRatio), pb: num(o.PriceToBookRatio), evEbitda: num(o.EVToEBITDA), dividendYield: num(o.DividendYield),
        profitMargin: num(o.ProfitMargin), roe: num(o.ReturnOnEquityTTM), revenueGrowth: num(o.QuarterlyRevenueGrowthYOY),
        earningsGrowth: num(o.QuarterlyEarningsGrowthYOY), analystTarget: num(o.AnalystTargetPrice), capmBeta: num(o.Beta),
        description: typeof o.Description === 'string' ? o.Description.slice(0, 600) : null,
      };
    } else {
      fundamentals = { name: names[d]?.name ?? d };
      source = 'not available';
    }
  }

  // Performance vs SPY.
  const loaded = await loadTotalReturnSeries([t, 'SPY'], { topUp: true });
  const s = loaded.series[t];
  const spy = loaded.series.SPY;
  let performance: Record<string, number | null> | null = null;
  let chart: { date: string; stock: number; spy: number }[] = [];
  if (s && spy) {
    const cal = s.dates;
    const lv = s.index;
    const sp = forwardFill(spy.dates, spy.index, cal);
    const back = (n: number) => (lv.length > n ? lv[lv.length - 1] / lv[lv.length - 1 - n] - 1 : null);
    const backSpy = (n: number) => (sp.length > n ? sp[sp.length - 1] / sp[sp.length - 1 - n] - 1 : null);
    const year = cal[cal.length - 1].slice(0, 4);
    const ytdIdx = cal.findIndex((x) => x >= `${year}-01-01`);
    const r1y = lv.slice(-253).slice(1).map((v, i, a) => (i === 0 ? v / lv[lv.length - 253] - 1 : v / a[i - 1] - 1));
    const m = r1y.reduce((a, x) => a + x, 0) / Math.max(r1y.length, 1);
    const vol = Math.sqrt(r1y.reduce((a, x) => a + (x - m) ** 2, 0) / Math.max(r1y.length - 1, 1)) * Math.sqrt(252);
    let peak = -Infinity;
    let mdd = 0;
    for (const v of lv.slice(-253)) {
      peak = Math.max(peak, v);
      mdd = Math.min(mdd, v / peak - 1);
    }
    const r3 = back(756);
    performance = {
      r1m: back(21), r3m: back(63), r6m: back(126), ytd: ytdIdx > 0 ? lv[lv.length - 1] / lv[ytdIdx - 1] - 1 : null, r1y: back(252),
      r3yAnnual: r3 === null ? null : (1 + r3) ** (1 / 3) - 1, vol1y: vol, maxDrawdown1y: mdd,
      spy1m: backSpy(21), spy3m: backSpy(63), spy6m: backSpy(126), spy1y: backSpy(252),
      lastPrice: s.lastClose,
    };
    const start = Math.max(0, cal.length - 253);
    for (let i = start; i < cal.length; i += 5) chart.push({ date: cal[i], stock: lv[i] / lv[start], spy: sp[i] / sp[start] });
    if (chart.length && chart[chart.length - 1].date !== cal[cal.length - 1]) chart.push({ date: cal[cal.length - 1], stock: lv[lv.length - 1] / lv[start], spy: sp[sp.length - 1] / sp[start] });
    chart = chart.filter((c) => Number.isFinite(c.spy));
  }

  // Factor loadings: from the universe file (research estimator, weekly) or a daily OLS over three years.
  let factors: { factor: string; label: string; loading: number }[] | null = null;
  let factorSource = '';
  if (row && Array.isArray(row.loadings)) {
    const L = row.loadings as number[];
    factors = ['MKT', 'SMB', 'HML', 'RMW', 'CMA', 'MOM'].map((f, i) => ({ factor: f, label: Object.values(FACTOR_LABELS)[i], loading: L[i] }));
    factorSource = 'Research model: ridge-shrunk weekly loadings over three years';
  } else if (s) {
    const fd = await loadFactorData('US');
    const byDate = new Map(fd.dates.map((x, i) => [x, i]));
    const rows: number[][] = [];
    const y: number[] = [];
    for (let i = Math.max(1, s.dates.length - 756); i < s.dates.length; i += 1) {
      const k = byDate.get(s.dates[i]);
      if (k === undefined) continue;
      const xs = FACTORS.map((f) => fd.factors[f][k]);
      if (!xs.every(Number.isFinite) || !Number.isFinite(fd.rf[k])) continue;
      rows.push([1, ...xs]);
      y.push(s.index[i] / s.index[i - 1] - 1 - fd.rf[k]);
    }
    if (rows.length > 120) {
      const X = new Matrix(rows);
      const b = solve(X.transpose().mmul(X), X.transpose().mmul(Matrix.columnVector(y))).to1DArray();
      factors = FACTORS.map((f, i) => ({ factor: ['MKT', 'SMB', 'HML', 'RMW', 'CMA', 'MOM'][i], label: FACTOR_LABELS[f], loading: b[i + 1] }));
      factorSource = `Daily OLS on Fama-French factors, ${rows.length} days`;
    }
  }

  // News (US listings).
  let news: { title: string; url: string; source: string; published: string; summary: string; sentiment: string | null; relevance: number | null }[] = [];
  if (!/\.(TRT|TRV)$/.test(t)) {
    const n = await cached(`news:${t}`, 3600e3, () => av({ function: 'NEWS_SENTIMENT', tickers: t, sort: 'LATEST', limit: '12' })).catch(() => null);
    const feed = (n?.feed as Record<string, unknown>[] | undefined) ?? [];
    news = feed.slice(0, 10).map((f) => {
      const ts = (f.ticker_sentiment as Record<string, string>[] | undefined)?.find((x) => x.ticker === t);
      const p = String(f.time_published ?? '');
      return {
        title: String(f.title ?? ''), url: String(f.url ?? ''), source: String(f.source ?? ''),
        published: p.length >= 8 ? `${p.slice(0, 4)}-${p.slice(4, 6)}-${p.slice(6, 8)}` : p,
        summary: String(f.summary ?? '').slice(0, 300), sentiment: ts?.ticker_sentiment_label ?? null, relevance: ts ? num(ts.relevance_score) : null,
      };
    }).filter((x) => x.url.startsWith('https://'));
  }

  return {
    ticker: d, asOf: s?.dates[s.dates.length - 1] ?? null, currency: s?.currency ?? 'USD', inSp500: !!row,
    fundamentals, fundamentalsSource: source, performance, chart, factors, factorSource, news,
    priceError: s ? null : loaded.errors[t] ?? 'No price history',
  };
}
