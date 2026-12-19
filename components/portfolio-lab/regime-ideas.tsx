'use client';

/**
 * Suggested stocks for the current regime: the research stock screen's top picks (largest S&P 500 stocks by
 * market cap, ranked on the regime's factor profile) that are not already in the portfolio.
 */
import { useEffect, useMemo, useState } from 'react';
import { Lightbulb, Plus } from 'lucide-react';
import { REGIME_COLORS } from '@/components/portfolio-lab/regime-explainer';
import { TickerCell, displayTicker } from '@/components/portfolio-lab/ui';

/* eslint-disable @typescript-eslint/no-explicit-any */
type Json = any;

const PHRASE: Record<string, [string, string]> = {
  MKT: ['high beta', 'low beta'], SMB: ['smaller size', 'larger size'], HML: ['value', 'growth'],
  RMW: ['high profitability', 'low profitability'], CMA: ['conservative investment', 'aggressive investment'], MOM: ['strong momentum', 'weak momentum'],
};

export function RegimeIdeas({ held, onAdd, max = 8 }: { held: string[]; onAdd: (tickers: string[]) => void; max?: number }) {
  const [run, setRun] = useState<Json>(null);
  useEffect(() => {
    fetch('/api/portfolio-lab/regime').then((r) => r.json()).then((j) => setRun(j.run ?? null)).catch(() => undefined);
  }, []);
  const regime = run?.current?.regime as string | undefined;
  const live = run?.nested?.liveScreen;
  const ideas = useMemo(() => {
    const own = new Set(held.map(displayTicker));
    const prof = (run?.nested?.stockProfiles?.[regime ?? ''] ?? {}) as Record<string, number>;
    return ((live?.picks?.[regime ?? ''] ?? []) as Json[]).filter((p) => !own.has(p.ticker)).slice(0, max).map((p) => ({
      ...p,
      why: Object.entries(p.contributions as Record<string, number>).filter(([, c]) => c > 0.15).sort((a, b) => b[1] - a[1]).slice(0, 2)
        .map(([f]) => PHRASE[f]?.[(prof[f] ?? 1) >= 0 ? 0 : 1] ?? f),
    }));
  }, [live, regime, held, run, max]);

  if (!regime || !ideas.length) return null;
  return (
    <div className="rounded-xl border border-[#f0e2b8] bg-[#fffbf0] p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="flex items-center gap-2 text-sm font-semibold text-[#172f50]">
          <Lightbulb size={16} className="text-[#f2a600]" /> Ideas for the current regime
          <span className="inline-flex items-center gap-1 text-xs font-medium text-[#63768e]"><span className="h-2 w-2 rounded-full" style={{ background: REGIME_COLORS[regime] }} />{regime}</span>
        </p>
        <button type="button" onClick={() => onAdd(ideas.slice(0, 5).map((i) => i.ticker))} className="inline-flex items-center gap-1 rounded-lg border border-[#e8d49a] bg-white px-2.5 py-1 text-xs font-medium text-[#172f50] hover:bg-[#fff7df]">
          <Plus size={13} /> Add top 5
        </button>
      </div>
      <div className="mt-3 grid gap-2 sm:grid-cols-2 xl:grid-cols-4">
        {ideas.map((p) => (
          <div key={p.ticker} className="flex items-center justify-between gap-2 rounded-lg border border-[#f3e7c6] bg-white px-2.5 py-2">
            <div className="min-w-0">
              <TickerCell ticker={p.ticker} name={p.name} size={26} />
              {p.why.length > 0 && <p className="mt-0.5 truncate pl-[36px] text-[11px] text-[#63768e]">{p.why.join(', ')}</p>}
            </div>
            <button type="button" aria-label={`Add ${p.ticker}`} onClick={() => onAdd([p.ticker])} className="shrink-0 rounded-md p-1.5 text-[#1d5fae] hover:bg-[#eef4fd]"><Plus size={15} /></button>
          </div>
        ))}
      </div>
      <p className="mt-2 text-[11px] text-[#8a7a4a]">From the research stock screen (largest S&amp;P 500 stocks by market cap, ranked on the {regime} factor profile; picks as of {live?.asOf}). It did not beat 80/20 significantly in testing; treat these as ideas to research, not recommendations.</p>
    </div>
  );
}
