'use client';

/**
 * Stock Screen: filter the S&P 500 on size, valuation, quality, momentum, risk and factor loadings, or apply a
 * preset (the backtested research regime screen, or a classic style screen), each explained. Results export as
 * a reproducible portfolio CSV, save to the shared library, or go to an optimizer.
 */
import { useEffect, useMemo, useState } from 'react';
import { ArrowDown, ArrowUp, BookOpen, Download, FlaskConical, RotateCcw, Save, Send, Sparkles, Wand2 } from 'lucide-react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { num, pct } from '@/components/portfolio-lab/lab-charts';
import { loadingOf } from '@/components/portfolio-lab/screen';
import { REGIMES, REGIME_COLORS } from '@/components/portfolio-lab/regime-explainer';
import { Chip, Notice, Segmented, TickerCell, WeightBar } from '@/components/portfolio-lab/ui';
import { downloadPortfolioCsv, type PortfolioFile } from '@/lib/portfolio-lab/portfolio-csv';
import { savePortfolio } from '@/components/portfolio-lab/saved-portfolios';

/* eslint-disable @typescript-eslint/no-explicit-any */
type Row = any;
type Json = any;

const L = loadingOf;
const F_INDEX: Record<string, 'MKT' | 'SMB' | 'HML' | 'RMW' | 'CMA' | 'MOM'> = { MKT: 'MKT', SMB: 'SMB', HML: 'HML', RMW: 'RMW', CMA: 'CMA', MOM: 'MOM' };

interface Filters {
  q: string; sectors: string[]; capMin: string; capRankMax: string; peMax: string; fpeMax: string; pegMax: string; pbMax: string; evMax: string;
  divMin: string; roeMin: string; marginMin: string; revGrowthMin: string; momMin: string; mom6Min: string; trendMin: string; volMax: string; ddMin: string;
  betaMin: string; betaMax: string; valueMin: string; qualityMin: string; momLoadMin: string; expMin: string;
}
const EMPTY: Filters = {
  q: '', sectors: [], capMin: '', capRankMax: '', peMax: '', fpeMax: '', pegMax: '', pbMax: '', evMax: '', divMin: '', roeMin: '', marginMin: '', revGrowthMin: '',
  momMin: '', mom6Min: '', trendMin: '', volMax: '', ddMin: '', betaMin: '', betaMax: '', valueMin: '', qualityMin: '', momLoadMin: '', expMin: '',
};

type Group = 'valuation' | 'quality' | 'momentum' | 'factors' | 'regime';
const COLUMNS: { key: string; label: string; group: Group | 'base'; value: (r: Row) => number | string | null; fmt: (v: any) => string; right?: boolean; help: string }[] = [
  { key: 'ticker', label: 'Company', group: 'base', value: (r) => r.ticker, fmt: (v) => v, help: 'Ticker and company name. Click for news, multiples and factors.' },
  { key: 'sector', label: 'Sector', group: 'base', value: (r) => r.sector, fmt: (v) => v, help: 'GICS sector.' },
  { key: 'marketCap', label: 'Mkt cap', group: 'base', value: (r) => r.marketCap, fmt: (v) => (v == null ? '—' : v >= 1e12 ? `$${(v / 1e12).toFixed(1)}T` : `$${(v / 1e9).toFixed(0)}B`), right: true, help: 'Market capitalisation: share price × shares outstanding.' },
  { key: 'pe', label: 'P/E', group: 'valuation', value: (r) => r.pe, fmt: (v) => num(v, 1), right: true, help: 'Price ÷ trailing 12-month earnings per share. Lower = cheaper per dollar of profit.' },
  { key: 'forwardPe', label: 'Fwd P/E', group: 'valuation', value: (r) => r.forwardPe, fmt: (v) => num(v, 1), right: true, help: 'Price ÷ next year\'s expected earnings (analyst consensus).' },
  { key: 'peg', label: 'PEG', group: 'valuation', value: (r) => r.peg, fmt: (v) => num(v, 2), right: true, help: 'P/E ÷ expected earnings growth (%). Around 1 = paying a fair price for growth; above 2 = expensive for the growth.' },
  { key: 'pb', label: 'P/B', group: 'valuation', value: (r) => r.pb, fmt: (v) => num(v, 1), right: true, help: 'Price ÷ book value (net assets) per share.' },
  { key: 'evEbitda', label: 'EV/EBITDA', group: 'valuation', value: (r) => r.evEbitda, fmt: (v) => num(v, 1), right: true, help: 'Enterprise value (equity + net debt) ÷ operating cash earnings. Comparable across capital structures.' },
  { key: 'dividendYield', label: 'Yield', group: 'valuation', value: (r) => r.dividendYield, fmt: (v) => pct(v), right: true, help: 'Dividends per share over the last year ÷ price.' },
  { key: 'roe', label: 'ROE', group: 'quality', value: (r) => r.roe, fmt: (v) => pct(v, 0), right: true, help: 'Return on equity: net income ÷ shareholders\' equity.' },
  { key: 'profitMargin', label: 'Margin', group: 'quality', value: (r) => r.profitMargin, fmt: (v) => pct(v, 0), right: true, help: 'Net profit margin: net income ÷ revenue.' },
  { key: 'revenueGrowth', label: 'Rev. growth', group: 'quality', value: (r) => r.revenueGrowth, fmt: (v) => pct(v, 0), right: true, help: 'Revenue growth, latest quarter vs a year earlier.' },
  { key: 'earningsGrowth', label: 'EPS growth', group: 'quality', value: (r) => r.earningsGrowth, fmt: (v) => pct(v, 0), right: true, help: 'Earnings growth, latest quarter vs a year earlier.' },
  { key: 'mom12_1', label: 'Mom. 12-1', group: 'momentum', value: (r) => r.mom12_1 ?? null, fmt: (v) => pct(v, 0), right: true, help: 'Return over the last 12 months excluding the most recent month (the standard momentum signal).' },
  { key: 'trend10m', label: 'Trend', group: 'momentum', value: (r) => r.trend10m ?? null, fmt: (v) => pct(v, 0), right: true, help: 'Price vs its 10-month average; positive = in an uptrend.' },
  { key: 'vol1y', label: 'Vol', group: 'momentum', value: (r) => r.vol1y ?? null, fmt: (v) => pct(v, 0), right: true, help: 'Annualised volatility of daily returns over the last year.' },
  { key: 'maxDrawdown1y', label: 'Max DD 1y', group: 'momentum', value: (r) => r.maxDrawdown1y ?? null, fmt: (v) => pct(v, 0), right: true, help: 'Largest peak-to-trough fall over the last year.' },
  { key: 'mkt', label: 'Beta', group: 'factors', value: (r) => L(r, 'MKT'), fmt: (v) => num(v), right: true, help: 'Market loading: how much the stock moves with the market (1 = in line).' },
  { key: 'smb', label: 'Size', group: 'factors', value: (r) => L(r, 'SMB'), fmt: (v) => num(v), right: true, help: 'Size loading (SMB): positive = behaves like a smaller company.' },
  { key: 'hml', label: 'Value', group: 'factors', value: (r) => L(r, 'HML'), fmt: (v) => num(v), right: true, help: 'Value loading (HML): positive = behaves like cheap, high book-to-market stocks.' },
  { key: 'rmw', label: 'Quality', group: 'factors', value: (r) => L(r, 'RMW'), fmt: (v) => num(v), right: true, help: 'Profitability loading (RMW): positive = behaves like highly profitable firms.' },
  { key: 'cma', label: 'Invest.', group: 'factors', value: (r) => L(r, 'CMA'), fmt: (v) => num(v), right: true, help: 'Investment loading (CMA): positive = behaves like conservative investors (low asset growth).' },
  { key: 'mom', label: 'Mom. β', group: 'factors', value: (r) => L(r, 'MOM'), fmt: (v) => num(v), right: true, help: 'Momentum loading: positive = behaves like recent winners.' },
  { key: 'expectedReturn', label: 'Regime E[r]', group: 'regime', value: (r) => r.expectedReturn, fmt: (v) => pct(v), right: true, help: 'Expected return from the research factor model for the current regime (alphas set to zero).' },
  { key: 'regimeScore', label: 'Regime score', group: 'regime', value: (r) => r.regimeScore ?? null, fmt: (v) => num(v), right: true, help: 'Research regime screen score: profile weights × z-scored factor loadings, among the largest stocks by market cap.' },
];
const GROUPS: [Group, string][] = [['valuation', 'Valuation'], ['quality', 'Quality & growth'], ['momentum', 'Momentum & risk'], ['factors', 'Factor loadings'], ['regime', 'Regime model']];

// Why each factor matters in each regime (research section "Regime stock screen").
const FACTOR_TEXT: Record<string, string> = {
  MKT: 'market beta', SMB: 'size', HML: 'value', RMW: 'profitability (quality)', CMA: 'conservative investment', MOM: 'momentum',
};
const WHY: Record<string, Record<string, string>> = {
  Goldilocks: { MKT: 'Rising growth with low inflation rewards market exposure.', MOM: 'Trends persist in calm, rising markets.', HML: 'Growth stocks tend to lead when rates and inflation are low.' },
  Expansion: { MOM: 'Leadership tends to persist through steady expansions.', HML: 'Cyclical, cheaper stocks participate as growth broadens.', RMW: 'Profitable firms keep compounding.', MKT: 'Moderate market exposure while growth holds.' },
  'Inflationary slowdown': { RMW: 'Profitable firms protect margins when costs rise.', HML: 'Value and real-asset-heavy firms have tended to hold up better when inflation is high.', CMA: 'Conservative investors are less exposed to rising funding costs.', MKT: 'Lower beta reduces exposure to a falling market.' },
  Contraction: { MKT: 'Low-beta stocks fall less in recessions (betting-against-beta evidence).', RMW: 'Quality is defensive in downturns (quality-minus-junk evidence).', CMA: 'Conservative balance sheets are safer when credit tightens.' },
};

interface Preset { id: string; name: string; filters: Partial<Filters>; sort: { key: string; dir: 1 | -1 }; rules: string[]; why: string }
const PRESETS: Preset[] = [
  { id: 'qarp', name: 'Quality at a reasonable price', filters: { roeMin: '15', marginMin: '10', pegMax: '2', capMin: '10' }, sort: { key: 'peg', dir: 1 },
    rules: ['ROE ≥ 15%', 'Profit margin ≥ 10%', 'PEG ≤ 2', 'Market cap ≥ $10B', 'Sorted by PEG, lowest first'],
    why: 'Profitable, efficient companies without overpaying for their expected growth. PEG adjusts P/E for growth, so a fast grower on a high P/E can still pass.' },
  { id: 'defensive', name: 'Defensive (low volatility)', filters: { volMax: '25', betaMax: '0.8', divMin: '1.5' }, sort: { key: 'vol1y', dir: 1 },
    rules: ['1-year volatility ≤ 25%', 'Market beta ≤ 0.8', 'Dividend yield ≥ 1.5%', 'Sorted by volatility, lowest first'],
    why: 'Steadier stocks that fall less than the market. Useful when the regime model leans toward Contraction or Inflationary slowdown.' },
  { id: 'momentum', name: 'Momentum leaders', filters: { momMin: '15', trendMin: '0', capMin: '10' }, sort: { key: 'mom12_1', dir: -1 },
    rules: ['12-1 month momentum ≥ 15%', 'Price above its 10-month average', 'Market cap ≥ $10B', 'Sorted by momentum, highest first'],
    why: 'Recent winners in an uptrend. Momentum is one of the most persistent factors but can reverse sharply in rebounds after bear markets.' },
  { id: 'value', name: 'Value', filters: { peMax: '15', pbMax: '3', evMax: '10' }, sort: { key: 'evEbitda', dir: 1 },
    rules: ['P/E ≤ 15', 'Price/book ≤ 3', 'EV/EBITDA ≤ 10', 'Sorted by EV/EBITDA, lowest first'],
    why: 'Cheap on earnings, assets and cash earnings at the same time, which filters out stocks that look cheap on only one measure.' },
  { id: 'income', name: 'Dividend income', filters: { divMin: '3', roeMin: '10', capMin: '10' }, sort: { key: 'dividendYield', dir: -1 },
    rules: ['Dividend yield ≥ 3%', 'ROE ≥ 10%', 'Market cap ≥ $10B', 'Sorted by yield, highest first'],
    why: 'Large, profitable dividend payers. The ROE floor screens out yields that are high only because the price has collapsed.' },
];

function NumberFilter({ label, value, onChange, suffix, help }: { label: string; value: string; onChange: (v: string) => void; suffix?: string; help?: string }) {
  const active = value !== '';
  return (
    <label className="block text-xs font-medium text-[#63768e]" title={help}>
      {label}
      <span className={`mt-1 flex items-center rounded-lg border bg-white pr-2 focus-within:border-[#257de0] ${active ? 'border-[#257de0] ring-2 ring-[#257de0]/10' : 'border-[#d7e0eb]'}`}>
        <input type="number" value={value} placeholder="any" onChange={(e) => onChange(e.target.value)} aria-label={label}
          className="w-full rounded-lg bg-transparent px-2.5 py-1.5 text-sm tabular-nums text-[#172f50] outline-none placeholder:text-[#b6c2d1]" />
        {suffix && <span className="text-xs text-[#94a3b8]">{suffix}</span>}
      </span>
    </label>
  );
}

const z = (vals: number[]) => {
  const m = vals.reduce((a, v) => a + v, 0) / Math.max(vals.length, 1);
  const sd = Math.sqrt(vals.reduce((a, v) => a + (v - m) ** 2, 0) / Math.max(vals.length - 1, 1));
  return (v: number) => (sd > 0 ? Math.max(-3, Math.min(3, (v - m) / sd)) : 0);
};

export interface ScreenHandoff { tickers: string[]; name: string; file: PortfolioFile }

export function StockFilterPanel({ research, onOptimize, onLab }: {
  research: Json | null;
  onOptimize: (h: ScreenHandoff) => void;
  onLab: (h: ScreenHandoff) => void;
}) {
  const [data, setData] = useState<{ rows: Row[]; asOf: string; holdingsAsOf: string; regime: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [f, setF] = useState<Filters>(EMPTY);
  const [sort, setSort] = useState<{ key: string; dir: 1 | -1 }>({ key: 'marketCap', dir: -1 });
  const [groups, setGroups] = useState<Group[]>(['valuation', 'momentum']);
  const [screenRegime, setScreenRegime] = useState<string | null>(null);
  const [applied, setApplied] = useState<{ kind: 'research'; regime: string } | { kind: 'preset'; preset: Preset } | null>(null);
  const [onlyTop, setOnlyTop] = useState(true);
  const [topN, setTopN] = useState('25');
  const [saveNote, setSaveNote] = useState<string | null>(null);
  const [showGlossary, setShowGlossary] = useState(false);
  const set = (k: keyof Filters) => (v: string) => { setF((prev) => ({ ...prev, [k]: v })); };

  const nested = research?.nested;
  const live = nested?.liveScreen;
  const variant = live?.variant as string | undefined;
  const size = variant ? Number(variant.split(':')[2]?.replace('top', '')) || 200 : 200;
  const nPicks = variant ? Number(variant.split(':')[1]?.replace('n', '')) || 25 : 25;
  const profiles = (nested?.stockProfiles ?? {}) as Record<string, Record<string, number>>;

  useEffect(() => {
    fetch('/api/portfolio-lab/universe')
      .then(async (r) => {
        const j = await r.json();
        if (!r.ok) throw new Error(j.error || 'Could not load the S&P 500 universe.');
        setData(j);
        setScreenRegime(j.regime);
      })
      .catch((e) => setError(e instanceof Error ? e.message : 'Could not load the S&P 500 universe.'));
  }, []);

  // Market-cap rank and the research regime score (profile × z-scored loadings among the largest `size` stocks).
  const rows = useMemo(() => {
    if (!data) return [];
    const byCap = [...data.rows].filter((r) => r.marketCap != null).sort((a, b) => b.marketCap - a.marketCap);
    const rank = new Map(byCap.map((r, i) => [r.ticker, i + 1]));
    const prof = profiles[screenRegime ?? data.regime];
    const pool = byCap.slice(0, size).filter((r) => r.loadings);
    const zs = prof ? Object.fromEntries(Object.keys(prof).map((fac) => [fac, z(pool.map((r) => L(r, F_INDEX[fac]) as number))])) : {};
    const picks = new Set(((live?.picks?.[screenRegime ?? data.regime] ?? []) as Json[]).map((p) => p.ticker));
    return data.rows.map((r) => {
      const rk = rank.get(r.ticker) ?? null;
      let score: number | null = null;
      if (prof && rk !== null && rk <= size && r.loadings) score = Object.entries(prof).reduce((a, [fac, w]) => a + w * zs[fac](L(r, F_INDEX[fac]) as number), 0);
      return { ...r, capRank: rk, regimeScore: score, researchPick: picks.has(r.ticker) };
    });
  }, [data, screenRegime, profiles, size, live]);

  const applyResearch = (regime: string) => {
    setScreenRegime(regime);
    setF({ ...EMPTY, capRankMax: String(size) });
    setSort({ key: 'regimeScore', dir: -1 });
    setGroups((g) => [...new Set<Group>([...g, 'factors', 'regime'])]);
    setApplied({ kind: 'research', regime });
    setTopN(String(nPicks));
    setOnlyTop(true);
  };
  const applyPreset = (p: Preset) => {
    setF({ ...EMPTY, ...p.filters });
    setSort(p.sort);
    setApplied({ kind: 'preset', preset: p });
    setOnlyTop(false);
  };

  const sectors = useMemo(() => [...new Set((data?.rows ?? []).map((r) => r.sector))].sort(), [data]);
  const matches = useMemo(() => {
    const n = (s: string) => (s === '' ? null : Number(s));
    const ge = (v: number | null | undefined, min: number | null, scale = 1) => min === null || (v !== null && v !== undefined && v >= min / scale);
    const le = (v: number | null | undefined, max: number | null, scale = 1) => max === null || (v !== null && v !== undefined && v <= max / scale);
    const pos = (v: number | null | undefined, max: number | null) => max === null || (v !== null && v !== undefined && v > 0 && v <= max);
    const q = f.q.trim().toLowerCase();
    const out = rows.filter((r) =>
      (!q || r.ticker.toLowerCase().includes(q) || String(r.name).toLowerCase().includes(q)) &&
      (!f.sectors.length || f.sectors.includes(r.sector)) &&
      ge(r.marketCap, n(f.capMin) === null ? null : n(f.capMin)! * 1e9) && le(r.capRank, n(f.capRankMax)) &&
      pos(r.pe, n(f.peMax)) && pos(r.forwardPe, n(f.fpeMax)) && pos(r.peg, n(f.pegMax)) && pos(r.pb, n(f.pbMax)) && pos(r.evEbitda, n(f.evMax)) &&
      ge(r.dividendYield, n(f.divMin), 100) && ge(r.roe, n(f.roeMin), 100) && ge(r.profitMargin, n(f.marginMin), 100) && ge(r.revenueGrowth, n(f.revGrowthMin), 100) &&
      ge(r.mom12_1, n(f.momMin), 100) && ge(r.mom6_1, n(f.mom6Min), 100) && ge(r.trend10m, n(f.trendMin), 100) && le(r.vol1y, n(f.volMax), 100) &&
      ge(r.maxDrawdown1y, n(f.ddMin) === null ? null : -Math.abs(n(f.ddMin)!), 100) &&
      ge(L(r, 'MKT'), n(f.betaMin)) && le(L(r, 'MKT'), n(f.betaMax)) && ge(L(r, 'HML'), n(f.valueMin)) &&
      ge(L(r, 'RMW'), n(f.qualityMin)) && ge(L(r, 'MOM'), n(f.momLoadMin)) && ge(r.expectedReturn, n(f.expMin), 100));
    const col = COLUMNS.find((c) => c.key === sort.key) ?? COLUMNS[2];
    out.sort((a, b) => {
      const va = col.value(a);
      const vb = col.value(b);
      if (va === null || va === undefined) return 1;
      if (vb === null || vb === undefined) return -1;
      return (va > vb ? 1 : va < vb ? -1 : 0) * sort.dir;
    });
    return out;
  }, [rows, f, sort]);
  const shown = onlyTop ? matches.slice(0, Math.max(1, Number(topN) || 25)) : matches;

  const file = (): PortfolioFile => {
    const isResearch = applied?.kind === 'research';
    const list = shown.slice(0, 600);
    return {
      name: isResearch ? `Regime stock screen: ${applied.regime}` : applied?.kind === 'preset' ? `Screen: ${applied.preset.name}` : `Stock screen (${list.length} stocks)`,
      modelId: isResearch ? 'regime-stock-screen' : 'stock-screen',
      modelVersion: isResearch ? research?.runId ?? null : null,
      asOf: data?.asOf ?? new Date().toISOString().slice(0, 10),
      params: { filters: f, sort, top: onlyTop ? Number(topN) || 25 : null, preset: applied?.kind === 'preset' ? applied.preset.id : applied?.kind === 'research' ? `research:${applied.regime}` : null,
        ...(isResearch ? { profile: profiles[applied.regime], size, variant } : {}) },
      dataVersion: { universe: data?.asOf, holdings: data?.holdingsAsOf, researchRun: research?.runId ?? null },
      holdings: list.map((r) => ({ ticker: r.ticker, weight: 1 / list.length, name: r.name, assetClass: 'equity', sector: r.sector })),
    };
  };
  const handoff = (): ScreenHandoff => {
    const fl = file();
    return { tickers: fl.holdings.map((h) => h.ticker), name: fl.name, file: fl };
  };
  const save = async () => {
    setSaveNote(null);
    try {
      const p = await savePortfolio(file());
      setSaveNote(`Saved "${p.name}" to the library (Portfolio Lab → Saved portfolios).`);
    } catch (e) {
      setSaveNote(e instanceof Error ? e.message : 'Saving failed.');
    }
  };

  if (error) return <Notice tone="error">{error}</Notice>;
  if (!data) return <div className="space-y-3">{[0, 1, 2].map((i) => <div key={i} className="h-32 animate-pulse rounded-xl bg-[#f1f4f8]" />)}</div>;

  const visibleCols = COLUMNS.filter((c) => c.group === 'base' || groups.includes(c.group as Group));
  const activeCount = Object.entries(f).filter(([k, v]) => (k === 'sectors' ? (v as string[]).length > 0 : v !== '')).length;
  const maxScore = Math.max(...shown.map((r) => Math.abs(r.regimeScore ?? 0)), 0.01);
  const swf = nested?.metrics?.walk_forward?.['Screen + regime-aware (nested)'];
  const sft = nested?.metrics?.final_test?.['Screen + regime-aware (nested)'];
  const bwf = nested?.metrics?.walk_forward?.['80/20 SPY/IEF'];
  const bft = nested?.metrics?.final_test?.['80/20 SPY/IEF'];
  const twf = nested?.tests?.walk_forward?.['Screen + regime-aware (nested)'];
  const tft = nested?.tests?.final_test?.['Screen + regime-aware (nested)'];

  return (
    <div className="space-y-6">
      <Card hover={false} className="overflow-hidden">
        <div className="border-b border-[#eef2f6] bg-gradient-to-r from-[#f2f7fd] to-white p-6">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div className="max-w-2xl">
              <p className="flex items-center gap-2 text-base font-semibold text-[#172f50]"><Sparkles size={18} className="text-[#f2a600]" /> Research regime screen</p>
              <p className="mt-1 text-sm text-[#63768e]">The stock screen tested in the research: the largest S&amp;P 500 stocks by market cap, ranked on the factor profile that suits the regime.</p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Segmented size="sm" label="Screen regime" value={screenRegime ?? data.regime} onChange={setScreenRegime}
                options={REGIMES.map((r) => [r, <span key={r} className="inline-flex items-center gap-1.5"><span className="h-2 w-2 rounded-full" style={{ background: REGIME_COLORS[r] }} />{r}{r === data.regime ? ' (now)' : ''}</span>] as const)} />
              <Button size="sm" onClick={() => applyResearch(screenRegime ?? data.regime)} disabled={!nested}><Wand2 size={14} className="mr-1.5" /> Apply</Button>
            </div>
          </div>
          <div className="mt-4 flex flex-wrap items-center gap-2">
            <span className="text-xs font-semibold uppercase tracking-[0.06em] text-[#63768e]">Other presets</span>
            {PRESETS.map((p) => (
              <button key={p.id} onClick={() => applyPreset(p)} className={`rounded-full border px-3 py-1 text-xs font-medium ${applied?.kind === 'preset' && applied.preset.id === p.id ? 'border-[#214a79] bg-[#214a79] text-white' : 'border-[#d7e0eb] bg-white text-[#334155] hover:border-[#c7d2df]'}`}>{p.name}</button>
            ))}
          </div>
        </div>
        {applied?.kind === 'research' && (
          <div className="grid gap-5 p-6 lg:grid-cols-[1.2fr_1fr]">
            <div>
              <p className="text-sm font-semibold text-[#172f50]">How the {applied.regime} screen works</p>
              <ol className="mt-3 space-y-3 text-sm">
                <li className="flex gap-3"><span className="w-12 shrink-0 text-right font-semibold tabular-nums text-[#172f50]">Size</span>
                  <span><span className="block text-[#172f50]">The {size} largest S&amp;P 500 stocks by market cap</span><span className="block text-xs text-[#63768e]">Liquid enough to trade and large enough to hold a meaningful position; market cap = price × shares outstanding.</span></span></li>
                {Object.entries(profiles[applied.regime] ?? {}).sort((a, b) => Math.abs(b[1]) - Math.abs(a[1])).map(([fac, w]) => (
                  <li key={fac} className="flex gap-3">
                    <span className="w-12 shrink-0 text-right font-semibold tabular-nums text-[#172f50]">{w > 0 ? '+' : '−'}{Math.abs(w).toFixed(1)}</span>
                    <span><span className="block text-[#172f50]">{w > 0 ? 'Higher' : 'Lower'} {FACTOR_TEXT[fac]}</span><span className="block text-xs text-[#63768e]">{WHY[applied.regime]?.[fac]}</span></span>
                  </li>
                ))}
                <li className="flex gap-3"><span className="w-12 shrink-0 text-right font-semibold tabular-nums text-[#172f50]">Top {nPicks}</span>
                  <span><span className="block text-[#172f50]">The {nPicks} highest scores go to the regime-aware optimizer</span><span className="block text-xs text-[#63768e]">Score = the weights above × each stock&apos;s z-scored factor loading (two years of weekly returns). The optimizer chosen for this regime on screened stocks weights them, with the bond and alternative ETFs, using the score as a modest return forecast. The live screen also includes large TSX companies.</span></span></li>
              </ol>
            </div>
            <div className="space-y-3 rounded-xl bg-[#f7f9fc] p-4 text-xs leading-relaxed text-[#334155]">
              <p className="font-semibold text-[#172f50]">Backtest of screen + regime-aware (point-in-time S&amp;P 500, nested walk-forward)</p>
              {swf && bwf ? (
                <table className="w-full tabular-nums">
                  <thead><tr className="text-[11px] uppercase tracking-[0.06em] text-[#63768e]"><th className="text-left font-semibold">Period</th><th className="text-right font-semibold">Model</th><th className="text-right font-semibold">80/20</th><th className="text-right font-semibold">Sharpe gap (p)</th></tr></thead>
                  <tbody>
                    <tr><td>{nested.periods.walk_forward[0].slice(0, 4)}–{nested.periods.walk_forward[1].slice(0, 4)}</td><td className="text-right">{pct(swf.cagr)} · {num(swf.sharpe)}</td><td className="text-right">{pct(bwf.cagr)} · {num(bwf.sharpe)}</td><td className="text-right">{twf ? `${twf.srDiffAnnual >= 0 ? '+' : ''}${num(twf.srDiffAnnual)} (${num(twf.p, 2)})` : '—'}</td></tr>
                    {sft && bft && <tr><td>{nested.periods.final_test[0].slice(0, 4)}–{nested.periods.final_test[1].slice(0, 4)} final test</td><td className="text-right">{pct(sft.cagr)} · {num(sft.sharpe)}</td><td className="text-right">{pct(bft.cagr)} · {num(bft.sharpe)}</td><td className="text-right">{tft ? `${tft.srDiffAnnual >= 0 ? '+' : ''}${num(tft.srDiffAnnual)} (${num(tft.p, 2)})` : '—'}</td></tr>}
                  </tbody>
                </table>
              ) : <p>Backtest results load with the research run.</p>}
              <p className="text-[11px] text-[#63768e]">CAGR · Sharpe. Membership is point-in-time, but some companies that left the index have no price data, so early years lean optimistic; see the Research tab of the Regime-Aware Optimizer.</p>
              <p>Highlighted rows (<Chip tone="accent">research pick</Chip>) are the research&apos;s own picks for {applied.regime} as of {live?.asOf}; the score here is recomputed from the website&apos;s loadings, so the order can differ slightly.</p>
              {((live?.picks?.[applied.regime] ?? []) as Json[]).length > 0 && (
                <div className="space-y-2 border-t border-[#e3e9f1] pt-3">
                  <p className="font-semibold text-[#172f50]">Research picks for {applied.regime} (S&amp;P 500 + TSX)</p>
                  <div className="flex flex-wrap gap-1.5">
                    {((live.picks[applied.regime]) as Json[]).map((p) => (
                      <span key={p.ticker} className="inline-flex items-center rounded-full border border-[#e3e9f1] bg-white py-0.5 pl-0.5 pr-2"><TickerCell ticker={p.ticker} size={18} /></span>
                    ))}
                  </div>
                  <Button size="sm" onClick={() => {
                    const pk = live.picks[applied.regime] as Json[];
                    const fl: PortfolioFile = {
                      name: `Research picks: ${applied.regime}`, modelId: 'regime-stock-screen', modelVersion: research?.runId ?? null, asOf: live.asOf,
                      params: { regime: applied.regime, screen: research?.nested?.screen ?? null, includesTsx: true }, dataVersion: { researchRun: research?.runId ?? null },
                      holdings: pk.map((x) => ({ ticker: x.ticker, weight: 1 / pk.length, name: x.name, assetClass: 'equity', sector: x.sector })),
                    };
                    onOptimize({ tickers: fl.holdings.map((h) => h.ticker), name: fl.name, file: fl });
                  }}><Send size={14} className="mr-1.5" /> Send these picks to the Regime-Aware Optimizer</Button>
                </div>
              )}
            </div>
          </div>
        )}
        {applied?.kind === 'preset' && (
          <div className="grid gap-4 p-6 md:grid-cols-[1fr_1.2fr]">
            <div>
              <p className="text-sm font-semibold text-[#172f50]">{applied.preset.name}</p>
              <ul className="mt-2 space-y-1 text-sm text-[#334155]">{applied.preset.rules.map((r) => <li key={r}>· {r}</li>)}</ul>
            </div>
            <p className="rounded-xl bg-[#f7f9fc] p-4 text-sm leading-relaxed text-[#334155]">{applied.preset.why} <span className="block pt-2 text-xs text-[#63768e]">A classic style screen, not backtested here. Hover any filter or column for its definition.</span></p>
          </div>
        )}
      </Card>

      <Card hover={false}>
        <CardHeader>
          <div className="flex flex-wrap items-end justify-between gap-3">
            <div>
              <CardTitle>Filters</CardTitle>
              <CardDescription>{data.rows.length} S&amp;P 500 constituents (holdings as of {data.holdingsAsOf}; fundamentals from Alpha Vantage; built {data.asOf}). Hover a filter for its definition.</CardDescription>
            </div>
            <button onClick={() => setShowGlossary((v) => !v)} className="inline-flex items-center gap-1.5 text-sm font-medium text-[#1d5fae] hover:underline"><BookOpen size={14} /> {showGlossary ? 'Hide' : 'What the measures mean'}</button>
          </div>
        </CardHeader>
        <CardContent className="space-y-5">
          {showGlossary && (
            <dl className="grid gap-x-6 gap-y-2 rounded-xl bg-[#f7f9fc] p-4 text-xs md:grid-cols-2">
              {COLUMNS.filter((c) => c.key !== 'ticker').map((c) => <div key={c.key}><dt className="font-semibold text-[#172f50]">{c.label}</dt><dd className="text-[#334155]">{c.help}</dd></div>)}
            </dl>
          )}
          <div className="grid gap-3 md:grid-cols-[minmax(0,320px)_1fr] md:items-end">
            <label className="block text-xs font-medium text-[#63768e]">Search
              <input value={f.q} onChange={(e) => set('q')(e.target.value)} placeholder="Ticker or company name" className="mt-1 w-full rounded-lg border border-[#d7e0eb] px-3 py-1.5 text-sm outline-none focus:border-[#257de0]" />
            </label>
            <div className="flex flex-wrap gap-1.5" role="group" aria-label="Sectors">
              {sectors.map((s) => {
                const on = f.sectors.includes(s);
                return <button key={s} aria-pressed={on} onClick={() => setF((p) => ({ ...p, sectors: on ? p.sectors.filter((x) => x !== s) : [...p.sectors, s] }))}
                  className={`rounded-full border px-2.5 py-1 text-xs font-medium transition-colors ${on ? 'border-[#214a79] bg-[#214a79] text-white' : 'border-[#e3e9f1] bg-white text-[#334155] hover:border-[#c7d2df]'}`}>{s}</button>;
              })}
            </div>
          </div>
          <div className="grid gap-4 lg:grid-cols-2 xl:grid-cols-4">
            {([
              ['Size and valuation', [['Mkt cap ≥', 'capMin', '$B', 'Market capitalisation in billions of dollars.'], ['Top N by mkt cap', 'capRankMax', '', 'Keep only the N largest S&P 500 stocks.'], ['P/E ≤', 'peMax', '', 'Trailing price/earnings.'], ['Fwd P/E ≤', 'fpeMax', '', 'Forward price/earnings.'], ['PEG ≤', 'pegMax', '', 'P/E divided by expected earnings growth.'], ['P/B ≤', 'pbMax', '', 'Price/book.'], ['EV/EBITDA ≤', 'evMax', '', 'Enterprise value / EBITDA.'], ['Yield ≥', 'divMin', '%', 'Dividend yield.']]],
              ['Quality and growth', [['ROE ≥', 'roeMin', '%', 'Return on equity.'], ['Margin ≥', 'marginMin', '%', 'Net profit margin.'], ['Rev. growth ≥', 'revGrowthMin', '%', 'Revenue growth, year on year.']]],
              ['Momentum and risk', [['12-1m mom. ≥', 'momMin', '%', '12-month return excluding the last month.'], ['6-1m mom. ≥', 'mom6Min', '%', '6-month return excluding the last month.'], ['Vs 10m avg ≥', 'trendMin', '%', 'Price vs its 10-month average.'], ['Volatility ≤', 'volMax', '%', 'One-year annualised volatility.'], ['Max DD 1y within', 'ddMin', '%', 'Worst fall over the last year no deeper than this.']]],
              ['Factor loadings', [['Beta ≥', 'betaMin', '', 'Market loading.'], ['Beta ≤', 'betaMax', '', 'Market loading.'], ['Value ≥', 'valueMin', '', 'HML loading.'], ['Quality ≥', 'qualityMin', '', 'RMW loading.'], ['Momentum ≥', 'momLoadMin', '', 'Momentum loading.'], ['Regime E[r] ≥', 'expMin', '%', 'Research factor-model expected return, current regime.']]],
            ] as const).map(([title, fields]) => (
              <fieldset key={title} className="rounded-xl border border-[#eef2f6] p-3.5">
                <legend className="px-1 text-[11px] font-semibold uppercase tracking-[0.06em] text-[#63768e]">{title}</legend>
                <div className="grid grid-cols-2 gap-2.5">
                  {fields.map(([label, key, suffix, help]) => <NumberFilter key={key} label={label} value={f[key as keyof Filters] as string} onChange={set(key as keyof Filters)} suffix={suffix} help={help} />)}
                </div>
              </fieldset>
            ))}
          </div>
          <div className="flex flex-wrap items-center gap-3 border-t border-[#eef2f6] pt-4">
            <span className="text-sm font-semibold tabular-nums text-[#172f50]">{matches.length} match{matches.length === 1 ? '' : 'es'}</span>
            {activeCount > 0 && <Chip tone="accent">{activeCount} filter{activeCount === 1 ? '' : 's'} on</Chip>}
            <label className="inline-flex items-center gap-1.5 text-xs text-[#63768e]">
              <input type="checkbox" checked={onlyTop} onChange={(e) => setOnlyTop(e.target.checked)} /> Keep the top
              <input type="number" min="1" max="600" value={topN} onChange={(e) => setTopN(e.target.value)} aria-label="Top N" className="w-16 rounded-lg border border-[#d7e0eb] px-2 py-1 text-sm tabular-nums" /> by the current sort
            </label>
            <span className="flex-1" />
            <Button variant="outline" size="sm" onClick={() => { setF(EMPTY); setApplied(null); setSort({ key: 'marketCap', dir: -1 }); }}><RotateCcw size={14} className="mr-1.5" /> Reset</Button>
            <Button variant="outline" size="sm" onClick={() => downloadPortfolioCsv(file())} disabled={!shown.length}><Download size={14} className="mr-1.5" /> CSV</Button>
            <Button variant="outline" size="sm" onClick={() => void save()} disabled={!shown.length}><Save size={14} className="mr-1.5" /> Save</Button>
            <Button variant="outline" size="sm" onClick={() => onLab(handoff())} disabled={shown.length < 2}><FlaskConical size={14} className="mr-1.5" /> Optimize in the Lab</Button>
            <Button size="sm" onClick={() => onOptimize(handoff())} disabled={shown.length < 2}><Send size={14} className="mr-1.5" /> Send to Regime-Aware Optimizer</Button>
          </div>
          {saveNote && <Notice>{saveNote}</Notice>}
        </CardContent>
      </Card>

      <Card hover={false}>
        <div className="flex flex-wrap items-center gap-2 border-b border-[#eef2f6] px-4 py-3">
          <span className="text-xs font-semibold uppercase tracking-[0.06em] text-[#63768e]">Columns</span>
          {GROUPS.map(([g, label]) => {
            const on = groups.includes(g);
            return <button key={g} aria-pressed={on} onClick={() => setGroups((x) => (on ? x.filter((y) => y !== g) : [...x, g]))}
              className={`rounded-full border px-2.5 py-1 text-xs font-medium ${on ? 'border-[#257de0] bg-[#e6f0fc] text-[#1d5fae]' : 'border-[#e3e9f1] bg-white text-[#63768e]'}`}>{label}</button>;
          })}
          <span className="flex-1" />
          <span className="text-xs text-[#63768e]">{shown.length} shown{onlyTop && matches.length > shown.length ? ` of ${matches.length}` : ''}</span>
        </div>
        <CardContent className="max-h-[680px] overflow-auto p-0">
          <table className="w-full">
            <thead className="sticky top-0 z-10 bg-[#f7f9fc]">
              <tr>
                {visibleCols.map((c) => (
                  <th key={c.key} title={c.help} className={`whitespace-nowrap px-3 py-2.5 text-[11px] font-semibold uppercase tracking-[0.06em] text-[#63768e] ${c.right ? 'text-right' : 'text-left'}`}
                    aria-sort={sort.key === c.key ? (sort.dir === 1 ? 'ascending' : 'descending') : 'none'}>
                    <button className="inline-flex items-center gap-1 hover:text-[#172f50]" onClick={() => setSort((s) => ({ key: c.key, dir: s.key === c.key ? (s.dir === 1 ? -1 : 1) : c.right ? -1 : 1 }))}>
                      {c.label}{sort.key === c.key && (sort.dir === 1 ? <ArrowUp size={11} /> : <ArrowDown size={11} />)}
                    </button>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {shown.slice(0, 300).map((r) => (
                <tr key={r.ticker} className={`border-t border-[#eef2f6] hover:bg-[#f9fbfd] ${applied?.kind === 'research' && r.researchPick ? 'bg-[#f5f9ff]' : ''}`}>
                  {visibleCols.map((c) => {
                    if (c.key === 'ticker') {
                      return <td key={c.key} className="px-3 py-2"><span className="flex min-w-[200px] items-center gap-2"><TickerCell ticker={r.ticker} name={r.name} />{applied?.kind === 'research' && r.researchPick && <Chip tone="accent">research pick</Chip>}</span></td>;
                    }
                    if (c.key === 'regimeScore') {
                      return (
                        <td key={c.key} className="px-3 py-2 text-right">
                          <span className="ml-auto flex w-24 items-center justify-end gap-2">
                            <span className="w-12"><WeightBar value={Math.max(0, r.regimeScore ?? 0)} max={maxScore} color="#f2a600" /></span>
                            <span className="text-sm font-semibold tabular-nums text-[#172f50]">{num(r.regimeScore)}</span>
                          </span>
                        </td>
                      );
                    }
                    return <td key={c.key} className={`whitespace-nowrap px-3 py-2 text-sm tabular-nums ${c.right ? 'text-right' : ''} text-[#334155]`}>{c.fmt(c.value(r))}</td>;
                  })}
                </tr>
              ))}
            </tbody>
          </table>
          {shown.length > 300 && <p className="px-4 py-3 text-xs text-[#63768e]">Showing the first 300 of {shown.length}; exports include every row.</p>}
        </CardContent>
      </Card>
    </div>
  );
}
