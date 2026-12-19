import { promises as fs } from 'node:fs';
import path from 'node:path';
import { prisma } from '@/lib/prisma';
import { loadUsdCad } from './fx';
import { estimateLoadings, factorSet, loadWeeklyFactors, weeklyReturns } from './loadings';
import { K } from './model-factors';
import { loadTotalReturnSeries, normalizeTicker } from './prices';
import { REGIMES, factorMoments, optimizePortfolio, type ModelState, type OptAsset, type OptimizeOptions, type RegimeName } from './regime-optimizer';

/**
 * Server side of the Regime Allocation optimizer and stock filter. Members only; read-only for the fund.
 * Loadings: research ETFs use the loadings published with the model state; S&P 500 names use the
 * monthly universe file (scripts/portfolio-lab/build-universe.cjs); any other ticker is estimated on
 * the fly with the same estimator and the S&P 500 average loading as the prior.
 */

const DASHBOARD = path.join(process.cwd(), 'reports', 'regime-allocation', 'dashboard.json');
const UNIVERSE = path.join(process.cwd(), 'reports', 'portfolio-lab', 'sp500-universe.json');
export const MAX_SELECTION = 600;

export class OptimizerInputError extends Error {}

export interface UniverseRow {
  ticker: string;
  name: string;
  sector: string;
  subIndustry: string | null;
  indexWeight: number | null;
  marketCap: number | null;
  pe: number | null;
  forwardPe: number | null;
  peg: number | null;
  pb: number | null;
  evEbitda: number | null;
  dividendYield: number | null;
  profitMargin: number | null;
  roe: number | null;
  revenueGrowth: number | null;
  earningsGrowth: number | null;
  capmBeta: number | null;
  analystTarget: number | null;
  price: number | null;
  ret1m?: number;
  ret12m?: number;
  mom12_1?: number;
  vol1y?: number;
  maxDrawdown1y?: number;
  loadings: number[] | null;
  residVar: number | null;
  r2: number | null;
  weeks: number;
}

export interface Universe {
  asOf: string;
  holdingsAsOf: string;
  loadingsWindowEnd: string;
  equityPrior: number[];
  sources: string[];
  rows: UniverseRow[];
}

export async function loadModelState(): Promise<{ state: ModelState; source: 'database' | 'file'; runId: string }> {
  try {
    // Development only: REGIME_RUN_SOURCE=file previews the committed run before it is uploaded.
    if (process.env.NODE_ENV !== 'production' && process.env.REGIME_RUN_SOURCE === 'file') throw new Error('file');
    const run = await prisma.regimeAllocationRun.findFirst({ where: { status: 'completed' }, orderBy: { createdAt: 'desc' } });
    const payload = run?.payload as { modelState?: ModelState; runId?: string } | undefined;
    if (payload?.modelState) return { state: payload.modelState, source: 'database', runId: payload.runId ?? run!.id };
  } catch {
    // fall through to the committed run
  }
  const file = JSON.parse(await fs.readFile(DASHBOARD, 'utf8')) as { modelState?: ModelState; runId: string };
  if (!file.modelState) throw new Error('The published research run has no model state. Re-run npm run regime:publish.');
  return { state: file.modelState, source: 'file', runId: file.runId };
}

let universeCache: { at: number; data: Universe } | null = null;
export async function loadUniverse(): Promise<Universe> {
  if (universeCache && Date.now() - universeCache.at < 10 * 60_000) return universeCache.data;
  const data = JSON.parse(await fs.readFile(UNIVERSE, 'utf8')) as Universe;
  universeCache = { at: Date.now(), data };
  return data;
}

/** Annualised factor-model expected return and volatility of each universe stock in a regime setting. */
export function regimeStats(state: ModelState, rows: UniverseRow[], regime: OptimizeOptions['regime'] = 'current') {
  const fm = factorMoments(state, regime);
  return rows.map((r) => {
    if (!r.loadings || r.residVar === null) return { expectedReturn: null, modelVol: null };
    const b = r.loadings;
    const mu = state.rf + b.reduce((s, v, k) => s + v * fm.mu[k], 0);
    let v = r.residVar;
    for (let i = 0; i < K; i += 1) for (let j = 0; j < K; j += 1) v += b[i] * fm.cov[i][j] * b[j];
    return { expectedReturn: (1 + mu) ** 12 - 1, modelVol: Math.sqrt(Math.max(v, 0) * 12) };
  });
}

export interface OptimizeRequest {
  universe: 'selection' | 'sp500';
  tickers?: string[];
  etfSleeve?: boolean;
  regime?: OptimizeOptions['regime'];
  optimizer?: { kind: 'cvar' | 'rmvo' | 'erc'; params: Record<string, number | string>; profile?: string } | null;
  stockCap?: number;
  sectorCap?: number | null;
  bands?: 'research' | 'mandate';
  customBands?: OptimizeOptions['customBands'];
  customFi?: OptimizeOptions['customFi'];
  sectorBounds?: OptimizeOptions['sectorBounds'];
}

const frac = (v: unknown) => Math.min(Math.max(Number(v), 0), 1);
const pair = (v: unknown, lo = 0, hi = 1): [number, number] | null => {
  if (!Array.isArray(v) || v.length !== 2 || !v.every((x) => Number.isFinite(Number(x)))) return null;
  const a = Math.min(Math.max(Number(v[0]), lo), hi);
  const b = Math.min(Math.max(Number(v[1]), lo), hi);
  return a <= b ? [a, b] : null;
};

/** Custom settings from the request, validated; anything malformed is reported rather than guessed. */
function parseCustom(b: Record<string, unknown>) {
  let customBands: OptimizeOptions['customBands'] = null;
  if (b.customBands && typeof b.customBands === 'object') {
    const cb = b.customBands as Record<string, unknown>;
    const e = pair(cb.equity);
    const f = pair(cb.fi);
    const a = pair(cb.alt);
    if (!e || !f || !a) throw new OptimizerInputError('Asset-class bands need a minimum no higher than the maximum, between 0% and 100%.');
    if (e[0] + f[0] + a[0] > 1 + 1e-9) throw new OptimizerInputError('The asset-class minimums add up to more than 100%.');
    if (e[1] + f[1] + a[1] < 1 - 1e-9) throw new OptimizerInputError('The asset-class maximums add up to less than 100%.');
    customBands = { equity: e, fi: f, alt: a };
  }
  let customFi: OptimizeOptions['customFi'] = null;
  if (b.customFi && typeof b.customFi === 'object') {
    const cf = b.customFi as Record<string, unknown>;
    const d = cf.durationBand === undefined ? undefined : pair(cf.durationBand, 0, 30);
    if (d === null) throw new OptimizerInputError('The duration band needs a minimum no higher than the maximum (in years).');
    customFi = { durationBand: d, creditMax: cf.creditMax === undefined || cf.creditMax === '' ? undefined : frac(cf.creditMax) };
  }
  let sectorBounds: OptimizeOptions['sectorBounds'] = null;
  if (b.sectorBounds && typeof b.sectorBounds === 'object') {
    sectorBounds = {};
    for (const [k, v] of Object.entries(b.sectorBounds as Record<string, unknown>).slice(0, 20)) {
      const p = pair(v);
      if (!p) throw new OptimizerInputError(`${k.slice(0, 40)}: the minimum must not exceed the maximum.`);
      sectorBounds[k.slice(0, 40)] = p;
    }
    if (Object.values(sectorBounds).reduce((s2, [lo]) => s2 + lo, 0) > 1 + 1e-9) throw new OptimizerInputError('The sector minimums add up to more than 100%.');
  }
  return { customBands, customFi, sectorBounds };
}

function parseRequest(body: unknown): Required<Omit<OptimizeRequest, 'optimizer' | 'sectorCap' | 'tickers'>> & Pick<OptimizeRequest, 'optimizer' | 'sectorCap' | 'tickers'> & { invalid: string[] } {
  const b = (body ?? {}) as Record<string, unknown>;
  const universe = b.universe === 'sp500' ? 'sp500' : 'selection';
  const regime = b.regime === 'static' || REGIMES.includes(b.regime as RegimeName) ? (b.regime as OptimizeOptions['regime']) : 'current';
  const stockCap = Number.isFinite(Number(b.stockCap)) ? Math.min(Math.max(Number(b.stockCap), 0.005), 0.5) : 0.05;
  const sectorCap = b.sectorCap === null || b.sectorCap === undefined || b.sectorCap === '' ? null : Math.min(Math.max(Number(b.sectorCap), 0.05), 1);
  const bands = b.bands === 'mandate' ? 'mandate' : 'research';
  let optimizer: OptimizeRequest['optimizer'] = null;
  if (b.optimizer && typeof b.optimizer === 'object') {
    const o = b.optimizer as Record<string, unknown>;
    const p = (o.params ?? {}) as Record<string, unknown>;
    if (o.kind === 'rmvo') optimizer = { kind: 'rmvo', params: { kappa: Math.max(0, Number(p.kappa) || 0), gamma: Math.max(0.1, Number(p.gamma) || 4) } };
    else if (o.kind === 'cvar') optimizer = { kind: 'cvar', params: { lam: Math.max(0.1, Number(p.lam) || 2), alpha: Math.min(Math.max(Number(p.alpha) || 0.95, 0.8), 0.995) } };
    else if (o.kind === 'erc') optimizer = { kind: 'erc', params: { budgets: p.budgets === 'regime' ? 'regime' : 'static' } };
    if (optimizer) optimizer.profile = ['base', 'sector', 'factor', 'full'].includes(String(o.profile)) ? String(o.profile) : 'base';
  }
  let tickers: string[] | undefined;
  const invalid: string[] = [];
  if (universe === 'selection') {
    if (!Array.isArray(b.tickers) || !b.tickers.length) throw new OptimizerInputError('Add at least two tickers, or use the S&P 500 universe.');
    const set = new Set<string>();
    for (const t of b.tickers) {
      try {
        set.add(normalizeTicker(String(t)));
      } catch {
        invalid.push(String(t).slice(0, 16));
      }
    }
    tickers = [...set];
    if (tickers.length > MAX_SELECTION) throw new OptimizerInputError(`Use ${MAX_SELECTION} tickers or fewer.`);
  }
  return { universe, tickers, invalid, etfSleeve: b.etfSleeve !== false, regime, optimizer, stockCap, sectorCap, bands, ...parseCustom(b) };
}

export async function runOptimizer(body: unknown) {
  const req = parseRequest(body);
  const { state, source, runId } = await loadModelState();
  const universe = await loadUniverse();
  const byTicker = new Map(universe.rows.map((r) => [r.ticker, r]));
  const etfs = new Map(state.etfs.map((e) => [e.ticker, e]));
  const skipped: { ticker: string; reason: string }[] = [];
  const assets: OptAsset[] = [];
  const fromEtf = (t: string): OptAsset => {
    const e = etfs.get(t)!;
    return { ticker: e.ticker, name: e.name, assetClass: e.assetClass, sector: e.group, beta: e.beta, residVar: e.residVar,
      duration: e.duration, credit: e.credit, core: e.core, isEtf: true, region: e.region };
  };
  const fromRow = (r: UniverseRow): OptAsset => ({ ticker: r.ticker, name: r.name, assetClass: 'equity', sector: r.sector,
    beta: r.loadings!, residVar: r.residVar!, isEtf: false, region: 'US' });

  const wanted = req.universe === 'sp500' ? universe.rows.map((r) => r.ticker) : req.tickers!;
  const unknown: string[] = [];
  for (const t of wanted) {
    if (etfs.has(t)) assets.push(fromEtf(t));
    else if (byTicker.get(t)?.loadings && byTicker.get(t)!.residVar !== null) assets.push(fromRow(byTicker.get(t)!));
    else if (byTicker.has(t)) skipped.push({ ticker: t, reason: 'Less than two years of weekly history' });
    else unknown.push(t);
  }
  for (const t of req.invalid) skipped.push({ ticker: t, reason: 'Not a valid US or TSX ticker' });

  if (unknown.length) {
    if (unknown.length > 40) throw new OptimizerInputError(`${unknown.length} tickers are outside the S&P 500 universe; estimate at most 40 at a time.`);
    const [loaded, wf, fx] = await Promise.all([loadTotalReturnSeries(unknown, { topUp: true }), loadWeeklyFactors(), loadUsdCad().catch(() => null)]);
    const candidates = unknown.flatMap((t) => {
      const s = loaded.series[t];
      if (!s) {
        skipped.push({ ticker: t, reason: loaded.errors[t] ?? 'No price history' });
        return [];
      }
      const weekly = weeklyReturns(s, fx);
      if (weekly.size < 104) {
        skipped.push({ ticker: t, reason: 'Less than two years of weekly history' });
        return [];
      }
      const canadian = t.endsWith('.TRT') || t.endsWith('.TRV');
      return [{ ticker: t, assetClass: 'equity', weekly, factors: factorSet('equity', canadian ? 'Canada' : 'US', canadian) }];
    });
    if (candidates.length) {
      const { results } = estimateLoadings(candidates, wf, { prior: { equity: universe.equityPrior } });
      for (const r of results) {
        if (!r.beta.every(Number.isFinite)) {
          skipped.push({ ticker: r.ticker, reason: 'Could not estimate factor loadings' });
          continue;
        }
        assets.push({ ticker: r.ticker, name: r.ticker, assetClass: 'equity', sector: 'Other', beta: r.beta, residVar: r.residVar, isEtf: false,
          region: r.ticker.endsWith('.TRT') || r.ticker.endsWith('.TRV') ? 'Canada' : 'US' });
      }
    }
  }
  if (req.etfSleeve || req.universe === 'sp500') {
    for (const e of state.etfs) if (e.assetClass !== 'equity' && !assets.some((a) => a.ticker === e.ticker)) assets.push(fromEtf(e.ticker));
  }
  if (assets.length < 2) throw new OptimizerInputError('Fewer than two usable assets. Check the tickers, or add the ETF sleeve.');

  const result = optimizePortfolio(state, assets, {
    regime: req.regime, stockCap: req.stockCap, sectorCap: req.sectorCap, bands: req.bands,
    customBands: req.customBands, customFi: req.customFi, sectorBounds: req.sectorBounds,
    choice: req.optimizer ? { kind: req.optimizer.kind, params: req.optimizer.params, profile: req.optimizer.profile ?? 'base' } : undefined,
  });
  const spy = etfs.get('SPY');
  const spread = (k: number, pool: typeof state.etfs) => {
    const v = pool.map((e) => e.beta[k]);
    const m = v.reduce((x, y) => x + y, 0) / v.length;
    return Math.sqrt(v.reduce((x, y) => x + (y - m) ** 2, 0) / Math.max(v.length - 1, 1));
  };
  const nonEquity = state.etfs.filter((e) => e.assetClass !== 'equity');
  const ustd = (universe as unknown as { loadingStd?: number[] }).loadingStd ?? [];
  // Tilt z-score scale: equity factors across S&P 500 stocks; bond factors across bond and alternative ETFs;
  // international and CAD across all research ETFs.
  const tiltScale = Object.fromEntries(state.factors.map((f, k) => [f,
    k < 6 ? ustd[k] : f === 'TERM' || f === 'DEF' ? spread(k, nonEquity) : spread(k, state.etfs)]));
  return {
    tiltScale,
    ...result,
    universe: req.universe,
    assetCount: assets.length,
    skipped,
    modelSource: source,
    runId,
    universeAsOf: universe.asOf,
    benchmarkExposure: spy ? Object.fromEntries(state.factors.map((f, k) => [f, spy.beta[k]])) : null,
  };
}
