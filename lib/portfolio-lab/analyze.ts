import { prisma } from '@/lib/prisma';
import { getCashBalance } from '@/lib/cash';
import { getApiTicker } from '@/lib/exchange';
import { runBacktest, type RebalanceFrequency } from './backtest';
import { factorReport, loadFactorData, riskFreeOnCalendar, type FactorData, type FactorModel, type FactorReport } from './factors';
import { loadUsdCad, type FxSeries } from './fx';
import {
  drawdownSeries,
  monthlyReturns,
  performanceMetrics,
  relativeMetrics,
  rollingMetrics,
  type PerformanceMetrics,
  type RelativeMetrics,
  type RollingPoint,
} from './metrics';
import { alignReturns, forwardFill, loadTotalReturnSeries, normalizeTicker, type Currency, type TotalReturnSeries } from './prices';
import { PROXY_CANDIDATES, runStressTests, simpleFit, type StressReport } from './stress';
import { detectShortHistory, extendShortHistory, type ShortHistoryInfo, type ShortHistoryMode } from './history';

export const BENCHMARK = 'SPY';
export const MAX_TICKERS = 25;

/** Labels for the ETF a holding tracks most closely; used as its "statistical sector". */
export const PROXY_LABELS: Record<string, string> = {
  SPY: 'US broad market', XLK: 'Technology', XLF: 'Financials', XLV: 'Health care', XLE: 'Energy',
  XLI: 'Industrials', XLY: 'Consumer discretionary', XLP: 'Consumer staples', IWM: 'US small caps',
  EWC: 'Canada (broad)', EWJ: 'Japan', EWG: 'Germany', EWU: 'United Kingdom', EEM: 'Emerging markets',
  TLT: 'Long Treasuries', GLD: 'Gold',
};

export interface AnalyzeRequest {
  source: 'basket' | 'fund';
  holdings?: { ticker: string; weight: number }[];
  start?: string;
  rebalance?: RebalanceFrequency;
  costBps?: number;
  currency?: Currency;
  factorModel?: FactorModel;
  /** How to treat holdings with much less history than the rest (see lib/portfolio-lab/history.ts). */
  shortHistory?: ShortHistoryMode;
}

export interface PreparedInputs {
  source: 'basket' | 'fund';
  base: Currency;
  weights: { ticker: string; weight: number }[];
  cashWeight: number;
  fundMeta: Record<string, { sector: string | null; region: string | null; assetType: string | null }>;
  series: Record<string, TotalReturnSeries>;
  benchmark: TotalReturnSeries;
  fx: FxSeries | null;
  factors: FactorData;
  warnings: string[];
}

export class InputError extends Error {}

/** Tickers whose prices could not be retrieved, each with a plain-language reason. */
export class TickerDataError extends InputError {
  constructor(public tickers: { ticker: string; reason: string; portfolio?: 'a' | 'b' }[]) {
    super(`No usable price history for ${tickers.map((t) => displayTicker(t.ticker)).join(', ')}. Replace ${tickers.length === 1 ? 'it' : 'them'} to continue.`);
  }
}

const displayTicker = (t: string) => t.replace(/\.TRT$/, '.TO').replace(/\.TRV$/, '.V');

function friendlyReason(msg: string | undefined): string {
  if (!msg) return 'No price history found.';
  if (/Error Message|Invalid API call|not a valid/i.test(msg)) return msg.includes('not a valid') ? msg : 'The price service does not recognise this symbol.';
  if (/only US and Canadian/i.test(msg)) return 'Only US and TSX listings are supported.';
  if (/rate limit|Information/i.test(msg)) return 'The price service is busy. Try again in a minute.';
  if (/No price history/i.test(msg)) return 'No price history found for this symbol.';
  return msg.length > 140 ? `${msg.slice(0, 140)}…` : msg;
}

function parseRequest(body: unknown): Required<Omit<AnalyzeRequest, 'holdings' | 'start'>> & Pick<AnalyzeRequest, 'holdings' | 'start'> {
  const b = (body ?? {}) as Record<string, unknown>;
  const source = b.source === 'fund' ? 'fund' : 'basket';
  const rebalance = (['none', 'monthly', 'quarterly'] as const).includes(b.rebalance as RebalanceFrequency)
    ? (b.rebalance as RebalanceFrequency)
    : 'monthly';
  const costBps = Number.isFinite(Number(b.costBps)) ? Math.min(Math.max(Number(b.costBps), 0), 200) : 10;
  const currency: Currency = b.currency === 'CAD' ? 'CAD' : 'USD';
  const factorModel: FactorModel = b.factorModel === 'multi' ? 'multi' : b.factorModel === 'equity' ? 'equity' : 'auto';
  const shortHistory: ShortHistoryMode = b.shortHistory === 'reallocate' ? 'reallocate' : b.shortHistory === 'proxy' ? 'proxy' : 'truncate';
  const start = typeof b.start === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(b.start) ? b.start : undefined;
  let holdings: AnalyzeRequest['holdings'];
  if (source === 'basket') {
    if (!Array.isArray(b.holdings) || !b.holdings.length) throw new InputError('Add at least one ticker to the test basket.');
    if (b.holdings.length > MAX_TICKERS) throw new InputError(`Use ${MAX_TICKERS} tickers or fewer.`);
    const merged = new Map<string, number>();
    const invalid: { ticker: string; reason: string }[] = [];
    for (const h of b.holdings as { ticker: unknown; weight: unknown }[]) {
      let ticker: string;
      try {
        ticker = normalizeTicker(String(h.ticker));
      } catch (e) {
        invalid.push({ ticker: String(h.ticker).slice(0, 16).toUpperCase(), reason: friendlyReason(e instanceof Error ? e.message : undefined) });
        continue;
      }
      const weight = Number(h.weight);
      if (!Number.isFinite(weight) || weight < 0) throw new InputError(`${ticker}: weight must be a non-negative number.`);
      merged.set(ticker, (merged.get(ticker) ?? 0) + weight);
    }
    if (invalid.length) throw new TickerDataError(invalid);
    const total = [...merged.values()].reduce((a, w) => a + w, 0);
    if (total <= 0) throw new InputError('Weights must add up to more than zero.');
    // Weights are entered in percent or as fractions; normalise to fractions that sum to 1.
    holdings = [...merged.entries()].map(([ticker, w]) => ({ ticker, weight: w / total }));
  }
  return { source, holdings, start, rebalance, costBps, currency, factorModel, shortHistory };
}

/** Loads everything an analysis needs: weights, prices (topped up), USD/CAD and factor data. */
export async function prepareInputs(body: unknown) {
  const req = parseRequest(body);
  const warnings: string[] = [];
  const fundMeta: PreparedInputs['fundMeta'] = {};
  let weights = req.holdings ?? [];
  let cashWeight = 0;

  const fx = await loadUsdCad().catch((e) => {
    warnings.push(`USD/CAD unavailable: ${e instanceof Error ? e.message : String(e)}`);
    return null;
  });

  let tickers: string[];
  let fundHoldings: { ticker: string; quantity: number }[] = [];
  if (req.source === 'fund') {
    const rows = await prisma.holding.findMany({ where: { assetType: { not: 'Cash' } } });
    if (!rows.length) throw new InputError('The fund has no booked holdings yet. Use a test basket instead.');
    fundHoldings = rows.map((h) => {
      const ticker = normalizeTicker(h.apiTicker || getApiTicker(h.ticker, h.exchange));
      fundMeta[ticker] = { sector: h.sector, region: h.region, assetType: h.assetType };
      return { ticker, quantity: h.quantity };
    });
    tickers = [...new Set(fundHoldings.map((h) => h.ticker))];
  } else {
    tickers = weights.map((w) => w.ticker);
  }

  const loaded = await loadTotalReturnSeries([...new Set([...tickers, BENCHMARK])], { topUp: true });
  for (const [t, msg] of Object.entries(loaded.errors)) warnings.push(`${t}: ${msg}`);
  const benchmark = loaded.series[BENCHMARK];
  if (!benchmark) throw new Error('S&P 500 (SPY) prices are unavailable.');
  const missing = tickers.filter((t) => !loaded.series[t]);
  if (missing.length) throw new TickerDataError(missing.map((t) => ({ ticker: t, reason: friendlyReason(loaded.errors[t]) })));

  if (req.source === 'fund') {
    // Current market-value weights in the base currency, including cash.
    const lastFx = fx ? fx.rates[fx.rates.length - 1] : null;
    const toBase = (value: number, ccy: Currency) => {
      if (ccy === req.currency) return value;
      if (!lastFx) throw new Error('USD/CAD is needed to value mixed-currency holdings.');
      return ccy === 'USD' ? value * lastFx : value / lastFx;
    };
    const values = fundHoldings.map((h) => ({ ticker: h.ticker, value: toBase(h.quantity * loaded.series[h.ticker].lastClose, loaded.series[h.ticker].currency) }));
    const { cashBalance } = await getCashBalance();
    const cash = toBase(cashBalance, 'USD');
    const total = values.reduce((a, v) => a + v.value, 0) + Math.max(cash, 0);
    weights = values.map((v) => ({ ticker: v.ticker, weight: v.value / total }));
    cashWeight = Math.max(cash, 0) / total;
  }

  const factors = await loadFactorData('US');
  if (!factors.dates.length) warnings.push('Factor data has not been loaded yet, so factor exposures and the risk-free rate are unavailable.');

  return {
    req,
    prepared: { source: req.source, base: req.currency, weights, cashWeight, fundMeta, series: loaded.series, benchmark, fx, factors, warnings } satisfies PreparedInputs,
  };
}

export interface AnalysisResult {
  meta: {
    source: 'basket' | 'fund';
    base: Currency;
    benchmark: string;
    weights: { ticker: string; weight: number; currency: Currency }[];
    cashWeight: number;
    start: string;
    end: string;
    limitingTicker: string | null;
    /** Holdings with much less history than the rest, and how they were treated. */
    shortHistory: ShortHistoryInfo | null;
    /** Rolling-window label for charts: 12-month, or 3-month when the backtest is under two years. */
    rollingLabel: string;
    rebalance: RebalanceFrequency;
    costBps: number;
    warnings: string[];
  };
  metrics: { portfolio: PerformanceMetrics; benchmark: PerformanceMetrics; relative: RelativeMetrics; annualTurnover: number; totalCost: number; rebalances: number };
  curves: { date: string; portfolio: number; benchmark: number; portfolioDrawdown: number; benchmarkDrawdown: number }[];
  annual: { year: string; portfolio: number; benchmark: number }[];
  rolling: RollingPoint[];
  factors: FactorReport;
  allocation: {
    holdings: { ticker: string; weight: number; currency: Currency; group: string; groupSource: 'recorded' | 'statistical'; fitR2: number | null }[];
    byCurrency: Record<string, number>;
    byGroup: Record<string, number>;
  };
}

/** Runs the backtest, metrics, factor report and allocation for prepared inputs. */
export function analyze(
  p: PreparedInputs,
  opts: { start?: string; rebalance: RebalanceFrequency; costBps: number; factorModel: FactorModel; classes?: Record<string, string>; tiltScale?: Record<string, number>; shortHistory?: ShortHistoryInfo | null }
): AnalysisResult {
  const tickers = p.weights.map((w) => w.ticker);
  const usdcad = p.fx ? forwardFill(p.fx.dates, p.fx.rates, p.benchmark.dates) : null;
  const calendar = p.benchmark.dates.filter((d) => !opts.start || d >= opts.start);
  const fxOnCal = usdcad ? usdcad.slice(p.benchmark.dates.length - calendar.length) : null;

  const all = [...tickers, BENCHMARK];
  const seriesAll = { ...p.series, [BENCHMARK]: p.benchmark };
  const base = alignReturns(all, seriesAll, calendar, p.base, fxOnCal);
  if (base.dates.length < 126) throw new InputError('Fewer than six months of overlapping history. Choose an earlier start or different tickers.');
  const usd = p.base === 'USD' ? base : alignReturns(all, seriesAll, calendar, 'USD', fxOnCal);

  const n = tickers.length;
  const slice = (a: typeof base) => ({ tickers, dates: a.dates, values: a.values.map((row) => row.slice(0, n)) });
  const benchOf = (a: typeof base) => a.values.map((row) => row[n]);
  const rf = riskFreeOnCalendar(p.factors, base.dates);
  const w = p.weights.map((x) => x.weight);

  const bt = runBacktest(slice(base), w, { rebalance: opts.rebalance, costBps: opts.costBps, rf });
  const bench = benchOf(base);
  const pm = performanceMetrics(bt.returns, base.dates, rf);
  const bm = performanceMetrics(bench, base.dates, rf);
  const rel = relativeMetrics(bt.returns, bench, base.dates, rf);

  // Factor regressions use USD returns (Fama-French factors are USD).
  const btUsd = p.base === 'USD' ? bt : runBacktest(slice(usd), w, { rebalance: opts.rebalance, costBps: opts.costBps, rf });
  const factors = factorReport({
    model: opts.factorModel,
    fd: p.factors,
    dates: usd.dates,
    rf,
    portfolio: btUsd.returns,
    benchmark: benchOf(usd),
    assets: tickers.map((t, i) => ({ ticker: t, returns: usd.values.map((row) => row[i]), assetClass: opts.classes?.[t] ?? 'equity' })),
  });
  factors.tiltScale = opts.tiltScale;

  // Charts: weekly samples of growth of $1 and drawdowns.
  const ddP = drawdownSeries(bt.returns);
  const ddB = drawdownSeries(bench);
  const curves: AnalysisResult['curves'] = [];
  let gp = 1;
  let gb = 1;
  for (let t = 0; t < base.dates.length; t += 1) {
    gp *= 1 + bt.returns[t];
    gb *= 1 + bench[t];
    if (t % 5 === 0 || t === base.dates.length - 1) {
      curves.push({ date: base.dates[t], portfolio: gp, benchmark: gb, portfolioDrawdown: ddP[t], benchmarkDrawdown: ddB[t] });
    }
  }
  const pmon = monthlyReturns(bt.returns, base.dates);
  const bmon = monthlyReturns(bench, base.dates);
  const years = new Map<string, { p: number; b: number }>();
  pmon.forEach((m, i) => {
    const y = m.month.slice(0, 4);
    const cur = years.get(y) ?? { p: 1, b: 1 };
    years.set(y, { p: cur.p * (1 + m.ret), b: cur.b * (1 + bmon[i].ret) });
  });

  // Allocation: recorded sector for fund holdings, else the ETF each holding tracks most closely.
  const usdReturns = (t: string) => usd.values.map((row) => row[tickers.indexOf(t)]);
  const holdings = p.weights.map(({ ticker, weight }) => {
    const recorded = p.fundMeta[ticker]?.sector;
    let group = recorded ?? 'Unclassified';
    let fitR2: number | null = null;
    let groupSource: 'recorded' | 'statistical' = recorded ? 'recorded' : 'statistical';
    if (!recorded) {
      for (const proxy of PROXY_CANDIDATES) {
        const ps = p.series[proxy];
        if (!ps || proxy === ticker) continue;
        const lv = forwardFill(ps.dates, ps.index, usd.dates);
        const pr = lv.map((v, i) => (i === 0 ? NaN : v / lv[i - 1] - 1));
        const fit = simpleFit(usdReturns(ticker), pr);
        if (fit && (fitR2 === null || fit.r2 > fitR2)) {
          fitR2 = fit.r2;
          group = PROXY_LABELS[proxy] ?? proxy;
        }
      }
      groupSource = 'statistical';
    }
    return { ticker, weight, currency: p.series[ticker].currency, group, groupSource, fitR2 };
  });
  const byCurrency: Record<string, number> = {};
  const byGroup: Record<string, number> = {};
  for (const h of holdings) {
    byCurrency[h.currency] = (byCurrency[h.currency] ?? 0) + h.weight;
    byGroup[h.group] = (byGroup[h.group] ?? 0) + h.weight;
  }
  if (p.cashWeight > 0) {
    byCurrency.Cash = p.cashWeight;
    byGroup.Cash = p.cashWeight;
  }

  return {
    meta: {
      source: p.source,
      base: p.base,
      benchmark: BENCHMARK,
      weights: p.weights.map((x) => ({ ...x, currency: p.series[x.ticker].currency })),
      cashWeight: p.cashWeight,
      start: base.dates[0],
      end: base.dates[base.dates.length - 1],
      limitingTicker: base.limitingTicker === BENCHMARK ? null : base.limitingTicker,
      shortHistory: opts.shortHistory ?? null,
      rollingLabel: base.dates.length >= 504 ? '12-month' : '3-month',
      rebalance: opts.rebalance,
      costBps: opts.costBps,
      warnings: p.warnings,
    },
    metrics: { portfolio: pm, benchmark: bm, relative: rel, annualTurnover: bt.annualTurnover, totalCost: bt.totalCost, rebalances: bt.rebalances.length },
    curves,
    annual: [...years.entries()].map(([year, v]) => ({ year, portfolio: v.p - 1, benchmark: v.b - 1 })),
    rolling: rollingMetrics(bt.returns, bench, rf, base.dates, base.dates.length >= 504 ? 252 : 63, 5),
    factors,
    allocation: { holdings, byCurrency, byGroup },
  };
}

/** Loads proxy ETFs (stored history only; no top-up needed for event windows) and runs the stress tests. */
export async function stressTest(p: PreparedInputs): Promise<StressReport> {
  const proxies = await loadTotalReturnSeries(PROXY_CANDIDATES.filter((t) => t !== BENCHMARK), { topUp: false });
  return runStressTests({
    weights: p.weights,
    assets: p.series,
    proxies: { ...proxies.series, [BENCHMARK]: p.benchmark },
    benchmark: p.benchmark,
    usdcad: p.fx,
    factors: p.factors,
    base: p.base,
  });
}

/** Proxy ETFs are needed for the statistical sector; loads them into the prepared inputs. */
export async function withProxies(p: PreparedInputs): Promise<PreparedInputs> {
  const proxies = await loadTotalReturnSeries(PROXY_CANDIDATES.filter((t) => !p.series[t]), { topUp: false });
  return { ...p, series: { ...proxies.series, ...p.series } };
}


/**
 * Detects holdings with much less history than the rest and, if asked, extends them back by
 * re-allocation or a proxy ETF. Call after withProxies (the proxies are needed for the fits).
 */
export function applyShortHistory(p: PreparedInputs, start: string | undefined, mode: ShortHistoryMode): { inputs: PreparedInputs; info: ShortHistoryInfo | null } {
  const info = detectShortHistory(p, start);
  if (!info) return { inputs: p, info: null };
  // A proxy is only possible where one fits; otherwise that holding is re-allocated.
  const used: ShortHistoryMode = mode === 'proxy' && info.holdings.every((h) => !h.proxy) ? 'reallocate' : mode;
  return { inputs: extendShortHistory(p, info, used), info: { ...info, mode: used } };
}

/** Asset class of each research ETF (everything else is treated as equity) and the tilt z-score scale. */
export async function factorContext(): Promise<{ classes: Record<string, string>; tiltScale: Record<string, number> }> {
  const { loadModelState, loadUniverse } = await import('./optimizer-service');
  const [{ state }, universe] = await Promise.all([loadModelState(), loadUniverse()]);
  const classes = Object.fromEntries(state.etfs.map((e) => [e.ticker, e.assetClass]));
  const sd = (k: number) => {
    const v = state.etfs.filter((e) => e.assetClass !== 'equity').map((e) => e.beta[k]);
    const m = v.reduce((a, b) => a + b, 0) / v.length;
    return Math.sqrt(v.reduce((a, b) => a + (b - m) ** 2, 0) / (v.length - 1));
  };
  const u = (universe as unknown as { loadingStd?: number[] }).loadingStd ?? [];
  // Equity factors: spread across S&P 500 stocks; duration and credit: spread across the bond and alternative ETFs.
  const tiltScale = { mktRf: u[0], smb: u[1], hml: u[2], rmw: u[3], cma: u[4], mom: u[5], term: sd(6), def: sd(7) };
  return { classes, tiltScale };
}

export interface ComparisonResult {
  commonStart: string;
  a: { analysis: AnalysisResult; stress: StressReport };
  b: { analysis: AnalysisResult; stress: StressReport };
  holdings: { ticker: string; a: number; b: number; diff: number }[];
}

/** Analyses two portfolios over their common history (the later of the two start dates). */
export async function comparePortfolios(body: unknown): Promise<ComparisonResult> {
  const raw = (body ?? {}) as { a?: Record<string, unknown>; b?: Record<string, unknown>; shared?: Record<string, unknown> };
  if (!raw.a || !raw.b) throw new InputError('Choose both portfolios to compare.');
  const shared = raw.shared ?? {};
  const [ra, rb, ctx] = await Promise.all([
    prepareInputs({ ...shared, ...raw.a }).then((v) => ({ ok: true as const, v }), (e: unknown) => ({ ok: false as const, e })),
    prepareInputs({ ...shared, ...raw.b }).then((v) => ({ ok: true as const, v }), (e: unknown) => ({ ok: false as const, e })),
    factorContext(),
  ]);
  // Report bad tickers from both portfolios at once, tagged with the portfolio they belong to.
  const bad = [[ra, 'a'], [rb, 'b']].flatMap(([r, side]) => {
    const res = r as typeof ra;
    return !res.ok && res.e instanceof TickerDataError ? res.e.tickers.map((t) => ({ ...t, portfolio: side as 'a' | 'b' })) : [];
  });
  if (bad.length) throw new TickerDataError(bad);
  if (!ra.ok) throw ra.e;
  if (!rb.ok) throw rb.e;
  const pa = ra.v;
  const pb = rb.v;
  const [A0, B0] = await Promise.all([withProxies(pa.prepared), withProxies(pb.prepared)]);
  const sa = applyShortHistory(A0, pa.req.start, pa.req.shortHistory);
  const sb = applyShortHistory(B0, pb.req.start, pb.req.shortHistory);
  const A = sa.inputs;
  const B = sb.inputs;
  // Both portfolios are scored on the same factor model so their loadings line up: under "auto" the
  // duration and credit factors are added to both when either one holds bonds or alternatives.
  const nonEquity = [...pa.prepared.weights, ...pb.prepared.weights].some((w) => (ctx.classes[w.ticker] ?? 'equity') !== 'equity');
  const factorModel: FactorModel = pa.req.factorModel === 'auto' ? (nonEquity ? 'multi' : 'equity') : pa.req.factorModel;
  const opts = { rebalance: pa.req.rebalance, costBps: pa.req.costBps, factorModel, classes: ctx.classes, tiltScale: ctx.tiltScale };
  const firstA = analyze(A, { ...opts, start: pa.req.start, shortHistory: sa.info });
  const firstB = analyze(B, { ...opts, start: pb.req.start, shortHistory: sb.info });
  const commonStart = firstA.meta.start > firstB.meta.start ? firstA.meta.start : firstB.meta.start;
  const analysisA = firstA.meta.start === commonStart ? firstA : analyze(A, { ...opts, start: commonStart, shortHistory: sa.info });
  const analysisB = firstB.meta.start === commonStart ? firstB : analyze(B, { ...opts, start: commonStart, shortHistory: sb.info });
  const [stressA, stressB] = await Promise.all([stressTest(pa.prepared), stressTest(pb.prepared)]);
  const wa = new Map(pa.prepared.weights.map((w) => [w.ticker, w.weight]));
  const wb = new Map(pb.prepared.weights.map((w) => [w.ticker, w.weight]));
  const tickers = [...new Set([...wa.keys(), ...wb.keys()])];
  return {
    commonStart,
    a: { analysis: analysisA, stress: stressA },
    b: { analysis: analysisB, stress: stressB },
    holdings: tickers.map((t) => ({ ticker: t, a: wa.get(t) ?? 0, b: wb.get(t) ?? 0, diff: (wb.get(t) ?? 0) - (wa.get(t) ?? 0) }))
      .sort((x, y) => Math.abs(y.diff) - Math.abs(x.diff)),
  };
}
