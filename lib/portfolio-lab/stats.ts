import { Matrix, inverse } from 'ml-matrix';

/** Statistics helpers for the Portfolio Lab. Conventions follow numpy / empyrical so results can be parity-tested. */

export const TRADING_DAYS = 252;

export function mean(x: number[]): number {
  if (!x.length) return NaN;
  let s = 0;
  for (const v of x) s += v;
  return s / x.length;
}

/** Sample standard deviation (ddof = 1), as numpy.std(ddof=1) and empyrical. */
export function std(x: number[], ddof = 1): number {
  if (x.length <= ddof) return NaN;
  const m = mean(x);
  let s = 0;
  for (const v of x) s += (v - m) ** 2;
  return Math.sqrt(s / (x.length - ddof));
}

export function covariance(a: number[], b: number[], ddof = 1): number {
  const ma = mean(a);
  const mb = mean(b);
  let s = 0;
  for (let i = 0; i < a.length; i += 1) s += (a[i] - ma) * (b[i] - mb);
  return s / (a.length - ddof);
}

/** numpy.percentile / quantile with the default "linear" interpolation. q in [0, 1]. */
export function quantile(x: number[], q: number): number {
  if (!x.length) return NaN;
  const sorted = [...x].sort((p, r) => p - r);
  const pos = (sorted.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
}

/** Population (biased) skewness, as scipy.stats.skew(bias=True). */
export function skewness(x: number[]): number {
  const m = mean(x);
  let m2 = 0;
  let m3 = 0;
  for (const v of x) {
    const d = v - m;
    m2 += d * d;
    m3 += d * d * d;
  }
  m2 /= x.length;
  m3 /= x.length;
  return m3 / m2 ** 1.5;
}

/** Population excess kurtosis, as scipy.stats.kurtosis(fisher=True, bias=True). */
export function excessKurtosis(x: number[]): number {
  const m = mean(x);
  let m2 = 0;
  let m4 = 0;
  for (const v of x) {
    const d = v - m;
    m2 += d * d;
    m4 += d ** 4;
  }
  m2 /= x.length;
  m4 /= x.length;
  return m4 / (m2 * m2) - 3;
}

export interface OlsResult {
  /** Coefficients; index 0 is the intercept when `intercept` is true. */
  coef: number[];
  /** Newey-West HAC standard errors (Bartlett kernel). */
  se: number[];
  tStat: number[];
  r2: number;
  residualStd: number;
  nObs: number;
  lags: number;
  residuals: number[];
}

/** Newey-West (1994) automatic lag: floor(4 * (T / 100)^(2/9)). */
export function neweyWestLags(n: number): number {
  return Math.max(0, Math.floor(4 * (n / 100) ** (2 / 9)));
}

/**
 * OLS of y on columns of X with Newey-West HAC standard errors.
 * Var(b) = (X'X)^-1 S (X'X)^-1, S = Σ_t e_t² x_t x_t' + Σ_{l=1..L} w_l Σ_t e_t e_{t-l} (x_t x_{t-l}' + x_{t-l} x_t'),
 * w_l = 1 - l / (L + 1). With no small-sample correction, matching statsmodels cov_type="HAC".
 */
export function olsNeweyWest(y: number[], columns: number[][], opts: { intercept?: boolean; lags?: number } = {}): OlsResult {
  const intercept = opts.intercept ?? true;
  const n = y.length;
  const k = columns.length + (intercept ? 1 : 0);
  if (n <= k + 1) throw new Error(`Not enough observations (${n}) for ${k} regressors.`);
  const rows: number[][] = [];
  for (let t = 0; t < n; t += 1) {
    const row = intercept ? [1] : [];
    for (const c of columns) row.push(c[t]);
    rows.push(row);
  }
  const X = new Matrix(rows);
  const Y = Matrix.columnVector(y);
  const xtxInv = inverse(X.transpose().mmul(X), true);
  const b = xtxInv.mmul(X.transpose()).mmul(Y).getColumn(0);

  const residuals = new Array<number>(n);
  let ssr = 0;
  const ym = mean(y);
  let sst = 0;
  for (let t = 0; t < n; t += 1) {
    let fit = 0;
    for (let j = 0; j < k; j += 1) fit += rows[t][j] * b[j];
    residuals[t] = y[t] - fit;
    ssr += residuals[t] ** 2;
    sst += (y[t] - ym) ** 2;
  }

  const lags = opts.lags ?? neweyWestLags(n);
  const S = Matrix.zeros(k, k);
  for (let t = 0; t < n; t += 1) {
    const e2 = residuals[t] ** 2;
    for (let i = 0; i < k; i += 1) for (let j = 0; j < k; j += 1) S.set(i, j, S.get(i, j) + e2 * rows[t][i] * rows[t][j]);
  }
  for (let l = 1; l <= lags; l += 1) {
    const w = 1 - l / (lags + 1);
    for (let t = l; t < n; t += 1) {
      const ee = residuals[t] * residuals[t - l];
      for (let i = 0; i < k; i += 1) {
        for (let j = 0; j < k; j += 1) {
          S.set(i, j, S.get(i, j) + w * ee * (rows[t][i] * rows[t - l][j] + rows[t - l][i] * rows[t][j]));
        }
      }
    }
  }
  const V = xtxInv.mmul(S).mmul(xtxInv);
  const se = b.map((_, i) => Math.sqrt(Math.max(V.get(i, i), 0)));
  return {
    coef: b,
    se,
    tStat: b.map((v, i) => (se[i] > 0 ? v / se[i] : NaN)),
    r2: sst > 0 ? 1 - ssr / sst : NaN,
    residualStd: Math.sqrt(ssr / (n - k)),
    nObs: n,
    lags,
    residuals,
  };
}

/** Sample covariance matrix (ddof = 1) of the given columns. */
export function covarianceMatrix(columns: number[][]): number[][] {
  return columns.map((a) => columns.map((b) => covariance(a, b)));
}

/** Two-sided p-value of a t-statistic under the normal approximation (large-sample HAC inference). */
export function normalPValue(t: number): number {
  if (!Number.isFinite(t)) return NaN;
  return 2 * (1 - normalCdf(Math.abs(t)));
}

export function normalCdf(z: number): number {
  // Abramowitz & Stegun 7.1.26 via erf, |error| < 1.5e-7.
  const sign = z < 0 ? -1 : 1;
  const x = Math.abs(z) / Math.SQRT2;
  const t = 1 / (1 + 0.3275911 * x);
  const y = 1 - ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-x * x);
  return 0.5 * (1 + sign * y);
}
