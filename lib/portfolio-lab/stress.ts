import catalogue from '@/config/portfolio-lab/stress-events.json';
import { EQUITY_FACTORS, MULTI_ASSET_FACTORS, type FactorData, type FactorName, factorsOnCalendar } from './factors';
import { forwardFill, type Currency, type TotalReturnSeries } from './prices';
import { covarianceMatrix, mean, olsNeweyWest } from './stats';

/**
 * Historical stress tests and hypothetical factor shocks for the Portfolio Lab.
 *
 * Each holding's path through an event comes from one of three tiers:
 *   1. Actual: its own total-return history covers the event.
 *   2. Proxy: r_i = β · r_p, where p is the candidate ETF with the highest R² on the holding's own
 *      history among those that existed during the event.
 *   3. Factor: r_i = rf + Σ β_k f_k with Fama-French 5 + momentum betas from the holding's history.
 * Between 2 and 3 the better-fitting (higher R²) reconstruction is used. Weights are held
 * buy-and-hold from the start of the window. Everything is computed in USD, then converted to CAD
 * with the USD/CAD path when the base currency is CAD.
 */

export type EventKind = 'crash' | 'shock' | 'rally';
export interface StressEvent {
  key: string;
  label: string;
  kind: EventKind;
  start: string;
  end: string;
  description: string;
  /** "event": the window starts at the last close before the news rather than at a market peak. */
  anchor?: 'event';
}
export const STRESS_EVENTS = catalogue.events as StressEvent[];

/** Liquid ETFs with long histories, used as statistical stand-ins for holdings that did not exist yet. */
export const PROXY_CANDIDATES = ['SPY', 'XLK', 'XLF', 'XLV', 'XLE', 'XLI', 'XLY', 'XLP', 'IWM', 'EWC', 'EWJ', 'EWG', 'EWU', 'EEM', 'TLT', 'GLD'];

export type Tier = 'actual' | 'proxy' | 'factor';

export interface HoldingFit {
  ticker: string;
  proxy: { ticker: string; beta: number; r2: number } | null;
  factor: { betas: Record<string, number>; r2: number } | null;
  firstDate: string | null;
}

export interface HoldingEventResult {
  ticker: string;
  weight: number;
  tier: Tier;
  via: string | null; // proxy ticker or "FF5+MOM"
  windowReturn: number;
}

export interface EventResult {
  key: string;
  label: string;
  kind: EventKind;
  start: string;
  end: string;
  description: string;
  available: boolean;
  reason: string | null;
  portfolioReturn: number | null;
  benchmarkReturn: number | null;
  relativeReturn: number | null;
  portfolioMaxDrawdown: number | null;
  benchmarkMaxDrawdown: number | null;
  /** Trading days after the window to regain the starting value; null if not within the horizon. */
  portfolioRecoveryDays: number | null;
  benchmarkRecoveryDays: number | null;
  coverage: Record<Tier, number>;
  holdings: HoldingEventResult[];
  path: { date: string; portfolio: number; benchmark: number }[];
}

export interface ShockResult {
  key: string;
  label: string;
  description: string;
  /** Includes the other factors' expected co-movement (recent five-year covariance). */
  portfolioImpact: number | null;
  benchmarkImpact: number | null;
  /** The shocked factor alone: β_j · s. */
  portfolioDirect: number | null;
  benchmarkDirect: number | null;
}

const RECOVERY_HORIZON = 756;

function levelsUsd(s: TotalReturnSeries, calendar: string[], usdcad: number[] | null): number[] {
  const lv = forwardFill(s.dates, s.index, calendar);
  if (s.currency === 'USD') return lv;
  return usdcad ? lv.map((v, i) => v / usdcad[i]) : lv.map(() => NaN);
}

function toReturns(levels: number[]): number[] {
  return levels.map((v, i) => (i === 0 ? NaN : v / levels[i - 1] - 1));
}

export function simpleFit(y: number[], x: number[]): { beta: number; r2: number; n: number } | null {
  const ys: number[] = [];
  const xs: number[] = [];
  for (let i = 0; i < y.length; i += 1) {
    if (Number.isFinite(y[i]) && Number.isFinite(x[i])) {
      ys.push(y[i]);
      xs.push(x[i]);
    }
  }
  const take = Math.min(ys.length, 2520);
  if (take < 60) return null;
  const yy = ys.slice(-take);
  const xx = xs.slice(-take);
  const my = mean(yy);
  const mx = mean(xx);
  let sxy = 0;
  let sxx = 0;
  let syy = 0;
  for (let i = 0; i < take; i += 1) {
    sxy += (xx[i] - mx) * (yy[i] - my);
    sxx += (xx[i] - mx) ** 2;
    syy += (yy[i] - my) ** 2;
  }
  if (sxx <= 0 || syy <= 0) return null;
  return { beta: sxy / sxx, r2: (sxy * sxy) / (sxx * syy), n: take };
}

export interface StressInput {
  weights: { ticker: string; weight: number }[];
  assets: Record<string, TotalReturnSeries>;
  proxies: Record<string, TotalReturnSeries>;
  benchmark: TotalReturnSeries;
  usdcad: { dates: string[]; rates: number[] } | null;
  factors: FactorData;
  base: Currency;
  events?: StressEvent[];
}

export interface StressReport {
  base: Currency;
  fits: HoldingFit[];
  events: EventResult[];
  shocks: ShockResult[];
  shockNote: string | null;
}

export function runStressTests(input: StressInput): StressReport {
  const calendar = input.benchmark.dates;
  const fx = input.usdcad ? forwardFill(input.usdcad.dates, input.usdcad.rates, calendar) : null;
  const bench = toReturns(levelsUsd(input.benchmark, calendar, fx));
  const proxyReturns = Object.fromEntries(
    Object.entries(input.proxies).map(([t, s]) => [t, toReturns(levelsUsd(s, calendar, fx))])
  );
  const facCols = factorsOnCalendar(input.factors, calendar, EQUITY_FACTORS);
  const rfPos = new Map(input.factors.dates.map((d, i) => [d, input.factors.rf[i]]));
  const rfCal = calendar.map((d) => rfPos.get(d) ?? NaN);

  // Fit each holding once: best proxy and the factor model, on its own history.
  const assetReturns: Record<string, number[]> = {};
  const fits: HoldingFit[] = input.weights.map(({ ticker }) => {
    const s = input.assets[ticker];
    const r = toReturns(levelsUsd(s, calendar, fx));
    assetReturns[ticker] = r;
    let proxy: HoldingFit['proxy'] = null;
    for (const [p, pr] of Object.entries(proxyReturns)) {
      if (p === ticker) continue;
      const f = simpleFit(r, pr);
      if (f && (!proxy || f.r2 > proxy.r2)) proxy = { ticker: p, beta: f.beta, r2: f.r2 };
    }
    let factor: HoldingFit['factor'] = null;
    if (input.factors.dates.length) {
      const y: number[] = [];
      const cols: number[][] = EQUITY_FACTORS.map(() => []);
      for (let t = 0; t < calendar.length; t += 1) {
        if (!Number.isFinite(r[t]) || !Number.isFinite(rfCal[t])) continue;
        const row = facCols.map((c) => c[t]);
        if (row.some((v) => !Number.isFinite(v))) continue;
        y.push(r[t] - rfCal[t]);
        row.forEach((v, k) => cols[k].push(v));
      }
      if (y.length >= 120) {
        const take = Math.min(y.length, 2520);
        const res = olsNeweyWest(y.slice(-take), cols.map((c) => c.slice(-take)), { lags: 0 });
        factor = { betas: Object.fromEntries(EQUITY_FACTORS.map((f, k) => [f, res.coef[k + 1]])), r2: res.r2 };
      }
    }
    const first = s.dates.length ? s.dates[0] : null;
    return { ticker, proxy, factor, firstDate: first };
  });

  const cashWeight = Math.max(0, 1 - input.weights.reduce((a, w) => a + w.weight, 0));
  const events = (input.events ?? STRESS_EVENTS).map((ev): EventResult => {
    const base: EventResult = {
      ...ev, available: false, reason: null, portfolioReturn: null, benchmarkReturn: null, relativeReturn: null,
      portfolioMaxDrawdown: null, benchmarkMaxDrawdown: null, portfolioRecoveryDays: null, benchmarkRecoveryDays: null,
      coverage: { actual: 0, proxy: 0, factor: 0 }, holdings: [], path: [],
    };
    const s = calendar.findIndex((d) => d >= ev.start);
    let e = -1;
    for (let i = calendar.length - 1; i >= 0; i -= 1) if (calendar[i] <= ev.end) { e = i; break; }
    if (s < 0 || e <= s) return { ...base, reason: 'The benchmark has no prices for this window.' };
    const h = Math.min(e + (ev.kind === 'rally' ? 0 : RECOVERY_HORIZON), calendar.length - 1);

    const paths: number[][] = [];
    const holdings: HoldingEventResult[] = [];
    for (const [k, { ticker, weight }] of input.weights.entries()) {
      const fit = fits[k];
      const own = assetReturns[ticker];
      const existed = fit.firstDate !== null && fit.firstDate <= calendar[s];
      let tier: Tier;
      let via: string | null = null;
      let daily: (t: number) => number;
      if (existed) {
        tier = 'actual';
        daily = (t) => (Number.isFinite(own[t]) ? own[t] : 0);
      } else {
        const pr = fit.proxy ? proxyReturns[fit.proxy.ticker] : null;
        const proxyOk = !!pr && Number.isFinite(pr[s + 1]) && input.proxies[fit.proxy!.ticker].dates[0] <= calendar[s];
        const factorOk = !!fit.factor && Number.isFinite(facCols[0][s + 1]);
        const useFactor = factorOk && (!proxyOk || fit.factor!.r2 > fit.proxy!.r2);
        if (useFactor) {
          tier = 'factor';
          via = 'FF5+MOM';
          const b = EQUITY_FACTORS.map((f) => fit.factor!.betas[f]);
          daily = (t) => {
            const fv = facCols.map((c) => c[t]);
            if (fv.some((v) => !Number.isFinite(v))) return Number.isFinite(bench[t]) ? bench[t] : 0;
            return (Number.isFinite(rfCal[t]) ? rfCal[t] : 0) + fv.reduce((acc, v, j) => acc + b[j] * v, 0);
          };
        } else if (proxyOk) {
          tier = 'proxy';
          via = fit.proxy!.ticker;
          daily = (t) => (Number.isFinite(pr![t]) ? fit.proxy!.beta * pr![t] : 0);
        } else {
          holdings.push({ ticker, weight, tier: 'proxy', via: null, windowReturn: NaN });
          continue;
        }
      }
      const p = [1];
      for (let t = s + 1; t <= h; t += 1) p.push(p[p.length - 1] * (1 + daily(t)));
      paths.push(p.map((v) => v * weight));
      base.coverage[tier] += weight;
      holdings.push({ ticker, weight, tier, via, windowReturn: p[e - s] - 1 });
    }
    if (holdings.some((x) => !Number.isFinite(x.windowReturn))) {
      return { ...base, holdings, reason: 'A holding could not be reconstructed for this window.' };
    }

    const len = h - s + 1;
    const fxPath = (t: number) => (input.base === 'CAD' && fx ? fx[s + t] / fx[s] : 1);
    const port = Array.from({ length: len }, (_, t) => (cashWeight + paths.reduce((acc, p) => acc + p[t], 0)) * fxPath(t));
    const bp = [1];
    for (let t = s + 1; t <= h; t += 1) bp.push(bp[bp.length - 1] * (1 + (Number.isFinite(bench[t]) ? bench[t] : 0)));
    const bpath = bp.map((v, t) => v * fxPath(t));

    const windowLen = e - s;
    const mdd = (p: number[]) => {
      let peak = p[0];
      let m = 0;
      for (let t = 0; t <= windowLen; t += 1) {
        peak = Math.max(peak, p[t]);
        m = Math.min(m, p[t] / peak - 1);
      }
      return m;
    };
    const recovery = (p: number[]) => {
      if (ev.kind === 'rally' || p[windowLen] >= p[0]) return ev.kind === 'rally' ? null : 0;
      for (let t = windowLen + 1; t < p.length; t += 1) if (p[t] >= p[0]) return t - windowLen;
      return null;
    };
    const step = Math.max(1, Math.ceil(len / 260));
    const path: EventResult['path'] = [];
    for (let t = 0; t < len; t += step) path.push({ date: calendar[s + t], portfolio: port[t], benchmark: bpath[t] });

    return {
      ...base,
      available: true,
      portfolioReturn: port[windowLen] - 1,
      benchmarkReturn: bpath[windowLen] - 1,
      relativeReturn: port[windowLen] - bpath[windowLen],
      portfolioMaxDrawdown: mdd(port),
      benchmarkMaxDrawdown: mdd(bpath),
      portfolioRecoveryDays: recovery(port),
      benchmarkRecoveryDays: recovery(bpath),
      holdings,
      path,
    };
  });

  const { shocks, note } = hypotheticalShocks(input, calendar, assetReturns, bench, rfCal);
  return { base: input.base, fits, events, shocks, shockNote: note };
}

/** Modified duration of a par bond (semi-annual coupons) at yield y with n years to maturity. */
const parDuration = (y: number, n: number) => (1 - (1 + y / 2) ** (-2 * n)) / y;

/**
 * Hypothetical shocks: a move s in one factor j implies E[f | f_j = s] = Σ_{·j} / Σ_jj · s for all
 * factors. Σ is the daily factor covariance over the same recent five years used for the loadings,
 * because co-movement shifts over time (the stock–bond correlation turned positive in 2022).
 * Impact = βᵀ E[f | shock] with multi-asset loadings (FF5 + MOM + TERM + DEF); the direct impact
 * β_j · s ignores co-movement. The FX shock is applied to the share held in the other currency.
 */
function hypotheticalShocks(
  input: StressInput,
  calendar: string[],
  assetReturns: Record<string, number[]>,
  bench: number[],
  rfCal: number[]
): { shocks: ShockResult[]; note: string | null } {
  const names = MULTI_ASSET_FACTORS;
  const fd = input.factors;
  const shocksOut: ShockResult[] = [];
  const cadWeight = input.weights.filter((w) => input.assets[w.ticker].currency === 'CAD').reduce((a, w) => a + w.weight, 0);
  const usdWeight = input.weights.reduce((a, w) => a + w.weight, 0) - cadWeight;
  const fxShock: ShockResult = {
    key: 'usd_up_10',
    label: 'US dollar +10% vs Canadian dollar',
    description: 'USD/CAD rises 10%. In USD terms Canadian listings lose 9.1%; in CAD terms US assets gain 10%.',
    portfolioImpact: input.base === 'USD' ? -cadWeight * (1 - 1 / 1.1) : usdWeight * 0.1,
    benchmarkImpact: input.base === 'USD' ? 0 : 0.1,
    portfolioDirect: null,
    benchmarkDirect: null,
  };
  if (!fd.dates.length) return { shocks: [fxShock], note: 'Factor data has not been loaded yet, so only the currency shock is shown.' };

  const cols = factorsOnCalendar(fd, calendar, names);
  const pos = new Map(fd.dates.map((d, i) => [d, i]));
  const sample: number[][] = names.map(() => []);
  for (let i = fd.dates.length - 1; i >= 0 && sample[0].length < 5 * 252; i -= 1) {
    const row = names.map((f) => fd.factors[f][i]);
    if (row.some((v) => !Number.isFinite(v))) continue;
    row.forEach((v, k) => sample[k].unshift(v));
  }
  const cov = covarianceMatrix(sample);

  // Portfolio daily USD returns from the holdings' own histories (most recent 5 years with full data).
  const port = calendar.map((_, t) => {
    let r = 0;
    for (const { ticker, weight } of input.weights) {
      const v = assetReturns[ticker][t];
      if (!Number.isFinite(v)) return NaN;
      r += weight * v;
    }
    return r;
  });
  const loadings = (series: number[]) => {
    const y: number[] = [];
    const X: number[][] = names.map(() => []);
    for (let t = 0; t < calendar.length; t += 1) {
      if (!Number.isFinite(series[t]) || !Number.isFinite(rfCal[t]) || !pos.has(calendar[t])) continue;
      const row = cols.map((c) => c[t]);
      if (row.some((v) => !Number.isFinite(v))) continue;
      y.push(series[t] - rfCal[t]);
      row.forEach((v, k) => X[k].push(v));
    }
    const take = Math.min(y.length, 5 * 252);
    if (take < 120) return null;
    return olsNeweyWest(y.slice(-take), X.map((c) => c.slice(-take)), { lags: 0 }).coef.slice(1);
  };
  const bp = loadings(port);
  const bb = loadings(bench);
  if (!bp || !bb) return { shocks: [fxShock], note: 'Not enough overlapping history to estimate multi-asset factor loadings.' };

  const d10 = parDuration(0.042, 10);
  const d20 = parDuration(0.06, 20);
  const defs: { key: string; label: string; factor: FactorName; shock: number; description: string }[] = [
    { key: 'equity_down_20', label: 'Equity market −20%', factor: 'mktRf', shock: -0.2, description: 'US equity market excess return of −20%, with other factors moving by their historical co-movement.' },
    { key: 'rates_up_100', label: '10-year yield +100bp', factor: 'term', shock: -d10 * 0.01, description: `A 1pp rise in the 10-year Treasury yield (≈${(d10 * 1).toFixed(1)}% loss on a 10-year bond).` },
    { key: 'credit_up_150', label: 'Credit spreads +150bp', factor: 'def', shock: -d20 * 0.015, description: 'The Baa–Treasury spread widens by 1.5pp, as in the early stage of a credit crisis.' },
    { key: 'momentum_crash', label: 'Momentum crash (MOM −20%)', factor: 'mom', shock: -0.2, description: 'A sharp reversal in recent winners, as in spring 2009.' },
    { key: 'value_rotation', label: 'Value rotation (HML +15%)', factor: 'hml', shock: 0.15, description: 'Cheap stocks rally sharply relative to expensive ones, as in late 2000 or 2022.' },
  ];
  for (const d of defs) {
    const j = names.indexOf(d.factor);
    const cond = cov.map((row) => (row[j] / cov[j][j]) * d.shock);
    const impact = (b: number[]) => b.reduce((acc, bk, k) => acc + bk * cond[k], 0);
    // Factor shocks are USD returns; in a CAD view the exchange rate is held unchanged.
    shocksOut.push({
      key: d.key,
      label: d.label,
      description: d.description,
      portfolioImpact: impact(bp),
      benchmarkImpact: impact(bb),
      portfolioDirect: bp[j] * d.shock,
      benchmarkDirect: bb[j] * d.shock,
    });
  }
  shocksOut.push(fxShock);
  return {
    shocks: shocksOut,
    note: 'Instantaneous, linear estimates from multi-asset factor loadings and factor co-movement over the last five years of factor data.',
  };
}
