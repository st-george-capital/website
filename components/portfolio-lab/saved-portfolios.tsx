'use client';

/** Saved-portfolio library (shared by members): load into the Lab, download as reproducible CSV, import, archive. */
import { useCallback, useEffect, useRef, useState } from 'react';
import { Archive, Download, FileUp, GitCompare, Play } from 'lucide-react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Chip, Notice, TickerLogo, displayTicker } from '@/components/portfolio-lab/ui';
import { modelById } from '@/lib/portfolio-lab/models';
import { downloadPortfolioCsv, parsePortfolioCsv, type PortfolioFile } from '@/lib/portfolio-lab/portfolio-csv';

/* eslint-disable @typescript-eslint/no-explicit-any */
type Json = any;

export const toFile = (p: Json): PortfolioFile => ({
  name: p.name, modelId: p.modelId, modelVersion: p.modelVersion, asOf: String(p.asOfDate ?? p.asOf).slice(0, 10),
  params: p.params ?? {}, dataVersion: p.dataVersion ?? {}, created: p.createdAt, holdings: p.holdings,
});

export async function savePortfolio(file: PortfolioFile, notes?: string): Promise<Json> {
  const res = await fetch('/api/portfolio-lab/portfolios', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: file.name, modelId: file.modelId, modelVersion: file.modelVersion, asOf: file.asOf, params: file.params, dataVersion: file.dataVersion, holdings: file.holdings, notes }),
  });
  const j = await res.json();
  if (!res.ok) throw new Error(j.error || 'Saving failed.');
  return j.portfolio;
}

export function SavedPortfolios({ onUse, refreshKey = 0 }: { onUse: (file: PortfolioFile, slot: 'a' | 'b') => void; refreshKey?: number }) {
  const [list, setList] = useState<Json[] | null>(null);
  const [unavailable, setUnavailable] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const load = useCallback(() => {
    fetch('/api/portfolio-lab/portfolios', { cache: 'no-store' })
      .then((r) => r.json())
      .then((j) => {
        setList(j.portfolios ?? []);
        setUnavailable(!!j.unavailable);
      })
      .catch(() => setList([]));
  }, []);
  useEffect(load, [load, refreshKey]);

  const importCsv = async (f: File) => {
    setError(null);
    try {
      const file = parsePortfolioCsv(await f.text(), f.name.replace(/\.csv$/i, ''));
      await savePortfolio(file, `Imported from ${f.name}`);
      setNote(`Saved "${file.name}" (${file.holdings.length} holdings, model ${file.modelId}).`);
      load();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Import failed.');
    }
  };
  const archive = async (id: string) => {
    const res = await fetch(`/api/portfolio-lab/portfolios/${id}`, { method: 'DELETE' });
    const j = await res.json().catch(() => ({}));
    if (!res.ok) setError(j.error || 'Could not remove it.');
    load();
  };

  return (
    <Card hover={false}>
      <CardHeader>
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <CardTitle>Saved portfolios</CardTitle>
            <CardDescription>Screens and optimizer results saved with the model, settings and data version that produced them. Load any two into the Lab to compare. Research only; nothing is booked.</CardDescription>
          </div>
          <div>
            <input ref={fileRef} type="file" accept=".csv,text/csv" className="sr-only" aria-label="Import a portfolio CSV" onChange={(e) => { const f = e.target.files?.[0]; if (f) void importCsv(f); e.target.value = ''; }} />
            <Button variant="outline" size="sm" onClick={() => fileRef.current?.click()} disabled={unavailable}><FileUp size={14} className="mr-1.5" /> Import CSV</Button>
          </div>
        </div>
      </CardHeader>
      <CardContent className="space-y-3">
        {unavailable && <Notice tone="warn">The saved-portfolio table has not been created in the database yet, so saving is off. CSV export and import into the Lab still work.</Notice>}
        {error && <Notice tone="error">{error}</Notice>}
        {note && <Notice>{note}</Notice>}
        {list === null && <div className="space-y-2">{[0, 1, 2].map((i) => <div key={i} className="h-16 animate-pulse rounded-xl bg-[#f1f4f8]" />)}</div>}
        {list?.length === 0 && !unavailable && <p className="py-6 text-center text-sm text-[#63768e]">Nothing saved yet. Save a result from the Optimizer tab, the Stock Screen or the Regime-Aware Optimizer.</p>}
        {list?.map((p) => {
          const m = modelById(p.modelId);
          const holdings = (p.holdings ?? []) as Json[];
          return (
            <div key={p.id} className="flex flex-wrap items-center gap-4 rounded-xl border border-[#e3e9f1] bg-white p-3.5">
              <div className="min-w-[220px] flex-1">
                <p className="text-sm font-semibold text-[#172f50]">{p.name}</p>
                <p className="mt-0.5 flex flex-wrap items-center gap-1.5 text-xs text-[#63768e]">
                  <Chip tone="accent">{m?.name ?? p.modelId}</Chip>
                  <span>as of {String(p.asOfDate).slice(0, 10)} · {holdings.length} holdings · saved by {p.createdByName ?? 'a member'} on {String(p.createdAt).slice(0, 10)}</span>
                </p>
              </div>
              <div className="flex -space-x-1.5">
                {holdings.slice(0, 6).map((h) => <span key={h.ticker} className="rounded-full ring-2 ring-white"><TickerLogo ticker={h.ticker} size={24} /></span>)}
                {holdings.length > 6 && <span className="flex h-6 items-center rounded-full bg-[#eef2f6] px-2 text-[10px] font-semibold text-[#334155] ring-2 ring-white">+{holdings.length - 6}</span>}
              </div>
              <div className="flex flex-wrap gap-1.5">
                <Button size="sm" variant="outline" onClick={() => onUse(toFile(p), 'a')}><Play size={13} className="mr-1" /> Analyze</Button>
                <Button size="sm" variant="outline" onClick={() => onUse(toFile(p), 'b')}><GitCompare size={13} className="mr-1" /> Compare</Button>
                <Button size="sm" variant="outline" onClick={() => downloadPortfolioCsv(toFile(p))} aria-label={`Download ${p.name}`}><Download size={13} /></Button>
                <Button size="sm" variant="outline" onClick={() => void archive(p.id)} aria-label={`Remove ${p.name}`} title="Remove from the library"><Archive size={13} /></Button>
              </div>
              <p className="w-full truncate text-[11px] text-[#94a3b8]">
                {holdings.slice(0, 12).map((h) => `${displayTicker(h.ticker)} ${(h.weight * 100).toFixed(1)}%`).join(' · ')}
                {p.modelVersion ? ` · model version ${p.modelVersion}` : ''}
              </p>
            </div>
          );
        })}
      </CardContent>
    </Card>
  );
}
