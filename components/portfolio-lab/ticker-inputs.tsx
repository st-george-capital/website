'use client';

/**
 * Ticker inputs: a search box that finds stocks and ETFs by ticker or company name (typo-tolerant),
 * a holdings editor (ticker + weight rows) and a ticker-chip list for the optimizer.
 */
import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { AlertTriangle, Plus, Scale, Search, X } from 'lucide-react';
import { Chip, TickerCell, TickerLogo, WeightBar, displayTicker } from '@/components/portfolio-lab/ui';
import { useStockDetail } from '@/components/portfolio-lab/stock-detail-context';

export interface SymbolHit {
  symbol: string;
  name: string;
  exchange: string;
  type: 'Stock' | 'ETF';
  sector: string | null;
  sp500: boolean;
  researchEtf: boolean;
}

// Names for tickers already seen this session (search results and describe lookups).
const NAMES = new Map<string, string>();

export function useTickerNames(tickers: string[]): Record<string, string> {
  const [, force] = useState(0);
  const key = tickers.map(displayTicker).sort().join(',');
  useEffect(() => {
    const missing = key.split(',').filter((t) => t && !NAMES.has(t));
    if (!missing.length) return;
    let cancelled = false;
    fetch(`/api/portfolio-lab/search?describe=${encodeURIComponent(missing.slice(0, 600).join(','))}`)
      .then((r) => (r.ok ? r.json() : { names: {} }))
      .then((j: { names: Record<string, { name: string }> }) => {
        for (const t of missing) NAMES.set(t, j.names?.[t]?.name ?? '');
        if (!cancelled) force((n) => n + 1);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [key]);
  return Object.fromEntries(tickers.map((t) => [t, NAMES.get(displayTicker(t)) ?? '']));
}

export function TickerSearch({ onSelect, placeholder = 'Search a company or ticker…', initialQuery = '', autoFocus, exclude = [], label = 'Search tickers', onPasteList, compact }: {
  onSelect: (hit: SymbolHit) => void;
  placeholder?: string;
  initialQuery?: string;
  autoFocus?: boolean;
  exclude?: string[];
  label?: string;
  /** Called with a list when several tickers are pasted at once (e.g. "AAPL, MSFT, JPM"). */
  onPasteList?: (tickers: string[]) => void;
  compact?: boolean;
}) {
  const [q, setQ] = useState(initialQuery);
  const [hits, setHits] = useState<SymbolHit[]>([]);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const [loading, setLoading] = useState(false);
  const listId = useId();
  const boxRef = useRef<HTMLDivElement>(null);
  const excluded = useMemo(() => new Set(exclude.map(displayTicker)), [exclude]);

  useEffect(() => {
    const query = q.trim();
    if (!query) {
      setHits([]);
      return;
    }
    setLoading(true);
    const ctl = new AbortController();
    const t = setTimeout(() => {
      fetch(`/api/portfolio-lab/search?q=${encodeURIComponent(query)}`, { signal: ctl.signal })
        .then((r) => (r.ok ? r.json() : { results: [] }))
        .then((j: { results: SymbolHit[] }) => {
          for (const h of j.results ?? []) NAMES.set(h.symbol, h.name);
          setHits(j.results ?? []);
          setActive(0);
          setLoading(false);
        })
        .catch(() => setLoading(false));
    }, 200);
    return () => {
      clearTimeout(t);
      ctl.abort();
    };
  }, [q]);

  useEffect(() => {
    const close = (e: MouseEvent) => {
      if (boxRef.current && !boxRef.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, []);

  const choose = (h: SymbolHit) => {
    onSelect(h);
    setQ('');
    setHits([]);
    setOpen(false);
  };

  return (
    <div ref={boxRef} className="relative w-full">
      <div className={`flex items-center gap-2 rounded-lg border border-[#d7e0eb] bg-white px-3 focus-within:border-[#257de0] focus-within:ring-2 focus-within:ring-[#257de0]/15 ${compact ? 'py-1.5' : 'py-2'}`}>
        <Search size={15} className="shrink-0 text-[#63768e]" aria-hidden />
        <input
          role="combobox"
          aria-label={label}
          aria-expanded={open && hits.length > 0}
          aria-controls={listId}
          aria-autocomplete="list"
          autoFocus={autoFocus}
          value={q}
          placeholder={placeholder}
          onChange={(e) => {
            setQ(e.target.value);
            setOpen(true);
          }}
          onFocus={() => setOpen(true)}
          onPaste={(e) => {
            if (!onPasteList) return;
            const text = e.clipboardData.getData('text');
            const parts = text.split(/[\s,;]+/).map((t) => t.trim().toUpperCase()).filter((t) => /^[A-Z0-9][A-Z0-9.\-]{0,14}$/.test(t));
            if (parts.length > 1) {
              e.preventDefault();
              onPasteList(parts);
            }
          }}
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown') {
              e.preventDefault();
              setOpen(true);
              setActive((a) => Math.min(a + 1, hits.length - 1));
            } else if (e.key === 'ArrowUp') {
              e.preventDefault();
              setActive((a) => Math.max(a - 1, 0));
            } else if (e.key === 'Enter' && hits[active]) {
              e.preventDefault();
              choose(hits[active]);
            } else if (e.key === 'Escape') setOpen(false);
          }}
          className="w-full bg-transparent text-sm text-[#172f50] outline-none placeholder:text-[#94a3b8]"
        />
        {loading && <span className="h-3.5 w-3.5 shrink-0 animate-spin rounded-full border-2 border-[#d7e0eb] border-t-[#257de0]" aria-hidden />}
      </div>
      {open && q.trim() && (
        <ul id={listId} role="listbox" className="absolute z-40 mt-1 max-h-80 w-full min-w-[300px] overflow-auto rounded-lg border border-[#e3e9f1] bg-white p-1 shadow-lg">
          {hits.length === 0 && !loading && <li className="px-3 py-2.5 text-sm text-[#63768e]">No matches. Try the company name, or check the spelling.</li>}
          {hits.map((h, i) => {
            const taken = excluded.has(h.symbol);
            return (
              <li key={h.symbol} role="option" aria-selected={i === active} aria-disabled={taken}
                onMouseEnter={() => setActive(i)}
                onMouseDown={(e) => {
                  e.preventDefault();
                  if (!taken) choose(h);
                }}
                className={`flex cursor-pointer items-center gap-3 rounded-md px-2.5 py-2 ${i === active ? 'bg-[#f2f7fd]' : ''} ${taken ? 'cursor-default opacity-50' : ''}`}>
                <TickerLogo ticker={h.symbol} size={30} />
                <span className="min-w-0 flex-1">
                  <span className="flex items-center gap-2">
                    <span className="text-sm font-semibold text-[#172f50]">{h.symbol}</span>
                    {h.sp500 && <Chip tone="accent">S&amp;P 500</Chip>}
                    {h.researchEtf && <Chip tone="accent">Research ETF</Chip>}
                    {h.type === 'ETF' && !h.researchEtf && <Chip>ETF</Chip>}
                  </span>
                  <span className="block truncate text-xs text-[#63768e]">{h.name}{h.sector ? ` · ${h.sector}` : ''}</span>
                </span>
                <span className="shrink-0 text-[11px] font-medium uppercase text-[#94a3b8]">{taken ? 'added' : h.exchange}</span>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

export interface HoldingRow {
  ticker: string;
  weight: string;
}

/** Ticker + weight rows with logos and names; failed tickers get an inline replacement search. */
export function HoldingsEditor({ rows, onChange, max = 25, errors = {}, label = 'Holdings' }: {
  rows: HoldingRow[];
  onChange: (rows: HoldingRow[]) => void;
  max?: number;
  /** Ticker → reason, for tickers whose prices could not be retrieved. */
  errors?: Record<string, string>;
  label?: string;
}) {
  const names = useTickerNames(rows.map((r) => r.ticker));
  const total = rows.reduce((a, r) => a + (parseFloat(r.weight) || 0), 0);
  const maxW = Math.max(...rows.map((r) => parseFloat(r.weight) || 0), 1);
  const errorOf = (t: string) => errors[displayTicker(t)] ?? errors[t.toUpperCase()];
  const update = useCallback((i: number, patch: Partial<HoldingRow>) => onChange(rows.map((r, j) => (j === i ? { ...r, ...patch } : r))), [rows, onChange]);

  const add = (symbols: string[]) => {
    const have = new Set(rows.map((r) => displayTicker(r.ticker)));
    const fresh = symbols.map(displayTicker).filter((s) => !have.has(s)).slice(0, Math.max(0, max - rows.length));
    if (!fresh.length) return;
    // New holdings start at the average weight so the basket stays balanced.
    const w = rows.length ? (total / rows.length).toFixed(1) : '10';
    onChange([...rows, ...fresh.map((ticker) => ({ ticker, weight: w }))]);
  };

  return (
    <div className="space-y-3" aria-label={label}>
      <div className="overflow-hidden rounded-xl border border-[#e3e9f1]">
        {rows.length === 0 && <p className="px-4 py-6 text-center text-sm text-[#63768e]">No holdings yet. Search for a company or ticker below.</p>}
        {rows.map((r, i) => {
          const err = errorOf(r.ticker);
          const share = total > 0 ? (parseFloat(r.weight) || 0) / total : 0;
          return (
            <div key={`${r.ticker}-${i}`} className={`border-b border-[#eef2f6] last:border-0 ${err ? 'bg-red-50/60' : 'bg-white'}`}>
              <div className="grid grid-cols-[minmax(0,1fr)_minmax(80px,140px)_96px_32px] items-center gap-3 px-3 py-2.5">
                {err ? (
                  <span className="flex min-w-0 items-center gap-2.5">
                    <TickerLogo ticker={r.ticker} size={32} />
                    <span className="min-w-0">
                      <span className="block text-sm font-semibold text-[#172f50]">{displayTicker(r.ticker)}</span>
                      <span className="block truncate text-xs text-[#63768e]">Not found</span>
                    </span>
                  </span>
                ) : <TickerCell ticker={r.ticker} name={names[r.ticker] || null} size={32} />}
                <span className="hidden sm:block">
                  <WeightBar value={parseFloat(r.weight) || 0} max={maxW} />
                  <span className="mt-1 block text-[11px] tabular-nums text-[#63768e]">{(share * 100).toFixed(1)}% after rescaling</span>
                </span>
                <label className="flex items-center rounded-md border border-[#d7e0eb] bg-white pr-2 focus-within:border-[#257de0]">
                  <span className="sr-only">Weight of {displayTicker(r.ticker)}</span>
                  <input aria-label={`Weight ${i + 1}`} type="number" min="0" step="0.5" value={r.weight}
                    onChange={(e) => update(i, { weight: e.target.value })}
                    className="w-full rounded-md bg-transparent px-2 py-1.5 text-right text-sm tabular-nums text-[#172f50] outline-none" />
                  <span className="text-xs text-[#94a3b8]">%</span>
                </label>
                <button type="button" aria-label={`Remove ${displayTicker(r.ticker)}`} onClick={() => onChange(rows.filter((_, j) => j !== i))}
                  className="rounded-md p-1.5 text-[#94a3b8] hover:bg-[#f4f7fb] hover:text-[#b42318]">
                  <X size={16} />
                </button>
              </div>
              {err && (
                <div className="flex flex-wrap items-center gap-3 px-3 pb-3">
                  <span className="flex items-center gap-1.5 text-xs text-red-800"><AlertTriangle size={13} aria-hidden /> {err}</span>
                  <div className="min-w-[260px] flex-1">
                    <TickerSearch compact label={`Replace ${displayTicker(r.ticker)}`} placeholder={`Replace ${displayTicker(r.ticker)}: search the company name…`}
                      exclude={rows.map((x) => x.ticker)} onSelect={(h) => update(i, { ticker: h.symbol })} />
                  </div>
                </div>
              )}
            </div>
          );
        })}
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <div className="min-w-[260px] flex-1">
          {rows.length < max ? (
            <TickerSearch label="Add a holding" placeholder="Add a stock or ETF: search a company or ticker…" exclude={rows.map((r) => r.ticker)}
              onSelect={(h) => add([h.symbol])} onPasteList={add} />
          ) : (
            <p className="text-xs text-[#63768e]">Up to {max} holdings.</p>
          )}
        </div>
        <button type="button" onClick={() => onChange(rows.map((r) => ({ ...r, weight: (100 / Math.max(rows.length, 1)).toFixed(2) })))} disabled={!rows.length}
          className="inline-flex items-center gap-1.5 rounded-lg border border-[#d7e0eb] px-3 py-2 text-sm text-[#172f50] hover:bg-[#f7f9fc] disabled:opacity-40">
          <Scale size={14} aria-hidden /> Equal weight
        </button>
        <span className={`text-xs tabular-nums ${Math.abs(total - 100) < 0.05 ? 'text-[#63768e]' : 'text-amber-800'}`}>
          Total {total.toFixed(1)}%{Math.abs(total - 100) < 0.05 ? '' : ' (rescaled to 100%)'}
        </span>
      </div>
    </div>
  );
}

/** A list of tickers as removable chips with logos, plus search to add (the optimizer's stock selection). */
export function TickerChips({ tickers, onChange, max = 600, skipped = {} }: {
  tickers: string[];
  onChange: (t: string[]) => void;
  max?: number;
  skipped?: Record<string, string>;
}) {
  const openDetail = useStockDetail();
  const add = (list: string[]) => {
    const set = new Set(tickers.map(displayTicker));
    const next = [...tickers];
    for (const t of list.map(displayTicker)) if (!set.has(t) && next.length < max) {
      set.add(t);
      next.push(t);
    }
    onChange(next);
  };
  return (
    <div className="space-y-3">
      <TickerSearch label="Add a ticker" placeholder="Add a company or ticker (or paste a list)…" exclude={tickers} onSelect={(h) => add([h.symbol])} onPasteList={add} />
      <div className="flex max-h-56 flex-wrap gap-1.5 overflow-auto rounded-xl border border-[#e3e9f1] bg-[#fbfcfe] p-2">
        {tickers.length === 0 && <span className="px-1 py-1 text-sm text-[#63768e]">No tickers yet.</span>}
        {tickers.map((t) => {
          const why = skipped[displayTicker(t)];
          return (
            <span key={t} title={why} className={`inline-flex items-center gap-1.5 rounded-full border py-0.5 pl-0.5 pr-1.5 text-xs font-semibold ${why ? 'border-red-200 bg-red-50 text-red-800' : 'border-[#e3e9f1] bg-white text-[#172f50]'}`}>
              {openDetail && !why ? (
                <button type="button" onClick={() => openDetail(displayTicker(t))} title={`Details for ${displayTicker(t)}`} className="inline-flex items-center gap-1.5 text-[#1d5fae] hover:underline">
                  <TickerLogo ticker={t} size={20} />{displayTicker(t)}
                </button>
              ) : (<><TickerLogo ticker={t} size={20} />{displayTicker(t)}</>)}
              <button type="button" aria-label={`Remove ${displayTicker(t)}`} onClick={() => onChange(tickers.filter((x) => x !== t))} className="rounded-full p-0.5 text-[#94a3b8] hover:text-[#b42318]">
                <X size={12} />
              </button>
            </span>
          );
        })}
      </div>
      <div className="flex items-center gap-2 text-xs text-[#63768e]">
        <Plus size={12} aria-hidden /> {tickers.length} ticker{tickers.length === 1 ? '' : 's'}{tickers.length >= max ? ` (maximum ${max})` : ''}
      </div>
    </div>
  );
}
