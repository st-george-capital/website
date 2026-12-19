'use client';

/**
 * Interactive explanation of the regime model: where we are and how confident the model is, why
 * (today's macro inputs against each regime's centre), how the regime is detected, and which
 * optimizer and constraints the research uses in each regime, with the portfolio it would hold.
 */
import { useEffect, useMemo, useState } from 'react';
import { ChevronRight } from 'lucide-react';
import { chartSeries } from '@/lib/chart-theme';
import { num, pct } from '@/components/portfolio-lab/lab-charts';
import { Chip, ProbabilityBar, Segmented, TickerCell, WeightBar } from '@/components/portfolio-lab/ui';

/* eslint-disable @typescript-eslint/no-explicit-any */
type Json = any;

export const REGIMES = ['Goldilocks', 'Expansion', 'Inflationary slowdown', 'Contraction'] as const;
export type Regime = (typeof REGIMES)[number];
export const REGIME_COLORS: Record<string, string> = {
  Goldilocks: chartSeries.primary,
  Expansion: chartSeries.comparison,
  'Inflationary slowdown': chartSeries.third,
  Contraction: chartSeries.fourth,
};
export const REGIME_BLURB: Record<string, string> = {
  Goldilocks: 'Growth above trend with inflation below it and calm credit markets.',
  Expansion: 'Growth at or above trend, inflation near normal, financial stress low.',
  'Inflationary slowdown': 'Growth fading while inflation runs hot and stress builds.',
  Contraction: 'Growth well below trend with high financial stress: recession conditions.',
};

const INPUTS = [
  { key: 'growth', label: 'Growth', what: 'Chicago Fed activity index (3-month average), industrial production (6-month annualised) and the rise in unemployment (Sahm rule, inverted)' },
  { key: 'inflation', label: 'Inflation', what: 'Headline CPI (year on year) and core CPI (6-month annualised)' },
  { key: 'stress', label: 'Financial stress', what: 'Chicago Fed financial conditions index and the Baa corporate bond spread over 10-year Treasuries' },
] as const;

const OPT_INFO: Record<string, { name: string; plain: string; params: (p: Json) => string }> = {
  rmvo: {
    name: 'Robust mean-variance',
    plain: 'Balances expected return against risk, but treats the return forecasts as uncertain and holds back from positions whose forecast is least reliable.',
    params: (p) => `κ = ${p.kappa} (distrust of forecasts), γ = ${p.gamma} (risk aversion)`,
  },
  cvar: {
    name: 'Mean-CVaR',
    plain: 'Maximises expected return minus a penalty on the average loss in the worst months, using scenarios drawn from past months in similar regimes.',
    params: (p) => `λ = ${p.lam} (tail-risk aversion), worst ${Math.round((1 - p.alpha) * 100)}% of months`,
  },
  erc: {
    name: 'Risk budgeting',
    plain: 'Ignores return forecasts and sizes positions so each asset class contributes its budgeted share of portfolio risk.',
    params: (p) => `${p.budgets ?? 'static'} risk budgets`,
  },
};

const sigma = (v: number) => `${v >= 0 ? '+' : '−'}${Math.abs(v).toFixed(2)}σ`;
const level = (v: number) => (v > 1 ? 'well above' : v > 0.35 ? 'above' : v > -0.35 ? 'near' : v > -1 ? 'below' : 'well below');

export function RegimeLegend() {
  return (
    <div className="flex flex-wrap gap-x-4 gap-y-1">
      {REGIMES.map((r) => (
        <span key={r} className="inline-flex items-center gap-1.5 text-xs text-[#334155]">
          <span className="h-2.5 w-2.5 rounded-full" style={{ background: REGIME_COLORS[r] }} /> {r}
        </span>
      ))}
    </div>
  );
}

/** Current probabilities, now and next month, with persistence. */
export function RegimeConfidence({ run }: { run: Json }) {
  const cur = run.current;
  const fit = run.regime?.latestFit;
  const stay = fit?.transmat?.[cur.regime]?.[cur.regime];
  const dur = fit?.expected_duration_months?.[cur.regime];
  const conf = cur.regime_probs[cur.regime];
  const confWord = conf > 0.9 ? 'High confidence' : conf > 0.65 ? 'Moderate confidence' : 'Low confidence';
  return (
    <div className="grid gap-6 lg:grid-cols-[280px_1fr]">
      <div className="rounded-xl p-5 text-white" style={{ background: `linear-gradient(135deg, #172f50, #214a79)` }}>
        <p className="text-[11px] font-semibold uppercase tracking-[0.08em] text-white/70">Current regime · {cur.as_of}</p>
        <p className="mt-2 flex items-center gap-2 text-2xl font-semibold">
          <span className="h-3 w-3 rounded-full ring-2 ring-white/60" style={{ background: REGIME_COLORS[cur.regime] }} /> {cur.regime}
        </p>
        <p className="mt-2 text-sm text-white/80">{REGIME_BLURB[cur.regime]}</p>
        <div className="mt-4 flex flex-wrap gap-2 text-xs">
          <span className="rounded-full bg-white/15 px-2.5 py-1 font-semibold">{confWord}: {pct(conf, 0)}</span>
          {stay != null && <span className="rounded-full bg-white/15 px-2.5 py-1">{pct(stay, 0)} chance it holds next month</span>}
          {dur != null && <span className="rounded-full bg-white/15 px-2.5 py-1">Typical run ~{Math.round(dur)} months</span>}
        </div>
      </div>
      <div className="grid gap-6 sm:grid-cols-2">
        {([['Now (filtered probability)', cur.regime_probs], ['Next month (forecast)', cur.next_month_probs]] as const).map(([title, probs]) => (
          <div key={title} className="space-y-2.5">
            <p className="text-xs font-semibold uppercase tracking-[0.06em] text-[#63768e]">{title}</p>
            {REGIMES.map((r) => <ProbabilityBar key={r} label={r} value={probs?.[r] ?? 0} color={REGIME_COLORS[r]} emphasis={r === cur.regime} />)}
          </div>
        ))}
        <p className="text-xs text-[#63768e] sm:col-span-2">
          &quot;Now&quot; uses only data published up to {cur.as_of} (the forward filter, no hindsight). &quot;Next month&quot; applies the model&apos;s transition probabilities once. Probabilities near 100% say the inputs sit squarely inside one regime&apos;s range, not that the forecast of returns is certain.
        </p>
      </div>
    </div>
  );
}

/** Today's inputs against each regime's centre, on a common z-score axis. */
export function RegimeWhy({ run }: { run: Json }) {
  const comp = run.current.composites as Record<string, number>;
  const means = run.regime?.latestFit?.means as Record<string, Record<string, number>> | undefined;
  const lo = -2.5;
  const hi = 2.5;
  const x = (v: number) => `${((Math.max(lo, Math.min(hi, v)) - lo) / (hi - lo)) * 100}%`;
  const distances = means
    ? REGIMES.map((r) => ({ r, d: Math.sqrt(INPUTS.reduce((a, i) => a + (comp[i.key] - means[r][i.key]) ** 2, 0)) })).sort((a, b) => a.d - b.d)
    : [];
  return (
    <div className="space-y-5">
      <p className="text-sm text-[#334155]">
        Growth is <strong>{level(comp.growth)}</strong> its 10-year norm ({sigma(comp.growth)}), inflation <strong>{level(comp.inflation)}</strong> ({sigma(comp.inflation)}) and financial stress <strong>{level(comp.stress)}</strong> ({sigma(comp.stress)}).
        {distances.length > 0 && <> That combination sits closest to the centre of <strong>{distances[0].r}</strong>{distances[1] ? <>, then {distances[1].r}</> : null}.</>}
      </p>
      <RegimeLegend />
      <div className="space-y-4">
        {INPUTS.map((inp) => (
          <div key={inp.key} className="grid gap-2 sm:grid-cols-[170px_1fr] sm:items-center">
            <div>
              <p className="text-sm font-semibold text-[#172f50]">{inp.label}</p>
              <p className="text-xs tabular-nums text-[#63768e]">Now {sigma(comp[inp.key])}</p>
            </div>
            <div className="relative h-10" title={inp.what}>
              <div className="absolute inset-x-0 top-1/2 h-1.5 -translate-y-1/2 rounded-full bg-gradient-to-r from-[#eef2f6] via-[#dfe6ef] to-[#eef2f6]" />
              {[-2, -1, 0, 1, 2].map((t) => (
                <span key={t} className="absolute top-1/2 h-3 w-px -translate-y-1/2 bg-[#c7d2df]" style={{ left: x(t) }} />
              ))}
              {means && REGIMES.map((r) => (
                <span key={r} title={`${r} centre: ${sigma(means[r][inp.key])}`} className="absolute top-1/2 h-3.5 w-3.5 -translate-x-1/2 -translate-y-1/2 rounded-full ring-2 ring-white"
                  style={{ left: x(means[r][inp.key]), background: REGIME_COLORS[r] }} />
              ))}
              <span className="absolute top-0 flex -translate-x-1/2 flex-col items-center" style={{ left: x(comp[inp.key]) }} title={`Now: ${sigma(comp[inp.key])}`}>
                <span className="h-10 w-[3px] rounded-full bg-[#172f50]" />
              </span>
            </div>
          </div>
        ))}
        <div className="grid sm:grid-cols-[170px_1fr]">
          <span />
          <div className="relative h-4 text-[10px] tabular-nums text-[#94a3b8]">
            {[-2, -1, 0, 1, 2].map((t) => <span key={t} className="absolute -translate-x-1/2" style={{ left: x(t) }}>{t > 0 ? `+${t}` : t}σ</span>)}
          </div>
        </div>
      </div>
      <p className="text-xs text-[#63768e]">
        The dark bar is today; coloured dots are the centre of each regime in the latest model fit. Inputs are z-scores against the previous 10 years, so &quot;above&quot; means above the recent decade&apos;s norm.
        Monetary tightness ({sigma(comp.monetary ?? 0)}) is tracked but not used to classify regimes, because policy reacts to the other three.
      </p>
    </div>
  );
}

/** One coloured cell per month, last ~15 years. */
export function RegimeTimeline({ run, months = 180 }: { run: Json; months?: number }) {
  const hist = (run.regime?.history ?? []).slice(-months) as Json[];
  if (!hist.length) return null;
  return (
    <div className="space-y-2">
      <div className="flex h-7 w-full overflow-hidden rounded-md">
        {hist.map((h) => (
          <span key={h.date} title={`${h.date.slice(0, 7)}: ${h.label} (${pct(h[h.label], 0)})`} className="h-full flex-1 border-r border-white/40 last:border-0"
            style={{ background: REGIME_COLORS[h.label] ?? '#cbd5e1' }} />
        ))}
      </div>
      <div className="flex justify-between text-[11px] tabular-nums text-[#63768e]">
        {hist.filter((_, i) => i % Math.ceil(hist.length / 6) === 0).map((h) => <span key={h.date}>{h.date.slice(0, 4)}</span>)}
        <span>{hist[hist.length - 1].date.slice(0, 7)}</span>
      </div>
    </div>
  );
}

export function HowRegimesWork() {
  const steps = [
    { t: 'Read the economy', d: 'Seven FRED indicators: activity index, industrial production and unemployment (growth); headline and core CPI (inflation); financial conditions and the Baa credit spread (stress).' },
    { t: 'Compare with the last decade', d: 'Each score is a z-score against the previous 10 years, so "high inflation" means high for the recent era, not for the 1970s.' },
    { t: 'Classify with a hidden Markov model', d: 'A 4-state Gaussian HMM, refitted every January, gives the probability of each regime using only data available that month.' },
    { t: 'Pick the optimizer for that regime', d: 'Each regime uses the optimizer and constraints that did best in that regime over 2006–2017, chosen before the 2018–26 test.' },
  ];
  return (
    <ol className="grid gap-3 md:grid-cols-2 xl:grid-cols-4">
      {steps.map((s, i) => (
        <li key={s.t} className="relative rounded-xl border border-[#e3e9f1] bg-white p-4">
          <span className="flex h-7 w-7 items-center justify-center rounded-full bg-[#e6f0fc] text-sm font-semibold text-[#1d5fae]">{i + 1}</span>
          <p className="mt-3 text-sm font-semibold text-[#172f50]">{s.t}</p>
          <p className="mt-1 text-xs leading-relaxed text-[#63768e]">{s.d}</p>
          {i < steps.length - 1 && <ChevronRight className="absolute -right-3 top-1/2 hidden -translate-y-1/2 text-[#c7d2df] xl:block" size={20} aria-hidden />}
        </li>
      ))}
    </ol>
  );
}

const portfolioCache = new Map<string, Json>();

/** Optimizer, reason and constraints the research uses in one regime. */
export function OptimizerCard({ run, regime, layout = 'stack' }: { run: Json; regime: string; layout?: 'stack' | 'row' }) {
  const state = run.modelState;
  const pick = state?.selection?.[regime];
  const val = run.selection?.[regime];
  const tilt = state?.constraints?.tilts?.[regime];
  const info = pick ? OPT_INFO[pick.kind] : null;
  const constraintChips: string[] = [];
  if (state?.constraints) {
    const b = state.constraints.assetClassBands;
    constraintChips.push(`Equity ${Math.round(b.equity[0] * 100)}–${Math.round(b.equity[1] * 100)}%`, `Fixed income ${Math.round(b.fi[0] * 100)}–${Math.round(b.fi[1] * 100)}%`, `Alternatives ≤ ${Math.round(b.alt[1] * 100)}%`);
    constraintChips.push(`Any one ETF ≤ ${Math.round(state.constraints.maxPosition * 100)}% (broad core ≤ ${Math.round(state.constraints.maxCorePosition * 100)}%)`, `Bond duration ${state.constraints.durationBand[0]}–${state.constraints.durationBand[1]} years`);
  }
  if (tilt) {
    constraintChips.push(`Equity beta ${tilt.beta[0]}–${tilt.beta[1]}`, `Cyclicals ≤ ${Math.round(tilt.cyclical_max * 100)}%`);
    if (tilt.defensive_min > 0) constraintChips.push(`Defensives ≥ ${Math.round(tilt.defensive_min * 100)}%`);
    for (const [f, v] of Object.entries(tilt.factor_min ?? {})) constraintChips.push(`${({ MOM: 'Momentum', HML: 'Value', RMW: 'Quality' } as Record<string, string>)[f] ?? f} loading ≥ ${v}`);
    constraintChips.push(`Credit ≤ ${Math.round(tilt.credit_max * 100)}%`);
    if (tilt.tips_min > 0) constraintChips.push(`TIPS ≥ ${Math.round(tilt.tips_min * 100)}%`);
  }
  return (
    <div className={layout === 'row' ? 'grid gap-4 lg:grid-cols-3' : 'space-y-4'}>
      <div className="rounded-xl border border-[#e3e9f1] bg-white p-4">
        <p className="text-[11px] font-semibold uppercase tracking-[0.06em] text-[#63768e]">Optimizer used in {regime}</p>
        <p className="mt-1 text-lg font-semibold text-[#172f50]">{info?.name ?? '—'}</p>
        <p className="mt-1 text-sm text-[#334155]">{info?.plain}</p>
        {pick && info && <p className="mt-2 text-xs tabular-nums text-[#63768e]">{info.params(pick.params)} · {pick.profile} constraint set</p>}
      </div>
      <div className="rounded-xl border border-[#e3e9f1] bg-white p-4">
        <p className="text-[11px] font-semibold uppercase tracking-[0.06em] text-[#63768e]">Why this one</p>
        {val?.fallback ? (
          <p className="mt-1 text-sm text-[#334155]">Only {val.months} validation months were labelled {regime}, too few to choose reliably, so it uses the configuration that did best across all regimes.</p>
        ) : val ? (
          <p className="mt-1 text-sm text-[#334155]">
            Best risk-adjusted result (Sortino score {num(val.score)} ± {num(val.se)}) over the {val.months} months labelled {regime} in 2006–2017.
            {val.best_key && val.best_key !== val.key ? ' A more complex configuration scored slightly higher, but within one standard error, so the simpler one was kept.' : ''}
          </p>
        ) : <p className="mt-1 text-sm text-[#63768e]">No validation record.</p>}
      </div>
      <div className="rounded-xl border border-[#e3e9f1] bg-white p-4">
        <p className="text-[11px] font-semibold uppercase tracking-[0.06em] text-[#63768e]">Constraints in {regime}</p>
        <div className="mt-2 flex flex-wrap gap-1.5">{constraintChips.map((c) => <Chip key={c}>{c}</Chip>)}</div>
      </div>
    </div>
  );
}

/** The optimizer, constraints and research portfolio for each regime, selectable. */
export function OptimizerByRegime({ run, initial }: { run: Json; initial?: string }) {
  const state = run.modelState;
  const [regime, setRegime] = useState<string>(initial ?? run.current?.regime ?? 'Expansion');
  const [portfolio, setPortfolio] = useState<Json>(portfolioCache.get(regime) ?? null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const equityEtfs = useMemo(() => (state?.etfs ?? []).filter((e: Json) => e.assetClass === 'equity').map((e: Json) => e.ticker.replace(/\.TRT$/, '.TO')), [state]);

  useEffect(() => {
    if (portfolioCache.has(regime)) {
      setPortfolio(portfolioCache.get(regime));
      return;
    }
    setPortfolio(null);
    setLoading(true);
    setError(null);
    fetch('/api/portfolio-lab/optimize', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ universe: 'selection', tickers: equityEtfs, etfSleeve: true, regime }),
    })
      .then(async (r) => {
        const j = await r.json();
        if (!r.ok) throw new Error(j.error || 'Could not build the portfolio.');
        portfolioCache.set(regime, j);
        setPortfolio(j);
      })
      .catch((e) => setError(e instanceof Error ? e.message : 'Could not build the portfolio.'))
      .finally(() => setLoading(false));
  }, [regime, equityEtfs]);

  return (
    <div className="space-y-5">
      <Segmented label="Regime" value={regime} onChange={setRegime}
        options={REGIMES.map((r) => [r, <span key={r} className="inline-flex items-center gap-1.5"><span className="h-2 w-2 rounded-full" style={{ background: REGIME_COLORS[r] }} />{r}{r === run.current?.regime ? ' · now' : ''}</span>] as const)} />
      <div className="grid gap-5 lg:grid-cols-[1fr_1.1fr]">
        <OptimizerCard run={run} regime={regime} />
        <div className="rounded-xl border border-[#e3e9f1] bg-white p-4">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <p className="text-[11px] font-semibold uppercase tracking-[0.06em] text-[#63768e]">Research portfolio in {regime}</p>
            {portfolio && <p className="text-xs tabular-nums text-[#63768e]">Model: {pct(portfolio.exAnte.meanAnnual)} return · {pct(portfolio.exAnte.volAnnual)} volatility a year</p>}
          </div>
          {loading && <div className="mt-4 space-y-2">{[0, 1, 2, 3, 4].map((i) => <div key={i} className="h-8 animate-pulse rounded-md bg-[#f1f4f8]" />)}</div>}
          {error && <p className="mt-3 text-sm text-red-700">{error}</p>}
          {portfolio && (
            <>
              <div className="mt-3 flex h-2.5 overflow-hidden rounded-full">
                {(['equity', 'fi', 'alt'] as const).map((k, i) => (
                  <span key={k} style={{ width: `${(portfolio.byAssetClass[k] ?? 0) * 100}%`, background: [chartSeries.primary, chartSeries.third, chartSeries.fourth][i] }} className="h-full border-r-2 border-white last:border-0" />
                ))}
              </div>
              <div className="mt-1.5 flex gap-4 text-xs text-[#334155]">
                {(['equity', 'fi', 'alt'] as const).map((k, i) => (
                  <span key={k} className="inline-flex items-center gap-1.5"><span className="h-2 w-2 rounded-full" style={{ background: [chartSeries.primary, chartSeries.third, chartSeries.fourth][i] }} />
                    {({ equity: 'Equity', fi: 'Fixed income', alt: 'Alternatives' })[k]} {pct(portfolio.byAssetClass[k] ?? 0, 0)}</span>
                ))}
              </div>
              <ul className="mt-3 divide-y divide-[#eef2f6]">
                {[...portfolio.weights].sort((a: Json, b: Json) => b.weight - a.weight).slice(0, 8).map((w: Json) => (
                  <li key={w.ticker} className="grid grid-cols-[minmax(0,1fr)_90px_52px] items-center gap-3 py-2">
                    <TickerCell ticker={w.ticker} name={w.name} size={26} />
                    <WeightBar value={w.weight} max={portfolio.weights.reduce((m: number, x: Json) => Math.max(m, x.weight), 0)} />
                    <span className="text-right text-sm font-semibold tabular-nums text-[#172f50]">{pct(w.weight, 1)}</span>
                  </li>
                ))}
              </ul>
              {portfolio.weights.length > 8 && <p className="text-xs text-[#63768e]">+{portfolio.weights.length - 8} smaller positions</p>}
            </>
          )}
        </div>
      </div>
    </div>
  );
}

/** Exactly what feeds the hidden Markov model (mirrors research/regime-allocation config.py MACRO_SERIES). */
const MODEL_INPUTS: { composite: string; inHmm: boolean; series: { name: string; fred: string; transform: string; lag: string; sign: string }[] }[] = [
  {
    composite: 'growth', inHmm: true, series: [
      { name: 'Chicago Fed National Activity Index', fred: 'CFNAI', transform: '3-month average', lag: '1 month', sign: 'Higher = stronger growth' },
      { name: 'Industrial production', fred: 'INDPRO', transform: '6-month change, annualised', lag: '1 month', sign: 'Higher = stronger growth' },
      { name: 'Unemployment rate', fred: 'UNRATE', transform: 'Sahm rule: 3-month average minus its 12-month low', lag: '1 month', sign: 'Inverted: rising unemployment = weaker growth' },
    ],
  },
  {
    composite: 'inflation', inHmm: true, series: [
      { name: 'Consumer price index (all items)', fred: 'CPIAUCSL', transform: 'Year-on-year change', lag: '1 month', sign: 'Higher = more inflation' },
      { name: 'Core CPI (ex food and energy)', fred: 'CPILFESL', transform: '6-month change, annualised', lag: '1 month', sign: 'Higher = more inflation' },
    ],
  },
  {
    composite: 'stress', inHmm: true, series: [
      { name: 'Chicago Fed National Financial Conditions Index', fred: 'NFCI', transform: 'Level', lag: 'None', sign: 'Higher = tighter conditions' },
      { name: 'Baa corporate bond spread', fred: 'BAA − GS10', transform: 'Level (Baa yield minus 10-year Treasury yield)', lag: 'None', sign: 'Higher = more credit stress' },
    ],
  },
  {
    composite: 'monetary', inHmm: false, series: [
      { name: 'Fed funds rate', fred: 'FEDFUNDS', transform: '6-month change', lag: 'None', sign: 'Higher = tighter policy' },
      { name: 'Yield curve', fred: 'GS10 − TB3MS', transform: 'Level (10-year minus 3-month yield)', lag: 'None', sign: 'Inverted: flatter curve = tighter policy' },
    ],
  },
];
const COMPOSITE_LABEL: Record<string, string> = { growth: 'Growth', inflation: 'Inflation', stress: 'Financial stress', monetary: 'Monetary tightness' };

export function ModelInputs({ run }: { run: Json }) {
  const comp = (run?.current?.composites ?? {}) as Record<string, number>;
  const steps = [
    'Download each FRED series monthly and lag it by its publication delay, so a month only uses data published by then.',
    'Transform it (change, average or level, as listed) and z-score it against the previous 10 years (at least 5), capped at ±4σ.',
    'Average the signed z-scores within each group to get the growth, inflation and stress scores; cap each at ±2.5σ so one extreme month cannot dominate.',
    'Feed the three scores to a 4-state Gaussian hidden Markov model (full covariance, refitted every January on all history to date). Its forward filter gives each month’s regime probabilities.',
  ];
  return (
    <div className="space-y-5">
      <ol className="grid gap-2 md:grid-cols-2">
        {steps.map((s, i) => (
          <li key={i} className="flex gap-2.5 rounded-lg bg-[#f7f9fc] p-3 text-xs leading-relaxed text-[#334155]">
            <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-[#e6f0fc] text-[11px] font-semibold text-[#1d5fae]">{i + 1}</span>{s}
          </li>
        ))}
      </ol>
      <div className="overflow-x-auto rounded-xl border border-[#e3e9f1]">
        <table className="w-full">
          <thead>
            <tr className="bg-[#f7f9fc]">
              {['Model input', 'Indicator', 'FRED code', 'Transformation', 'Publication lag', 'Direction'].map((h) => (
                <th key={h} className="px-3 py-2 text-left text-[11px] font-semibold uppercase tracking-[0.06em] text-[#63768e]">{h}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {MODEL_INPUTS.map((g) => g.series.map((s, i) => (
              <tr key={s.fred} className={`border-t border-[#eef2f6] ${g.inHmm ? '' : 'bg-[#fbfcfe] text-[#94a3b8]'}`}>
                {i === 0 && (
                  <td rowSpan={g.series.length} className="border-r border-[#eef2f6] px-3 py-2.5 align-top">
                    <span className="block text-sm font-semibold text-[#172f50]">{COMPOSITE_LABEL[g.composite]}</span>
                    <span className="block text-xs tabular-nums text-[#63768e]">Now {comp[g.composite] === undefined ? '—' : sigma(comp[g.composite])}</span>
                    {g.inHmm ? <span className="mt-1 inline-block"><Chip tone="accent">In the HMM</Chip></span> : <span className="mt-1 inline-block"><Chip>Tracked, not in the HMM</Chip></span>}
                  </td>
                )}
                <td className="px-3 py-2.5 text-sm text-[#334155]">{s.name}</td>
                <td className="px-3 py-2.5 font-mono text-xs text-[#334155]">{s.fred}</td>
                <td className="px-3 py-2.5 text-xs text-[#334155]">{s.transform}</td>
                <td className="px-3 py-2.5 text-xs text-[#334155]">{s.lag}</td>
                <td className="px-3 py-2.5 text-xs text-[#334155]">{s.sign}</td>
              </tr>
            )))}
          </tbody>
        </table>
      </div>
      <p className="text-xs text-[#63768e]">
        Monetary tightness is left out of the model because policy is reactive: the Fed eases both in recessions and in early recoveries, so it does not separate regimes cleanly. It is still shown for context.
        All series are public FRED data; the definitions are in research/regime-allocation/regime_allocation/config.py.
      </p>
    </div>
  );
}
