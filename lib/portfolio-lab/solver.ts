/**
 * Dense convex QP / LP solver (OSQP-style ADMM; Stellato et al. 2020):
 *   minimize ½ xᵀPx + qᵀx   subject to   l ≤ Ax ≤ u
 * P is a dense symmetric PSD matrix (or null for an LP); A is given as sparse rows. Uses Ruiz
 * equilibration, a Cholesky-factored reduced KKT system (P + σI + Aᵀdiag(ρ)A), over-relaxation, and
 * adaptive ρ. Sized for portfolio problems up to about a thousand variables.
 */

export interface SparseRow {
  idx: number[];
  val: number[];
}

export interface QPProblem {
  n: number;
  P: Float64Array | null; // n×n row-major, symmetric
  q: Float64Array;
  rows: SparseRow[];
  l: Float64Array;
  u: Float64Array;
}

export interface QPOptions {
  maxIter?: number;
  epsAbs?: number;
  epsRel?: number;
  rho?: number;
  sigma?: number;
  alpha?: number;
  warmX?: Float64Array;
}

export interface QPResult {
  x: Float64Array;
  status: 'solved' | 'max_iter';
  iterations: number;
  primalResidual: number;
  dualResidual: number;
}

const INF = 1e20;

function cholesky(K: Float64Array, N: number): Float64Array {
  const L = new Float64Array(N * N);
  for (let j = 0; j < N; j += 1) {
    let d = K[j * N + j];
    const rj = j * N;
    for (let k = 0; k < j; k += 1) d -= L[rj + k] * L[rj + k];
    if (d <= 0) d = 1e-12;
    const ljj = Math.sqrt(d);
    L[rj + j] = ljj;
    for (let i = j + 1; i < N; i += 1) {
      const ri = i * N;
      let s = K[ri + j];
      for (let k = 0; k < j; k += 1) s -= L[ri + k] * L[rj + k];
      L[ri + j] = s / ljj;
    }
  }
  return L;
}

function cholSolve(L: Float64Array, N: number, b: Float64Array, out: Float64Array) {
  for (let i = 0; i < N; i += 1) {
    let s = b[i];
    const ri = i * N;
    for (let k = 0; k < i; k += 1) s -= L[ri + k] * out[k];
    out[i] = s / L[ri + i];
  }
  for (let i = N - 1; i >= 0; i -= 1) {
    let s = out[i];
    for (let k = i + 1; k < N; k += 1) s -= L[k * N + i] * out[k];
    out[i] = s / L[i * N + i];
  }
}

const normInf = (v: Float64Array) => {
  let m = 0;
  for (let i = 0; i < v.length; i += 1) m = Math.max(m, Math.abs(v[i]));
  return m;
};

export function solveQP(prob: QPProblem, opts: QPOptions = {}): QPResult {
  const { n } = prob;
  const m = prob.rows.length;
  const maxIter = opts.maxIter ?? 20000;
  const epsAbs = opts.epsAbs ?? 1e-6;
  const epsRel = opts.epsRel ?? 1e-6;
  const sigma = opts.sigma ?? 1e-6;
  const alpha = opts.alpha ?? 1.6;

  // ---- Ruiz equilibration: D scales variables, E scales constraints, c scales the cost.
  const D = new Float64Array(n).fill(1);
  const E = new Float64Array(m).fill(1);
  let c = 1;
  const P = prob.P ? Float64Array.from(prob.P) : null;
  const q = Float64Array.from(prob.q);
  const rows = prob.rows.map((r) => ({ idx: r.idx, val: Float64Array.from(r.val) }));
  for (let it = 0; it < 15; it += 1) {
    const colNorm = new Float64Array(n);
    if (P) for (let i = 0; i < n; i += 1) for (let j = 0; j < n; j += 1) colNorm[j] = Math.max(colNorm[j], Math.abs(P[i * n + j]));
    const rowNorm = new Float64Array(m);
    rows.forEach((r, k) => {
      for (let t = 0; t < r.idx.length; t += 1) {
        const a = Math.abs(r.val[t]);
        colNorm[r.idx[t]] = Math.max(colNorm[r.idx[t]], a);
        rowNorm[k] = Math.max(rowNorm[k], a);
      }
    });
    const dD = new Float64Array(n);
    for (let j = 0; j < n; j += 1) dD[j] = colNorm[j] > 1e-8 ? 1 / Math.sqrt(colNorm[j]) : 1;
    const dE = new Float64Array(m);
    for (let k = 0; k < m; k += 1) dE[k] = rowNorm[k] > 1e-8 ? 1 / Math.sqrt(rowNorm[k]) : 1;
    if (P) for (let i = 0; i < n; i += 1) for (let j = 0; j < n; j += 1) P[i * n + j] *= dD[i] * dD[j];
    for (let j = 0; j < n; j += 1) q[j] *= dD[j];
    rows.forEach((r, k) => {
      for (let t = 0; t < r.idx.length; t += 1) r.val[t] *= dE[k] * dD[r.idx[t]];
    });
    for (let j = 0; j < n; j += 1) D[j] *= dD[j];
    for (let k = 0; k < m; k += 1) E[k] *= dE[k];
    // Cost scaling keeps the objective on a unit scale.
    let pMean = 0;
    if (P) {
      for (let j = 0; j < n; j += 1) {
        let s = 0;
        for (let i = 0; i < n; i += 1) s = Math.max(s, Math.abs(P[i * n + j]));
        pMean += s;
      }
      pMean /= n;
    }
    const gamma = 1 / Math.max(Math.max(pMean, normInf(q)), 1e-4);
    const g = Math.min(Math.max(gamma, 1e-4), 1e4);
    if (P) for (let i = 0; i < n * n; i += 1) P[i] *= g;
    for (let j = 0; j < n; j += 1) q[j] *= g;
    c *= g;
  }
  const l = new Float64Array(m);
  const u = new Float64Array(m);
  for (let k = 0; k < m; k += 1) {
    l[k] = prob.l[k] <= -INF ? -INF : prob.l[k] * E[k];
    u[k] = prob.u[k] >= INF ? INF : prob.u[k] * E[k];
  }

  const isEq = (k: number) => Math.abs(u[k] - l[k]) < 1e-9;
  const Ax = (x: Float64Array, out: Float64Array) => {
    for (let k = 0; k < m; k += 1) {
      const r = rows[k];
      let s = 0;
      for (let t = 0; t < r.idx.length; t += 1) s += r.val[t] * x[r.idx[t]];
      out[k] = s;
    }
  };
  const ATy = (y: Float64Array, out: Float64Array) => {
    out.fill(0);
    for (let k = 0; k < m; k += 1) {
      const r = rows[k];
      const yk = y[k];
      if (yk === 0) continue;
      for (let t = 0; t < r.idx.length; t += 1) out[r.idx[t]] += r.val[t] * yk;
    }
  };
  const Pmul = (x: Float64Array, out: Float64Array) => {
    out.fill(0);
    if (!P) return;
    for (let i = 0; i < n; i += 1) {
      let s = 0;
      const ri = i * n;
      for (let j = 0; j < n; j += 1) s += P[ri + j] * x[j];
      out[i] = s;
    }
  };

  let rhoBase = opts.rho ?? 0.1;
  const rho = new Float64Array(m);
  let L: Float64Array;
  const factor = () => {
    for (let k = 0; k < m; k += 1) rho[k] = isEq(k) ? rhoBase * 1e3 : l[k] <= -INF && u[k] >= INF ? 1e-6 : rhoBase;
    const K = new Float64Array(n * n);
    if (P) K.set(P);
    for (let i = 0; i < n; i += 1) K[i * n + i] += sigma;
    for (let k = 0; k < m; k += 1) {
      const r = rows[k];
      const rk = rho[k];
      for (let a = 0; a < r.idx.length; a += 1) {
        const ia = r.idx[a] * n;
        const va = rk * r.val[a];
        for (let b = 0; b < r.idx.length; b += 1) K[ia + r.idx[b]] += va * r.val[b];
      }
    }
    L = cholesky(K, n);
  };
  factor();

  const x = new Float64Array(n);
  if (opts.warmX) for (let j = 0; j < n; j += 1) x[j] = opts.warmX[j] / D[j];
  const z = new Float64Array(m);
  Ax(x, z);
  for (let k = 0; k < m; k += 1) z[k] = Math.min(Math.max(z[k], l[k]), u[k]);
  const y = new Float64Array(m);
  const xt = new Float64Array(n);
  const zt = new Float64Array(m);
  const rhs = new Float64Array(n);
  const tmpN = new Float64Array(n);
  const tmpM = new Float64Array(m);
  const Pxv = new Float64Array(n);
  const ATyv = new Float64Array(n);
  let iter = 0;
  let rPrim = INF;
  let rDual = INF;
  let status: QPResult['status'] = 'max_iter';

  for (iter = 1; iter <= maxIter; iter += 1) {
    for (let k = 0; k < m; k += 1) tmpM[k] = rho[k] * z[k] - y[k];
    ATy(tmpM, tmpN);
    for (let j = 0; j < n; j += 1) rhs[j] = sigma * x[j] - q[j] + tmpN[j];
    cholSolve(L!, n, rhs, xt);
    Ax(xt, zt);
    for (let j = 0; j < n; j += 1) x[j] = alpha * xt[j] + (1 - alpha) * x[j];
    for (let k = 0; k < m; k += 1) {
      const zr = alpha * zt[k] + (1 - alpha) * z[k];
      const zn = Math.min(Math.max(zr + y[k] / rho[k], l[k]), u[k]);
      y[k] += rho[k] * (zr - zn);
      z[k] = zn;
    }

    if (iter % 25 === 0 || iter === maxIter) {
      Ax(x, tmpM);
      let ax = 0;
      let zz = 0;
      rPrim = 0;
      for (let k = 0; k < m; k += 1) {
        rPrim = Math.max(rPrim, Math.abs((tmpM[k] - z[k]) / E[k]));
        ax = Math.max(ax, Math.abs(tmpM[k] / E[k]));
        zz = Math.max(zz, Math.abs(z[k] / E[k]));
      }
      Pmul(x, Pxv);
      ATy(y, ATyv);
      rDual = 0;
      let px = 0;
      let aty = 0;
      let qq = 0;
      for (let j = 0; j < n; j += 1) {
        rDual = Math.max(rDual, Math.abs((Pxv[j] + q[j] + ATyv[j]) / (D[j] * c)));
        px = Math.max(px, Math.abs(Pxv[j] / (D[j] * c)));
        aty = Math.max(aty, Math.abs(ATyv[j] / (D[j] * c)));
        qq = Math.max(qq, Math.abs(q[j] / (D[j] * c)));
      }
      const epsP = epsAbs + epsRel * Math.max(ax, zz);
      const epsD = epsAbs + epsRel * Math.max(px, aty, qq);
      if (rPrim <= epsP && rDual <= epsD) {
        status = 'solved';
        break;
      }
      if (iter % 200 === 0) {
        const ratio = Math.sqrt((rPrim / Math.max(ax, zz, 1e-10)) / Math.max(rDual / Math.max(px, aty, qq, 1e-10), 1e-12));
        const next = Math.min(Math.max(rhoBase * ratio, 1e-6), 1e6);
        if (next > rhoBase * 5 || next < rhoBase / 5) {
          // The scaled duals y remain valid; only ρ (and the factorisation) changes.
          rhoBase = next;
          factor();
        }
      }
    }
  }
  const out = new Float64Array(n);
  for (let j = 0; j < n; j += 1) out[j] = x[j] * D[j];
  return { x: out, status, iterations: iter, primalResidual: rPrim, dualResidual: rDual };
}

/** Helpers to build constraint rows. */
export const row = (idx: number[], val: number[] | number = 1): SparseRow => ({
  idx,
  val: typeof val === 'number' ? idx.map(() => val) : val,
});
export const UNBOUNDED = INF;
