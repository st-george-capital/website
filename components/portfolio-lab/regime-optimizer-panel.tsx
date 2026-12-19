'use client';

import { useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { Download, FlaskConical, Play, Save, Upload } from 'lucide-react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { SingleBars, num, pct } from '@/components/portfolio-lab/lab-charts';
import { parseTickerCsv } from '@/components/portfolio-lab/csv';
import { downloadPortfolioCsv, type PortfolioFile } from '@/lib/portfolio-lab/portfolio-csv';
import { savePortfolio } from '@/components/portfolio-lab/saved-portfolios';
import { FactorExposureChart } from '@/components/portfolio-lab/factor-exposure-chart';
import { TickerChips } from '@/components/portfolio-lab/ticker-inputs';
import { OptimizerSettings, defaultSettings, describeChoice, settingsToParams, type OptimizerSettingsValue } from '@/components/portfolio-lab/optimizer-settings';
import { Notice, Segmented, Stat as Tile, TickerCell, WeightBar, displayTicker } from '@/components/portfolio-lab/ui';

/* eslint-disable @typescript-eslint/no-explicit-any */
type Json = any;

const REGIMES = ['Goldilocks', 'Expansion', 'Inflationary slowdown', 'Contraction'];
const OPT_NAMES: Record<string, string> = { cvar: 'Mean-CVaR', rmvo: 'Robust MVO', erc: 'Risk budgeting' };
const FACTOR_LABELS: Record<string, string> = {
  MKT: 'US market', SMB: 'Size', HML: 'Value', RMW: 'Profitability', CMA: 'Investment', MOM: 'Momentum',
  TERM: 'Duration', DEF: 'Credit', XUS: 'International', CAD: 'Canadian dollar',
};
export const LAB_HANDOFF_KEY = 'portfolio-lab:handoff';

function Th({ children, right }: { children: React.ReactNode; right?: boolean }) {
  return <th className={`py-2 pr-3 text-[11px] font-semibold uppercase tracking-wide text-[#63768e] ${right ? 'text-right' : 'text-left'}`}>{children}</th>;
}
function Td({ children, right, strong }: { children: React.ReactNode; right?: boolean; strong?: boolean }) {
  return <td className={`py-2 pr-3 text-sm tabular-nums ${right ? 'text-right' : ''} ${strong ? 'font-semibold text-[#172f50]' : 'text-[#334155]'}`}>{children}</td>;
}
function Stat({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return (
    <div className="rounded-lg border border-[#d7e0eb] bg-white px-4 py-3">
      <p className="text-[11px] font-semibold uppercase tracking-wide text-[#63768e]">{label}</p>
      <p className="mt-1 text-lg font-semibold tabular-nums text-[#172f50]">{value}</p>
      {sub && <p className="mt-0.5 text-xs text-[#63768e]">{sub}</p>}
    </div>
  );
}

export function RegimeOptimizerPanel({ incomingTickers, onConsumed, state }: { incomingTickers: string[] | null; onConsumed: () => void; state: Json | null }) {
  const router = useRouter();
  const fileRef = useRef<HTMLInputElement>(null);
  const [universe, setUniverse] = useState<'selection' | 'sp500'>('selection');
  const [tickers, setTickers] = useState<string[]>(['AAPL', 'MSFT', 'NVDA', 'JPM', 'XOM', 'JNJ', 'PG', 'COST', 'CAT', 'NEE']);
  const [sleeve, setSleeve] = useState(true);
  const [settings, setSettings] = useState<OptimizerSettingsValue>(() => defaultSettings(state));
  const [settingsTouched, setSettingsTouched] = useState(false);
  useEffect(() => {
    if (!settingsTouched && state) setSettings(defaultSettings(state));
  }, [state, settingsTouched]);
  const override = settings.custom;
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<Json>(null);
  const [lastBody, setLastBody] = useState<Json>(null);
  const [saveNote, setSaveNote] = useState<string | null>(null);
  const [uploadNote, setUploadNote] = useState<string | null>(null);

  useEffect(() => {
    if (!incomingTickers) return;
    setUniverse('selection');
    setTickers([...new Set(incomingTickers.map(displayTicker))].slice(0, 600));
    setUploadNote(`${incomingTickers.length} tickers received from the stock filter.`);
    onConsumed();
  }, [incomingTickers, onConsumed]);

  const onFile = async (file: File) => {
    const parsed = parseTickerCsv(await file.text());
    setUniverse('selection');
    setTickers(parsed.tickers.map(displayTicker).slice(0, 600));
    setUploadNote(`${parsed.tickers.length} tickers loaded from ${file.name}${parsed.column ? ` (column "${parsed.column}")` : ''}.`);
  };

  const run = async () => {
    setRunning(true);
    setError(null);
    try {
      const body: Json = {
        universe, tickers: universe === 'selection' ? tickers : undefined, etfSleeve: sleeve, ...settingsToParams(settings),
      };
      setLastBody(body);
      const res = await fetch('/api/portfolio-lab/optimize', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'The optimization failed.');
      setResult(json);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Something went wrong.');
    } finally {
      setRunning(false);
    }
  };

  const toLab = () => {
    const top = [...result.weights].sort((a: Json, b: Json) => b.weight - a.weight).slice(0, 25);
    const total = top.reduce((s: number, w: Json) => s + w.weight, 0);
    sessionStorage.setItem(LAB_HANDOFF_KEY, JSON.stringify({
      source: 'Regime optimizer',
      note: result.weights.length > 25 ? `Top 25 of ${result.weights.length} holdings (${(total * 100).toFixed(0)}% of the portfolio), rescaled.` : null,
      rows: top.map((w: Json) => ({ ticker: w.ticker.replace(/\.TRT$/, '.TO'), weight: ((w.weight / total) * 100).toFixed(2) })),
    }));
    router.push('/dashboard/tools/portfolio-lab');
  };

  // Reproducible output: model, every setting and the data version travel with the weights.
  const portfolioFile = (): PortfolioFile => ({
    name: `Regime optimizer: ${result.regime}${override ? ' (custom)' : ''}`,
    modelId: 'regime-optimizer', modelVersion: String(result.runId), asOf: result.asOf,
    params: { ...lastBody, choice: result.choice },
    dataVersion: { researchRun: result.runId, universe: result.universeAsOf, modelSource: result.modelSource },
    holdings: result.weights.map((w: Json) => ({ ticker: displayTicker(w.ticker), weight: w.weight, name: w.name, assetClass: w.assetClass, sector: w.sector })),
  });
  const exportCsv = () => downloadPortfolioCsv(portfolioFile());
  const save = async () => {
    try {
      const p = await savePortfolio(portfolioFile());
      setSaveNote(`Saved "${p.name}". Load it in Portfolio Lab → Saved portfolios to backtest or compare.`);
    } catch (e) {
      setSaveNote(e instanceof Error ? e.message : 'Saving failed.');
    }
  };

  const nextProb = state?.nextMonthProbs?.[state?.currentRegime];

  return (
    <div className="space-y-6">
      <Card hover={false}>
        <CardHeader>
          <CardTitle>Universe</CardTitle>
          <CardDescription>Choose stocks yourself (type them or upload a CSV, e.g. from the Stock filter tab), or start from the whole S&amp;P 500.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <Segmented label="Universe" value={universe} onChange={setUniverse} options={[['selection', 'My selection'], ['sp500', 'S&P 500 + fixed income & alternatives']] as const} />
          {universe === 'selection' ? (
            <div className="space-y-2">
              <div data-testid="optimizer-tickers" data-count={tickers.length}>
                <TickerChips tickers={tickers} onChange={setTickers} skipped={Object.fromEntries((result?.skipped ?? []).map((x: Json) => [displayTicker(x.ticker), x.reason]))} />
              </div>
              <div className="flex flex-wrap items-center gap-3">
                <input ref={fileRef} type="file" accept=".csv,.txt,text/csv" className="hidden" onChange={(e) => e.target.files?.[0] && onFile(e.target.files[0])} />
                <Button variant="outline" size="sm" onClick={() => fileRef.current?.click()}><Upload size={14} className="mr-1.5" /> Upload CSV</Button>
                <Button variant="outline" size="sm" onClick={() => setTickers([])} disabled={!tickers.length}>Clear</Button>
                {uploadNote && <span className="text-xs text-[#214a79]">{uploadNote}</span>}
              </div>
              <label className="flex items-center gap-2 text-sm text-[#334155]">
                <input type="checkbox" checked={sleeve} onChange={(e) => setSleeve(e.target.checked)} />
                Add the research&apos;s fixed-income and alternatives ETFs (Treasuries, TIPS, credit, Canadian bonds, gold, commodities, REITs, infrastructure, managed futures)
              </label>
            </div>
          ) : (
            <p className="text-sm text-[#63768e]">All S&amp;P 500 constituents with two years of history, plus the research&apos;s fixed-income and alternatives ETFs. Roughly 520 assets; the solve takes a few seconds.</p>
          )}
        </CardContent>
      </Card>

      <Card hover={false}>
        <CardHeader>
          <CardTitle>Regime and optimizer</CardTitle>
          <CardDescription>By default the optimizer is the one the research chose for the regime, with the research&apos;s constraints.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <OptimizerSettings value={settings} onChange={(v) => { setSettingsTouched(true); setSettings(v); }} state={state} />
          <div className="flex items-center gap-3">
            <Button onClick={run} disabled={running || (universe === 'selection' && tickers.length < 1)}>
              <Play size={14} className="mr-1.5" /> {running ? 'Optimizing…' : 'Optimize'}
            </Button>
            {running && <span className="text-xs text-[#63768e]">Tickers outside the S&amp;P 500 are downloaded and estimated on first use; this can take up to a minute.</span>}
          </div>
          {error && <Notice tone="error">{error}</Notice>}
        </CardContent>
      </Card>

      {result && (
        <>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-6">
            <Tile label="Regime used" value={result.regime} sub={result.q ? `next-month probability ${pct(result.q[result.regime] ?? 0, 0)}` : 'long-run averages'} />
            <Tile label="Optimizer" value={OPT_NAMES[result.choice.kind]} sub={result.choice.source === 'research' ? 'research preset' : 'custom settings'} />
            <Tile label="Expected return" value={pct(result.exAnte.meanAnnual)} sub="model, annualised" />
            <Tile label="Volatility" value={pct(result.exAnte.volAnnual)} sub="model, annualised" />
            <Tile label="1-month CVaR 95%" value={pct(-result.exAnte.cvar95Monthly)} sub="scenario-based" />
            <Tile label="Holdings" value={String(result.weights.length)} sub={`of ${result.assetCount} assets`} />
          </div>
          {(result.notes.length > 0 || result.skipped.length > 0) && (
            <Notice tone="warn">
              {result.notes.map((n: string) => <p key={n}>{n}</p>)}
              {result.skipped.length > 0 && <p>Skipped (shown in red above; remove or replace them): {result.skipped.map((s: Json) => `${displayTicker(s.ticker)} (${s.reason})`).join('; ')}</p>}
            </Notice>
          )}

          <Card hover={false}>
            <CardHeader>
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <CardTitle>Recommended allocation</CardTitle>
                  <CardDescription>{describeChoice(result.choice.kind, result.choice.params, result.choice.profile)} · model as of {result.asOf} · research run {String(result.runId).slice(0, 15)}</CardDescription>
                </div>
                <div className="flex gap-2">
                  <Button variant="outline" size="sm" onClick={exportCsv}><Download size={14} className="mr-1.5" /> CSV</Button>
                  <Button variant="outline" size="sm" onClick={() => void save()}><Save size={14} className="mr-1.5" /> Save</Button>
                  <Button size="sm" onClick={toLab}><FlaskConical size={14} className="mr-1.5" /> Backtest in Portfolio Lab</Button>
                </div>
              </div>
            </CardHeader>
            {saveNote && <div className="px-6 pb-3"><Notice>{saveNote}</Notice></div>}
            <CardContent className="max-h-[560px] overflow-auto">
              <table className="w-full">
                <thead className="sticky top-0 z-10 bg-[#f7f9fc]"><tr><Th>Holding</Th><Th>Sector / sleeve</Th><Th>Weight</Th><Th right>Exp. return</Th><Th right>Volatility</Th></tr></thead>
                <tbody>
                  {result.weights.map((w: Json) => (
                    <tr key={w.ticker} className="border-b border-[#eef2f6]">
                      <td className="py-2 pr-3"><TickerCell ticker={w.ticker} name={w.name !== w.ticker ? w.name : null} /></td>
                      <Td>{w.sector}{w.isEtf ? ' (ETF)' : ''}</Td>
                      <td className="py-2 pr-3"><span className="flex items-center gap-3"><span className="w-28"><WeightBar value={w.weight} max={result.weights[0]?.weight ?? 1} /></span><span className="text-sm font-semibold tabular-nums text-[#172f50]">{pct(w.weight, 2)}</span></span></td>
                      <Td right>{pct(w.expectedReturnAnnual)}</Td><Td right>{pct(w.volAnnual)}</Td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </CardContent>
          </Card>

          <div className="grid gap-6 lg:grid-cols-2">
            <Card hover={false}>
              <CardHeader><CardTitle>By asset class</CardTitle></CardHeader>
              <CardContent>
                <SingleBars data={Object.entries(result.byAssetClass as Record<string, number>).map(([k, v]) => ({ label: { equity: 'Equity', fi: 'Fixed income', alt: 'Alternatives' }[k] ?? k, w: v }))} labelKey="label" valueKey="w" name="Weight" />
              </CardContent>
            </Card>
            <Card hover={false}>
              <CardHeader><CardTitle>By sector or sleeve</CardTitle></CardHeader>
              <CardContent>
                <SingleBars data={Object.entries(result.bySector as Record<string, number>).filter(([, v]) => v > 0.001).sort((a, b) => b[1] - a[1]).map(([k, v]) => ({ label: k, w: v }))} labelKey="label" valueKey="w" name="Weight" />
              </CardContent>
            </Card>
          </div>

          <Card hover={false}>
            <CardHeader><CardTitle>Factor exposure</CardTitle><CardDescription>Portfolio loadings on the research factors next to the S&amp;P 500 (SPY), and how strong each tilt is. Stocks use equity factors; bond ETFs use duration and credit.</CardDescription></CardHeader>
            <CardContent>
              <FactorExposureChart
                factors={Object.keys(result.factorExposure)}
                labels={Object.fromEntries(Object.keys(result.factorExposure).map((f) => [f, FACTOR_LABELS[f] ?? f]))}
                portfolios={[{ name: 'Portfolio', loadings: result.factorExposure }]}
                benchmark={{ name: 'S&P 500', loadings: result.benchmarkExposure ?? {} }}
                scale={result.tiltScale}
              />
              <p className="mt-3 text-xs text-[#63768e]">
                Research output, not a recommendation; nothing here is booked into fund holdings. Out of sample, the research optimizer trailed the 80/20 benchmark (see the Research tab).
                Expected returns come from the factor model (alphas set to zero), so stocks are chosen for their factor profile and diversification, not stock-specific views.
              </p>
            </CardContent>
          </Card>
        </>
      )}
    </div>
  );
}
