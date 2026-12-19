'use client';

import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  ComposedChart,
  CartesianGrid,
  Legend,
  Line,
  LineChart,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { chartSeries, chartTheme, chartTooltipStyle } from '@/lib/chart-theme';

/**
 * Portfolio Lab charts, using the shared chart theme: portfolio = chartSeries.primary, S&P 500 =
 * chartSeries.comparison. Every chart with the comparison colour ships with a legend and a table.
 */
export const LAB_COLORS = {
  portfolio: chartSeries.primary,
  benchmark: chartSeries.comparison,
  third: chartSeries.third,
  grid: chartTheme.grid,
  axis: '#c2c2c2',
  ink: chartTheme.ink,
  inkSecondary: chartTheme.muted,
  divergingNeg: chartSeries.divergingNegative,
  divergingMid: chartSeries.divergingMidpoint,
  divergingPos: chartSeries.divergingPositive,
};

export const tooltipStyle = chartTooltipStyle;

export function pct(x: number | null | undefined, digits = 1): string {
  if (x === null || x === undefined || !Number.isFinite(x)) return '—';
  return `${(x * 100).toFixed(digits)}%`;
}

export function num(x: number | null | undefined, digits = 2): string {
  if (x === null || x === undefined || !Number.isFinite(x)) return '—';
  return x.toFixed(digits);
}

const axisTick = { fontSize: 11, fill: LAB_COLORS.inkSecondary };

/* eslint-disable @typescript-eslint/no-explicit-any */
/** Tooltip card: date (or category) on top, then one row per series with its colour swatch. */
export function ChartTooltip({ active, payload, label, format = (v: number) => num(v), labelFormat }: any) {
  if (!active || !payload?.length) return null;
  const rows = payload.filter((p: any) => p.value !== null && p.value !== undefined && p.name);
  return (
    <div className="min-w-[160px] rounded-lg border border-[#e3e9f1] bg-white px-3 py-2 text-xs shadow-lg">
      <p className="mb-1.5 font-semibold text-[#172f50]">{labelFormat ? labelFormat(label) : label}</p>
      {rows.map((p: any) => (
        <p key={p.dataKey ?? p.name} className="flex items-center justify-between gap-4 py-0.5">
          <span className="flex items-center gap-1.5 text-[#334155]"><span className="h-2 w-2 rounded-full" style={{ background: p.color ?? p.stroke ?? p.fill }} />{p.name}</span>
          <span className="font-semibold tabular-nums text-[#172f50]">{format(Number(p.value), p)}</span>
        </p>
      ))}
    </div>
  );
}

/** Legend as small swatch chips, left-aligned above the plot. */
export function ChartLegend({ items }: { items: { label: string; color: string; dashed?: boolean }[] }) {
  return (
    <div className="mb-2 flex flex-wrap gap-x-4 gap-y-1">
      {items.map((it) => (
        <span key={it.label} className="inline-flex items-center gap-1.5 text-xs text-[#334155]">
          <span className="inline-block h-[3px] w-4 rounded-full" style={{ background: it.dashed ? `repeating-linear-gradient(90deg, ${it.color} 0 4px, transparent 4px 7px)` : it.color }} />
          {it.label}
        </span>
      ))}
    </div>
  );
}
/* eslint-enable @typescript-eslint/no-explicit-any */

const MONTH_NAMES = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export const fmtDate = (d: string) => (!d || d.length < 10 ? d : `${Number(d.slice(8, 10))} ${MONTH_NAMES[Number(d.slice(5, 7)) - 1]} ${d.slice(0, 4)}`);
const yearTick = (d: string) => d.slice(0, 4);
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
/** Year labels for long spans; month-year (or day-month) labels for short ones, so ticks never repeat. */
function dateTickFor(data: { date: string }[]) {
  if (data.length < 2) return yearTick;
  const days = (Date.parse(data[data.length - 1].date) - Date.parse(data[0].date)) / 86_400_000;
  if (days > 3 * 365) return yearTick;
  if (days > 60) return (d: string) => `${MONTHS[Number(d.slice(5, 7)) - 1]} ${d.slice(2, 4)}`;
  return (d: string) => `${Number(d.slice(8, 10))} ${MONTHS[Number(d.slice(5, 7)) - 1]}`;
}

export function GrowthChart({ data, benchmarkLabel, portfolioLabel = 'Portfolio', height = 300 }: { data: { date: string; portfolio: number; benchmark: number }[]; benchmarkLabel: string; portfolioLabel?: string; height?: number }) {
  return (
    <div>
      <ChartLegend items={[{ label: portfolioLabel, color: LAB_COLORS.portfolio }, { label: benchmarkLabel, color: LAB_COLORS.benchmark }]} />
      <ResponsiveContainer width="100%" height={height}>
        <ComposedChart data={data} margin={{ top: 8, right: 16, left: 0, bottom: 0 }}>
          <defs>
            <linearGradient id="growthFill" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor={LAB_COLORS.portfolio} stopOpacity={0.16} />
              <stop offset="100%" stopColor={LAB_COLORS.portfolio} stopOpacity={0} />
            </linearGradient>
          </defs>
          <CartesianGrid stroke={LAB_COLORS.grid} vertical={false} />
          <XAxis dataKey="date" tickFormatter={dateTickFor(data)} minTickGap={40} tick={axisTick} axisLine={{ stroke: LAB_COLORS.axis }} tickLine={false} />
          <YAxis scale="log" domain={['auto', 'auto']} tickFormatter={(v: number) => `$${v.toFixed(v < 10 ? 1 : 0)}`} tick={axisTick} axisLine={false} tickLine={false} width={48} />
          <Tooltip content={<ChartTooltip format={(v: number) => `$${v.toFixed(2)}`} labelFormat={fmtDate} />} />
          <Area type="monotone" dataKey="portfolio" name={portfolioLabel} stroke={LAB_COLORS.portfolio} strokeWidth={2} fill="url(#growthFill)" dot={false} activeDot={{ r: 4, strokeWidth: 2, stroke: '#fff' }} isAnimationActive={false} baseValue="dataMin" />
          <Line type="monotone" dataKey="benchmark" name={benchmarkLabel} stroke={LAB_COLORS.benchmark} strokeWidth={2} dot={false} activeDot={{ r: 4, strokeWidth: 2, stroke: '#fff' }} isAnimationActive={false} />
        </ComposedChart>
      </ResponsiveContainer>
    </div>
  );
}

export function DrawdownChart({ data, benchmarkLabel, portfolioLabel = 'Portfolio' }: { data: { date: string; portfolioDrawdown: number; benchmarkDrawdown: number }[]; benchmarkLabel: string; portfolioLabel?: string }) {
  return (
    <div>
      <ChartLegend items={[{ label: portfolioLabel, color: LAB_COLORS.portfolio }, { label: benchmarkLabel, color: LAB_COLORS.benchmark }]} />
      <ResponsiveContainer width="100%" height={220}>
        <ComposedChart data={data} margin={{ top: 8, right: 16, left: 0, bottom: 0 }}>
          <CartesianGrid stroke={LAB_COLORS.grid} vertical={false} />
          <XAxis dataKey="date" tickFormatter={dateTickFor(data)} minTickGap={40} tick={axisTick} axisLine={{ stroke: LAB_COLORS.axis }} tickLine={false} />
          <YAxis domain={[(min: number) => Math.floor(min * 10) / 10, 0]} tickFormatter={(v: number) => `${Math.round(v * 100)}%`} tick={axisTick} axisLine={false} tickLine={false} width={48} />
          <Tooltip content={<ChartTooltip format={(v: number) => pct(v)} labelFormat={fmtDate} />} />
          <ReferenceLine y={0} stroke={LAB_COLORS.axis} />
          <Area type="monotone" dataKey="portfolioDrawdown" name={portfolioLabel} stroke={LAB_COLORS.portfolio} strokeWidth={2} fill={LAB_COLORS.portfolio} fillOpacity={0.12} dot={false} isAnimationActive={false} />
          <Line type="monotone" dataKey="benchmarkDrawdown" name={benchmarkLabel} stroke={LAB_COLORS.benchmark} strokeWidth={1.5} dot={false} isAnimationActive={false} />
        </ComposedChart>
      </ResponsiveContainer>
    </div>
  );
}

/** Two series compared per category (annual returns, factor loadings, event returns). */
export function PairedBars({
  data,
  categoryKey,
  aKey,
  bKey,
  aLabel,
  bLabel,
  format = (v: number) => pct(v),
  horizontal = false,
  height,
}: {
  data: Record<string, unknown>[];
  categoryKey: string;
  aKey: string;
  bKey: string;
  aLabel: string;
  bLabel: string;
  format?: (v: number) => string;
  horizontal?: boolean;
  height?: number;
}) {
  const h = height ?? (horizontal ? Math.max(220, data.length * 34) : 260);
  return (
    <div>
    <ChartLegend items={[{ label: aLabel, color: LAB_COLORS.portfolio }, { label: bLabel, color: LAB_COLORS.benchmark }]} />
    <ResponsiveContainer width="100%" height={h}>
      <BarChart data={data} layout={horizontal ? 'vertical' : 'horizontal'} barGap={2} margin={{ top: 8, right: 16, left: horizontal ? 8 : 0, bottom: 0 }}>
        <CartesianGrid stroke={LAB_COLORS.grid} vertical={horizontal} horizontal={!horizontal} />
        {horizontal ? (
          <>
            <XAxis type="number" tickFormatter={format} tick={axisTick} axisLine={false} tickLine={false} />
            <YAxis type="category" dataKey={categoryKey} width={170} tick={axisTick} axisLine={false} tickLine={false} />
          </>
        ) : (
          <>
            <XAxis dataKey={categoryKey} tick={axisTick} axisLine={{ stroke: LAB_COLORS.axis }} tickLine={false} />
            <YAxis tickFormatter={format} tick={axisTick} axisLine={false} tickLine={false} width={52} />
          </>
        )}
        <Tooltip content={<ChartTooltip format={(v: number) => format(v)} />} cursor={{ fill: '#f4f6f9' }} />
        {horizontal ? <ReferenceLine x={0} stroke={LAB_COLORS.axis} /> : <ReferenceLine y={0} stroke={LAB_COLORS.axis} />}
        <Bar dataKey={aKey} name={aLabel} fill={LAB_COLORS.portfolio} maxBarSize={horizontal ? 12 : 18} radius={horizontal ? [0, 4, 4, 0] : [4, 4, 0, 0]} isAnimationActive={false} />
        <Bar dataKey={bKey} name={bLabel} fill={LAB_COLORS.benchmark} maxBarSize={horizontal ? 12 : 18} radius={horizontal ? [0, 4, 4, 0] : [4, 4, 0, 0]} isAnimationActive={false} />
      </BarChart>
    </ResponsiveContainer>
    </div>
  );
}

/** One series of signed values as horizontal bars (risk shares, return attribution, weights). */
export function SingleBars({ data, labelKey, valueKey, name, format = (v: number) => pct(v) }: {
  data: Record<string, unknown>[];
  labelKey: string;
  valueKey: string;
  name: string;
  format?: (v: number) => string;
}) {
  return (
    <ResponsiveContainer width="100%" height={Math.max(180, data.length * 30)}>
      <BarChart data={data} layout="vertical" margin={{ top: 4, right: 24, left: 8, bottom: 0 }}>
        <CartesianGrid stroke={LAB_COLORS.grid} horizontal={false} />
        <XAxis type="number" tickFormatter={format} tick={axisTick} axisLine={false} tickLine={false} />
        <YAxis type="category" dataKey={labelKey} width={190} tick={axisTick} axisLine={false} tickLine={false} />
        <Tooltip content={<ChartTooltip format={(v: number) => format(v)} />} cursor={{ fill: '#f4f6f9' }} />
        <ReferenceLine x={0} stroke={LAB_COLORS.axis} />
        <Bar dataKey={valueKey} name={name} fill={LAB_COLORS.portfolio} maxBarSize={14} radius={[0, 4, 4, 0]} isAnimationActive={false} />
      </BarChart>
    </ResponsiveContainer>
  );
}

/** One series over time (rolling beta, rolling factor exposure). */
export function SingleLine({ data, dataKey, name, format = (v: number) => num(v), reference }: {
  data: Record<string, unknown>[];
  dataKey: string;
  name: string;
  format?: (v: number) => string;
  reference?: number;
}) {
  return (
    <ResponsiveContainer width="100%" height={220}>
      <LineChart data={data} margin={{ top: 8, right: 16, left: 0, bottom: 0 }}>
        <CartesianGrid stroke={LAB_COLORS.grid} vertical={false} />
        <XAxis dataKey="date" tickFormatter={yearTick} minTickGap={40} tick={axisTick} axisLine={{ stroke: LAB_COLORS.axis }} tickLine={false} />
        <YAxis tickFormatter={format} tick={axisTick} axisLine={false} tickLine={false} width={48} domain={['auto', 'auto']} />
        <Tooltip content={<ChartTooltip format={(v: number) => format(v)} labelFormat={fmtDate} />} />
        {reference !== undefined && <ReferenceLine y={reference} stroke={LAB_COLORS.axis} strokeDasharray="4 4" />}
        <Line type="monotone" dataKey={dataKey} name={name} stroke={LAB_COLORS.portfolio} strokeWidth={2} dot={false} isAnimationActive={false} />
      </LineChart>
    </ResponsiveContainer>
  );
}

/** Diverging cell fill for a loading: blue for positive, red for negative, grey near zero. */
export function divergingFill(value: number, scale = 1): string {
  if (!Number.isFinite(value)) return '#ffffff';
  const t = Math.max(-1, Math.min(1, value / scale));
  const mix = (a: string, b: string, k: number) => {
    const pa = [1, 3, 5].map((i) => parseInt(a.slice(i, i + 2), 16));
    const pb = [1, 3, 5].map((i) => parseInt(b.slice(i, i + 2), 16));
    return `#${pa.map((v, i) => Math.round(v + (pb[i] - v) * k).toString(16).padStart(2, '0')).join('')}`;
  };
  return t >= 0 ? mix(LAB_COLORS.divergingMid, LAB_COLORS.divergingPos, t * 0.55) : mix(LAB_COLORS.divergingMid, LAB_COLORS.divergingNeg, -t * 0.55);
}
