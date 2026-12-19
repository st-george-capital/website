import { prisma } from '@/lib/prisma';
import { TRADING_DAYS, covarianceMatrix, mean, normalPValue, olsNeweyWest } from './stats';

/**
 * Factor exposures for the Portfolio Lab.
 *
 * Time-series regression of daily excess returns on factor returns:
 *   r_t − rf_t = α + Σ_k β_k f_{k,t} + ε_t
 * with Newey-West HAC standard errors. Factors: Fama-French 5 (Mkt-RF, SMB, HML, RMW, CMA) and
 * momentum (MOM) from Kenneth French's data library; the multi-asset model adds TERM (10-year
 * Treasury minus T-bill) and DEF (Baa corporate minus 10-year Treasury), built from FRED yields
 * by scripts/portfolio-lab/load-factors.ts.
 *
 * Risk decomposition (Euler): portfolio variance σ² = βᵀΣ_fβ + σ²_ε; factor k contributes
 * β_k (Σ_f β)_k and the residual contributes σ²_ε, so contributions sum to 100% of model variance.
 * Return attribution: annualised contribution of factor k = β_k · mean(f_k) · 252.
 */

export const EQUITY_FACTORS = ['mktRf', 'smb', 'hml', 'rmw', 'cma', 'mom'] as const;
export const MULTI_ASSET_FACTORS = [...EQUITY_FACTORS, 'term', 'def'] as const;
export type FactorName = (typeof MULTI_ASSET_FACTORS)[number];
export type FactorModel = 'equity' | 'multi' | 'auto';

/** Factors used for a holding of each asset class (research v2): bonds on duration and credit. */
export function holdingFactorNames(assetClass: string): readonly FactorName[] {
  if (assetClass === 'fi') return ['term', 'def'];
  if (assetClass === 'alt') return ['mktRf', 'term', 'def'];
  return EQUITY_FACTORS;
}

export const FACTOR_LABELS: Record<FactorName, string> = {
  mktRf: 'Market (Mkt-RF)',
  smb: 'Size (SMB)',
  hml: 'Value (HML)',
  rmw: 'Profitability / quality (RMW)',
  cma: 'Investment (CMA)',
  mom: 'Momentum (MOM)',
  term: 'Duration (TERM)',
  def: 'Credit (DEF)',
};

export interface FactorData {
  dates: string[];
  rf: number[];
  factors: Record<FactorName, number[]>;
  lastDate: string | null;
}

/** Reads daily factor returns (decimals) for a region from factor_returns_daily. Empty if not loaded yet. */
export async function loadFactorData(region: 'US' | 'XUS' = 'US'): Promise<FactorData> {
  let rows: Array<Record<string, unknown>> = [];
  try {
    rows = await prisma.factorReturnDaily.findMany({ where: { region }, orderBy: { date: 'asc' } });
  } catch {
    rows = [];
  }
  const factors = Object.fromEntries(MULTI_ASSET_FACTORS.map((f) => [f, [] as number[]])) as unknown as Record<FactorName, number[]>;
  const dates: string[] = [];
  const rf: number[] = [];
  for (const row of rows) {
    dates.push((row.date as Date).toISOString().slice(0, 10));
    rf.push((row.rf as number | null) ?? NaN);
    for (const f of MULTI_ASSET_FACTORS) factors[f].push((row[f] as number | null) ?? NaN);
  }
  return { dates, rf, factors, lastDate: dates.length ? dates[dates.length - 1] : null };
}

/**
 * Daily risk-free rate on a calendar: Fama-French RF where published, then the mean of the last
 * 21 published days carried forward (the library lags by a month or two). Zero if none is loaded.
 */
export function riskFreeOnCalendar(fd: FactorData, calendar: string[]): number[] {
  if (!fd.dates.length) return new Array(calendar.length).fill(0);
  const tail = fd.rf.slice(-21).filter(Number.isFinite);
  const carry = tail.length ? mean(tail) : 0;
  const byDate = new Map(fd.dates.map((d, i) => [d, fd.rf[i]]));
  return calendar.map((d) => {
    const v = byDate.get(d);
    if (v !== undefined && Number.isFinite(v)) return v;
    return d > fd.lastDate! ? carry : 0;
  });
}

export interface FactorLoading {
  factor: FactorName;
  label: string;
  beta: number;
  tStat: number;
  pValue: number;
}

export interface ExposureFit {
  start: string;
  end: string;
  nObs: number;
  alphaAnnual: number;
  alphaT: number;
  r2: number;
  residualVolAnnual: number;
  loadings: FactorLoading[];
}

interface Window {
  dates: string[];
  y: number[];
  cols: number[][];
}

/** Pairs returns with factor returns on shared dates, dropping days where any input is missing. */
function intersect(dates: string[], excess: number[], fd: FactorData, names: readonly FactorName[]): Window {
  const pos = new Map(fd.dates.map((d, i) => [d, i]));
  const out: Window = { dates: [], y: [], cols: names.map(() => []) };
  for (let t = 0; t < dates.length; t += 1) {
    const i = pos.get(dates[t]);
    if (i === undefined || !Number.isFinite(excess[t])) continue;
    const row = names.map((f) => fd.factors[f][i]);
    if (row.some((v) => !Number.isFinite(v))) continue;
    out.dates.push(dates[t]);
    out.y.push(excess[t]);
    row.forEach((v, k) => out.cols[k].push(v));
  }
  return out;
}

function fit(w: Window, names: readonly FactorName[]): ExposureFit | null {
  if (w.y.length < 60) return null;
  const res = olsNeweyWest(w.y, w.cols);
  return {
    start: w.dates[0],
    end: w.dates[w.dates.length - 1],
    nObs: w.y.length,
    alphaAnnual: res.coef[0] * TRADING_DAYS,
    alphaT: res.tStat[0],
    r2: res.r2,
    residualVolAnnual: res.residualStd * Math.sqrt(TRADING_DAYS),
    loadings: names.map((f, k) => ({
      factor: f,
      label: FACTOR_LABELS[f],
      beta: res.coef[k + 1],
      tStat: res.tStat[k + 1],
      pValue: normalPValue(res.tStat[k + 1]),
    })),
  };
}

export interface RiskContribution {
  factor: FactorName | 'residual';
  label: string;
  /** Share of total model variance (sums to 1 across factors and residual). */
  share: number;
  volContribution: number;
}

export interface AttributionRow {
  factor: FactorName | 'alpha' | 'rf';
  label: string;
  /** Annualised contribution to return. */
  contribution: number;
}

export interface FactorReport {
  model: FactorModel;
  factorsThrough: string | null;
  window: { start: string; end: string; nObs: number } | null;
  portfolio: ExposureFit | null;
  benchmark: ExposureFit | null;
  holdings: { ticker: string; assetClass?: string; fit: ExposureFit | null }[];
  /** Cross-sectional standard deviation of each loading, for tilt z-scores (set by the API). */
  tiltScale?: Partial<Record<FactorName, number>>;
  riskDecomposition: RiskContribution[];
  attribution: AttributionRow[];
  rolling: { date: string; betas: Partial<Record<FactorName, number>> }[];
  note: string | null;
}

const LOOKBACK_DAYS = 3 * TRADING_DAYS;

/**
 * Builds the factor report. `dates`/`portfolio`/`benchmark`/`assets` are daily returns in USD on the
 * same calendar (factor returns are USD). Exposures use the last three years that overlap the
 * factor data (or all of it if shorter); rolling exposures use 12-month windows every month.
 */
export function factorReport(input: {
  model: FactorModel;
  fd: FactorData;
  dates: string[];
  rf: number[];
  portfolio: number[];
  benchmark: number[];
  assets: { ticker: string; returns: number[]; assetClass?: string }[];
}): FactorReport {
  // auto: equity factors, plus duration and credit when the portfolio holds fixed income or alternatives.
  const hasNonEquity = input.assets.some((a) => a.assetClass && a.assetClass !== 'equity');
  const model: FactorModel = input.model === 'auto' ? (hasNonEquity ? 'multi' : 'equity') : input.model;
  const names: readonly FactorName[] = model === 'multi' ? MULTI_ASSET_FACTORS : EQUITY_FACTORS;
  const empty: FactorReport = {
    model: input.model,
    factorsThrough: input.fd.lastDate,
    window: null,
    portfolio: null,
    benchmark: null,
    holdings: [],
    riskDecomposition: [],
    attribution: [],
    rolling: [],
    note: null,
  };
  if (!input.fd.dates.length) return { ...empty, note: 'Factor data has not been loaded yet (npm run portfolio-lab:load-factors).' };

  const excess = (r: number[]) => r.map((v, i) => v - input.rf[i]);
  const full = intersect(input.dates, excess(input.portfolio), input.fd, names);
  if (full.y.length < 60) {
    return { ...empty, note: `Fewer than 60 days overlap the factor data (factors run through ${input.fd.lastDate}).` };
  }
  const cut = Math.max(0, full.y.length - LOOKBACK_DAYS);
  const startDate = full.dates[cut];
  const inWindow = (d: string) => d >= startDate && d <= full.dates[full.dates.length - 1];
  const sel = <T,>(arr: T[], dates: string[]) => arr.filter((_, i) => inWindow(dates[i]));
  const windowOf = (r: number[]) => intersect(sel(input.dates, input.dates), sel(excess(r), input.dates), input.fd, names);
  const windowOfNames = (r: number[], own: readonly FactorName[]) => intersect(sel(input.dates, input.dates), sel(excess(r), input.dates), input.fd, own);

  const pw = windowOf(input.portfolio);
  const portfolio = fit(pw, names);
  const benchmark = fit(windowOf(input.benchmark), names);
  // Each holding is regressed on its asset class's factors; other loadings are reported as blank.
  const holdings = input.assets.map((a) => {
    const own = model === 'multi' || input.model === 'auto' ? holdingFactorNames(a.assetClass ?? 'equity').filter((f) => names.includes(f)) : names;
    const f = fit(windowOfNames(a.returns, own), own);
    if (!f) return { ticker: a.ticker, assetClass: a.assetClass ?? 'equity', fit: null };
    const byName = new Map(f.loadings.map((l) => [l.factor, l]));
    return {
      ticker: a.ticker,
      assetClass: a.assetClass ?? 'equity',
      fit: { ...f, loadings: names.map((n) => byName.get(n) ?? { factor: n, label: FACTOR_LABELS[n], beta: NaN, tStat: NaN, pValue: NaN }) },
    };
  });

  // Euler risk decomposition on the window's factor covariance (annualised).
  const riskDecomposition: RiskContribution[] = [];
  const attribution: AttributionRow[] = [];
  if (portfolio) {
    const b = portfolio.loadings.map((l) => l.beta);
    const cov = covarianceMatrix(pw.cols).map((row) => row.map((v) => v * TRADING_DAYS));
    const sigmaB = cov.map((row) => row.reduce((s, v, j) => s + v * b[j], 0));
    const contrib = b.map((bk, k) => bk * sigmaB[k]);
    const residVar = portfolio.residualVolAnnual ** 2;
    const total = contrib.reduce((s, v) => s + v, 0) + residVar;
    const vol = Math.sqrt(total);
    names.forEach((f, k) => riskDecomposition.push({ factor: f, label: FACTOR_LABELS[f], share: contrib[k] / total, volContribution: contrib[k] / vol }));
    riskDecomposition.push({ factor: 'residual', label: 'Stock-specific (residual)', share: residVar / total, volContribution: residVar / vol });

    names.forEach((f, k) => attribution.push({ factor: f, label: FACTOR_LABELS[f], contribution: b[k] * mean(pw.cols[k]) * TRADING_DAYS }));
    attribution.push({ factor: 'alpha', label: 'Alpha (unexplained)', contribution: portfolio.alphaAnnual });
    const rfWin = input.rf.filter((_, i) => inWindow(input.dates[i]));
    attribution.push({ factor: 'rf', label: 'Risk-free (cash rate)', contribution: mean(rfWin) * TRADING_DAYS });
  }

  // Rolling exposures, stepping one month (21 days): 12-month windows, or 3-month windows when the
  // history is shorter than two years (e.g. a one-year backtest).
  const rollWin = full.y.length >= 2 * TRADING_DAYS ? TRADING_DAYS : 63;
  const rolling: FactorReport['rolling'] = [];
  for (let end = rollWin; end <= full.y.length; end += rollWin === TRADING_DAYS ? 21 : 5) {
    const w: Window = {
      dates: full.dates.slice(end - rollWin, end),
      y: full.y.slice(end - rollWin, end),
      cols: full.cols.map((c) => c.slice(end - rollWin, end)),
    };
    const res = olsNeweyWest(w.y, w.cols, { lags: 0 });
    rolling.push({ date: w.dates[w.dates.length - 1], betas: Object.fromEntries(names.map((f, k) => [f, res.coef[k + 1]])) });
  }

  return {
    model,
    factorsThrough: input.fd.lastDate,
    window: portfolio ? { start: portfolio.start, end: portfolio.end, nObs: portfolio.nObs } : null,
    portfolio,
    benchmark,
    holdings,
    riskDecomposition,
    attribution,
    rolling,
    note: input.fd.lastDate && input.dates[input.dates.length - 1] > input.fd.lastDate
      ? `Fama-French data runs through ${input.fd.lastDate}; later days are excluded from the regressions.`
      : null,
  };
}

/** Factor returns aligned to a calendar with missing days as NaN (used by stress reconstruction). */
export function factorsOnCalendar(fd: FactorData, calendar: string[], names: readonly FactorName[]) {
  const pos = new Map(fd.dates.map((d, i) => [d, i]));
  return names.map((f) => calendar.map((d) => {
    const i = pos.get(d);
    return i === undefined ? NaN : fd.factors[f][i];
  }));
}
