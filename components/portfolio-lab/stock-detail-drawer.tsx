'use client';

/**
 * Stock detail panel: opens from any ticker (TickerCell) inside a StockDetailProvider. Shows recent
 * performance vs SPY with a one-year chart, multiples, factor loadings and the latest news, and exports it
 * all as CSV or JSON.
 */
import { useCallback, useEffect, useState } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { CartesianGrid, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { Download, ExternalLink, X } from 'lucide-react';
import { StockDetailContext } from '@/components/portfolio-lab/stock-detail-context';
import { ChartLegend, ChartTooltip, LAB_COLORS, fmtDate, num, pct } from '@/components/portfolio-lab/lab-charts';
import { Chip, Notice, TickerLogo } from '@/components/portfolio-lab/ui';

/* eslint-disable @typescript-eslint/no-explicit-any */
type Json = any;

const MULTIPLES: [string, string, (v: any) => string][] = [
  ['marketCap', 'Market cap', (v) => (v == null ? '—' : v >= 1e12 ? `$${(v / 1e12).toFixed(2)}T` : `$${(v / 1e9).toFixed(1)}B`)],
  ['pe', 'P/E (trailing)', (v) => num(v, 1)],
  ['forwardPe', 'P/E (forward)', (v) => num(v, 1)],
  ['peg', 'PEG', (v) => num(v, 2)],
  ['pb', 'Price / book', (v) => num(v, 1)],
  ['evEbitda', 'EV / EBITDA', (v) => num(v, 1)],
  ['dividendYield', 'Dividend yield', (v) => pct(v, 2)],
  ['profitMargin', 'Profit margin', (v) => pct(v, 1)],
  ['roe', 'Return on equity', (v) => pct(v, 1)],
  ['revenueGrowth', 'Revenue growth (yoy)', (v) => pct(v, 1)],
  ['earningsGrowth', 'Earnings growth (yoy)', (v) => pct(v, 1)],
  ['capmBeta', 'Beta (provider)', (v) => num(v, 2)],
  ['analystTarget', 'Analyst target', (v) => (v == null ? '—' : `$${Number(v).toFixed(2)}`)],
];
const PERF: [string, string, string | null][] = [['r1m', '1 month', 'spy1m'], ['r3m', '3 months', 'spy3m'], ['r6m', '6 months', 'spy6m'], ['ytd', 'Year to date', null], ['r1y', '1 year', 'spy1y'], ['r3yAnnual', '3 years (a year)', null]];

function exportCsv(d: Json) {
  const rows: string[][] = [['section', 'field', 'value']];
  for (const [k, label] of MULTIPLES) rows.push(['fundamentals', label, d.fundamentals?.[k] ?? '']);
  for (const [k, label] of PERF) rows.push(['performance', label, d.performance?.[k] ?? '']);
  if (d.performance) for (const k of ['vol1y', 'maxDrawdown1y', 'spy1y', 'lastPrice']) rows.push(['performance', k, d.performance[k] ?? '']);
  for (const f of d.factors ?? []) rows.push(['factor loading', f.label, f.loading]);
  for (const n of d.news ?? []) rows.push(['news', `${n.published} ${n.source}`, `${n.title} | ${n.sentiment ?? ''} | ${n.url}`]);
  const csv = [`# ${d.ticker} detail, as of ${d.asOf}; fundamentals: ${d.fundamentalsSource}; factors: ${d.factorSource}`,
    ...rows.map((r) => r.map((c) => (/[",\n]/.test(String(c)) ? `"${String(c).replace(/"/g, '""')}"` : String(c))).join(','))].join('\n');
  save(new Blob([csv], { type: 'text/csv' }), `${d.ticker}-detail-${d.asOf}.csv`);
}
function save(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  URL.revokeObjectURL(url);
}

export function StockDetailProvider({ children }: { children: React.ReactNode }) {
  const [ticker, setTicker] = useState<string | null>(null);
  const [data, setData] = useState<Json>(null);
  const [error, setError] = useState<string | null>(null);
  const open = useCallback((t: string) => setTicker(t), []);

  useEffect(() => {
    if (!ticker) return;
    setData(null);
    setError(null);
    fetch(`/api/portfolio-lab/stock/${encodeURIComponent(ticker)}`)
      .then(async (r) => {
        const j = await r.json();
        if (!r.ok) throw new Error(j.error || 'Could not load this stock.');
        setData(j);
      })
      .catch((e) => setError(e instanceof Error ? e.message : 'Could not load this stock.'));
  }, [ticker]);

  const d = data;
  const f = d?.fundamentals ?? {};
  return (
    <StockDetailContext.Provider value={open}>
      {children}
      <Dialog.Root open={!!ticker} onOpenChange={(o) => !o && setTicker(null)}>
        <Dialog.Portal>
          <Dialog.Overlay className="fixed inset-0 z-50 bg-[#0f1f36]/30" />
          <Dialog.Content aria-describedby={undefined} className="fixed inset-y-0 right-0 z-50 flex w-full max-w-[600px] flex-col bg-white shadow-2xl outline-none">
            <div className="flex items-start justify-between gap-3 border-b border-[#eef2f6] px-6 py-5">
              <div className="flex min-w-0 items-center gap-3">
                {ticker && <TickerLogo ticker={ticker} size={44} />}
                <div className="min-w-0">
                  <Dialog.Title className="truncate text-lg font-semibold text-[#172f50]">{f.name || ticker}</Dialog.Title>
                  <p className="text-sm text-[#63768e]">{ticker}{f.sector ? ` · ${f.sector}` : ''}{f.industry ? ` · ${f.industry}` : ''}</p>
                  {d?.performance?.lastPrice != null && <p className="mt-0.5 text-sm tabular-nums text-[#334155]">Last close {d.currency === 'CAD' ? 'C$' : '$'}{Number(d.performance.lastPrice).toFixed(2)} · {d.asOf}</p>}
                </div>
              </div>
              <div className="flex items-center gap-1.5">
                {d && (
                  <>
                    <button onClick={() => exportCsv(d)} className="inline-flex items-center gap-1 rounded-lg border border-[#d7e0eb] px-2.5 py-1.5 text-xs text-[#172f50] hover:bg-[#f7f9fc]"><Download size={13} /> CSV</button>
                    <button onClick={() => save(new Blob([JSON.stringify(d, null, 2)], { type: 'application/json' }), `${d.ticker}-detail-${d.asOf}.json`)} className="inline-flex items-center gap-1 rounded-lg border border-[#d7e0eb] px-2.5 py-1.5 text-xs text-[#172f50] hover:bg-[#f7f9fc]"><Download size={13} /> JSON</button>
                  </>
                )}
                <Dialog.Close aria-label="Close" className="rounded-md p-1.5 text-[#63768e] hover:bg-[#f4f7fb]"><X size={18} /></Dialog.Close>
              </div>
            </div>
            <div className="flex-1 space-y-6 overflow-y-auto px-6 py-5">
              {error && <Notice tone="error">{error}</Notice>}
              {!d && !error && <div className="space-y-3">{[0, 1, 2, 3].map((i) => <div key={i} className="h-24 animate-pulse rounded-xl bg-[#f1f4f8]" />)}</div>}
              {d && (
                <>
                  {d.performance ? (
                    <section>
                      <p className="mb-2 text-[11px] font-semibold uppercase tracking-[0.06em] text-[#63768e]">Recent performance</p>
                      <div className="grid grid-cols-3 gap-2">
                        {PERF.map(([k, label, spyKey]) => {
                          const v = d.performance[k];
                          const b = spyKey ? d.performance[spyKey] : null;
                          return (
                            <div key={k} className="rounded-lg border border-[#eef2f6] px-3 py-2">
                              <p className="text-[11px] text-[#63768e]">{label}</p>
                              <p className="text-base font-semibold tabular-nums text-[#172f50]">{pct(v)}</p>
                              {b != null && <p className="text-[11px] tabular-nums text-[#63768e]">SPY {pct(b)}</p>}
                            </div>
                          );
                        })}
                      </div>
                      <p className="mt-2 text-xs tabular-nums text-[#63768e]">1-year volatility {pct(d.performance.vol1y)} · worst fall in the year {pct(d.performance.maxDrawdown1y)}</p>
                      {d.chart.length > 2 && (
                        <div className="mt-3">
                          <ChartLegend items={[{ label: d.ticker, color: LAB_COLORS.portfolio }, { label: 'SPY', color: LAB_COLORS.benchmark }]} />
                          <ResponsiveContainer width="100%" height={180}>
                            <LineChart data={d.chart} margin={{ top: 4, right: 8, left: 0, bottom: 0 }}>
                              <CartesianGrid stroke={LAB_COLORS.grid} vertical={false} />
                              <XAxis dataKey="date" tickFormatter={(x: string) => x.slice(5, 7) === '01' ? x.slice(0, 4) : ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][Number(x.slice(5, 7)) - 1]} minTickGap={30} tick={{ fontSize: 10, fill: LAB_COLORS.inkSecondary }} tickLine={false} />
                              <YAxis domain={['auto', 'auto']} tickFormatter={(v: number) => `${Math.round((v - 1) * 100)}%`} tick={{ fontSize: 10, fill: LAB_COLORS.inkSecondary }} axisLine={false} tickLine={false} width={40} />
                              <Tooltip content={<ChartTooltip format={(v: number) => pct(v - 1)} labelFormat={fmtDate} />} />
                              <Line dataKey="stock" name={d.ticker} stroke={LAB_COLORS.portfolio} strokeWidth={2} dot={false} isAnimationActive={false} />
                              <Line dataKey="spy" name="SPY" stroke={LAB_COLORS.benchmark} strokeWidth={1.5} dot={false} isAnimationActive={false} />
                            </LineChart>
                          </ResponsiveContainer>
                        </div>
                      )}
                    </section>
                  ) : <Notice tone="warn">No price history: {d.priceError}</Notice>}

                  <section>
                    <p className="mb-2 text-[11px] font-semibold uppercase tracking-[0.06em] text-[#63768e]">Multiples and fundamentals</p>
                    {d.fundamentalsSource === 'not available' ? (
                      <p className="text-sm text-[#63768e]">No company fundamentals for this security. ETFs and funds do not report earnings-based multiples; see the performance and factor loadings instead.</p>
                    ) : (
                    <dl className="grid grid-cols-2 gap-x-6 gap-y-1.5 sm:grid-cols-3">
                      {MULTIPLES.map(([k, label, fmt]) => (
                        <div key={k} className="flex items-baseline justify-between gap-2 border-b border-[#f1f4f8] py-1">
                          <dt className="text-xs text-[#63768e]">{label}</dt><dd className="text-sm font-semibold tabular-nums text-[#172f50]">{fmt(f[k])}</dd>
                        </div>
                      ))}
                    </dl>
                    )}
                    {d.fundamentalsSource !== 'not available' && <p className="mt-1.5 text-[11px] text-[#94a3b8]">Source: {d.fundamentalsSource}.</p>}
                    {f.description && <p className="mt-2 text-xs leading-relaxed text-[#334155]">{f.description}</p>}
                  </section>

                  {d.factors && (
                    <section>
                      <p className="mb-2 text-[11px] font-semibold uppercase tracking-[0.06em] text-[#63768e]">Factor loadings</p>
                      <div className="space-y-1.5">
                        {d.factors.map((x: Json) => {
                          const v = Math.max(-1.5, Math.min(1.5, x.loading - (x.factor === 'MKT' ? 1 : 0)));
                          return (
                            <div key={x.factor} className="grid grid-cols-[110px_1fr_48px] items-center gap-3">
                              <span className="text-sm text-[#334155]">{x.label}</span>
                              <span className="relative h-2.5 rounded-full bg-[#eef2f6]">
                                <span className="absolute inset-y-0 left-1/2 w-px bg-[#c7d2df]" />
                                <span className="absolute inset-y-0 rounded-full" style={{ left: v >= 0 ? '50%' : `${50 + (v / 1.5) * 50}%`, width: `${(Math.abs(v) / 1.5) * 50}%`, background: v >= 0 ? LAB_COLORS.divergingPos : LAB_COLORS.divergingNeg }} />
                              </span>
                              <span className="text-right text-sm font-semibold tabular-nums text-[#172f50]">{num(x.loading)}</span>
                            </div>
                          );
                        })}
                      </div>
                      <p className="mt-1.5 text-[11px] text-[#94a3b8]">{d.factorSource}. Bars show the distance from neutral (market loading measured from 1, the others from 0).</p>
                    </section>
                  )}

                  <section>
                    <p className="mb-2 text-[11px] font-semibold uppercase tracking-[0.06em] text-[#63768e]">Recent news</p>
                    {d.news.length ? (
                      <ul className="divide-y divide-[#eef2f6]">
                        {d.news.map((n: Json) => (
                          <li key={n.url} className="py-2.5">
                            <a href={n.url} target="_blank" rel="noopener noreferrer" className="group inline-flex items-start gap-1 text-sm font-medium text-[#172f50] hover:text-[#1d5fae]">
                              {n.title} <ExternalLink size={12} className="mt-1 shrink-0 opacity-50 group-hover:opacity-100" />
                            </a>
                            <p className="mt-0.5 flex flex-wrap items-center gap-2 text-[11px] text-[#63768e]">
                              <span>{n.source} · {n.published}</span>
                              {n.sentiment && <Chip tone={/Bullish/.test(n.sentiment) ? 'good' : /Bearish/.test(n.sentiment) ? 'warn' : 'neutral'}>{n.sentiment}</Chip>}
                            </p>
                            {n.summary && <p className="mt-1 line-clamp-2 text-xs text-[#334155]">{n.summary}</p>}
                          </li>
                        ))}
                      </ul>
                    ) : <p className="text-sm text-[#63768e]">No recent news{/\.(TO|V)$/.test(d.ticker) ? ' (news covers US listings only)' : ''}.</p>}
                    <p className="mt-1.5 text-[11px] text-[#94a3b8]">News and sentiment labels: Alpha Vantage News &amp; Sentiment. Links open the publisher&apos;s site.</p>
                  </section>
                </>
              )}
            </div>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
    </StockDetailContext.Provider>
  );
}
