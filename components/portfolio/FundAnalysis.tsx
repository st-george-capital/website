'use client';

/**
 * Holdings dashboard analysis (read-only for everyone; trades stay with the Portfolio Manager):
 *  1. Portfolio health: performance, risk, crises and factor exposures vs the S&P 500.
 *  2. "Update weights according to regime model": the regime, why, the optimizer, and a proposed
 *     re-weighting with trades. A proposal only; nothing is booked.
 *  3. Ideas: S&P 500 stocks the regime screen ranks highly that the fund does not own.
 * While the fund has no booked holdings, a clearly labelled sample portfolio can be previewed.
 */
import Link from 'next/link';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { ArrowRight, ChevronDown, Compass, FlaskConical, HeartPulse, Lightbulb, RefreshCw, Sparkles } from 'lucide-react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { PortfolioHealth } from '@/components/portfolio-lab/portfolio-health';
import { StockDetailProvider } from '@/components/portfolio-lab/stock-detail-drawer';
import { OptimizerCard, RegimeConfidence, RegimeWhy, REGIME_COLORS } from '@/components/portfolio-lab/regime-explainer';
import { Chip, Notice, SectionTitle, Stat, TickerCell, WeightBar, displayTicker } from '@/components/portfolio-lab/ui';
import { num, pct } from '@/components/portfolio-lab/lab-charts';
import { chartSeries } from '@/lib/chart-theme';
import type { AnalysisResult } from '@/lib/portfolio-lab/analyze';
import type { StressReport } from '@/lib/portfolio-lab/stress';

/* eslint-disable @typescript-eslint/no-explicit-any */
type Json = any;

// Preview portfolio: stored-history stocks plus bonds and gold, roughly an 80/20 growth mix.
const SAMPLE = [
  ['AAPL', 9], ['MSFT', 9], ['NVDA', 7], ['AMZN', 6], ['GOOGL', 6], ['JPM', 6], ['LLY', 5], ['JNJ', 5], ['XOM', 5],
  ['CAT', 5], ['HD', 5], ['UNH', 4], ['MCD', 4], ['EWC', 4], ['TLT', 8], ['HYG', 4], ['GLD', 4],
].map(([ticker, weight]) => ({ ticker: ticker as string, weight: weight as number }));

type Mode = 'fund' | 'preview';

function useAnalysis(mode: Mode | null) {
  const [result, setResult] = useState<AnalysisResult | null>(null);
  const [stress, setStress] = useState<StressReport | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const run = useCallback(async () => {
    if (!mode) return;
    setLoading(true);
    setError(null);
    const body = JSON.stringify(mode === 'fund' ? { source: 'fund', rebalance: 'monthly', factorModel: 'auto' } : { source: 'basket', holdings: SAMPLE, rebalance: 'monthly', factorModel: 'auto' });
    const post = (u: string) => fetch(u, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body });
    try {
      const [a, s] = await Promise.all([post('/api/portfolio-lab/analyze'), post('/api/portfolio-lab/stress')]);
      const aj = await a.json();
      if (!a.ok) throw new Error(aj.error || 'The analysis failed.');
      setResult(aj);
      const sj = await s.json();
      setStress(s.ok ? sj : null);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'The analysis failed.');
    } finally {
      setLoading(false);
    }
  }, [mode]);
  useEffect(() => {
    void run();
  }, [run]);
  return { result, stress, error, loading, run };
}

function Skeleton({ rows = 3 }: { rows?: number }) {
  return (
    <div className="space-y-3">
      <div className="grid gap-3 sm:grid-cols-3 xl:grid-cols-6">{[0, 1, 2, 3, 4, 5].map((i) => <div key={i} className="h-[92px] animate-pulse rounded-xl bg-[#f1f4f8]" />)}</div>
      {Array.from({ length: rows }, (_, i) => <div key={i} className="h-44 animate-pulse rounded-xl bg-[#f1f4f8]" />)}
    </div>
  );
}

export function FundAnalysis({ holdingsCount, isPortfolioManager, onOpenTrade }: { holdingsCount: number | null; isPortfolioManager: boolean; onOpenTrade?: () => void }) {
  const [preview, setPreview] = useState(false);
  const mode: Mode | null = holdingsCount === null ? null : holdingsCount > 0 ? 'fund' : preview ? 'preview' : null;
  const { result, stress, error, loading, run } = useAnalysis(mode);
  const held = useMemo(() => (result?.meta.weights ?? []).map((w) => displayTicker(w.ticker)), [result]);
  const label = mode === 'preview' ? 'Sample portfolio' : 'Fund';

  return (
    <StockDetailProvider>
    <section className="space-y-6" aria-label="Portfolio analysis">
      <SectionTitle
        eyebrow="Portfolio analysis · Beta"
        title={mode === 'preview' ? 'Portfolio health (preview)' : 'Portfolio health'}
        description="Performance, risk, crisis behaviour and factor exposures of the fund against the S&P 500, recalculated from current market values."
        action={mode && (
          <button onClick={() => void run()} disabled={loading} className="inline-flex items-center gap-1.5 rounded-lg border border-[#d7e0eb] bg-white px-3 py-1.5 text-sm text-[#172f50] hover:bg-[#f7f9fc] disabled:opacity-50">
            <RefreshCw size={14} className={loading ? 'animate-spin' : ''} /> Refresh analysis
          </button>
        )}
      />

      {holdingsCount === 0 && !preview && (
        <Card hover={false}>
          <CardContent className="flex flex-col items-center gap-3 py-10 text-center">
            <span className="flex h-12 w-12 items-center justify-center rounded-full bg-[#e6f0fc] text-[#1d5fae]"><HeartPulse size={22} /></span>
            <p className="text-base font-semibold text-[#172f50]">The fund has no booked holdings yet</p>
            <p className="max-w-lg text-sm text-[#63768e]">Once trades are booked, this section analyses the portfolio automatically. You can preview it now on a sample 80/20 portfolio; nothing is saved or booked.</p>
            <button onClick={() => setPreview(true)} className="mt-1 inline-flex items-center gap-1.5 rounded-lg bg-[#214a79] px-4 py-2 text-sm font-medium text-white hover:bg-[#1a3c63]">
              <Sparkles size={15} /> Preview with a sample portfolio
            </button>
          </CardContent>
        </Card>
      )}
      {mode === 'preview' && <Notice title="Preview: sample portfolio, not fund holdings">Seventeen stocks and ETFs (about 80% equity, 20% bonds and gold) to show what this section will look like. Nothing here is saved or booked.</Notice>}
      {error && <Notice tone="error">{error}</Notice>}
      {loading && !result && <Skeleton />}
      {result && <PortfolioHealth result={result} stress={stress} label={label} />}

      {mode && <RegimeRebalancePanel mode={mode} isPortfolioManager={isPortfolioManager} onOpenTrade={onOpenTrade} />}
      {mode && <ScreenIdeas held={held} />}
    </section>
    </StockDetailProvider>
  );
}

function RegimeRebalancePanel({ mode, isPortfolioManager, onOpenTrade }: { mode: Mode; isPortfolioManager: boolean; onOpenTrade?: () => void }) {
  const [open, setOpen] = useState(false);
  const [run, setRun] = useState<Json>(null);
  const [proposal, setProposal] = useState<Json>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [showWhy, setShowWhy] = useState(false);

  useEffect(() => {
    fetch('/api/portfolio-lab/regime').then((r) => r.json()).then((j) => setRun(j.run ?? null)).catch(() => undefined);
  }, []);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch('/api/portfolio-lab/rebalance', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(mode === 'fund' ? { source: 'fund' } : { source: 'basket', holdings: SAMPLE }),
      });
      const j = await res.json();
      if (!res.ok) throw new Error(j.error || 'The proposal failed.');
      setProposal(j);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'The proposal failed.');
    } finally {
      setLoading(false);
    }
  }, [mode]);

  const toggle = () => {
    setOpen((o) => !o);
    if (!proposal && !loading) void load();
  };

  const regime = run?.current?.regime;
  const conf = regime ? run.current.regime_probs[regime] : null;
  const trades = (proposal?.trades ?? []) as Json[];
  const maxW = Math.max(...trades.map((t) => Math.max(t.currentWeight, t.targetWeight)), 0.01);

  return (
    <Card hover={false} className="overflow-hidden">
      <div className="flex flex-wrap items-center justify-between gap-4 p-6">
        <div className="flex min-w-0 items-start gap-3">
          <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[#e6f0fc] text-[#1d5fae]"><Compass size={20} /></span>
          <div className="min-w-0">
            <p className="text-base font-semibold text-[#172f50]">Regime model</p>
            <p className="text-sm text-[#63768e]">
              {regime ? <>Current regime <span className="font-semibold" style={{ color: '#172f50' }}><span className="mr-1 inline-block h-2 w-2 rounded-full align-middle" style={{ background: REGIME_COLORS[regime] }} />{regime}</span> ({pct(conf, 0)} confidence). </> : 'Loading the current regime… '}
              See how the research model would re-weight {mode === 'fund' ? 'the fund' : 'this sample'}.
            </p>
          </div>
        </div>
        <button onClick={toggle} aria-expanded={open} className="inline-flex items-center gap-2 rounded-lg bg-[#214a79] px-4 py-2 text-sm font-medium text-white hover:bg-[#1a3c63]">
          Update weights according to regime model <ChevronDown size={16} className={`transition-transform ${open ? 'rotate-180' : ''}`} />
        </button>
      </div>

      {open && (
        <div className="space-y-8 border-t border-[#eef2f6] bg-[#fbfcfe] p-6">
          {run && (
            <div className="space-y-4">
              <p className="text-xs font-semibold uppercase tracking-[0.08em] text-[#257de0]">1 · How confident we are</p>
              <RegimeConfidence run={run} />
              <button onClick={() => setShowWhy((v) => !v)} className="inline-flex items-center gap-1 text-sm font-medium text-[#1d5fae] hover:underline" aria-expanded={showWhy}>
                {showWhy ? 'Hide' : 'Show'} why the model sees {regime} <ChevronDown size={14} className={`transition-transform ${showWhy ? 'rotate-180' : ''}`} />
              </button>
              {showWhy && <div className="rounded-xl border border-[#e3e9f1] bg-white p-5"><RegimeWhy run={run} /></div>}
            </div>
          )}
          {run && regime && (
            <div className="space-y-4">
              <p className="text-xs font-semibold uppercase tracking-[0.08em] text-[#257de0]">2 · The optimizer for {regime}</p>
              <OptimizerCard run={run} regime={regime} layout="row" />
            </div>
          )}
          <div className="space-y-4">
            <p className="text-xs font-semibold uppercase tracking-[0.08em] text-[#257de0]">3 · Proposed weights</p>
            {error && <Notice tone="error">{error}</Notice>}
            {loading && <div className="space-y-2">{[0, 1, 2, 3, 4, 5].map((i) => <div key={i} className="h-11 animate-pulse rounded-lg bg-[#eef2f6]" />)}</div>}
            {proposal && (
              <>
                <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                  <Stat label="Model return" value={pct(proposal.exAnte.meanAnnual)} sub="expected, annualised" />
                  <Stat label="Model volatility" value={pct(proposal.exAnte.volAnnual)} sub="annualised" />
                  <Stat label="Turnover" value={pct(proposal.turnover, 0)} sub="one-way, to reach the target" />
                  <Stat label={proposal.navIsPreview ? 'Sized on' : 'Fund value'} value={`$${Math.round(proposal.nav).toLocaleString()}`} sub={proposal.navIsPreview ? 'illustrative' : 'USD, current prices'} />
                </div>
                <AssetClassShift trades={trades} target={proposal.byAssetClass} />
                <div className="overflow-x-auto rounded-xl border border-[#e3e9f1] bg-white">
                  <table className="w-full">
                    <thead>
                      <tr className="bg-[#f7f9fc]">
                        {['Holding', 'Action', 'Now → target', '', 'Change', 'Est. shares', 'Value (USD)'].map((h, i) => (
                          <th key={h || i} className={`px-3 py-2 text-[11px] font-semibold uppercase tracking-[0.06em] text-[#63768e] ${i >= 4 ? 'text-right' : 'text-left'}`}>{h}</th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {trades.map((t) => (
                        <tr key={t.ticker} className="border-t border-[#eef2f6]">
                          <td className="px-3 py-2.5"><TickerCell ticker={t.ticker} name={t.name} sub={t.assetClass === 'equity' ? undefined : t.assetClass === 'fi' ? 'Fixed income' : 'Alternative'} /></td>
                          <td className="px-3 py-2.5"><Chip tone={t.action === 'Buy' ? 'good' : t.action === 'Sell' ? 'warn' : 'neutral'}>{t.action}</Chip></td>
                          <td className="whitespace-nowrap px-3 py-2.5 text-sm tabular-nums text-[#334155]">{pct(t.currentWeight, 1)} → <strong className="text-[#172f50]">{pct(t.targetWeight, 1)}</strong></td>
                          <td className="w-[18%] px-3 py-2.5">
                            <span className="relative block h-2 rounded-full bg-[#eef2f6]">
                              <span className="absolute inset-y-0 left-0 rounded-full bg-[#c7d2df]" style={{ width: `${(t.currentWeight / maxW) * 100}%` }} />
                              <span className="absolute inset-y-0 left-0 rounded-full" style={{ width: `${(t.targetWeight / maxW) * 100}%`, background: chartSeries.primary, opacity: 0.85 }} />
                            </span>
                          </td>
                          <td className="px-3 py-2.5 text-right text-sm font-semibold tabular-nums text-[#172f50]">{t.change >= 0 ? '+' : '−'}{pct(Math.abs(t.change), 1)}</td>
                          <td className="px-3 py-2.5 text-right text-sm tabular-nums text-[#334155]">{t.shares === null ? '—' : `${t.shares > 0 ? '+' : ''}${t.shares.toLocaleString()}`}</td>
                          <td className="px-3 py-2.5 text-right text-sm tabular-nums text-[#334155]">{t.value >= 0 ? '+' : '−'}${Math.abs(Math.round(t.value)).toLocaleString()}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                {(proposal.notes?.length > 0 || proposal.skipped?.length > 0) && (
                  <Notice tone="warn">
                    {proposal.notes.map((n: string) => <p key={n}>{n}</p>)}
                    {proposal.skipped.length > 0 && <p>Left out of the optimisation: {proposal.skipped.map((s: Json) => `${displayTicker(s.ticker)} (${s.reason})`).join('; ')}.</p>}
                  </Notice>
                )}
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <p className="max-w-3xl text-xs text-[#63768e]">
                    A proposal, not an instruction: nothing is booked. The bar shows the current weight (grey) and the target (blue). The target is fully invested, so cash is deployed.
                    Out of sample the research optimizer trailed the 80/20 benchmark (see the research report), so treat this as one input to the Investment Committee.
                  </p>
                  <div className="flex gap-2">
                    <Link href="/dashboard/tools/regime-allocation" className="inline-flex items-center gap-1.5 rounded-lg border border-[#d7e0eb] bg-white px-3 py-2 text-sm text-[#172f50] hover:bg-[#f7f9fc]">
                      Research details <ArrowRight size={14} />
                    </Link>
                    {isPortfolioManager && mode === 'fund' && onOpenTrade && (
                      <button onClick={onOpenTrade} className="inline-flex items-center gap-1.5 rounded-lg bg-[#214a79] px-3 py-2 text-sm font-medium text-white hover:bg-[#1a3c63]">Open trade form</button>
                    )}
                  </div>
                </div>
              </>
            )}
          </div>
        </div>
      )}
    </Card>
  );
}

function AssetClassShift({ trades, target }: { trades: Json[]; target: Record<string, number> }) {
  const now: Record<string, number> = { equity: 0, fi: 0, alt: 0 };
  for (const t of trades) now[t.assetClass] = (now[t.assetClass] ?? 0) + t.currentWeight;
  const rows = [['equity', 'Equity'], ['fi', 'Fixed income'], ['alt', 'Alternatives']] as const;
  const colors = [chartSeries.primary, chartSeries.third, chartSeries.fourth];
  const Bar = ({ v }: { v: Record<string, number> }) => (
    <span className="flex h-3 overflow-hidden rounded-full bg-[#eef2f6]">
      {rows.map(([k], i) => <span key={k} className="h-full border-r-2 border-white last:border-0" style={{ width: `${(v[k] ?? 0) * 100}%`, background: colors[i] }} />)}
    </span>
  );
  return (
    <div className="rounded-xl border border-[#e3e9f1] bg-white p-4">
      <div className="grid gap-3 sm:grid-cols-[90px_1fr] sm:items-center">
        <span className="text-xs font-semibold uppercase tracking-[0.06em] text-[#63768e]">Now</span><Bar v={now} />
        <span className="text-xs font-semibold uppercase tracking-[0.06em] text-[#63768e]">Target</span><Bar v={target} />
      </div>
      <div className="mt-3 flex flex-wrap gap-4 text-xs text-[#334155]">
        {rows.map(([k, l], i) => (
          <span key={k} className="inline-flex items-center gap-1.5"><span className="h-2 w-2 rounded-full" style={{ background: colors[i] }} />{l}: {pct(now[k] ?? 0, 0)} → <strong className="text-[#172f50]">{pct(target[k] ?? 0, 0)}</strong></span>
        ))}
      </div>
    </div>
  );
}

const FACTOR_PHRASE: Record<string, [string, string]> = {
  MKT: ['high market beta', 'low market beta'], SMB: ['small-cap tilt', 'large-cap tilt'], HML: ['value tilt', 'growth tilt'],
  RMW: ['high profitability', 'low profitability'], CMA: ['conservative investment', 'aggressive investment'], MOM: ['strong momentum', 'weak momentum'],
};

function ScreenIdeas({ held }: { held: string[] }) {
  const [run, setRun] = useState<Json>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    fetch('/api/portfolio-lab/regime')
      .then(async (r) => {
        const j = await r.json();
        if (!r.ok) throw new Error(j.error || 'Unavailable');
        setRun(j.run);
      })
      .catch((e) => setError(e instanceof Error ? e.message : 'Unavailable'));
  }, []);
  const regime = run?.current?.regime;
  const live = run?.nested?.liveScreen;
  const ideas = useMemo(() => {
    const own = new Set(held);
    return ((live?.picks?.[regime] ?? []) as Json[]).filter((p) => !own.has(p.ticker)).slice(0, 9).map((p) => ({
      ...p,
      why: Object.entries(p.contributions as Record<string, number>).filter(([, c]) => c > 0.15).sort((a, b) => b[1] - a[1]).slice(0, 2)
        .map(([f]) => {
          const w = run?.nested?.stockProfiles?.[regime]?.[f] ?? 1;
          return FACTOR_PHRASE[f]?.[w >= 0 ? 0 : 1] ?? f;
        }),
    }));
  }, [live, regime, held, run]);
  const maxScore = Math.max(...ideas.map((i: Json) => i.score), 0.01);

  return (
    <Card hover={false}>
      <CardHeader>
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <CardTitle className="flex items-center gap-2"><Lightbulb size={18} className="text-[#f2a600]" /> Ideas from the regime stock screen</CardTitle>
            <CardDescription>S&amp;P 500 stocks not in the portfolio that the research screen ranks highest for {regime ?? 'the current regime'}: the largest stocks by market cap, scored on that regime&apos;s factor profile.</CardDescription>
          </div>
          <Link href="/dashboard/tools/stock-screen" className="inline-flex items-center gap-1.5 rounded-lg border border-[#d7e0eb] bg-white px-3 py-1.5 text-sm text-[#172f50] hover:bg-[#f7f9fc]">
            <FlaskConical size={14} /> Open the Stock Screen
          </Link>
        </div>
      </CardHeader>
      <CardContent>
        {error && <p className="text-sm text-[#63768e]">The screen is unavailable: {error}</p>}
        {!run && !error && <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">{Array.from({ length: 6 }, (_, i) => <div key={i} className="h-24 animate-pulse rounded-xl bg-[#f1f4f8]" />)}</div>}
        {run && !ideas.length && <p className="text-sm text-[#63768e]">The research run has no stock-screen picks yet.</p>}
        {ideas.length > 0 && (
          <>
            <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
              {ideas.map((r: Json) => (
                <div key={r.ticker} className="rounded-xl border border-[#e3e9f1] bg-white p-3.5">
                  <div className="flex items-start justify-between gap-2">
                    <TickerCell ticker={r.ticker} name={r.name} size={32} />
                    <span className="text-right">
                      <span className="block text-sm font-semibold tabular-nums text-[#172f50]">{num(r.score)}</span>
                      <span className="block text-[10px] uppercase tracking-[0.06em] text-[#94a3b8]">score</span>
                    </span>
                  </div>
                  <div className="mt-2.5"><WeightBar value={r.score} max={maxScore} color="#f2a600" /></div>
                  <p className="mt-2 text-xs text-[#63768e]">{r.sector ?? '—'}{r.why.length ? ` · ${r.why.join(', ')}` : ''}</p>
                </div>
              ))}
            </div>
            <p className="mt-3 text-xs text-[#63768e]">
              Picks as of {live?.asOf}. In the nested walk-forward the stock screen did not beat the 80/20 benchmark by a statistically significant margin (see the Regime-Aware Optimizer&apos;s Research tab), so treat these as starting points for research, not recommendations.
            </p>
          </>
        )}
      </CardContent>
    </Card>
  );
}
