'use client';

/**
 * Portfolio Lab → Optimizer: pick the input (tickers, a saved portfolio or the fund's holdings) and a model,
 * run it, then save it, export it as a reproducible CSV, or send it to the comparison.
 */
import { useEffect, useState } from 'react';
import { Download, GitCompare, Play, Save } from 'lucide-react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { TickerChips } from '@/components/portfolio-lab/ticker-inputs';
import { OptimizerSettings, defaultSettings, settingsToParams, type OptimizerSettingsValue } from '@/components/portfolio-lab/optimizer-settings';
import { Notice, Segmented, Stat, TickerCell, WeightBar, displayTicker } from '@/components/portfolio-lab/ui';
import { pct } from '@/components/portfolio-lab/lab-charts';
import { PORTFOLIO_MODELS } from '@/lib/portfolio-lab/models';
import { downloadPortfolioCsv, type PortfolioFile } from '@/lib/portfolio-lab/portfolio-csv';
import { savePortfolio, toFile } from '@/components/portfolio-lab/saved-portfolios';

/* eslint-disable @typescript-eslint/no-explicit-any */
type Json = any;

export const LAB_OPTIMIZE_HANDOFF = 'portfolio-lab:optimize-handoff';

export function LabOptimizer({ onCompare, onAnalyze, onSaved }: { onCompare: (f: PortfolioFile) => void; onAnalyze: (f: PortfolioFile) => void; onSaved: () => void }) {
  const [source, setSource] = useState<'tickers' | 'saved' | 'fund'>('tickers');
  const [tickers, setTickers] = useState<string[]>(['AAPL', 'MSFT', 'JPM', 'JNJ', 'XOM', 'PG', 'NVDA', 'CAT']);
  const [saved, setSaved] = useState<Json[]>([]);
  const [savedId, setSavedId] = useState('');
  const [fund, setFund] = useState<string[]>([]);
  const [modelId, setModelId] = useState('regime-optimizer');
  const [sleeve, setSleeve] = useState(true);
  const [modelState, setModelState] = useState<Json>(null);
  const [settings, setSettings] = useState<OptimizerSettingsValue>(() => defaultSettings(null));
  const [settingsTouched, setSettingsTouched] = useState(false);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<Json>(null);
  const [name, setName] = useState('');
  const [savedNote, setSavedNote] = useState<string | null>(null);

  useEffect(() => {
    // Tickers sent from the Stock Screen ("Optimize in the Lab").
    const raw = sessionStorage.getItem(LAB_OPTIMIZE_HANDOFF);
    if (raw) {
      sessionStorage.removeItem(LAB_OPTIMIZE_HANDOFF);
      try {
        const h = JSON.parse(raw) as { tickers: string[]; name?: string };
        if (h.tickers?.length) {
          setSource('tickers');
          setTickers(h.tickers.slice(0, 600));
          if (h.name) setName(h.name);
        }
      } catch {
        // ignore
      }
    }
    fetch('/api/portfolio-lab/portfolios').then((r) => r.json()).then((j) => setSaved(j.portfolios ?? [])).catch(() => undefined);
    fetch('/api/portfolio-lab/regime').then((r) => r.json()).then((j) => setModelState(j.run?.modelState ?? null)).catch(() => undefined);
    fetch('/api/holdings').then((r) => (r.ok ? r.json() : [])).then((h) => {
      const list = Array.isArray(h) ? h : Array.isArray(h?.holdings) ? h.holdings : [];
      setFund(list.filter((x: Json) => x.assetType !== 'Cash').map((x: Json) => displayTicker(x.apiTicker || x.ticker)));
    }).catch(() => undefined);
  }, []);

  useEffect(() => {
    if (!settingsTouched && modelState) setSettings(defaultSettings(modelState));
  }, [modelState, settingsTouched]);

  const inputTickers = source === 'tickers' ? tickers : source === 'fund' ? fund
    : ((saved.find((s) => s.id === savedId)?.holdings ?? []) as Json[]).map((h) => h.ticker);
  const model = PORTFOLIO_MODELS.find((m) => m.id === modelId)!;

  const run = async () => {
    setRunning(true);
    setError(null);
    setSavedNote(null);
    try {
      const params = modelId === 'regime-optimizer' ? { ...settingsToParams(settings), etfSleeve: sleeve } : {};
      const res = await fetch('/api/portfolio-lab/run-model', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ modelId, tickers: inputTickers, params }) });
      const j = await res.json();
      if (!res.ok) throw new Error(j.error || 'The model run failed.');
      setResult(j);
      const inputName = source === 'saved' ? saved.find((s) => s.id === savedId)?.name : source === 'fund' ? 'Fund holdings' : `${inputTickers.length} tickers`;
      setName((n) => n || `${model.name}: ${inputName}${j.summary?.regime ? ` (${j.summary.regime})` : ''}`);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'The model run failed.');
    } finally {
      setRunning(false);
    }
  };

  const file = (): PortfolioFile => ({
    name: name.trim() || model.name, modelId: result.modelId, modelVersion: result.modelVersion, asOf: result.asOf,
    params: { ...result.params, input: source === 'saved' ? { savedPortfolio: savedId } : source }, dataVersion: result.dataVersion, holdings: result.holdings,
  });
  const save = async () => {
    try {
      const p = await savePortfolio(file());
      setSavedNote(`Saved as "${p.name}". It is in the Saved portfolios tab.`);
      onSaved();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Saving failed.');
    }
  };
  const maxW = Math.max(...((result?.holdings ?? []) as Json[]).map((h) => h.weight), 0.01);

  return (
    <div className="space-y-6">
      <Card hover={false}>
        <CardHeader>
          <CardTitle>Optimize a portfolio</CardTitle>
          <CardDescription>Choose what to optimize and which model to use. Results can be saved, exported as a reproducible CSV, and compared in the Lab against any other portfolio.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-6">
          <div className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <p className="text-[11px] font-semibold uppercase tracking-[0.08em] text-[#257de0]">1 · Input</p>
              <Segmented label="Input" value={source} onChange={setSource} options={[['tickers', 'Tickers'], ['saved', 'Saved portfolio'], ['fund', 'Fund holdings']] as const} />
            </div>
            {source === 'tickers' && <TickerChips tickers={tickers} onChange={setTickers} />}
            {source === 'saved' && (
              <select aria-label="Saved portfolio" value={savedId} onChange={(e) => setSavedId(e.target.value)} className="w-full rounded-lg border border-[#d7e0eb] bg-white px-3 py-2 text-sm">
                <option value="">Choose a saved portfolio…</option>
                {saved.map((s) => <option key={s.id} value={s.id}>{s.name} ({(s.holdings ?? []).length} holdings, {String(s.asOfDate).slice(0, 10)})</option>)}
              </select>
            )}
            {source === 'fund' && <Notice>{fund.length ? `${fund.length} fund holdings: ${fund.join(', ')}.` : 'The fund has no booked holdings yet.'}</Notice>}
          </div>

          <div className="space-y-3">
            <p className="text-[11px] font-semibold uppercase tracking-[0.08em] text-[#257de0]">2 · Model</p>
            <div className="grid gap-2 md:grid-cols-3">
              {PORTFOLIO_MODELS.filter((m) => m.runnable).map((m) => (
                <button key={m.id} type="button" role="radio" aria-checked={modelId === m.id} onClick={() => setModelId(m.id)}
                  className={`rounded-xl border p-3 text-left transition-colors ${modelId === m.id ? 'border-[#257de0] bg-[#f2f7fd] ring-2 ring-[#257de0]/15' : 'border-[#e3e9f1] bg-white hover:border-[#c7d2df]'}`}>
                  <span className="block text-sm font-semibold text-[#172f50]">{m.name}</span>
                  <span className="mt-0.5 block text-xs text-[#63768e]">{m.description}</span>
                </button>
              ))}
            </div>
            {modelId === 'regime-optimizer' && (
              <div className="space-y-3 rounded-xl border border-[#eef2f6] bg-[#fbfcfe] p-4">
                <OptimizerSettings value={settings} onChange={(v) => { setSettingsTouched(true); setSettings(v); }} state={modelState} />
                <label className="flex items-center gap-2 text-sm text-[#334155]">
                  <input type="checkbox" checked={sleeve} onChange={(e) => setSleeve(e.target.checked)} /> Add the research&apos;s fixed-income and alternatives ETFs (needed for the asset-class bands)
                </label>
              </div>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-3 border-t border-[#eef2f6] pt-4">
            <Button onClick={run} disabled={running || inputTickers.length < 2}><Play size={14} className="mr-1.5" /> {running ? 'Running…' : 'Run model'}</Button>
            <span className="text-xs text-[#63768e]">{inputTickers.length} input tickers</span>
          </div>
          {error && <Notice tone="error">{error}</Notice>}
        </CardContent>
      </Card>

      {result && (
        <Card hover={false}>
          <CardHeader>
            <div className="flex flex-wrap items-end justify-between gap-3">
              <div className="min-w-[260px] flex-1">
                <CardTitle>Result</CardTitle>
                <label className="mt-2 block text-xs font-medium text-[#63768e]">Name
                  <input value={name} onChange={(e) => setName(e.target.value.slice(0, 80))} className="mt-1 w-full rounded-lg border border-[#d7e0eb] px-3 py-1.5 text-sm" />
                </label>
              </div>
              <div className="flex flex-wrap gap-2">
                <Button size="sm" variant="outline" onClick={() => downloadPortfolioCsv(file())}><Download size={14} className="mr-1.5" /> CSV</Button>
                <Button size="sm" variant="outline" onClick={() => void save()}><Save size={14} className="mr-1.5" /> Save</Button>
                <Button size="sm" variant="outline" onClick={() => onAnalyze(file())}><Play size={14} className="mr-1.5" /> Analyze</Button>
                <Button size="sm" onClick={() => onCompare(file())}><GitCompare size={14} className="mr-1.5" /> Compare with portfolio A</Button>
              </div>
            </div>
          </CardHeader>
          <CardContent className="space-y-4">
            {savedNote && <Notice>{savedNote}</Notice>}
            {result.summary?.exAnte && (
              <div className="grid gap-3 sm:grid-cols-4">
                <Stat label="Regime" value={result.summary.regime} />
                <Stat label="Optimizer" value={({ cvar: 'Mean-CVaR', rmvo: 'Robust MVO', erc: 'Risk budgeting' } as Record<string, string>)[result.summary.optimizer.kind] ?? result.summary.optimizer.kind} />
                <Stat label="Model return" value={pct(result.summary.exAnte.meanAnnual)} sub="expected, a year" />
                <Stat label="Model volatility" value={pct(result.summary.exAnte.volAnnual)} />
              </div>
            )}
            {(result.notes?.length > 0 || result.skipped?.length > 0) && (
              <Notice tone="warn">{result.notes.map((n: string) => <p key={n}>{n}</p>)}{result.skipped?.length > 0 && <p>Skipped: {result.skipped.map((s: Json) => `${s.ticker} (${s.reason})`).join('; ')}</p>}</Notice>
            )}
            <div className="max-h-[460px] overflow-auto rounded-xl border border-[#eef2f6]">
              <table className="w-full">
                <thead className="sticky top-0 bg-[#f7f9fc]"><tr>{['Holding', 'Sector / sleeve', 'Weight'].map((h) => <th key={h} className="px-3 py-2 text-left text-[11px] font-semibold uppercase tracking-[0.06em] text-[#63768e]">{h}</th>)}</tr></thead>
                <tbody>
                  {(result.holdings as Json[]).map((h) => (
                    <tr key={h.ticker} className="border-t border-[#eef2f6]">
                      <td className="px-3 py-2"><TickerCell ticker={h.ticker} name={h.name} size={26} /></td>
                      <td className="px-3 py-2 text-sm text-[#334155]">{h.sector ?? '—'}{h.assetClass && h.assetClass !== 'equity' ? ` (${h.assetClass === 'fi' ? 'fixed income' : 'alternative'})` : ''}</td>
                      <td className="px-3 py-2"><span className="flex items-center gap-3"><span className="w-28"><WeightBar value={h.weight} max={maxW} /></span><span className="text-sm font-semibold tabular-nums text-[#172f50]">{pct(h.weight, 2)}</span></span></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p className="text-[11px] text-[#94a3b8]">Model {result.modelId}{result.modelVersion ? ` · version ${result.modelVersion}` : ''} · as of {result.asOf} · data {JSON.stringify(result.dataVersion)}</p>
          </CardContent>
        </Card>
      )}
    </div>
  );
}

export { toFile };
