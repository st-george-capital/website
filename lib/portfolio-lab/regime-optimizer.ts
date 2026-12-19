import { EigenvalueDecomposition, Matrix } from 'ml-matrix';
import { K, MODEL_FACTORS } from './model-factors';
import lpSolver from 'javascript-lp-solver';
import type { LPModel } from 'javascript-lp-solver';
import { row, solveQP, UNBOUNDED, type SparseRow } from './solver';

/**
 * Regime-aware optimizer for any list of stocks and ETFs, using the model state published by the
 * Regime Allocation research (results.json → model_state) so the website applies exactly the
 * research's estimator, per-regime optimizer choice and constraints:
 *
 *   factor moments  μ_f = Σ_k q_k μ_k,  Σ_f = Σ_k q_k(Σ_k + μ_kμ_kᵀ) − μ_fμ_fᵀ,  q = p_T A (or e_k A)
 *   asset moments   μ = r_f + B(h ∘ μ_f),  Σ = BΣ_fBᵀ + D,  Ω = Σ / n_eff
 *   scenarios       r_s = r_f + B f_s + ε_s (ε_s ~ N(0, D)),  π_s ∝ Σ_k q_k p_s(k) / n_k
 *   Robust MVO      max μᵀw − κ‖Ω^{1/2}w‖ − (γ/2)wᵀΣw  (solved as a sequence of QPs:
 *                   c·σ(w) = min_{t>0} (c/2)(σ²/t + t), alternating w and t)
 *   Mean-CVaR       max μᵀw − λ(ζ + (1−α)⁻¹ Σ π_s u_s),  u_s ≥ −r_sᵀw − ζ,  u ≥ 0
 *   Risk budgeting  Spinu (2013) weights projected onto the constraints in the Σ-norm
 * Constraints follow the research's base profile (asset-class bands, position caps, FI duration band,
 * credit cap) with a per-stock cap for single names, plus the optional tilted profiles.
 */

export type RegimeName = 'Goldilocks' | 'Expansion' | 'Inflationary slowdown' | 'Contraction';
export const REGIMES: RegimeName[] = ['Goldilocks', 'Expansion', 'Inflationary slowdown', 'Contraction'];

export interface ModelState {
  asOf: string;
  factors: string[];
  rf: number;
  haircut: number[];
  tau: number;
  currentRegime: RegimeName;
  regimeProbs: Record<string, number>;
  nextMonthProbs: Record<string, number>;
  transmat: Record<string, Record<string, number>>;
  uncond: { mu: number[]; cov: number[][]; n: number };
  regimes: Record<string, { mu: number[]; cov: number[][]; n: number }>;
  scenarios: { months: string[]; factors: number[][]; regimeProbs: number[][] };
  selection: Record<string, { config: string; profile: string; key: string; kind: 'cvar' | 'rmvo' | 'erc'; params: Record<string, number | string> }>;
  constraints: {
    variant: string;
    assetClassBands: Record<string, [number, number]>;
    maxPosition: number;
    maxCorePosition: number;
    durationBand: [number, number];
    creditMax: number;
    tilts: Record<string, { beta: [number, number]; cyclical_max: number; defensive_min: number; factor_min: Record<string, number>; credit_max: number; tips_min: number }>;
  };
  etfs: { ticker: string; name: string; assetClass: 'equity' | 'fi' | 'alt'; group: string; region: string | null; duration: number | null; credit: boolean; core: boolean; beta: number[]; residVar: number }[];
  riskBudgets?: { static: Record<string, number>; regime: Record<string, Record<string, number>> };
  geography?: Record<string, Record<string, [number, number]>>;
  mandateSelection?: Record<string, { config: string; profile: string; key: string; kind: 'cvar' | 'rmvo' | 'erc'; params: Record<string, number | string> }>;
  mandateBands?: Record<string, [number, number]>;
}

export interface OptAsset {
  ticker: string;
  name: string;
  assetClass: 'equity' | 'fi' | 'alt';
  sector: string; // GICS sector for stocks, sleeve group for ETFs
  beta: number[];
  residVar: number;
  duration?: number | null;
  credit?: boolean;
  core?: boolean;
  isEtf: boolean;
  region?: string | null; // equity region: US, Canada, Intl DM, EM
}

export interface OptimizerChoice {
  kind: 'cvar' | 'rmvo' | 'erc';
  params: Record<string, number | string>;
  profile: string;
  source: 'research' | 'override';
  config?: string;
}

export interface OptimizeOptions {
  regime: 'current' | 'static' | RegimeName;
  choice?: Omit<OptimizerChoice, 'source'>;
  stockCap: number;
  sectorCap?: number | null;
  bands: 'research' | 'mandate';
  seed?: number;
  /** Custom settings (instead of the research preset). */
  customBands?: { equity: [number, number]; fi: [number, number]; alt: [number, number] } | null;
  customFi?: { durationBand?: [number, number]; creditMax?: number } | null;
  /** Minimum and maximum weight per GICS sector, across stocks and sector ETFs. */
  sectorBounds?: Record<string, [number, number]> | null;
}

/** Sector ETFs are labelled "Technology"; stocks use the GICS name. */
export const gicsSector = (sector: string) => (sector === 'Technology' ? 'Information Technology' : sector);

export interface OptimizeResult {
  asOf: string;
  regime: string;
  q: Record<string, number> | null;
  choice: OptimizerChoice;
  weights: { ticker: string; name: string; weight: number; assetClass: string; sector: string; isEtf: boolean; expectedReturnAnnual: number; volAnnual: number }[];
  byAssetClass: Record<string, number>;
  bySector: Record<string, number>;
  factorExposure: Record<string, number>;
  exAnte: { meanMonthly: number; volMonthly: number; var95Monthly: number; cvar95Monthly: number; meanAnnual: number; volAnnual: number };
  solver: { status: string; iterations: number; ms: number };
  notes: string[];
}

const CYCLICAL = new Set(['Financials', 'Industrials', 'Consumer Discretionary', 'Materials', 'Energy']);
const DEFENSIVE = new Set(['Consumer Staples', 'Health Care', 'Utilities']);

function nearestPsd(S: number[][]): number[][] {
  const sym = new Matrix(S.map((r, i) => r.map((v, j) => (v + S[j][i]) / 2)));
  const eig = new EigenvalueDecomposition(sym, { assumeSymmetric: true });
  const V = eig.eigenvectorMatrix;
  const d = eig.realEigenvalues.map((x) => Math.max(x, 1e-10));
  const n = d.length;
  const out = Array.from({ length: n }, () => new Array(n).fill(0));
  for (let i = 0; i < n; i += 1) for (let j = 0; j < n; j += 1) {
    let s = 0;
    for (let k = 0; k < n; k += 1) s += V.get(i, k) * d[k] * V.get(j, k);
    out[i][j] = s;
  }
  return out;
}

/** Factor moments for the requested regime setting (haircut applied to the means). */
export function factorMoments(state: ModelState, regime: OptimizeOptions['regime']) {
  const S = state.scenarios.factors.length;
  if (regime === 'static') {
    return { mu: state.uncond.mu.map((m, k) => m * state.haircut[k]), cov: state.uncond.cov, q: null, nEff: state.uncond.n, pi: new Array(S).fill(1 / S) };
  }
  const q = regime === 'current'
    ? REGIMES.map((k) => state.nextMonthProbs[k])
    : REGIMES.map((to) => state.transmat[regime][to]);
  const mus = REGIMES.map((k) => state.regimes[k].mu);
  const covs = REGIMES.map((k) => state.regimes[k].cov);
  const mu = Array.from({ length: K }, (_, j) => REGIMES.reduce((s, _k, r) => s + q[r] * mus[r][j], 0));
  const second = Array.from({ length: K }, (_, i) => Array.from({ length: K }, (_, j) =>
    REGIMES.reduce((s, _k, r) => s + q[r] * (covs[r][i][j] + mus[r][i] * mus[r][j]), 0) - mu[i] * mu[j]));
  const nEff = REGIMES.reduce((s, k, r) => s + q[r] * (state.regimes[k].n + state.tau), 0);
  const P = state.scenarios.regimeProbs;
  const nk = REGIMES.map((_, r) => Math.max(P.reduce((s, row) => s + row[r], 0), 1e-9));
  const raw = P.map((row) => row.reduce((s, p, r) => s + (p / nk[r]) * q[r], 0));
  const tot = raw.reduce((s, v) => s + v, 0);
  return { mu: mu.map((m, k) => m * state.haircut[k]), cov: nearestPsd(second), q, nEff, pi: raw.map((v) => v / tot) };
}

function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function gaussian(rand: () => number) {
  let u = 0;
  while (u === 0) u = rand();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * rand());
}

export function assetMoments(state: ModelState, assets: OptAsset[], fm: ReturnType<typeof factorMoments>, seed = 20261218) {
  const n = assets.length;
  const B = assets.map((a) => a.beta);
  const mu = B.map((b) => state.rf + b.reduce((s, v, k) => s + v * fm.mu[k], 0));
  const BS = B.map((b) => fm.cov.map((_, j) => b.reduce((s, v, k) => s + v * fm.cov[k][j], 0)));
  const Sigma = new Float64Array(n * n);
  for (let i = 0; i < n; i += 1) {
    for (let j = i; j < n; j += 1) {
      let s = 0;
      for (let k = 0; k < K; k += 1) s += BS[i][k] * B[j][k];
      if (i === j) s += assets[i].residVar;
      Sigma[i * n + j] = s;
      Sigma[j * n + i] = s;
    }
  }
  const rand = mulberry32(seed);
  const sd = assets.map((a) => Math.sqrt(Math.max(a.residVar, 0)));
  const scen = state.scenarios.factors.map((f) =>
    B.map((b, i) => state.rf + b.reduce((s, v, k) => s + v * f[k], 0) + gaussian(rand) * sd[i]));
  return { mu, Sigma, scen, B };
}

interface Built {
  rows: SparseRow[];
  l: number[];
  u: number[];
  notes: string[];
}

/** Linear constraints on the first n variables (the weights). */
export function buildConstraints(state: ModelState, assets: OptAsset[], opts: OptimizeOptions, profile: string, regime: string | null, B: number[][]): Built {
  const n = assets.length;
  const rows: SparseRow[] = [];
  const l: number[] = [];
  const u: number[] = [];
  const notes: string[] = [];
  const add = (r: SparseRow, lo: number, hi: number) => {
    rows.push(r);
    l.push(lo);
    u.push(hi);
  };
  const all = assets.map((_, i) => i);
  add(row(all), 1, 1);
  assets.forEach((a, i) => add(row([i]), 0, a.isEtf ? (a.core ? state.constraints.maxCorePosition : state.constraints.maxPosition) : opts.stockCap));

  const bands = opts.customBands ?? (opts.bands === 'mandate' && state.mandateBands ? state.mandateBands : state.constraints.assetClassBands);
  const cls = { equity: [] as number[], fi: [] as number[], alt: [] as number[] };
  assets.forEach((a, i) => cls[a.assetClass].push(i));
  const present = (Object.keys(cls) as (keyof typeof cls)[]).filter((c) => cls[c].length);
  const maxSum = present.reduce((s, c) => s + bands[c][1], 0);
  const minSum = present.reduce((s, c) => s + bands[c][0], 0);
  if (maxSum < 1 - 1e-9 || minSum > 1 + 1e-9) {
    notes.push(`Asset-class bands cannot all hold with the assets given (${present.join(', ')} only); bands were dropped.`);
  } else {
    for (const c of present) add(row(cls[c]), bands[c][0], bands[c][1]);
  }
  const tilt = regime ? state.constraints.tilts[regime] : undefined;
  const tilted = (part: 'sector' | 'factor' | 'fi') =>
    !!tilt && (profile === 'full' || profile === part);
  if (cls.fi.length) {
    const dur = cls.fi.map((i) => assets[i].duration ?? 0);
    const [dLo, dHi] = opts.customFi?.durationBand ?? state.constraints.durationBand;
    add(row(cls.fi, dur.map((d) => d - dLo)), 0, UNBOUNDED);
    add(row(cls.fi, dur.map((d) => d - dHi)), -UNBOUNDED, 0);
    const credit = cls.fi.filter((i) => assets[i].credit);
    const creditMax = opts.customFi?.creditMax ?? (tilted('fi') ? tilt!.credit_max : state.constraints.creditMax);
    if (credit.length) add(row(credit), 0, creditMax);
    const tip = assets.findIndex((a) => a.ticker === 'TIP');
    if (tilted('fi') && tip >= 0 && tilt!.tips_min > 0) add(row([tip]), tilt!.tips_min, 1);
  }
  if (tilted('sector')) {
    const cyc = assets.flatMap((a, i) => (CYCLICAL.has(a.sector) ? [i] : []));
    const dfn = assets.flatMap((a, i) => (DEFENSIVE.has(a.sector) ? [i] : []));
    if (cyc.length) add(row(cyc), 0, tilt!.cyclical_max);
    if (dfn.length && tilt!.defensive_min > 0) add(row(dfn), tilt!.defensive_min, 1);
  }
  if (tilted('factor')) {
    const mkt = MODEL_FACTORS.indexOf('MKT');
    const xus = MODEL_FACTORS.indexOf('XUS');
    add(row(all, B.map((b) => b[mkt] + b[xus])), tilt!.beta[0], tilt!.beta[1]);
    for (const [f, floor] of Object.entries(tilt!.factor_min)) {
      const k = MODEL_FACTORS.indexOf(f as (typeof MODEL_FACTORS)[number]);
      add(row(all, B.map((b) => b[k])), floor, UNBOUNDED);
    }
  }
  const geoKey = profile === 'geo_home' ? 'home_bias' : profile === 'geo_acwi' || profile === 'full' ? 'acwi' : null;
  if (geoKey && state.geography?.[geoKey] && cls.equity.length) {
    const bandsGeo = state.geography[geoKey];
    const regionOf = (i: number) => assets[i].region ?? 'US';
    const missing = Object.entries(bandsGeo).filter(([r, [lo]]) => lo > 0 && !cls.equity.some((i) => regionOf(i) === r)).map(([r]) => r);
    if (missing.length) {
      notes.push(`Geographic bands were not applied: no equity holdings in ${missing.join(', ')}.`);
    } else {
      for (const [region, [lo, hi]] of Object.entries(bandsGeo)) {
        add(row(cls.equity, cls.equity.map((i) => (regionOf(i) === region ? 1 : 0) - lo)), 0, UNBOUNDED);
        add(row(cls.equity, cls.equity.map((i) => (regionOf(i) === region ? 1 : 0) - hi)), -UNBOUNDED, 0);
      }
    }
  }
  if (opts.sectorCap && opts.sectorCap > 0 && opts.sectorCap < 1) {
    const groups = new Map<string, number[]>();
    assets.forEach((a, i) => {
      if (a.isEtf) return;
      groups.set(a.sector, [...(groups.get(a.sector) ?? []), i]);
    });
    groups.forEach((idx) => add(row(idx), 0, opts.sectorCap!));
  }
  if (opts.sectorBounds) {
    for (const [sector, [lo, hi]] of Object.entries(opts.sectorBounds)) {
      const idx = cls.equity.filter((i) => gicsSector(assets[i].sector) === sector);
      if (!idx.length) {
        if (lo > 0) notes.push(`No ${sector} holdings, so its ${(lo * 100).toFixed(0)}% minimum was skipped.`);
        continue;
      }
      add(row(idx), lo, hi);
    }
  }
  return { rows, l, u, notes };
}

function pad(rows: SparseRow[]): SparseRow[] {
  return rows.map((r) => ({ idx: [...r.idx], val: [...r.val] }));
}

export interface Moments {
  mu: number[];
  Sigma: Float64Array;
  scen: number[][];
  B: number[][];
  pi: number[];
  nEff: number;
  q: number[] | null;
}

/** The optimizer the research selected for a regime (or the override). */
export function chooseOptimizer(state: ModelState, opts: OptimizeOptions): { choice: OptimizerChoice; regimeLabel: RegimeName | null } {
  const regimeLabel = opts.regime === 'current' ? state.currentRegime : opts.regime === 'static' ? null : opts.regime;
  const selection = opts.bands === 'mandate' && state.mandateSelection ? state.mandateSelection : state.selection;
  const researchPick = selection[regimeLabel ?? state.currentRegime];
  const choice: OptimizerChoice = opts.choice
    ? { ...opts.choice, source: 'override' }
    : { kind: researchPick.kind, params: researchPick.params, profile: researchPick.profile, source: 'research', config: researchPick.config };
  return { choice, regimeLabel };
}

/** Builds the regime-conditional moments for the assets, then solves. */
export function optimizePortfolio(state: ModelState, assets: OptAsset[], opts: OptimizeOptions): OptimizeResult {
  if (assets.length < 2) throw new Error('At least two assets are needed.');
  const fm = factorMoments(state, opts.regime);
  const am = assetMoments(state, assets, fm, opts.seed);
  return solveAllocation(state, assets, opts, { ...am, pi: fm.pi, nEff: fm.nEff, q: fm.q });
}

/** Solves for given moments (used directly by the Python parity test). */
export function solveAllocation(state: ModelState, assets: OptAsset[], opts: OptimizeOptions, mom: Moments): OptimizeResult {
  const t0 = Date.now();
  const n = assets.length;
  const { choice, regimeLabel } = chooseOptimizer(state, opts);

  // Raise the per-stock cap if position caps cannot reach 100% in total, or the equity floor.
  const capOf = (a: OptAsset) => (a.core ? state.constraints.maxCorePosition : state.constraints.maxPosition);
  const etfCap = assets.filter((a) => a.isEtf).reduce((s, a) => s + capOf(a), 0);
  const equityEtfCap = assets.filter((a) => a.isEtf && a.assetClass === 'equity').reduce((s, a) => s + capOf(a), 0);
  const stocks = assets.filter((a) => !a.isEtf).length;
  const bandsUsed = opts.customBands ?? (opts.bands === 'mandate' && state.mandateBands ? state.mandateBands : state.constraints.assetClassBands);
  const hasNonEquity = assets.some((a) => a.assetClass !== 'equity');
  const equityFloor = hasNonEquity ? bandsUsed.equity[0] : 1;
  const stockCap = stocks
    ? Math.min(1, Math.max(opts.stockCap, (1.02 - etfCap) / stocks, (equityFloor + 0.01 - equityEtfCap) / stocks))
    : opts.stockCap;
  const eff = { ...opts, stockCap };

  const { mu, Sigma, scen, B } = mom;
  const fm = { pi: mom.pi, nEff: mom.nEff, q: mom.q };
  const cons = buildConstraints(state, assets, eff, choice.profile, regimeLabel, B);
  if (stockCap > opts.stockCap + 1e-9) {
    cons.notes.unshift(hasNonEquity
      ? `Per-stock cap raised from ${(opts.stockCap * 100).toFixed(1)}% to ${(stockCap * 100).toFixed(1)}% so ${stocks} stocks can meet the ${(equityFloor * 100).toFixed(0)}% equity minimum.`
      : `Per-stock cap raised from ${(opts.stockCap * 100).toFixed(1)}% to ${(stockCap * 100).toFixed(1)}% so ${stocks} stocks can be fully invested.`);
  }
  const vol = (w: Float64Array | number[]) => {
    let s = 0;
    for (let i = 0; i < n; i += 1) for (let j = 0; j < n; j += 1) s += w[i] * Sigma[i * n + j] * w[j];
    return Math.sqrt(Math.max(s, 0));
  };

  let w: Float64Array;
  let status = 'solved';
  let iterations = 0;
  const qp = (P: Float64Array | null, q: number[], extraRows: SparseRow[] = [], extraL: number[] = [], extraU: number[] = [], nVars = n, warm?: Float64Array) => {
    const res = solveQP(
      { n: nVars, P, q: Float64Array.from(q), rows: [...pad(cons.rows), ...extraRows], l: Float64Array.from([...cons.l, ...extraL]), u: Float64Array.from([...cons.u, ...extraU]) },
      { warmX: warm, epsAbs: 1e-7, epsRel: 1e-7, maxIter: 40000 }
    );
    iterations += res.iterations;
    if (res.status !== 'solved') {
      status = res.status;
      // Never return weights that break the constraints.
      if (res.primalResidual > 1e-5) throw new Error('The problem is infeasible with these assets and constraints (the solver could not satisfy them).');
    }
    return res.x;
  };

  if (choice.kind === 'rmvo') {
    const kappa = Number(choice.params.kappa);
    const gamma = Number(choice.params.gamma);
    const c = kappa / Math.sqrt(fm.nEff);
    const solveFor = (aversion: number, warm?: Float64Array) => {
      const P = new Float64Array(n * n);
      for (let i = 0; i < n * n; i += 1) P[i] = aversion * Sigma[i];
      return qp(P, mu.map((m) => -m), [], [], [], n, warm);
    };
    w = solveFor(gamma);
    if (c > 0) {
      let t = Math.max(vol(w), 1e-6);
      for (let it = 0; it < 60; it += 1) {
        w = solveFor(gamma + c / t, w);
        const tn = Math.max(vol(w), 1e-8);
        if (Math.abs(tn - t) <= 1e-9 + 1e-7 * t) break;
        t = tn;
      }
    }
  } else if (choice.kind === 'cvar') {
    // Rockafellar–Uryasev LP, solved exactly with the simplex method (javascript-lp-solver).
    const lam = Number(choice.params.lam);
    const alpha = Number(choice.params.alpha);
    const constraints: LPModel['constraints'] = {};
    const variables: LPModel['variables'] = {};
    cons.rows.forEach((r, k) => {
      const c: { min?: number; max?: number; equal?: number } = {};
      if (cons.l[k] === cons.u[k]) c.equal = cons.l[k];
      else {
        if (cons.l[k] > -UNBOUNDED) c.min = cons.l[k];
        if (cons.u[k] < UNBOUNDED) c.max = cons.u[k];
      }
      constraints[`c${k}`] = c;
    });
    for (let i = 0; i < n; i += 1) variables[`w${i}`] = { objective: mu[i] };
    cons.rows.forEach((r, k) => r.idx.forEach((i, t) => {
      (variables[`w${i}`] as Record<string, number>)[`c${k}`] = r.val[t];
    }));
    // ζ is free: ζ = ζ⁺ − ζ⁻. Scenario rows: u_s + r_sᵀw + ζ ≥ 0.
    variables.zp = { objective: -lam };
    variables.zm = { objective: lam };
    scen.forEach((r, s) => {
      constraints[`s${s}`] = { min: 0 };
      for (let i = 0; i < n; i += 1) (variables[`w${i}`] as Record<string, number>)[`s${s}`] = r[i];
      (variables.zp as Record<string, number>)[`s${s}`] = 1;
      (variables.zm as Record<string, number>)[`s${s}`] = -1;
      variables[`u${s}`] = { objective: (-lam * fm.pi[s]) / (1 - alpha), [`s${s}`]: 1 };
    });
    const sol = lpSolver.Solve({ optimize: 'objective', opType: 'max', constraints, variables }) as Record<string, number> & { feasible: boolean };
    if (!sol.feasible) throw new Error('The CVaR problem is infeasible with these assets and constraints.');
    w = Float64Array.from({ length: n }, (_, i) => sol[`w${i}`] ?? 0);
    iterations += 1;
  } else {
    // Risk budgeting: Spinu cyclical coordinate descent, then Σ-norm projection onto the constraints.
    const budgetsTable = (choice.params.budgets === 'regime' && regimeLabel && state.riskBudgets?.regime[regimeLabel]
      ? state.riskBudgets.regime[regimeLabel]
      : state.riskBudgets?.static ?? { equity: 0.7, fi: 0.2, alt: 0.1 }) as Record<string, number>;
    const present = new Set(assets.map((a) => a.assetClass));
    const tot = [...present].reduce((s, c) => s + budgetsTable[c], 0);
    const count = (c: string) => assets.filter((a) => a.assetClass === c).length;
    const b = assets.map((a) => budgetsTable[a.assetClass] / tot / count(a.assetClass));
    const y = new Array(n).fill(1 / n);
    for (let it = 0; it < 500; it += 1) {
      let delta = 0;
      for (let i = 0; i < n; i += 1) {
        let cRow = 0;
        for (let j = 0; j < n; j += 1) if (j !== i) cRow += Sigma[i * n + j] * y[j];
        const sii = Sigma[i * n + i];
        const yi = (-cRow + Math.sqrt(cRow * cRow + 4 * sii * b[i])) / (2 * sii);
        delta = Math.max(delta, Math.abs(yi - y[i]));
        y[i] = yi;
      }
      if (delta < 1e-12) break;
    }
    const ys = y.reduce((s, v) => s + v, 0);
    const wrb = y.map((v) => v / ys);
    const P = new Float64Array(n * n);
    for (let i = 0; i < n * n; i += 1) P[i] = 2 * Sigma[i];
    const q = Array.from({ length: n }, (_, i) => {
      let s = 0;
      for (let j = 0; j < n; j += 1) s += Sigma[i * n + j] * wrb[j];
      return -2 * s;
    });
    w = qp(P, q);
  }

  // Clean tiny negatives and renormalise, as the research does.
  for (let i = 0; i < n; i += 1) w[i] = Math.max(w[i], 0);
  const sum = w.reduce((s, v) => s + v, 0);
  for (let i = 0; i < n; i += 1) w[i] /= sum;

  // Ex-ante risk from the weighted scenarios.
  const port = scen.map((r) => r.reduce((s, v, i) => s + v * w[i], 0));
  const order = port.map((_, i) => i).sort((a, b) => port[a] - port[b]);
  let cw = 0;
  let k95 = order.length - 1;
  for (let j = 0; j < order.length; j += 1) {
    cw += fm.pi[order[j]];
    if (cw >= 0.05 - 1e-12) {
      k95 = j;
      break;
    }
  }
  const tail = order.slice(0, k95 + 1);
  const tailW = tail.reduce((s, i) => s + fm.pi[i], 0);
  const meanM = mu.reduce((s, m, i) => s + m * w[i], 0);
  const volM = vol(w);
  const exposure = Object.fromEntries(MODEL_FACTORS.map((f, k) => [f, assets.reduce((s, a, i) => s + w[i] * a.beta[k], 0)]));
  const byAssetClass: Record<string, number> = {};
  const bySector: Record<string, number> = {};
  const weights = assets.map((a, i) => ({
    ticker: a.ticker, name: a.name, weight: w[i], assetClass: a.assetClass, sector: a.sector, isEtf: a.isEtf,
    expectedReturnAnnual: (1 + mu[i]) ** 12 - 1, volAnnual: Math.sqrt(Sigma[i * n + i] * 12),
  }));
  weights.forEach((x) => {
    byAssetClass[x.assetClass] = (byAssetClass[x.assetClass] ?? 0) + x.weight;
    bySector[x.sector] = (bySector[x.sector] ?? 0) + x.weight;
  });
  return {
    asOf: state.asOf,
    regime: regimeLabel ?? 'Static (no regime)',
    q: fm.q ? Object.fromEntries(REGIMES.map((k, r) => [k, fm.q![r]])) : null,
    choice,
    weights: weights.filter((x) => x.weight > 1e-5).sort((a, b) => b.weight - a.weight),
    byAssetClass,
    bySector,
    factorExposure: exposure,
    exAnte: {
      meanMonthly: meanM, volMonthly: volM,
      var95Monthly: -port[order[k95]], cvar95Monthly: -tail.reduce((s, i) => s + port[i] * fm.pi[i], 0) / tailW,
      meanAnnual: (1 + meanM) ** 12 - 1, volAnnual: volM * Math.sqrt(12),
    },
    solver: { status, iterations, ms: Date.now() - t0 },
    notes: cons.notes,
  };
}
