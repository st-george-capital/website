'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { FlaskConical, GitCompare, History, Play, Upload } from 'lucide-react';
import { ToolPageHeader } from '@/components/tool-page-header';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { BetaBadge } from '@/components/portfolio-lab/portfolio-manager-badge';
import {
  DrawdownChart,
  GrowthChart,
  LAB_COLORS,
  PairedBars,
  SingleBars,
  SingleLine,
  divergingFill,
  num,
  pct,
} from '@/components/portfolio-lab/lab-charts';
import { ComparisonView } from '@/components/portfolio-lab/comparison-view';
import { FactorExposureChart } from '@/components/portfolio-lab/factor-exposure-chart';
import { PortfolioHealth } from '@/components/portfolio-lab/portfolio-health';
import { LabOptimizer } from '@/components/portfolio-lab/lab-optimizer';
import { RegimeIdeas } from '@/components/portfolio-lab/regime-ideas';
import { SavedPortfolios } from '@/components/portfolio-lab/saved-portfolios';
import { StockDetailProvider } from '@/components/portfolio-lab/stock-detail-drawer';
import { modelById } from '@/lib/portfolio-lab/models';
import { parsePortfolioCsv, type PortfolioFile } from '@/lib/portfolio-lab/portfolio-csv';
import { HoldingsEditor } from '@/components/portfolio-lab/ticker-inputs';
import { Chip, Notice, Segmented, Stat, TickerCell, TickerLogo, displayTicker } from '@/components/portfolio-lab/ui';
import { PORTFOLIO_TABS_LIST, PORTFOLIO_TABS_TRIGGER } from '@/components/portfolio-lab/ui';
import type { AnalysisResult } from '@/lib/portfolio-lab/analyze';
import type { StressReport } from '@/lib/portfolio-lab/stress';

type Row = { ticker: string; weight: string };

const SAMPLE_BASKET: Row[] = [
  { ticker: 'AAPL', weight: '15' },
  { ticker: 'MSFT', weight: '15' },
  { ticker: 'JPM', weight: '15' },
  { ticker: 'META', weight: '15' },
  { ticker: 'XOM', weight: '10' },
  { ticker: 'JNJ', weight: '10' },
  { ticker: 'NVDA', weight: '10' },
  { ticker: 'RY.TO', weight: '10' },
];

// Portfolio B default: stored ETFs, roughly a 60/20/15/5 mix.
const SAMPLE_B: Row[] = [
  { ticker: 'SPY', weight: '60' },
  { ticker: 'TLT', weight: '20' },
  { ticker: 'EEM', weight: '15' },
  { ticker: 'GLD', weight: '5' },
];

const TIER_LABEL = { actual: 'Actual', proxy: 'Proxy', factor: 'Factor' } as const;

function Th({ children, right }: { children: React.ReactNode; right?: boolean }) {
  return <th className={`py-2 pr-3 text-[11px] font-semibold uppercase tracking-wide text-[#63768e] ${right ? 'text-right' : 'text-left'}`}>{children}</th>;
}
function Td({ children, right, strong }: { children: React.ReactNode; right?: boolean; strong?: boolean }) {
  return <td className={`py-2 pr-3 text-sm tabular-nums ${right ? 'text-right' : ''} ${strong ? 'font-semibold text-[#172f50]' : 'text-[#334155]'}`}>{children}</td>;
}

type ShortMode = 'truncate' | 'reallocate' | 'proxy';
type BadMap = { a: Record<string, string>; b: Record<string, string> };

/** Asks how to treat holdings with much less history than the rest, or says how they were treated. */
function ShortHistoryPrompt({ infos, onChoose }: { infos: (AnalysisResult['meta']['shortHistory'])[]; onChoose: (m: ShortMode) => void }) {
  const list = infos.filter((x): x is NonNullable<typeof x> => !!x);
  if (!list.length) return null;
  const holdings = list.flatMap((i) => i.holdings);
  const mode = list[0].mode;
  const possible = list.map((i) => i.possibleStart).sort()[0];
  const truncated = list.map((i) => i.truncatedStart).sort().reverse()[0];
  const anyProxy = holdings.some((h) => h.proxy);
  if (mode !== 'truncate') {
    return (
      <div className="flex flex-wrap items-center gap-3 rounded-xl border border-[#d7e0eb] bg-[#f7f9fc] px-4 py-3 text-sm text-[#334155]">
        <History size={16} className="text-[#1d5fae]" aria-hidden />
        <span>
          Extended back to <strong>{possible}</strong>: before they listed, {holdings.map((h) => displayTicker(h.ticker)).join(', ')}{' '}
          {mode === 'proxy' ? 'are modelled by their closest-fitting ETF' : 'have their weight spread over the other holdings'}.
        </span>
        <span className="flex-1" />
        <button onClick={() => onChoose(mode === 'proxy' ? 'reallocate' : 'proxy')} disabled={mode === 'reallocate' && !anyProxy} className="text-sm font-medium text-[#1d5fae] hover:underline disabled:opacity-40">
          Use {mode === 'proxy' ? 're-allocation' : 'proxies'} instead
        </button>
        <button onClick={() => onChoose('truncate')} className="text-sm font-medium text-[#1d5fae] hover:underline">Start in {truncated.slice(0, 4)} instead</button>
      </div>
    );
  }
  return (
    <Card hover={false} className="border-amber-200">
      <CardContent className="space-y-4 pt-6">
        <div className="flex items-start gap-3">
          <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-amber-50 text-amber-700"><History size={18} /></span>
          <div>
            <p className="font-semibold text-[#172f50]">Some holdings have a much shorter history</p>
            <p className="text-sm text-[#63768e]">
              The backtest starts on <strong>{truncated}</strong>, when the youngest holding began trading. The rest of the portfolio goes back to <strong>{possible}</strong>. How should the missing years be handled?
            </p>
          </div>
        </div>
        <ul className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
          {holdings.map((h) => (
            <li key={h.ticker} className="flex items-center gap-3 rounded-lg border border-[#eef2f6] bg-white px-3 py-2">
              <TickerLogo ticker={h.ticker} size={30} />
              <span className="min-w-0 text-xs text-[#63768e]">
                <span className="block text-sm font-semibold text-[#172f50]">{displayTicker(h.ticker)} · {pct(h.weight, 0)}</span>
                Data from {h.firstDate}{h.proxy ? ` · closest fund ${h.proxy.label}, R² ${num(h.proxy.r2)}` : ' · no close proxy'}
              </span>
            </li>
          ))}
        </ul>
        <div className="grid gap-3 md:grid-cols-3">
          <button onClick={() => onChoose('reallocate')} className="rounded-xl border border-[#d7e0eb] bg-white p-3.5 text-left hover:border-[#257de0] hover:bg-[#f7fbff]">
            <span className="block text-sm font-semibold text-[#172f50]">Re-allocate until they start</span>
            <span className="mt-0.5 block text-xs text-[#63768e]">Their weight is spread pro rata over the holdings that existed, then moved in when they list.</span>
          </button>
          <button onClick={() => onChoose('proxy')} disabled={!anyProxy} className="rounded-xl border border-[#d7e0eb] bg-white p-3.5 text-left hover:border-[#257de0] hover:bg-[#f7fbff] disabled:cursor-not-allowed disabled:opacity-50">
            <span className="block text-sm font-semibold text-[#172f50]">Use a proxy fund</span>
            <span className="mt-0.5 block text-xs text-[#63768e]">Before listing, each is modelled as its closest-fitting ETF scaled by its beta to it.</span>
          </button>
          <button onClick={() => onChoose('truncate')} className="rounded-xl border border-[#eef2f6] bg-[#f7f9fc] p-3.5 text-left hover:border-[#c7d2df]">
            <span className="block text-sm font-semibold text-[#172f50]">Keep the later start</span>
            <span className="mt-0.5 block text-xs text-[#63768e]">Use only real prices: the results below already start in {truncated.slice(0, 4)}.</span>
          </button>
        </div>
      </CardContent>
    </Card>
  );
}

export default function PortfolioLabPage() {
  const [source, setSource] = useState<'basket' | 'fund'>('basket');
  const [rows, setRows] = useState<Row[]>(SAMPLE_BASKET);
  // Backtests default to the last 12 months; clear the date (or choose "Full history") for the longest window.
  const oneYearAgo = () => {
    const d = new Date();
    d.setFullYear(d.getFullYear() - 1);
    return d.toISOString().slice(0, 10);
  };
  const [start, setStart] = useState(oneYearAgo);
  const [rebalance, setRebalance] = useState<'monthly' | 'quarterly' | 'none'>('monthly');
  const [costBps, setCostBps] = useState('10');
  const [currency, setCurrency] = useState<'USD' | 'CAD'>('USD');
  const [factorModel, setFactorModel] = useState<'auto' | 'equity' | 'multi'>('auto');
  // Comparison: portfolio B against portfolio A (the fund's holdings or a test basket).
  const [compareMode, setCompareMode] = useState<'none' | 'basket' | 'research'>('none');
  const [rowsB, setRowsB] = useState<Row[]>(SAMPLE_B);
  const [nameB, setNameB] = useState('Portfolio B');
  const [comparison, setComparison] = useState<any>(null); // eslint-disable-line @typescript-eslint/no-explicit-any
  const [fundCount, setFundCount] = useState<number | null>(null);
  const [autoRun, setAutoRun] = useState(false);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [bad, setBad] = useState<BadMap>({ a: {}, b: {} });
  const [shortMode, setShortMode] = useState<ShortMode>('truncate');
  const [result, setResult] = useState<AnalysisResult | null>(null);
  const [stress, setStress] = useState<(StressReport & { warnings?: string[] }) | null>(null);
  const [stressError, setStressError] = useState<string | null>(null);
  const [rollingFactor, setRollingFactor] = useState('mktRf');
  const [selectedEvent, setSelectedEvent] = useState<string | null>(null);
  const [handoffNote, setHandoffNote] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const [labTab, setLabTab] = useState('analyze');
  useEffect(() => {
    const t = new URLSearchParams(window.location.search).get('tab');
    if (t === 'optimize' || t === 'saved') setLabTab(t);
  }, []);
  const [savedKey, setSavedKey] = useState(0);

  /** Loads a saved or optimized portfolio into A (analysis) or B (comparison); the Lab holds up to 25. */
  const loadFile = (f: PortfolioFile, slot: 'a' | 'b') => {
    const sorted = [...f.holdings].sort((x, y) => y.weight - x.weight);
    const kept = sorted.slice(0, 25);
    const total = kept.reduce((a, h) => a + h.weight, 0) || 1;
    const rowsNew = kept.map((h) => ({ ticker: displayTicker(h.ticker), weight: ((h.weight / total) * 100).toFixed(2) }));
    const what = `"${f.name}" (${modelById(f.modelId)?.name ?? f.modelId}, as of ${f.asOf})`;
    const trimmed = sorted.length > 25 ? ` Kept the 25 largest of ${sorted.length} holdings (${((kept.reduce((a, h) => a + h.weight, 0)) * 100).toFixed(0)}% of the weight), rescaled.` : '';
    if (slot === 'a') {
      setSource('basket');
      setRows(rowsNew);
      setHandoffNote(`Portfolio A loaded from ${what}.${trimmed} Press Run analysis.`);
    } else {
      setCompareMode('basket');
      setRowsB(rowsNew);
      setNameB(f.name.slice(0, 40));
      setHandoffNote(`Portfolio B loaded from ${what}.${trimmed} Press Run comparison.`);
    }
    setLabTab('analyze');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  // A portfolio sent from the Regime Allocation optimizer ("Backtest in Portfolio Lab") becomes portfolio B.
  useEffect(() => {
    const raw = sessionStorage.getItem('portfolio-lab:handoff');
    if (!raw) return;
    sessionStorage.removeItem('portfolio-lab:handoff');
    try {
      const h = JSON.parse(raw) as { source: string; note: string | null; rows: Row[] };
      if (Array.isArray(h.rows) && h.rows.length) {
        setCompareMode('basket');
        setNameB('Optimizer portfolio');
        setRowsB(h.rows.slice(0, 25).map((r) => ({ ticker: displayTicker(r.ticker), weight: String(r.weight) })));
        setHandoffNote(`Portfolio B loaded from the ${h.source}.${h.note ? ` ${h.note}` : ''} Press Run comparison.`);
      }
    } catch {
      // ignore a malformed hand-off
    }
  }, []);

  // The fund's booked holdings are analysed automatically when there are any.
  useEffect(() => {
    fetch('/api/holdings', { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : []))
      .then((h) => {
        const list = Array.isArray(h) ? h : Array.isArray(h?.holdings) ? h.holdings : [];
        const n = list.filter((x: { assetType?: string }) => x.assetType !== 'Cash').length;
        setFundCount(n);
        if (n > 0) {
          setSource('fund');
          setAutoRun(true);
        }
      })
      .catch(() => setFundCount(0));
  }, []);

  const loadResearchPortfolio = async () => {
    setCompareMode('research');
    try {
      const r = await fetch('/api/portfolio-lab/regime').then((x) => x.json());
      const w = r?.run?.current?.weights as { ticker: string; weight: number }[] | undefined;
      if (!w?.length) throw new Error('No regime model run has been published yet.');
      setRowsB(w.filter((x) => x.weight > 0.0005).slice(0, 25).map((x) => ({ ticker: displayTicker(x.ticker), weight: (x.weight * 100).toFixed(2) })));
      setNameB(`Regime model (${r.run.current.regime})`);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not load the regime model portfolio.');
    }
  };

  // Any portfolio CSV: the reproducible sgc-portfolio format (model and settings in the header) or a plain ticker/weight file.
  const uploadB = async (file: File) => {
    try {
      loadFile(parsePortfolioCsv(await file.text(), file.name.replace(/\.csv$/i, '')), 'b');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not read that CSV.');
    }
  };

  const holdingsOf = (list: Row[]) => list.filter((r) => r.ticker.trim()).map((r) => ({ ticker: r.ticker, weight: parseFloat(r.weight) || 0 }));

  const readBad = (j: { badTickers?: { ticker: string; reason: string; portfolio?: 'a' | 'b' }[] }, side: 'a' | 'b' = 'a'): BadMap => {
    const next: BadMap = { a: {}, b: {} };
    for (const t of j.badTickers ?? []) next[t.portfolio ?? side][displayTicker(t.ticker)] = t.reason;
    return next;
  };

  const run = async (overrides: Partial<{ currency: 'USD' | 'CAD'; shortHistory: ShortMode }> = {}) => {
    setRunning(true);
    setError(null);
    setStressError(null);
    setBad({ a: {}, b: {} });
    const shortHistory = overrides.shortHistory ?? shortMode;
    const shared = { start: start || undefined, rebalance, costBps: parseFloat(costBps) || 0, currency: overrides.currency ?? currency, factorModel, shortHistory };
    if (compareMode !== 'none') {
      try {
        const a = source === 'basket' ? { source: 'basket', holdings: holdingsOf(rows) } : { source: 'fund' };
        const holdingsB = holdingsOf(rowsB);
        if (!holdingsB.length) throw new Error('Portfolio B needs at least one holding.');
        const res = await fetch('/api/portfolio-lab/compare', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ a, b: { source: 'basket', holdings: holdingsB }, shared }),
        });
        const j = await res.json();
        if (res.status === 422) setBad(readBad(j));
        if (!res.ok) throw new Error(j.error || 'The comparison failed.');
        setComparison(j);
        setResult(null);
      } catch (e) {
        setError(e instanceof Error ? e.message : 'Something went wrong.');
      } finally {
        setRunning(false);
      }
      return;
    }
    setComparison(null);
    const body = { source, holdings: source === 'basket' ? holdingsOf(rows) : undefined, ...shared };
    const post = (url: string) => fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    try {
      const [a, s] = await Promise.all([post('/api/portfolio-lab/analyze'), post('/api/portfolio-lab/stress')]);
      const aj = await a.json();
      if (a.status === 422) setBad(readBad(aj));
      if (!a.ok) throw new Error(aj.error || 'The analysis failed.');
      setResult(aj);
      const sj = await s.json();
      if (s.ok) {
        setStress(sj);
        setSelectedEvent((prev) => prev ?? sj.events.find((e: { available: boolean }) => e.available)?.key ?? null);
      } else {
        setStress(null);
        setStressError(sj.error || 'The stress test failed.');
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Something went wrong.');
    } finally {
      setRunning(false);
    }
  };

  const switchCurrency = (c: 'USD' | 'CAD') => {
    setCurrency(c);
    if (result || comparison) void run({ currency: c });
  };
  const chooseShort = (m: ShortMode) => {
    setShortMode(m);
    void run({ shortHistory: m });
  };

  useEffect(() => {
    if (!autoRun) return;
    setAutoRun(false);
    void run();
  }, [autoRun]); // eslint-disable-line react-hooks/exhaustive-deps

  const benchLabel = 'S&P 500 (SPY)';
  const factorRows = useMemo(() => {
    const f = result?.factors;
    if (!f?.portfolio || !f.benchmark) return [];
    return f.portfolio.loadings.map((l, i) => {
      const s = f.tiltScale?.[l.factor];
      const bench = f.benchmark!.loadings[i].beta;
      return { label: l.label, portfolio: l.beta, benchmark: bench, t: l.tStat, p: l.pValue, z: s && s > 1e-9 ? (l.beta - bench) / s : null };
    });
  }, [result]);
  const rollingData = useMemo(
    () => (result?.factors.rolling ?? []).map((r) => ({ date: r.date, value: r.betas[rollingFactor as keyof typeof r.betas] ?? null })),
    [result, rollingFactor]
  );
  const event = stress?.events.find((e) => e.key === selectedEvent) ?? null;
  const labelA = source === 'fund' ? 'Fund holdings' : 'Test basket';

  return (
    <StockDetailProvider>
    <div className="space-y-6">
      <ToolPageHeader
        category="Portfolio construction"
        title="Portfolio Lab"
        badge={<BetaBadge />}
        description="Backtest, optimize and compare portfolios: risk, factor exposures and crisis replays against the 80/20 benchmark and the S&P 500. Nothing here is booked."
      />

      <Tabs value={labTab} onValueChange={setLabTab}>
        <TabsList className={PORTFOLIO_TABS_LIST}>
          <TabsTrigger className={PORTFOLIO_TABS_TRIGGER} value="analyze">Analyze &amp; compare</TabsTrigger>
          <TabsTrigger className={PORTFOLIO_TABS_TRIGGER} value="optimize">Optimizer</TabsTrigger>
          <TabsTrigger className={PORTFOLIO_TABS_TRIGGER} value="saved">Saved portfolios</TabsTrigger>
        </TabsList>
        <TabsContent value="optimize" className="space-y-6">
          <LabOptimizer onCompare={(f) => loadFile(f, 'b')} onAnalyze={(f) => loadFile(f, 'a')} onSaved={() => setSavedKey((k) => k + 1)} />
        </TabsContent>
        <TabsContent value="saved" className="space-y-6">
          <SavedPortfolios onUse={loadFile} refreshKey={savedKey} />
        </TabsContent>
        <TabsContent value="analyze" className="space-y-6">

      <Card hover={false}>
        <CardContent className="space-y-6 pt-6">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <p className="text-[11px] font-semibold uppercase tracking-[0.08em] text-[#257de0]">Portfolio A</p>
              <p className="text-base font-semibold text-[#172f50]">{source === 'fund' ? "The fund's booked holdings" : 'Test basket'}</p>
            </div>
            <Segmented label="Portfolio source" value={source} onChange={setSource} options={[['basket', 'Test basket'], ['fund', 'Fund holdings']] as const} />
          </div>

          {source === 'basket' && (
            <>
              <HoldingsEditor rows={rows} onChange={setRows} errors={bad.a} label="Portfolio A holdings" />
              <RegimeIdeas held={rows.map((r) => r.ticker)} onAdd={(list) => setRows((prev) => {
                const have = new Set(prev.map((r) => displayTicker(r.ticker)));
                const fresh = list.filter((t) => !have.has(displayTicker(t))).slice(0, Math.max(0, 25 - prev.length));
                const total = prev.reduce((a, r) => a + (parseFloat(r.weight) || 0), 0);
                const w = prev.length ? (total / prev.length).toFixed(1) : '10';
                return [...prev, ...fresh.map((ticker) => ({ ticker, weight: w }))];
              })} />
              <div className="flex gap-2">
                <button onClick={() => setRows(SAMPLE_BASKET)} className="text-xs font-medium text-[#1d5fae] hover:underline">Load the sample basket</button>
              </div>
            </>
          )}
          {source === 'fund' && fundCount === 0 && (
            <Notice>The fund has no booked holdings yet. Once trades are booked on the Holdings page, this page analyses them automatically when it opens. Use a test basket until then.</Notice>
          )}
          {source === 'fund' && Object.keys(bad.a).length > 0 && (
            <Notice tone="error" title="Some fund holdings have no usable prices">{Object.entries(bad.a).map(([t, r]) => <p key={t}>{t}: {r}</p>)}</Notice>
          )}

          <div className="space-y-4 rounded-xl border border-[#eef2f6] bg-[#fbfcfe] p-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <span className="flex items-center gap-2 text-sm font-semibold text-[#172f50]"><GitCompare size={16} /> Compare with</span>
              <Segmented label="Comparison portfolio" value={compareMode}
                onChange={(m) => (m === 'research' ? void loadResearchPortfolio() : setCompareMode(m))}
                options={[['none', 'Nothing'], ['basket', 'Another portfolio'], ['research', 'Regime model portfolio']] as const} />
            </div>
            {compareMode !== 'none' && (
              <div className="space-y-3">
                <div className="flex flex-wrap items-end gap-3">
                  <label className="block min-w-[220px] flex-1 text-xs font-medium text-[#63768e]">
                    Name of portfolio B
                    <input value={nameB} onChange={(e) => setNameB(e.target.value.slice(0, 40))} className="mt-1 w-full rounded-lg border border-[#d7e0eb] bg-white px-3 py-1.5 text-sm outline-none focus:border-[#257de0]" />
                  </label>
                  <input ref={fileRef} type="file" accept=".csv,text/csv" className="sr-only" aria-label="Upload portfolio B CSV" onChange={(e) => { const f = e.target.files?.[0]; if (f) void uploadB(f); e.target.value = ''; }} />
                  <Button variant="outline" size="sm" onClick={() => fileRef.current?.click()}><Upload size={14} className="mr-1.5" /> Upload CSV</Button>
                </div>
                <HoldingsEditor rows={rowsB} onChange={setRowsB} errors={bad.b} label="Portfolio B holdings" />
                <p className="text-xs text-[#63768e]">
                  Both portfolios are backtested from the same start date, scored on the same factor model and replayed through the same crises, next to the S&amp;P 500. Nothing is saved or booked.
                </p>
              </div>
            )}
          </div>
          {handoffNote && <p className="text-xs text-[#214a79]">{handoffNote}</p>}

          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-[1fr_auto_120px_1fr_auto]">
            <label className="block text-xs font-medium text-[#63768e]">
              <span className="flex items-center justify-between gap-2">Start date
                <span className="flex gap-2">
                  <button type="button" onClick={() => setStart(oneYearAgo())} className={`text-[11px] font-medium hover:underline ${start === oneYearAgo() ? 'text-[#172f50]' : 'text-[#1d5fae]'}`}>1 year</button>
                  <button type="button" onClick={() => setStart('')} className={`text-[11px] font-medium hover:underline ${start === '' ? 'text-[#172f50]' : 'text-[#1d5fae]'}`}>Full history</button>
                </span>
              </span>
              <input type="date" value={start} onChange={(e) => setStart(e.target.value)} className="mt-1 w-full rounded-lg border border-[#d7e0eb] px-3 py-1.5 text-sm" />
            </label>
            <div className="text-xs font-medium text-[#63768e]">
              Rebalance
              <div className="mt-1"><Segmented size="sm" label="Rebalance" value={rebalance} onChange={setRebalance} options={[['monthly', 'Monthly'], ['quarterly', 'Quarterly'], ['none', 'Buy & hold']] as const} /></div>
            </div>
            <label className="block text-xs font-medium text-[#63768e]">
              Cost (bps)
              <input type="number" min="0" max="200" value={costBps} onChange={(e) => setCostBps(e.target.value)} className="mt-1 w-full rounded-lg border border-[#d7e0eb] px-3 py-1.5 text-sm tabular-nums" />
            </label>
            <label className="block text-xs font-medium text-[#63768e]">
              Factor model
              <select value={factorModel} onChange={(e) => setFactorModel(e.target.value as typeof factorModel)} className="mt-1 w-full rounded-lg border border-[#d7e0eb] bg-white px-3 py-1.5 text-sm">
                <option value="auto">Auto: by asset class</option>
                <option value="equity">Equity: FF5 + momentum</option>
                <option value="multi">Multi-asset: + duration, credit</option>
              </select>
            </label>
            <div className="text-xs font-medium text-[#63768e]">
              Currency
              <div className="mt-1"><Segmented size="sm" label="Base currency" value={currency} onChange={switchCurrency} options={[['USD', 'USD'], ['CAD', 'CAD']] as const} /></div>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-3 border-t border-[#eef2f6] pt-4">
            <Button onClick={() => run()} disabled={running}>
              <Play size={14} className="mr-1.5" /> {running ? 'Running…' : compareMode === 'none' ? 'Run analysis' : 'Run comparison'}
            </Button>
            {running && <span className="text-xs text-[#63768e]">New tickers are downloaded on first use; this can take up to a minute.</span>}
          </div>
          {error && <Notice tone="error">{error}{(Object.keys(bad.a).length > 0 || Object.keys(bad.b).length > 0) && source === 'basket' ? ' Use the search under each highlighted holding to pick a replacement.' : ''}</Notice>}
        </CardContent>
      </Card>

      {comparison && (
        <>
          <ShortHistoryPrompt infos={[comparison.a.analysis.meta.shortHistory, comparison.b.analysis.meta.shortHistory]} onChoose={chooseShort} />
          <ComparisonView result={comparison} nameA={labelA} nameB={nameB.trim() || 'Portfolio B'} />
        </>
      )}

      {result && (
        <>
          <div className="flex flex-wrap items-center gap-2 text-xs text-[#63768e]">
            <Chip>{result.meta.start} → {result.meta.end}</Chip>
            <Chip>{result.meta.base}</Chip>
            <Chip>rebalanced {result.meta.rebalance === 'none' ? 'never' : result.meta.rebalance}</Chip>
            <Chip>{result.meta.costBps} bps per unit traded</Chip>
            {result.meta.limitingTicker && !result.meta.shortHistory && <span>History starts when {displayTicker(result.meta.limitingTicker)} began trading.</span>}
          </div>
          <ShortHistoryPrompt infos={[result.meta.shortHistory]} onChoose={chooseShort} />
          {result.meta.warnings.length > 0 && (
            <Notice tone="warn">{result.meta.warnings.map((w) => <p key={w}>{w}</p>)}</Notice>
          )}

          <Tabs defaultValue="overview">
            <TabsList className={PORTFOLIO_TABS_LIST}>
              <TabsTrigger className={PORTFOLIO_TABS_TRIGGER} value="overview">Overview</TabsTrigger>
              <TabsTrigger className={PORTFOLIO_TABS_TRIGGER} value="performance">Performance</TabsTrigger>
              <TabsTrigger className={PORTFOLIO_TABS_TRIGGER} value="risk">Risk</TabsTrigger>
              <TabsTrigger className={PORTFOLIO_TABS_TRIGGER} value="factors">Factor exposures</TabsTrigger>
              <TabsTrigger className={PORTFOLIO_TABS_TRIGGER} value="stress">Stress tests</TabsTrigger>
              <TabsTrigger className={PORTFOLIO_TABS_TRIGGER} value="allocation">Allocation</TabsTrigger>
            </TabsList>

            <TabsContent value="overview" className="space-y-6">
              <PortfolioHealth result={result} stress={stress} label={source === 'fund' ? 'Fund' : 'Portfolio'} />
            </TabsContent>

            <TabsContent value="performance" className="space-y-6">
              <Card hover={false}>
                <CardHeader>
                  <CardTitle>Growth of $1</CardTitle>
                  <CardDescription>Total return in {result.meta.base}, log scale.</CardDescription>
                </CardHeader>
                <CardContent><GrowthChart data={result.curves} benchmarkLabel={benchLabel} /></CardContent>
              </Card>
              <Card hover={false}>
                <CardHeader><CardTitle>Drawdown</CardTitle><CardDescription>Fall from the previous high.</CardDescription></CardHeader>
                <CardContent><DrawdownChart data={result.curves} benchmarkLabel={benchLabel} /></CardContent>
              </Card>
              <Card hover={false}>
                <CardHeader><CardTitle>Calendar-year returns</CardTitle><CardDescription>First and last years are partial.</CardDescription></CardHeader>
                <CardContent className="space-y-4">
                  <PairedBars data={result.annual} categoryKey="year" aKey="portfolio" bKey="benchmark" aLabel="Portfolio" bLabel={benchLabel} />
                  <div className="overflow-x-auto">
                    <table className="w-full">
                      <thead><tr className="border-b border-[#d7e0eb]"><Th>Year</Th><Th right>Portfolio</Th><Th right>{benchLabel}</Th><Th right>Difference</Th></tr></thead>
                      <tbody>
                        {result.annual.map((y) => (
                          <tr key={y.year} className="border-b border-[#eef2f6]"><Td>{y.year}</Td><Td right>{pct(y.portfolio)}</Td><Td right>{pct(y.benchmark)}</Td><Td right strong>{pct(y.portfolio - y.benchmark)}</Td></tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </CardContent>
              </Card>
            </TabsContent>

            <TabsContent value="risk" className="space-y-6">
              <Card hover={false}>
                <CardHeader><CardTitle>Risk and return</CardTitle><CardDescription>Ratios use daily returns in excess of the T-bill rate. VaR and CVaR are historical, 95%.</CardDescription></CardHeader>
                <CardContent className="overflow-x-auto">
                  <table className="w-full">
                    <thead><tr className="border-b border-[#d7e0eb]"><Th>Metric</Th><Th right>Portfolio</Th><Th right>{benchLabel}</Th></tr></thead>
                    <tbody>
                      {([
                        ['Total return', pct(result.metrics.portfolio.totalReturn), pct(result.metrics.benchmark.totalReturn)],
                        ['CAGR', pct(result.metrics.portfolio.cagr), pct(result.metrics.benchmark.cagr)],
                        ['Annual volatility', pct(result.metrics.portfolio.annualVolatility), pct(result.metrics.benchmark.annualVolatility)],
                        ['Sharpe ratio', num(result.metrics.portfolio.sharpe), num(result.metrics.benchmark.sharpe)],
                        ['Sortino ratio', num(result.metrics.portfolio.sortino), num(result.metrics.benchmark.sortino)],
                        ['Calmar ratio', num(result.metrics.portfolio.calmar), num(result.metrics.benchmark.calmar)],
                        ['Max drawdown', pct(result.metrics.portfolio.drawdown.maxDrawdown), pct(result.metrics.benchmark.drawdown.maxDrawdown)],
                        ['Max drawdown peak → trough', `${result.metrics.portfolio.drawdown.peakDate ?? '—'} → ${result.metrics.portfolio.drawdown.troughDate ?? '—'}`, `${result.metrics.benchmark.drawdown.peakDate ?? '—'} → ${result.metrics.benchmark.drawdown.troughDate ?? '—'}`],
                        ['Recovered on', result.metrics.portfolio.drawdown.recoveryDate ?? 'Not yet', result.metrics.benchmark.drawdown.recoveryDate ?? 'Not yet'],
                        ['Longest time under water (days)', String(result.metrics.portfolio.drawdown.longestDrawdownDays), String(result.metrics.benchmark.drawdown.longestDrawdownDays)],
                        ['1-day VaR 95%', pct(result.metrics.portfolio.var95Daily, 2), pct(result.metrics.benchmark.var95Daily, 2)],
                        ['1-day CVaR 95%', pct(result.metrics.portfolio.cvar95Daily, 2), pct(result.metrics.benchmark.cvar95Daily, 2)],
                        ['1-month VaR 95%', pct(result.metrics.portfolio.var95Monthly), pct(result.metrics.benchmark.var95Monthly)],
                        ['1-month CVaR 95%', pct(result.metrics.portfolio.cvar95Monthly), pct(result.metrics.benchmark.cvar95Monthly)],
                        ['Skew / excess kurtosis', `${num(result.metrics.portfolio.skew)} / ${num(result.metrics.portfolio.excessKurtosis)}`, `${num(result.metrics.benchmark.skew)} / ${num(result.metrics.benchmark.excessKurtosis)}`],
                        ['Positive months', pct(result.metrics.portfolio.positiveMonths, 0), pct(result.metrics.benchmark.positiveMonths, 0)],
                      ] as const).map(([label, a, b]) => (
                        <tr key={label} className="border-b border-[#eef2f6]"><Td>{label}</Td><Td right strong>{a}</Td><Td right>{b}</Td></tr>
                      ))}
                    </tbody>
                  </table>
                </CardContent>
              </Card>
              <Card hover={false}>
                <CardHeader><CardTitle>Relative to the S&amp;P 500</CardTitle></CardHeader>
                <CardContent className="grid gap-3 sm:grid-cols-3 lg:grid-cols-5">
                  <Stat label="Beta" value={num(result.metrics.relative.beta)} />
                  <Stat label="Alpha (annual)" value={pct(result.metrics.relative.alphaAnnual)} />
                  <Stat label="Tracking error" value={pct(result.metrics.relative.trackingError)} />
                  <Stat label="Information ratio" value={num(result.metrics.relative.informationRatio)} />
                  <Stat label="Correlation" value={num(result.metrics.relative.correlation)} />
                  <Stat label="Up capture" value={num(result.metrics.relative.upCapture)} />
                  <Stat label="Down capture" value={num(result.metrics.relative.downCapture)} />
                  <Stat label="Months beating S&P" value={pct(result.metrics.relative.monthlyHitRate, 0)} />
                  <Stat label="Active return / yr" value={pct(result.metrics.relative.activeReturnAnnual)} />
                  <Stat label="Trading costs paid" value={pct(result.metrics.totalCost, 2)} sub="sum over all rebalances" />
                </CardContent>
              </Card>
              <div className="grid gap-6 lg:grid-cols-3">
                {([['beta', `Rolling ${result.meta.rollingLabel} beta`, 1, (v: number) => num(v)], ['volatility', `Rolling ${result.meta.rollingLabel} volatility`, undefined, (v: number) => pct(v, 0)], ['sharpe', `Rolling ${result.meta.rollingLabel} Sharpe`, 0, (v: number) => num(v, 1)]] as const).map(([key, title, ref, fmt]) => (
                  <Card key={key} hover={false}>
                    <CardHeader><CardTitle className="text-base">{title}</CardTitle></CardHeader>
                    <CardContent><SingleLine data={result.rolling as unknown as Record<string, unknown>[]} dataKey={key} name={title} format={fmt} reference={ref} /></CardContent>
                  </Card>
                ))}
              </div>
            </TabsContent>

            <TabsContent value="factors" className="space-y-6">
              {result.factors.note && <p className="rounded-md border border-[#d7e0eb] bg-[#f7f9fc] px-3 py-2 text-xs text-[#63768e]">{result.factors.note}</p>}
              {result.factors.portfolio ? (
                <>
                  <Card hover={false}>
                    <CardHeader>
                      <CardTitle>Factor loadings vs the S&amp;P 500</CardTitle>
                      <CardDescription>
                        Daily excess returns regressed on Fama-French factors ({result.factors.window?.start} to {result.factors.window?.end}, {result.factors.window?.nObs} days, USD). Newey-West t-stats; |t| above 2 is significant at about 5%.
                      </CardDescription>
                    </CardHeader>
                    <CardContent className="space-y-4">
                      <FactorExposureChart
                        factors={result.factors.portfolio.loadings.map((l) => l.factor)}
                        labels={Object.fromEntries(result.factors.portfolio.loadings.map((l) => [l.factor, l.label]))}
                        portfolios={[{ name: 'Portfolio', loadings: Object.fromEntries(result.factors.portfolio.loadings.map((l) => [l.factor, l.beta])) }]}
                        benchmark={{ name: benchLabel, loadings: Object.fromEntries((result.factors.benchmark?.loadings ?? []).map((l) => [l.factor, l.beta])) }}
                        scale={result.factors.tiltScale}
                        hideTable
                      />
                      <div className="overflow-x-auto">
                        <table className="w-full">
                          <thead><tr className="border-b border-[#d7e0eb]"><Th>Factor</Th><Th right>Portfolio loading</Th><Th right>t-stat</Th><Th right>p-value</Th><Th right>{benchLabel} loading</Th><Th right>Active tilt</Th><Th right>Tilt z</Th></tr></thead>
                          <tbody>
                            {factorRows.map((r) => (
                              <tr key={r.label} className="border-b border-[#eef2f6]">
                                <Td>{r.label}</Td><Td right strong>{num(r.portfolio)}</Td><Td right>{num(r.t, 1)}</Td><Td right>{r.p < 0.001 ? '<0.001' : num(r.p, 3)}</Td><Td right>{num(r.benchmark)}</Td><Td right>{num(r.portfolio - r.benchmark)}</Td>
                                <Td right>{r.z === null ? '—' : `${r.z >= 0 ? '+' : ''}${num(r.z, 1)}σ`}</Td>
                              </tr>
                            ))}
                            <tr className="border-b border-[#eef2f6]"><Td>Alpha (annual)</Td><Td right strong>{pct(result.factors.portfolio.alphaAnnual)}</Td><Td right>{num(result.factors.portfolio.alphaT, 1)}</Td><Td right>—</Td><Td right>{pct(result.factors.benchmark?.alphaAnnual)}</Td><Td right>—</Td><Td right>—</Td></tr>
                            <tr><Td>R² / residual volatility</Td><Td right strong>{num(result.factors.portfolio.r2, 3)}</Td><Td right>{pct(result.factors.portfolio.residualVolAnnual)}</Td><Td right>—</Td><Td right>{num(result.factors.benchmark?.r2, 3)}</Td><Td right>—</Td><Td right>—</Td></tr>
                          </tbody>
                        </table>
                      </div>
                    </CardContent>
                  </Card>

                  <div className="grid gap-6 lg:grid-cols-2">
                    <Card hover={false}>
                      <CardHeader><CardTitle>Where the risk comes from</CardTitle><CardDescription>Share of portfolio variance by factor (Euler decomposition). Negative shares are hedges.</CardDescription></CardHeader>
                      <CardContent><SingleBars data={result.factors.riskDecomposition as unknown as Record<string, unknown>[]} labelKey="label" valueKey="share" name="Share of variance" /></CardContent>
                    </Card>
                    <Card hover={false}>
                      <CardHeader><CardTitle>Return attribution</CardTitle><CardDescription>Annualised return explained by each factor (β × average factor return) over the same window.</CardDescription></CardHeader>
                      <CardContent><SingleBars data={result.factors.attribution as unknown as Record<string, unknown>[]} labelKey="label" valueKey="contribution" name="Contribution per year" /></CardContent>
                    </Card>
                  </div>

                  <Card hover={false}>
                    <CardHeader><CardTitle>Loadings by holding</CardTitle><CardDescription>Blue is a positive loading, red a negative one; deeper colour means larger.</CardDescription></CardHeader>
                    <CardContent className="overflow-x-auto">
                      <table className="w-full border-separate border-spacing-[2px]">
                        <thead>
                          <tr><Th>Holding</Th>{result.factors.portfolio.loadings.map((l) => <Th key={l.factor} right>{l.label.replace(/ \(.+\)/, '')}</Th>)}<Th right>R²</Th></tr>
                        </thead>
                        <tbody>
                          {result.factors.holdings.map((h) => (
                            <tr key={h.ticker}>
                              <td className="py-1.5 pr-3"><TickerCell ticker={h.ticker} size={24} /></td>
                              {h.fit ? h.fit.loadings.map((l) => (
                                <td key={l.factor} className="rounded px-2 py-1.5 text-right text-sm tabular-nums text-[#191919]" style={{ background: divergingFill(l.beta, l.factor === 'mktRf' ? 2 : 1) }} title={`t = ${num(l.tStat, 1)}`}>
                                  {num(l.beta)}
                                </td>
                              )) : <td colSpan={result.factors.portfolio!.loadings.length} className="text-sm text-[#63768e]">Not enough history</td>}
                              <Td right>{num(h.fit?.r2, 2)}</Td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </CardContent>
                  </Card>

                  <Card hover={false}>
                    <CardHeader>
                      <div className="flex flex-wrap items-center justify-between gap-3">
                        <div><CardTitle>Rolling {result.meta.rollingLabel} exposure</CardTitle><CardDescription>How the tilt has changed over time.</CardDescription></div>
                        <select aria-label="Factor" value={rollingFactor} onChange={(e) => setRollingFactor(e.target.value)} className="rounded-md border border-gray-300 px-3 py-1.5 text-sm">
                          {result.factors.portfolio.loadings.map((l) => <option key={l.factor} value={l.factor}>{l.label}</option>)}
                        </select>
                      </div>
                    </CardHeader>
                    <CardContent><SingleLine data={rollingData} dataKey="value" name="Loading" reference={rollingFactor === 'mktRf' ? 1 : 0} /></CardContent>
                  </Card>
                </>
              ) : (
                !result.factors.note && <p className="text-sm text-[#63768e]">Factor exposures are not available for this portfolio.</p>
              )}
            </TabsContent>

            <TabsContent value="stress" className="space-y-6">
              {stressError && <p className="text-sm text-red-700">{stressError}</p>}
              {stress && (
                <>
                  <Card hover={false}>
                    <CardHeader>
                      <CardTitle>Historical crises vs the S&amp;P 500</CardTitle>
                      <CardDescription>
                        Weights held from the start of each window, in {stress.base}. Holdings that did not exist yet are rebuilt from the ETF they track most closely (Proxy) or from Fama-French factors (Factor), whichever fits their own history better.
                      </CardDescription>
                    </CardHeader>
                    <CardContent className="space-y-4">
                      <PairedBars
                        data={stress.events.filter((e) => e.available).map((e) => ({ label: e.label, portfolio: e.portfolioReturn, benchmark: e.benchmarkReturn }))}
                        categoryKey="label" aKey="portfolio" bKey="benchmark" aLabel="Portfolio" bLabel={benchLabel} horizontal
                      />
                      <div className="overflow-x-auto">
                        <table className="w-full">
                          <thead><tr className="border-b border-[#d7e0eb]"><Th>Event</Th><Th>Window</Th><Th right>Portfolio</Th><Th right>S&amp;P 500</Th><Th right>Relative</Th><Th right>Max drawdown</Th><Th right>Recovery (days)</Th><Th right>Reconstructed</Th></tr></thead>
                          <tbody>
                            {stress.events.map((e) => (
                              <tr key={e.key} onClick={() => e.available && setSelectedEvent(e.key)} className={`cursor-pointer border-b border-[#eef2f6] ${selectedEvent === e.key ? 'bg-[#f2f7fd]' : 'hover:bg-[#f7f9fc]'}`}>
                                <Td strong>{e.label}{e.kind === 'rally' && <span className="ml-1 text-xs font-normal text-[#63768e]">(rally)</span>}</Td>
                                <td className="whitespace-nowrap py-2 pr-3 text-xs tabular-nums text-[#63768e]">{e.start} → {e.end}</td>
                                <Td right strong>{pct(e.portfolioReturn)}</Td>
                                <Td right>{pct(e.benchmarkReturn)}</Td>
                                <Td right>{pct(e.relativeReturn)}</Td>
                                <Td right>{pct(e.portfolioMaxDrawdown)}</Td>
                                <Td right>{e.kind === 'rally' ? '—' : e.portfolioRecoveryDays === null ? '> 3 yrs' : e.portfolioRecoveryDays}</Td>
                                <Td right>{e.available ? pct(e.coverage.proxy + e.coverage.factor, 0) : e.reason}</Td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </CardContent>
                  </Card>

                  {event && event.available && (
                    <Card hover={false}>
                      <CardHeader>
                        <CardTitle>{event.label}</CardTitle>
                        <CardDescription>
                          {event.description} {event.kind === 'rally' ? 'The chart covers the window.' : 'The chart continues up to three years after the window to show the recovery.'}
                        </CardDescription>
                      </CardHeader>
                      <CardContent className="grid gap-6 lg:grid-cols-[2fr_1fr]">
                        <GrowthChart data={event.path} benchmarkLabel={benchLabel} />
                        <table className="w-full self-start">
                          <thead><tr className="border-b border-[#d7e0eb]"><Th>Holding</Th><Th right>Weight</Th><Th>Source</Th><Th right>Return</Th></tr></thead>
                          <tbody>
                            {event.holdings.map((h) => (
                              <tr key={h.ticker} className="border-b border-[#eef2f6]">
                                <td className="py-2 pr-3"><TickerCell ticker={h.ticker} size={24} /></td><Td right>{pct(h.weight, 0)}</Td>
                                <Td>{TIER_LABEL[h.tier]}{h.via ? ` · ${h.via}` : ''}</Td>
                                <Td right>{pct(h.windowReturn)}</Td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </CardContent>
                    </Card>
                  )}

                  <Card hover={false}>
                    <CardHeader><CardTitle>Hypothetical shocks</CardTitle><CardDescription>{stress.shockNote}</CardDescription></CardHeader>
                    <CardContent className="overflow-x-auto">
                      <table className="w-full">
                        <thead><tr className="border-b border-[#d7e0eb]"><Th>Scenario</Th><Th right>Portfolio</Th><Th right>S&amp;P 500</Th><Th right>Portfolio, direct only</Th><Th>What it assumes</Th></tr></thead>
                        <tbody>
                          {stress.shocks.map((s) => (
                            <tr key={s.key} className="border-b border-[#eef2f6]">
                              <Td strong>{s.label}</Td><Td right strong>{pct(s.portfolioImpact)}</Td><Td right>{pct(s.benchmarkImpact)}</Td><Td right>{pct(s.portfolioDirect)}</Td>
                              <td className="py-2 pr-3 text-xs text-[#63768e]">{s.description}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </CardContent>
                  </Card>
                </>
              )}
            </TabsContent>

            <TabsContent value="allocation" className="space-y-6">
              <div className="grid gap-6 lg:grid-cols-2">
                <Card hover={false}>
                  <CardHeader><CardTitle>By sector or market</CardTitle><CardDescription>Recorded sector for fund holdings; otherwise the ETF each holding tracks most closely.</CardDescription></CardHeader>
                  <CardContent>
                    <SingleBars data={Object.entries(result.allocation.byGroup).sort((a, b) => b[1] - a[1]).map(([label, weight]) => ({ label, weight }))} labelKey="label" valueKey="weight" name="Weight" />
                  </CardContent>
                </Card>
                <Card hover={false}>
                  <CardHeader><CardTitle>By currency</CardTitle></CardHeader>
                  <CardContent>
                    <SingleBars data={Object.entries(result.allocation.byCurrency).map(([label, weight]) => ({ label, weight }))} labelKey="label" valueKey="weight" name="Weight" />
                  </CardContent>
                </Card>
              </div>
              <Card hover={false}>
                <CardHeader><CardTitle>Holdings</CardTitle></CardHeader>
                <CardContent className="overflow-x-auto">
                  <table className="w-full">
                    <thead><tr className="border-b border-[#d7e0eb]"><Th>Ticker</Th><Th right>Weight</Th><Th>Currency</Th><Th>Sector / market</Th><Th right>Fit R²</Th></tr></thead>
                    <tbody>
                      {result.allocation.holdings.map((h) => (
                        <tr key={h.ticker} className="border-b border-[#eef2f6]">
                          <td className="py-2 pr-3"><TickerCell ticker={h.ticker} size={26} /></td><Td right>{pct(h.weight)}</Td><Td>{h.currency}</Td>
                          <Td>{h.group}{h.groupSource === 'statistical' && <span className="ml-1 text-xs text-[#63768e]">(statistical)</span>}</Td>
                          <Td right>{num(h.fitR2)}</Td>
                        </tr>
                      ))}
                      {result.meta.cashWeight > 0 && <tr><Td strong>Cash</Td><Td right>{pct(result.meta.cashWeight)}</Td><Td>USD</Td><Td>Cash</Td><Td right>—</Td></tr>}
                    </tbody>
                  </table>
                </CardContent>
              </Card>
            </TabsContent>
          </Tabs>
        </>
      )}

      {!result && !comparison && !running && (
        <p className="flex items-center gap-2 text-sm text-[#63768e]">
          <FlaskConical size={16} style={{ color: LAB_COLORS.portfolio }} /> Run the sample basket to see the Lab. Nothing here books trades or changes fund holdings.
        </p>
      )}
        </TabsContent>
      </Tabs>
    </div>
    </StockDetailProvider>
  );
}
