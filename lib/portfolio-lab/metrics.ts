import { TRADING_DAYS, covariance, excessKurtosis, mean, quantile, skewness, std } from './stats';

/**
 * Performance and risk metrics for daily simple returns. Formulas follow empyrical
 * (quantopian/empyrical-reloaded) so they can be parity-tested; see
 * scripts/portfolio-lab/verify-metrics.ts.
 */

export interface DrawdownStats {
  maxDrawdown: number; // negative, e.g. -0.34
  peakDate: string | null;
  troughDate: string | null;
  recoveryDate: string | null; // null when not recovered by the end of the sample
  /** Trading days from the peak to recovery (or to the end of the sample if not recovered). */
  durationDays: number;
  /** Longest stretch below a previous high, in trading days. */
  longestDrawdownDays: number;
}

export interface PerformanceMetrics {
  startDate: string;
  endDate: string;
  nDays: number;
  totalReturn: number;
  cagr: number;
  annualVolatility: number;
  sharpe: number;
  sortino: number;
  calmar: number;
  drawdown: DrawdownStats;
  var95Daily: number;
  cvar95Daily: number;
  var95Monthly: number;
  cvar95Monthly: number;
  skew: number;
  excessKurtosis: number;
  bestDay: number;
  worstDay: number;
  positiveMonths: number;
}

export interface RelativeMetrics {
  beta: number;
  alphaAnnual: number;
  correlation: number;
  trackingError: number;
  informationRatio: number;
  upCapture: number;
  downCapture: number;
  /** Share of calendar months the portfolio beat the benchmark. */
  monthlyHitRate: number;
  activeReturnAnnual: number;
}

export function cumulativeReturn(r: number[]): number {
  let w = 1;
  for (const x of r) w *= 1 + x;
  return w - 1;
}

/** empyrical.annual_return: compounded growth over len(r)/252 years. */
export function annualReturn(r: number[]): number {
  if (!r.length) return NaN;
  const years = r.length / TRADING_DAYS;
  return (1 + cumulativeReturn(r)) ** (1 / years) - 1;
}

export function annualVolatility(r: number[]): number {
  return std(r) * Math.sqrt(TRADING_DAYS);
}

const subtract = (a: number[], b: number[] | number) =>
  a.map((v, i) => v - (typeof b === 'number' ? b : b[i]));

export function sharpeRatio(r: number[], rf: number[] | number = 0): number {
  const adj = subtract(r, rf);
  const s = std(adj);
  return s > 0 ? (mean(adj) / s) * Math.sqrt(TRADING_DAYS) : NaN;
}

/** empyrical.downside_risk: sqrt(mean(min(r - rf, 0)^2)) * sqrt(252). */
export function downsideRisk(r: number[], rf: number[] | number = 0): number {
  const adj = subtract(r, rf);
  return Math.sqrt(mean(adj.map((v) => Math.min(v, 0) ** 2))) * Math.sqrt(TRADING_DAYS);
}

export function sortinoRatio(r: number[], rf: number[] | number = 0): number {
  const dr = downsideRisk(r, rf);
  return dr > 0 ? (mean(subtract(r, rf)) * TRADING_DAYS) / dr : NaN;
}

/** Wealth index starting at 1 (the starting value counts as the first peak, as in empyrical). */
export function wealthIndex(r: number[]): number[] {
  const out = [1];
  for (const x of r) out.push(out[out.length - 1] * (1 + x));
  return out;
}

export function drawdownSeries(r: number[]): number[] {
  const w = wealthIndex(r);
  let peak = w[0];
  return w.slice(1).map((v) => {
    peak = Math.max(peak, v);
    return v / peak - 1;
  });
}

export function drawdownStats(r: number[], dates: string[]): DrawdownStats {
  const w = wealthIndex(r);
  let peak = w[0];
  let peakIdx = 0;
  let maxDd = 0;
  let ddPeakIdx = 0;
  let ddTroughIdx = 0;
  let longest = 0;
  let underSince = -1;
  for (let i = 1; i < w.length; i += 1) {
    if (w[i] >= peak) {
      if (underSince >= 0) longest = Math.max(longest, i - underSince);
      underSince = -1;
      peak = w[i];
      peakIdx = i;
      continue;
    }
    if (underSince < 0) underSince = peakIdx;
    const dd = w[i] / peak - 1;
    if (dd < maxDd) {
      maxDd = dd;
      ddPeakIdx = peakIdx;
      ddTroughIdx = i;
    }
  }
  if (underSince >= 0) longest = Math.max(longest, w.length - 1 - underSince);

  let recoveryIdx: number | null = null;
  if (maxDd < 0) {
    for (let i = ddTroughIdx + 1; i < w.length; i += 1) {
      if (w[i] >= w[ddPeakIdx]) {
        recoveryIdx = i;
        break;
      }
    }
  }
  // Wealth index position i corresponds to the close of dates[i - 1]; position 0 is the start.
  const dateAt = (i: number) => (i <= 0 ? dates[0] ?? null : dates[i - 1] ?? null);
  return {
    maxDrawdown: maxDd,
    peakDate: maxDd < 0 ? dateAt(ddPeakIdx) : null,
    troughDate: maxDd < 0 ? dateAt(ddTroughIdx) : null,
    recoveryDate: recoveryIdx === null ? null : dateAt(recoveryIdx),
    durationDays: maxDd < 0 ? (recoveryIdx ?? w.length - 1) - ddPeakIdx : 0,
    longestDrawdownDays: longest,
  };
}

/** empyrical.value_at_risk: the 5th percentile of returns (a negative number for a loss). */
export function valueAtRisk(r: number[], cutoff = 0.05): number {
  return quantile(r, cutoff);
}

/** empyrical.conditional_value_at_risk: mean of the smallest floor((n-1)*cutoff)+1 returns. */
export function conditionalValueAtRisk(r: number[], cutoff = 0.05): number {
  const k = Math.floor((r.length - 1) * cutoff);
  const sorted = [...r].sort((a, b) => a - b);
  return mean(sorted.slice(0, k + 1));
}

/** Compound daily returns into calendar-month returns. */
export function monthlyReturns(r: number[], dates: string[]): { month: string; ret: number }[] {
  const out: { month: string; ret: number }[] = [];
  let current = '';
  let w = 1;
  for (let i = 0; i < r.length; i += 1) {
    const m = dates[i].slice(0, 7);
    if (m !== current) {
      if (current) out.push({ month: current, ret: w - 1 });
      current = m;
      w = 1;
    }
    w *= 1 + r[i];
  }
  if (current) out.push({ month: current, ret: w - 1 });
  return out;
}

export function performanceMetrics(r: number[], dates: string[], rf: number[] | number = 0): PerformanceMetrics {
  const months = monthlyReturns(r, dates).map((m) => m.ret);
  const cagr = annualReturn(r);
  const dd = drawdownStats(r, dates);
  return {
    startDate: dates[0],
    endDate: dates[dates.length - 1],
    nDays: r.length,
    totalReturn: cumulativeReturn(r),
    cagr,
    annualVolatility: annualVolatility(r),
    sharpe: sharpeRatio(r, rf),
    sortino: sortinoRatio(r, rf),
    calmar: dd.maxDrawdown < 0 ? cagr / Math.abs(dd.maxDrawdown) : NaN,
    drawdown: dd,
    var95Daily: valueAtRisk(r),
    cvar95Daily: conditionalValueAtRisk(r),
    var95Monthly: months.length >= 12 ? valueAtRisk(months) : NaN,
    cvar95Monthly: months.length >= 12 ? conditionalValueAtRisk(months) : NaN,
    skew: skewness(r),
    excessKurtosis: excessKurtosis(r),
    bestDay: Math.max(...r),
    worstDay: Math.min(...r),
    positiveMonths: months.length ? months.filter((m) => m > 0).length / months.length : NaN,
  };
}

/** CAPM beta of excess returns: cov(r - rf, b - rf) / var(b - rf). */
export function beta(r: number[], b: number[], rf: number[] | number = 0): number {
  const ar = subtract(r, rf);
  const ab = subtract(b, rf);
  const v = covariance(ab, ab);
  return v > 0 ? covariance(ar, ab) / v : NaN;
}

/** empyrical.alpha: compounded mean daily excess return unexplained by beta. */
export function alphaAnnual(r: number[], b: number[], rf: number[] | number = 0, betaValue?: number): number {
  const bt = betaValue ?? beta(r, b, rf);
  const ar = subtract(r, rf);
  const ab = subtract(b, rf);
  const a = mean(ar.map((v, i) => v - bt * ab[i]));
  return (1 + a) ** TRADING_DAYS - 1;
}

/** empyrical.up_capture / down_capture. */
export function captureRatio(r: number[], b: number[], side: 'up' | 'down'): number {
  const keep = b.map((v) => (side === 'up' ? v > 0 : v < 0));
  const rs = r.filter((_, i) => keep[i]);
  const bs = b.filter((_, i) => keep[i]);
  if (!rs.length) return NaN;
  const denom = annualReturn(bs);
  return denom !== 0 ? annualReturn(rs) / denom : NaN;
}

export function relativeMetrics(r: number[], b: number[], dates: string[], rf: number[] | number = 0): RelativeMetrics {
  const active = r.map((v, i) => v - b[i]);
  const te = std(active) * Math.sqrt(TRADING_DAYS);
  const bt = beta(r, b, rf);
  const pm = monthlyReturns(r, dates);
  const bm = monthlyReturns(b, dates);
  const sr = std(r);
  const sb = std(b);
  return {
    beta: bt,
    alphaAnnual: alphaAnnual(r, b, rf, bt),
    correlation: sr > 0 && sb > 0 ? covariance(r, b) / (sr * sb) : NaN,
    trackingError: te,
    informationRatio: te > 0 ? (mean(active) * TRADING_DAYS) / te : NaN,
    upCapture: captureRatio(r, b, 'up'),
    downCapture: captureRatio(r, b, 'down'),
    monthlyHitRate: pm.length ? pm.filter((m, i) => m.ret > bm[i].ret).length / pm.length : NaN,
    activeReturnAnnual: annualReturn(r) - annualReturn(b),
  };
}

export interface RollingPoint {
  date: string;
  sharpe: number;
  volatility: number;
  beta: number;
}

/** Rolling 12-month (252-day) Sharpe, volatility and beta, sampled every `step` days. */
export function rollingMetrics(r: number[], b: number[], rf: number[], dates: string[], window = TRADING_DAYS, step = 5): RollingPoint[] {
  const out: RollingPoint[] = [];
  for (let end = window; end <= r.length; end += step) {
    const s = end - window;
    const rw = r.slice(s, end);
    const bw = b.slice(s, end);
    const fw = rf.slice(s, end);
    out.push({ date: dates[end - 1], sharpe: sharpeRatio(rw, fw), volatility: annualVolatility(rw), beta: beta(rw, bw, fw) });
  }
  return out;
}
