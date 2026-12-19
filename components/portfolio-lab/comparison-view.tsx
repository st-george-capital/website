'use client';

import { useMemo } from 'react';
import { CartesianGrid, Line, LineChart, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { chartSeries } from '@/lib/chart-theme';
import { ChartLegend, ChartTooltip, LAB_COLORS, PairedBars, fmtDate, num, pct } from '@/components/portfolio-lab/lab-charts';
import { TickerCell } from '@/components/portfolio-lab/ui';
import { FactorExposureChart } from '@/components/portfolio-lab/factor-exposure-chart';
import { downloadCsv } from '@/components/portfolio-lab/csv';

/* eslint-disable @typescript-eslint/no-explicit-any */
type Json = any;

const axisTick = { fontSize: 11, fill: LAB_COLORS.inkSecondary };
const COLORS = { a: chartSeries.primary, b: chartSeries.third, bench: chartSeries.comparison };

function Th({ children, right }: { children: React.ReactNode; right?: boolean }) {
  return <th className={`py-2 pr-3 text-[11px] font-semibold uppercase tracking-wide text-[#63768e] ${right ? 'text-right' : 'text-left'}`}>{children}</th>;
}
function Td({ children, right, strong }: { children: React.ReactNode; right?: boolean; strong?: boolean }) {
  return <td className={`py-2 pr-3 text-sm tabular-nums ${right ? 'text-right' : ''} ${strong ? 'font-semibold text-[#172f50]' : 'text-[#334155]'}`}>{children}</td>;
}

/**
 * Joins two curve series on A's dates, taking B's latest value on or before each date. The curves are
 * sampled (about weekly) on each portfolio's own trading calendar, so exact dates rarely coincide.
 */
function mergeCurves(a: Json[], b: Json[], key: 'portfolio' | 'portfolioDrawdown') {
  const out: { date: string; a: number; b: number; bench: number }[] = [];
  let j = -1;
  for (const x of a) {
    while (j + 1 < b.length && b[j + 1].date <= x.date) j += 1;
    if (j < 0) continue;
    out.push({ date: x.date, a: x[key], b: b[j][key], bench: x[key === 'portfolio' ? 'benchmark' : 'benchmarkDrawdown'] });
  }
  return out;
}

export function ComparisonView({ result, nameA, nameB }: { result: Json; nameA: string; nameB: string }) {
  const A = result.a.analysis;
  const B = result.b.analysis;
  const bench = 'S&P 500';
  const growth = useMemo(() => {
    const rows = mergeCurves(A.curves, B.curves, 'portfolio');
    const f = rows[0] ?? { a: 1, b: 1, bench: 1 };
    return rows.map((r) => ({ date: r.date, a: r.a / f.a, b: r.b / f.b, bench: r.bench / f.bench }));
  }, [A, B]);
  const dd = useMemo(() => mergeCurves(A.curves, B.curves, 'portfolioDrawdown'), [A, B]);

  const metricRows: [string, (m: Json) => string, (m: Json) => number][] = [
    ['CAGR', (m) => pct(m.cagr), (m) => m.cagr],
    ['Annual volatility', (m) => pct(m.annualVolatility), (m) => m.annualVolatility],
    ['Sharpe ratio', (m) => num(m.sharpe), (m) => m.sharpe],
    ['Sortino ratio', (m) => num(m.sortino), (m) => m.sortino],
    ['Calmar ratio', (m) => num(m.calmar), (m) => m.calmar],
    ['Max drawdown', (m) => pct(m.drawdown.maxDrawdown), (m) => m.drawdown.maxDrawdown],
    ['1-month CVaR 95%', (m) => pct(m.cvar95Monthly), (m) => m.cvar95Monthly],
    ['Positive months', (m) => pct(m.positiveMonths, 0), (m) => m.positiveMonths],
  ];
  const relRows: [string, (m: Json) => string][] = [
    ['Beta', (m) => num(m.beta)], ['Alpha (annual)', (m) => pct(m.alphaAnnual)], ['Tracking error', (m) => pct(m.trackingError)],
    ['Information ratio', (m) => num(m.informationRatio)], ['Up capture', (m) => num(m.upCapture)], ['Down capture', (m) => num(m.downCapture)],
    ['Months beating S&P', (m) => pct(m.monthlyHitRate, 0)], ['Active return / yr', (m) => pct(m.activeReturnAnnual)],
  ];

  const factorsA = A.factors;
  const factorsB = B.factors;
  const names = (factorsA.portfolio?.loadings ?? factorsB.portfolio?.loadings ?? []).map((l: Json) => l.factor);
  const labels = Object.fromEntries((factorsA.portfolio?.loadings ?? factorsB.portfolio?.loadings ?? []).map((l: Json) => [l.factor, l.label]));
  const loadingsOf = (f: Json) => Object.fromEntries((f.portfolio?.loadings ?? []).map((l: Json) => [l.factor, l.beta]));
  const benchLoadings = Object.fromEntries((factorsA.benchmark?.loadings ?? []).map((l: Json) => [l.factor, l.beta]));

  const groups = [...new Set([...Object.keys(A.allocation.byGroup), ...Object.keys(B.allocation.byGroup)])]
    .map((g) => ({ label: g, a: A.allocation.byGroup[g] ?? 0, b: B.allocation.byGroup[g] ?? 0 }))
    .sort((x, y) => Math.max(y.a, y.b) - Math.max(x.a, x.b));
  const sB = new Map(result.b.stress.events.map((e: Json) => [e.key, e]));
  const events = result.a.stress.events.map((e: Json) => ({ ...e, b: sB.get(e.key) as Json }))
    .filter((e: Json) => e.available || e.b?.available);

  const exportTrades = () => downloadCsv('portfolio-comparison-trades.csv', ['ticker', `weight_${nameA}`, `weight_${nameB}`, 'change'],
    result.holdings.map((h: Json) => [h.ticker, h.a.toFixed(6), h.b.toFixed(6), h.diff.toFixed(6)]));

  return (
    <div className="space-y-6">
      <p className="text-xs text-[#63768e]">
        Both portfolios measured over the same period: {A.meta.start} to {A.meta.end} ({A.meta.base}, rebalanced {A.meta.rebalance}, {A.meta.costBps} bps per unit traded).
      </p>

      <Card hover={false}>
        <CardHeader><CardTitle>Performance and risk</CardTitle><CardDescription>{nameA} vs {nameB} vs the S&amp;P 500.</CardDescription></CardHeader>
        <CardContent className="space-y-5">
          <ChartLegend items={[{ label: nameA, color: COLORS.a }, { label: nameB, color: COLORS.b }, { label: bench, color: COLORS.bench }]} />
          <ResponsiveContainer width="100%" height={300}>
            <LineChart data={growth} margin={{ top: 8, right: 16, left: 0, bottom: 0 }}>
              <CartesianGrid stroke={LAB_COLORS.grid} vertical={false} />
              <XAxis dataKey="date" tickFormatter={(d: string) => d.slice(0, 4)} minTickGap={40} tick={axisTick} tickLine={false} />
              <YAxis scale="log" domain={['auto', 'auto']} tickFormatter={(v: number) => `$${v.toFixed(1)}`} tick={axisTick} axisLine={false} tickLine={false} width={48} />
              <Tooltip content={<ChartTooltip format={(v: number) => `$${v.toFixed(2)}`} labelFormat={fmtDate} />} />
              <Line dataKey="a" name={nameA} stroke={COLORS.a} strokeWidth={2} dot={false} isAnimationActive={false} />
              <Line dataKey="b" name={nameB} stroke={COLORS.b} strokeWidth={2} dot={false} isAnimationActive={false} />
              <Line dataKey="bench" name={bench} stroke={COLORS.bench} strokeWidth={2} dot={false} isAnimationActive={false} />
            </LineChart>
          </ResponsiveContainer>
          <ResponsiveContainer width="100%" height={200}>
            <LineChart data={dd} margin={{ top: 8, right: 16, left: 0, bottom: 0 }}>
              <CartesianGrid stroke={LAB_COLORS.grid} vertical={false} />
              <XAxis dataKey="date" tickFormatter={(d: string) => d.slice(0, 4)} minTickGap={40} tick={axisTick} tickLine={false} />
              <YAxis domain={[(min: number) => Math.floor(min * 10) / 10, 0]} tickFormatter={(v: number) => `${Math.round(v * 100)}%`} tick={axisTick} axisLine={false} tickLine={false} width={48} />
              <Tooltip content={<ChartTooltip format={(v: number) => pct(v)} labelFormat={fmtDate} />} />
              <ReferenceLine y={0} stroke={LAB_COLORS.axis} />
              <Line dataKey="a" name={nameA} stroke={COLORS.a} strokeWidth={2} dot={false} isAnimationActive={false} />
              <Line dataKey="b" name={nameB} stroke={COLORS.b} strokeWidth={2} dot={false} isAnimationActive={false} />
              <Line dataKey="bench" name={bench} stroke={COLORS.bench} strokeWidth={2} dot={false} isAnimationActive={false} />
            </LineChart>
          </ResponsiveContainer>
          <div className="grid gap-6 lg:grid-cols-2">
            <table className="w-full">
              <thead><tr className="border-b border-[#d7e0eb]"><Th>Metric</Th><Th right>{nameA}</Th><Th right>{nameB}</Th><Th right>{bench}</Th></tr></thead>
              <tbody>
                {metricRows.map(([label, fmt]) => (
                  <tr key={label} className="border-b border-[#eef2f6]"><Td>{label}</Td><Td right strong>{fmt(A.metrics.portfolio)}</Td><Td right strong>{fmt(B.metrics.portfolio)}</Td><Td right>{fmt(A.metrics.benchmark)}</Td></tr>
                ))}
              </tbody>
            </table>
            <table className="w-full">
              <thead><tr className="border-b border-[#d7e0eb]"><Th>Relative to the S&amp;P 500</Th><Th right>{nameA}</Th><Th right>{nameB}</Th></tr></thead>
              <tbody>
                {relRows.map(([label, fmt]) => (
                  <tr key={label} className="border-b border-[#eef2f6]"><Td>{label}</Td><Td right strong>{fmt(A.metrics.relative)}</Td><Td right strong>{fmt(B.metrics.relative)}</Td></tr>
                ))}
                <tr className="border-b border-[#eef2f6]"><Td>Turnover / yr</Td><Td right strong>{pct(A.metrics.annualTurnover, 0)}</Td><Td right strong>{pct(B.metrics.annualTurnover, 0)}</Td></tr>
              </tbody>
            </table>
          </div>
        </CardContent>
      </Card>

      <Card hover={false}>
        <CardHeader><CardTitle>Factor exposures</CardTitle><CardDescription>Regression loadings (Newey-West) on the period above; stocks use equity factors, bonds add duration and credit.</CardDescription></CardHeader>
        <CardContent>
          {names.length ? (
            <FactorExposureChart factors={names} labels={labels} portfolios={[{ name: nameA, loadings: loadingsOf(factorsA) }, { name: nameB, loadings: loadingsOf(factorsB) }]}
              benchmark={{ name: bench, loadings: benchLoadings }} scale={factorsA.tiltScale} />
          ) : <p className="text-sm text-[#63768e]">{factorsA.note ?? 'Factor exposures are not available.'}</p>}
        </CardContent>
      </Card>

      <Card hover={false}>
        <CardHeader><CardTitle>Allocation</CardTitle><CardDescription>By recorded sector, or the ETF each holding tracks most closely.</CardDescription></CardHeader>
        <CardContent><PairedBars data={groups} categoryKey="label" aKey="a" bKey="b" aLabel={nameA} bLabel={nameB} horizontal /></CardContent>
      </Card>

      <Card hover={false}>
        <CardHeader><CardTitle>Crisis replays</CardTitle><CardDescription>Each portfolio held from the start of the event window.</CardDescription></CardHeader>
        <CardContent className="overflow-x-auto">
          <table className="w-full">
            <thead><tr className="border-b border-[#d7e0eb]"><Th>Event</Th><Th right>{nameA}</Th><Th right>{nameB}</Th><Th right>{bench}</Th><Th right>{nameB} − {nameA}</Th></tr></thead>
            <tbody>
              {events.map((e: Json) => (
                <tr key={e.key} className="border-b border-[#eef2f6]">
                  <Td strong>{e.label}</Td><Td right>{pct(e.portfolioReturn)}</Td><Td right>{pct(e.b?.portfolioReturn)}</Td><Td right>{pct(e.benchmarkReturn)}</Td>
                  <Td right>{e.portfolioReturn != null && e.b?.portfolioReturn != null ? pct(e.b.portfolioReturn - e.portfolioReturn) : '—'}</Td>
                </tr>
              ))}
            </tbody>
          </table>
        </CardContent>
      </Card>

      <Card hover={false}>
        <CardHeader>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div><CardTitle>Holdings and trades</CardTitle><CardDescription>Weights in each portfolio and the change needed to move from {nameA} to {nameB}. Nothing is booked.</CardDescription></div>
            <button onClick={exportTrades} className="rounded-md border border-[#d7e0eb] px-3 py-1.5 text-sm text-[#172f50] hover:bg-[#f7f9fc]">Download CSV</button>
          </div>
        </CardHeader>
        <CardContent className="max-h-[480px] overflow-auto">
          <table className="w-full">
            <thead className="sticky top-0 bg-white"><tr className="border-b border-[#d7e0eb]"><Th>Ticker</Th><Th right>{nameA}</Th><Th right>{nameB}</Th><Th right>Change</Th></tr></thead>
            <tbody>
              {result.holdings.map((h: Json) => (
                <tr key={h.ticker} className="border-b border-[#eef2f6]">
                  <td className="py-2 pr-3"><TickerCell ticker={h.ticker} size={26} /></td><Td right>{pct(h.a, 1)}</Td><Td right>{pct(h.b, 1)}</Td>
                  <Td right strong>{h.diff > 0 ? '+' : ''}{pct(h.diff, 1)}</Td>
                </tr>
              ))}
            </tbody>
          </table>
        </CardContent>
      </Card>
    </div>
  );
}
