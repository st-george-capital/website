'use client';

import { REGIME_OPTIMIZER_HANDOFF } from '@/lib/portfolio-lab/handoff';
import Link from 'next/link';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { AlertTriangle, ArrowRight, Download, FileText, Filter } from 'lucide-react';
import { Area, AreaChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { ToolPageHeader } from '@/components/tool-page-header';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { BetaBadge } from '@/components/portfolio-lab/portfolio-manager-badge';
import { ChartLegend, ChartTooltip, LAB_COLORS, num, pct } from '@/components/portfolio-lab/lab-charts';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { RegimeOptimizerPanel } from '@/components/portfolio-lab/regime-optimizer-panel';
import { HowRegimesWork, ModelInputs, OptimizerByRegime, REGIMES, REGIME_COLORS, RegimeConfidence, RegimeTimeline, RegimeWhy } from '@/components/portfolio-lab/regime-explainer';
import { ChoicesByYear, CoverageNote, CrisisChart, LivePortfolio, NestedBacktest, NestedSummary, StrategyGuide } from '@/components/portfolio-lab/nested-evidence';
import { SectionTitle, Stat } from '@/components/portfolio-lab/ui';
import { PORTFOLIO_TABS_LIST, PORTFOLIO_TABS_TRIGGER } from '@/components/portfolio-lab/ui';
import { StockDetailProvider } from '@/components/portfolio-lab/stock-detail-drawer';

/* eslint-disable @typescript-eslint/no-explicit-any */
type Json = any;

const SIGNAL_NAMES: Record<string, string> = {
  mom12_1: 'Momentum 12-1', mom6_1: 'Momentum 6-1', lowvol: 'Low volatility', trend: 'Trend (10-month)',
  regime_mu: 'Regime expected return', value: 'Value (HML loading)', quality: 'Quality (RMW loading)',
};
const pv = (p: number | null | undefined) => (p == null || !Number.isFinite(p) ? '—' : p < 0.001 ? '<0.001' : p.toFixed(3));

function Th({ children, right }: { children: React.ReactNode; right?: boolean }) {
  return <th className={`bg-[#f7f9fc] px-3 py-2 text-[11px] font-semibold uppercase tracking-[0.06em] text-[#63768e] ${right ? 'text-right' : 'text-left'}`}>{children}</th>;
}
function Td({ children, right, strong }: { children: React.ReactNode; right?: boolean; strong?: boolean }) {
  return <td className={`px-3 py-2 text-sm tabular-nums ${right ? 'text-right' : ''} ${strong ? 'font-semibold text-[#172f50]' : 'text-[#334155]'}`}>{children}</td>;
}

export default function RegimeOptimizerPage() {
  const [data, setData] = useState<{ source: string; run: Json; paperTrack: Json[] } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pdfAvailable, setPdfAvailable] = useState<boolean | null>(null);
  const [tab, setTab] = useState('optimizer');
  const [handoff, setHandoff] = useState<string[] | null>(null);
  const [handoffName, setHandoffName] = useState<string | null>(null);
  const clearHandoff = useCallback(() => setHandoff(null), []);

  useEffect(() => {
    const q = new URLSearchParams(window.location.search);
    if (q.get('tab') === 'research' || q.get('tab') === 'report') setTab(q.get('tab')!);
    // A list sent from the Stock Screen.
    const raw = sessionStorage.getItem(REGIME_OPTIMIZER_HANDOFF);
    if (raw) {
      sessionStorage.removeItem(REGIME_OPTIMIZER_HANDOFF);
      try {
        const h = JSON.parse(raw) as { tickers: string[]; name?: string };
        if (h.tickers?.length) {
          setHandoff(h.tickers);
          setHandoffName(h.name ?? null);
        }
      } catch {
        // ignore
      }
    }
    fetch('/api/portfolio-lab/regime', { cache: 'no-store' })
      .then(async (r) => {
        const j = await r.json();
        if (!r.ok) throw new Error(j.error || 'Could not load the research run.');
        setData(j);
      })
      .catch((e) => setError(e instanceof Error ? e.message : 'Could not load the research run.'));
    fetch('/api/portfolio-lab/report', { method: 'HEAD' }).then((r) => setPdfAvailable(r.ok)).catch(() => setPdfAvailable(false));
  }, []);

  const run = data?.run;
  const history = useMemo(() => (run?.regime.history ?? []).map((h: Json) => ({ ...h })), [run]);

  if (error) {
    return (
      <div className="space-y-6">
        <ToolPageHeader category="Portfolio construction" title="Regime-Aware Optimizer" badge={<BetaBadge />} description="Macro regimes, regime-aware optimizers and the research report." />
        <p className="text-sm text-red-700">{error}</p>
      </div>
    );
  }
  if (!run) return <p className="p-6 text-sm text-[#63768e]">Loading the research run…</p>;

  const cur = run.current;
  const t = run.tests;
  const n = run.nested;
  const recent = history.slice(-12).reverse();

  return (
    <StockDetailProvider>
      <div className="space-y-6">
        <ToolPageHeader
          category="Portfolio construction"
          title="Regime-Aware Optimizer"
          badge={<BetaBadge />}
          description="Optimize a list of stocks (from the Stock Screen, a CSV or typed in) with the optimizer and constraints the research uses in the current macro regime, or your own settings. The Research tab explains the regime model and shows how it tested against 80/20."
          actions={<a href="/api/portfolio-lab/report?download=1" className="tool-secondary-link inline-flex items-center gap-1.5 text-sm">Report (PDF) <Download size={15} /></a>}
        />

        <div className="flex items-start gap-3 rounded-lg border border-amber-300 bg-amber-50 px-4 py-3 text-amber-950" role="note">
          <AlertTriangle size={18} className="mt-0.5 shrink-0" />
          {n ? <NestedSummary n={n} /> : <p className="text-sm font-semibold">Research model: not used for fund holdings and not a recommendation.</p>}
        </div>

        <Tabs value={tab} onValueChange={setTab}>
          <TabsList className={PORTFOLIO_TABS_LIST}>
            <TabsTrigger className={PORTFOLIO_TABS_TRIGGER} value="optimizer">Optimizer</TabsTrigger>
            <TabsTrigger className={PORTFOLIO_TABS_TRIGGER} value="research">Research</TabsTrigger>
            <TabsTrigger className={PORTFOLIO_TABS_TRIGGER} value="report">Research report</TabsTrigger>
          </TabsList>

          <TabsContent value="optimizer" className="space-y-6" forceMount hidden={tab !== 'optimizer'}>
            <Link href="/dashboard/tools/stock-screen" className="flex items-center justify-between gap-3 rounded-xl border border-[#e3e9f1] bg-white px-4 py-3 hover:border-[#c7d2df]">
              <span className="flex items-center gap-3">
                <span className="flex h-9 w-9 items-center justify-center rounded-lg bg-[#e6f0fc] text-[#1d5fae]"><Filter size={17} /></span>
                <span>
                  <span className="block text-sm font-semibold text-[#172f50]">{handoffName ? `Loaded from the Stock Screen: ${handoffName}` : 'Choose the stocks in the Stock Screen'}</span>
                  <span className="block text-xs text-[#63768e]">Filter the S&amp;P 500 or apply the research regime screen, then send the list here.</span>
                </span>
              </span>
              <ArrowRight size={16} className="text-[#63768e]" />
            </Link>
            <RegimeOptimizerPanel incomingTickers={handoff} onConsumed={clearHandoff} state={run.modelState ?? null} />
          </TabsContent>

          <TabsContent value="research" className="space-y-8">
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#e3e9f1] bg-white px-4 py-3">
              <p className="text-sm text-[#334155]">The full write-up, with formulas and every significance test, is in the research report by Matthew Braho.</p>
              <button onClick={() => { setTab('report'); window.scrollTo({ top: 0, behavior: 'smooth' }); }} className="inline-flex items-center gap-1.5 rounded-lg bg-[#214a79] px-3 py-1.5 text-sm font-medium text-white hover:bg-[#1a3c63]">
                <FileText size={14} /> Skip to research report
              </button>
            </div>
            <section className="space-y-5">
              <SectionTitle eyebrow="Step 1" title="How we predict the regime"
                description={<>A hidden Markov model reads growth, inflation and financial stress each month and gives the probability of each of four regimes, using only data published by then. Run {run.runId.slice(0, 8)} · {data?.source === 'database' ? 'published run' : 'committed run'}.</>} />
              <Card hover={false}><CardContent className="pt-6"><RegimeConfidence run={run} /></CardContent></Card>
              <div className="grid gap-6 xl:grid-cols-[1.3fr_1fr]">
                <Card hover={false}>
                  <CardHeader><CardTitle>Why {cur.regime}</CardTitle><CardDescription>Today&apos;s inputs against the centre of each regime.</CardDescription></CardHeader>
                  <CardContent><RegimeWhy run={run} /></CardContent>
                </Card>
                <Card hover={false}>
                  <CardHeader><CardTitle>The last 15 years</CardTitle><CardDescription>Most likely regime each month (hover for the probability).</CardDescription></CardHeader>
                  <CardContent className="space-y-5">
                    <RegimeTimeline run={run} />
                    <div className="grid grid-cols-2 gap-3 text-sm">
                      <div className="rounded-lg bg-[#f7f9fc] p-3"><p className="text-xs text-[#63768e]">Average spell</p><p className="font-semibold tabular-nums text-[#172f50]">{num(run.regime.avgDuration.hmm, 1)} months</p></div>
                      <div className="rounded-lg bg-[#f7f9fc] p-3"><p className="text-xs text-[#63768e]">NBER recession months caught</p><p className="font-semibold tabular-nums text-[#172f50]">{pct(run.regime.nber.hmm.recall, 0)}</p></div>
                    </div>
                  </CardContent>
                </Card>
              </div>
              <HowRegimesWork />
              <Card hover={false}>
                <CardHeader><CardTitle>What goes into the model</CardTitle><CardDescription>Every macro indicator behind the regime probabilities, how it is transformed, and which of the model&apos;s three inputs it feeds.</CardDescription></CardHeader>
                <CardContent><ModelInputs run={run} /></CardContent>
              </Card>
            </section>

            <section className="space-y-5">
              <SectionTitle eyebrow="Step 2" title="The optimizer in each regime"
                description="Pick a regime to see which optimizer the research uses there today, why it was chosen, the constraints it runs under, and the ETF portfolio it would hold." />
              <Card hover={false}><CardContent className="pt-6"><OptimizerByRegime run={run} /></CardContent></Card>
            </section>

            {n && (
              <section className="space-y-5">
                <SectionTitle eyebrow="Step 3" title="How the models tested against 80/20"
                  description={<>Nested walk-forward: each January, every choice (the optimizer per regime, the screen variant, the static setting) is re-made from earlier years only, then held for the year. Walk-forward {n.periods.walk_forward[0].slice(0, 4)}–{n.periods.walk_forward[1].slice(0, 4)}; final test {n.periods.final_test[0].slice(0, 4)}–{n.periods.final_test[1].slice(0, 4)}, reported separately.</>} />
                <StrategyGuide />
                <Card hover={false}>
                  <CardHeader><CardTitle>Growth of $1 and the model in use</CardTitle><CardDescription>Monthly, net of trading costs. The strips under the chart show the regime each month and the optimizer the walk-forward had chosen for it.</CardDescription></CardHeader>
                  <CardContent><NestedBacktest n={n} /></CardContent>
                </Card>
                <Card hover={false}>
                  <CardHeader><CardTitle>Today&apos;s screen + regime-aware portfolio</CardTitle><CardDescription>The live version of the model: S&amp;P 500 and large TSX stocks screened for the current regime, then weighted by the optimizer chosen for this regime on screened stocks.</CardDescription></CardHeader>
                  <CardContent>
                    <LivePortfolio n={n} onOptimize={(tickers) => { setHandoff(tickers); setHandoffName('Today\'s screen + regime-aware picks'); setTab('optimizer'); window.scrollTo({ top: 0, behavior: 'smooth' }); }} />
                  </CardContent>
                </Card>
                <div className="space-y-6">
                  <Card hover={false}>
                    <CardHeader><CardTitle>Crisis replays</CardTitle><CardDescription>Out-of-sample strategies through the crisis windows since 2009, against 80/20.</CardDescription></CardHeader>
                    <CardContent><CrisisChart n={n} /></CardContent>
                  </Card>
                  <Card hover={false}>
                    <CardHeader><CardTitle>Choices made each January</CardTitle><CardDescription>Optimizer chosen for each regime from earlier years only, on the screened stocks.</CardDescription></CardHeader>
                    <CardContent className="max-h-[620px] overflow-auto"><ChoicesByYear n={n} /></CardContent>
                  </Card>
                </div>
                <CoverageNote n={n} />
              </section>
            )}

            <section className="space-y-5">
              <SectionTitle eyebrow="Step 4" title="Regime diagnostics and the paper track" />
              <Card hover={false}>
                <CardHeader>
                  <CardTitle>Regime history</CardTitle>
                  <CardDescription>Point-in-time regime probabilities, 2006 to today. Contraction catches {pct(run.regime.nber.hmm.recall, 0)} of NBER recession months.</CardDescription>
                </CardHeader>
                <CardContent className="space-y-4">
                  <ChartLegend items={REGIMES.map((k) => ({ label: k, color: REGIME_COLORS[k] }))} />
                  <ResponsiveContainer width="100%" height={240}>
                    <AreaChart data={history} margin={{ top: 8, right: 16, left: 0, bottom: 0 }}>
                      <CartesianGrid stroke={LAB_COLORS.grid} vertical={false} />
                      <XAxis dataKey="date" tickFormatter={(d: string) => d.slice(0, 4)} minTickGap={40} tick={{ fontSize: 11, fill: LAB_COLORS.inkSecondary }} tickLine={false} />
                      <YAxis domain={[0, 1]} tickFormatter={(v: number) => `${Math.round(v * 100)}%`} tick={{ fontSize: 11, fill: LAB_COLORS.inkSecondary }} axisLine={false} tickLine={false} width={44} />
                      <Tooltip content={<ChartTooltip format={(v: number) => pct(v, 0)} />} />
                      {REGIMES.map((k) => <Area key={k} type="stepAfter" dataKey={k} name={k} stackId="1" stroke="#ffffff" strokeWidth={0.5} fill={REGIME_COLORS[k]} fillOpacity={0.9} isAnimationActive={false} />)}
                    </AreaChart>
                  </ResponsiveContainer>
                  <div className="overflow-x-auto">
                    <table className="w-full">
                      <thead><tr><Th>Month</Th><Th>HMM regime</Th><Th>Rule-based</Th><Th right>Growth</Th><Th right>Inflation</Th><Th right>Stress</Th></tr></thead>
                      <tbody>
                        {recent.map((h: Json) => (
                          <tr key={h.date} className="border-t border-[#eef2f6]"><Td>{h.date.slice(0, 7)}</Td><Td strong>{h.label}</Td><Td>{h.rule}</Td><Td right>{num(h.growth)}</Td><Td right>{num(h.inflation)}</Td><Td right>{num(h.stress)}</Td></tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </CardContent>
              </Card>

              <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                <Stat label="Regimes separate means" value={`${run.regime.significance.meansSignificantHolm} of ${run.regime.significance.series}`} sub="Welch ANOVA, Holm-adjusted 5%" />
                <Stat label="Regimes separate volatility" value={`${run.regime.significance.variancesSignificantHolm} of ${run.regime.significance.series}`} sub="Brown–Forsythe, Holm-adjusted 5%" />
                <Stat label="VaR exceedances" value={`${t.riskModel.exceedances} vs ${num(t.riskModel.expected, 1)}`} sub={`Kupiec p = ${pv(t.riskModel.kupiecP)}`} />
                <Stat label="Factor model fit (equity)" value={pct(t.grs.r2ByClass.equity, 0)} sub={`GRS p = ${pv(t.grs.p)}`} />
              </div>

              {run.screen?.ic && (
                <Card hover={false}>
                  <CardHeader>
                    <CardTitle>ETF regime screen: does signal strength depend on the regime?</CardTitle>
                    <CardDescription>Information coefficient (rank correlation of each signal with next month&apos;s return) across sector, style and country ETFs, by regime.</CardDescription>
                  </CardHeader>
                  <CardContent className="overflow-x-auto">
                    <table className="w-full">
                      <thead><tr><Th>Signal</Th><Th right>All months</Th><Th right>t</Th>{REGIMES.map((r) => <Th key={r} right>{r}</Th>)}<Th right>Differs by regime (p)</Th></tr></thead>
                      <tbody>
                        {(run.screen.ic as Json[]).map((r) => (
                          <tr key={r.signal} className="border-t border-[#eef2f6]">
                            <Td strong>{SIGNAL_NAMES[r.signal] ?? r.signal}</Td><Td right>{num(r.all, 3)}</Td><Td right>{num(r.allT, 1)}</Td>
                            {REGIMES.map((g) => <Td key={g} right>{num(r[g], 3)}</Td>)}<Td right>{pv(r.welchP)}</Td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                    <p className="mt-2 text-xs text-[#63768e]">No signal&apos;s predictive power differs significantly across regimes (Welch test), which is why the stock screen uses fixed, theory-based factor profiles per regime rather than fitted weights.</p>
                  </CardContent>
                </Card>
              )}

              <Card hover={false}>
                <CardHeader><CardTitle>Paper track</CardTitle><CardDescription>The live test: each monthly refresh records the research portfolio, and the next month&apos;s return is filled in once it is complete. The only test nobody has seen in advance.</CardDescription></CardHeader>
                <CardContent className="overflow-x-auto">
                  {data?.paperTrack?.length ? (
                    <table className="w-full">
                      <thead><tr><Th>As of</Th><Th>Regime</Th><Th right>Next month</Th><Th right>80/20 benchmark</Th></tr></thead>
                      <tbody>
                        {data.paperTrack.map((p: Json) => (
                          <tr key={p.id} className="border-t border-[#eef2f6]"><Td>{String(p.asOfDate).slice(0, 10)}</Td><Td strong>{p.regime}</Td><Td right>{p.realizedReturn == null ? 'pending' : pct(p.realizedReturn, 2)}</Td><Td right>{p.benchmarkReturn == null ? '—' : pct(p.benchmarkReturn, 2)}</Td></tr>
                        ))}
                      </tbody>
                    </table>
                  ) : <p className="text-sm text-[#63768e]">The paper track starts when the first run is published to the database.</p>}
                </CardContent>
              </Card>

            </section>
          </TabsContent>

          <TabsContent value="report" className="space-y-6">
            <Card hover={false}>
              <CardHeader>
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <CardTitle>Regime-Aware Portfolio Construction for St George Capital</CardTitle>
                    <CardDescription>Research report by Matthew Braho · run {run.runId} · data through {run.data?.prices_through ?? cur.as_of}. Methodology, formulas, the nested walk-forward, the point-in-time stock screen and every significance test, generated from this run.</CardDescription>
                  </div>
                  <a href="/api/portfolio-lab/report?download=1" className="inline-flex items-center gap-1.5 rounded-lg border border-[#d7e0eb] px-3 py-1.5 text-sm text-[#172f50] hover:bg-[#f7f9fc]"><Download size={14} /> Download PDF</a>
                </div>
              </CardHeader>
              <CardContent>
                {pdfAvailable ? (
                  <iframe title="Research report by Matthew Braho" src="/api/portfolio-lab/report" className="h-[1100px] w-full rounded border border-[#d7e0eb]" />
                ) : pdfAvailable === false ? (
                  <p className="flex items-center gap-2 text-sm text-[#63768e]"><FileText size={16} /> The PDF has not been built yet.</p>
                ) : <p className="text-sm text-[#63768e]">Checking for the report…</p>}
              </CardContent>
            </Card>
          </TabsContent>
        </Tabs>
      </div>
    </StockDetailProvider>
  );
}
