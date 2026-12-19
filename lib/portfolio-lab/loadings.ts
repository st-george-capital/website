import { Matrix, solve } from 'ml-matrix';
import { prisma } from '@/lib/prisma';
import { forwardFill, type TotalReturnSeries } from './prices';

/**
 * Factor loadings exactly as the Regime Allocation research estimates them
 * (research/regime-allocation/regime_allocation/factor_model.py, FactorModel.loadings):
 *  - ten factors (MKT, SMB, HML, RMW, CMA, MOM, TERM, DEF, XUS, CAD), compounded into weeks ending Friday;
 *  - the last 156 weeks with complete factor data up to the rebalance date;
 *  - weekly excess returns regressed on demeaned factors; loadings shrunk toward the asset-class mean
 *    loading:  β = (XᵀX + λI)⁻¹(Xᵀy + λ β̄),  λ = ρ · tr(XᵀX) / K;
 *  - residual variance with ddof = K, scaled from weeks to months by 52/12.
 */

import { K, MODEL_FACTORS, factorSet } from './model-factors';

export { K, MODEL_FACTORS, factorSet };

export interface WeeklyFactors {
  weeks: string[]; // week-ending Fridays, ascending
  F: number[][]; // weeks × K
  rf: number[];
}

/** The Friday on or after a date (pandas "W-FRI" bin label). */
export function weekEnd(date: string): string {
  const d = new Date(`${date}T00:00:00Z`);
  const add = (5 - d.getUTCDay() + 7) % 7;
  d.setUTCDate(d.getUTCDate() + add);
  return d.toISOString().slice(0, 10);
}

/** Compounds daily values into W-FRI weeks, skipping missing days (pandas prod(min_count=1)). */
function compoundWeekly(dates: string[], values: number[]): Map<string, number> {
  const acc = new Map<string, number>();
  for (let i = 0; i < dates.length; i += 1) {
    const v = values[i];
    if (!Number.isFinite(v)) continue;
    const w = weekEnd(dates[i]);
    acc.set(w, (acc.get(w) ?? 1) * (1 + v));
  }
  const out = new Map<string, number>();
  acc.forEach((g, w) => out.set(w, g - 1));
  return out;
}

/** Weekly factor returns from factor_returns_daily (US and XUS regions) and fx_rate_daily (USDCAD). */
export async function loadWeeklyFactors(): Promise<WeeklyFactors> {
  const [us, xus, fx] = await Promise.all([
    prisma.factorReturnDaily.findMany({ where: { region: 'US' }, orderBy: { date: 'asc' } }),
    prisma.factorReturnDaily.findMany({ where: { region: 'XUS' }, select: { date: true, mktRf: true } }),
    prisma.fxRateDaily.findMany({ where: { pair: 'USDCAD' }, select: { date: true, rate: true }, orderBy: { date: 'asc' } }),
  ]);
  if (!us.length) throw new Error('Factor data has not been loaded (npm run portfolio-lab:load-factors).');
  const ymd = (d: Date) => d.toISOString().slice(0, 10);
  const dates = us.map((r) => ymd(r.date));
  const xusMap = new Map(xus.map((r) => [ymd(r.date), r.mktRf ?? NaN]));
  // CAD = USD return of holding Canadian dollars: fx_{t-1}/fx_t − 1, with fx carried forward on factor dates.
  const fxOn = forwardFill(fx.map((r) => ymd(r.date)), fx.map((r) => r.rate), dates);
  const cad = fxOn.map((v, i) => (i === 0 ? NaN : fxOn[i - 1] / v - 1));
  const cols: Record<string, number[]> = {
    MKT: us.map((r) => r.mktRf ?? NaN), SMB: us.map((r) => r.smb ?? NaN), HML: us.map((r) => r.hml ?? NaN),
    RMW: us.map((r) => r.rmw ?? NaN), CMA: us.map((r) => r.cma ?? NaN), MOM: us.map((r) => r.mom ?? NaN),
    TERM: us.map((r) => r.term ?? NaN), DEF: us.map((r) => r.def ?? NaN), XUS: dates.map((d) => xusMap.get(d) ?? NaN), CAD: cad,
  };
  const weekly = MODEL_FACTORS.map((f) => compoundWeekly(dates, cols[f]));
  const rfW = compoundWeekly(dates, us.map((r) => r.rf ?? NaN));
  const weeks = [...rfW.keys()].sort();
  const keep = weeks.filter((w) => weekly.every((m) => Number.isFinite(m.get(w))));
  return { weeks: keep, F: keep.map((w) => weekly.map((m) => m.get(w)!)), rf: keep.map((w) => rfW.get(w)!) };
}

/** Weekly USD returns (W-FRI, last level of each week) from a total-return series. */
export function weeklyReturns(series: TotalReturnSeries, usdcad: { dates: string[]; rates: number[] } | null): Map<string, number> {
  let levels = series.index;
  if (series.currency === 'CAD') {
    if (!usdcad) throw new Error(`${series.ticker}: USD/CAD is needed to convert a TSX listing.`);
    const fx = forwardFill(usdcad.dates, usdcad.rates, series.dates);
    levels = levels.map((v, i) => v / fx[i]);
  }
  const last = new Map<string, number>();
  for (let i = 0; i < series.dates.length; i += 1) if (Number.isFinite(levels[i])) last.set(weekEnd(series.dates[i]), levels[i]);
  const weeks = [...last.keys()].sort();
  const out = new Map<string, number>();
  // The first week (which contains the listing date) has no return, as in the research.
  for (let i = 1; i < weeks.length; i += 1) out.set(weeks[i], last.get(weeks[i])! / last.get(weeks[i - 1])! - 1);
  return out;
}

export interface LoadingResult {
  ticker: string;
  beta: number[];
  residVar: number; // monthly
  r2: number;
  nObs: number;
}

/**
 * Loadings for each asset over the 156-week window ending at the last complete factor week ≤ asOf.
 * `prior` maps asset class → mean loading; when absent it is the mean OLS loading of the class among
 * the assets passed in (as the research does across its eligible universe).
 */
export function estimateLoadings(
  assets: { ticker: string; assetClass: string; weekly: Map<string, number>; factors?: number[] }[],
  wf: WeeklyFactors,
  opts: { asOf?: string; windowWeeks?: number; ridge?: number; prior?: Record<string, number[]> } = {}
): { results: LoadingResult[]; prior: Record<string, number[]>; windowEnd: string } {
  const windowWeeks = opts.windowWeeks ?? 156;
  const ridge = opts.ridge ?? 0.1;
  let endIdx = wf.weeks.length - 1;
  if (opts.asOf) while (endIdx >= 0 && wf.weeks[endIdx] > opts.asOf) endIdx -= 1;
  const end = new Date(`${wf.weeks[endIdx]}T00:00:00Z`).getTime();
  const startCut = end - windowWeeks * 7 * 86_400_000;
  const win: number[] = [];
  for (let i = 0; i <= endIdx; i += 1) if (new Date(`${wf.weeks[i]}T00:00:00Z`).getTime() > startCut) win.push(i);

  const data = assets.map((a) => {
    const cols = a.factors ?? Array.from({ length: K }, (_, k) => k);
    const rows: number[][] = [];
    const ys: number[] = [];
    for (const i of win) {
      const r = a.weekly.get(wf.weeks[i]);
      if (r === undefined || !Number.isFinite(r)) continue;
      rows.push(cols.map((k) => wf.F[i][k]));
      ys.push(r - wf.rf[i]);
    }
    const n = ys.length;
    const m = cols.length;
    const xm = new Array(m).fill(0);
    rows.forEach((row) => row.forEach((v, k) => (xm[k] += v / n)));
    const ym = ys.reduce((s, v) => s + v, 0) / n;
    const X = rows.map((row) => row.map((v, k) => v - xm[k]));
    const y = ys.map((v) => v - ym);
    const Xm = new Matrix(X.length ? X : [new Array(m).fill(0)]);
    const XtX = Xm.transpose().mmul(Xm);
    const Xty = Xm.transpose().mmul(Matrix.columnVector(y.length ? y : [0]));
    const ols = new Array(K).fill(NaN);
    if (n > m) solve(XtX, Xty).getColumn(0).forEach((v, j) => (ols[cols[j]] = v));
    return { a, cols, X, y, XtX, Xty, ols, n };
  });

  // Class prior per factor: mean OLS loading over the class members that use the factor.
  const prior: Record<string, number[]> = { ...(opts.prior ?? {}) };
  for (const cls of new Set(assets.map((a) => a.assetClass))) {
    if (prior[cls]) continue;
    const members = data.filter((d) => d.a.assetClass === cls && d.n > d.cols.length);
    if (!members.length) continue;
    prior[cls] = Array.from({ length: K }, (_, k) => {
      const users = members.filter((d) => d.cols.includes(k));
      return users.length ? users.reduce((s, d) => s + d.ols[k], 0) / users.length : 0;
    });
  }

  const results = data.map((d) => {
    const m = d.cols.length;
    if (d.n <= m + 1) return { ticker: d.a.ticker, beta: new Array(K).fill(NaN), residVar: NaN, r2: NaN, nObs: d.n };
    const p = prior[d.a.assetClass];
    let tr = 0;
    for (let k = 0; k < m; k += 1) tr += d.XtX.get(k, k);
    const lam = (ridge * tr) / m;
    const A = d.XtX.clone();
    for (let k = 0; k < m; k += 1) A.set(k, k, A.get(k, k) + lam);
    const rhs = d.Xty.clone();
    for (let k = 0; k < m; k += 1) rhs.set(k, 0, rhs.get(k, 0) + lam * p[d.cols[k]]);
    const b = solve(A, rhs).getColumn(0);
    const beta = new Array(K).fill(0);
    d.cols.forEach((c, j) => (beta[c] = b[j]));
    const e = d.y.map((v, t) => v - d.X[t].reduce((s, x, k) => s + x * b[k], 0));
    const em = e.reduce((s, v) => s + v, 0) / e.length;
    const sse = e.reduce((s, v) => s + (v - em) ** 2, 0);
    const sst = d.y.reduce((s, v) => s + v * v, 0);
    return { ticker: d.a.ticker, beta, residVar: (sse / (d.n - m)) * (52 / 12), r2: sst > 0 ? 1 - e.reduce((s, v) => s + v * v, 0) / sst : NaN, nObs: d.n };
  });
  return { results, prior, windowEnd: wf.weeks[endIdx] };
}
