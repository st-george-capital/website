'use client';

import { Bar, BarChart, CartesianGrid, ReferenceArea, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { chartSeries } from '@/lib/chart-theme';
import { ChartLegend, ChartTooltip, LAB_COLORS, num } from '@/components/portfolio-lab/lab-charts';

/**
 * Factor loadings of one or two portfolios next to the S&P 500, and their tilt z-scores:
 *   z_f = (β_portfolio,f − β_S&P,f) / σ_f
 * where σ_f is the cross-sectional standard deviation of loading f across S&P 500 stocks (duration and
 * credit: across the bond and alternative ETFs). |z| ≥ 1 is a clear tilt; |z| ≥ 2 a strong one.
 */
export interface ExposureSeries {
  name: string;
  loadings: Record<string, number | null | undefined>;
}

const SERIES_COLORS = [chartSeries.primary, chartSeries.third];
const axisTick = { fontSize: 11, fill: LAB_COLORS.inkSecondary };

export function FactorExposureChart({
  factors,
  labels,
  portfolios,
  benchmark,
  scale,
  hideTable = false,
  compact = false,
}: {
  factors: string[];
  labels: Record<string, string>;
  portfolios: ExposureSeries[];
  benchmark: ExposureSeries;
  scale: Record<string, number | undefined> | null | undefined;
  /** Leave out the loading and z-score table (when the page shows its own). */
  hideTable?: boolean;
  /** Stack the two charts (for narrow cards). */
  compact?: boolean;
}) {
  const usable = factors.filter((f) => portfolios.some((p) => Number.isFinite(p.loadings[f] ?? NaN)));
  const loadingRows = usable.map((f) => ({
    factor: labels[f] ?? f,
    ...Object.fromEntries(portfolios.map((p, i) => [`p${i}`, p.loadings[f] ?? null])),
    bench: benchmark.loadings[f] ?? null,
  }));
  const z = (p: ExposureSeries, f: string) => {
    const s = scale?.[f];
    const a = p.loadings[f];
    const b = benchmark.loadings[f] ?? 0;
    return s && s > 1e-9 && a !== null && a !== undefined && Number.isFinite(a) ? (a - b) / s : null;
  };
  const zRows = usable.map((f) => ({ factor: labels[f] ?? f, ...Object.fromEntries(portfolios.map((p, i) => [`p${i}`, z(p, f)])) }));
  const height = Math.max(compact ? 200 : 240, usable.length * ((compact ? 24 : 30) + 10 * portfolios.length));
  const legend = [...portfolios.map((p, i) => ({ label: p.name, color: SERIES_COLORS[i] })), { label: benchmark.name, color: chartSeries.comparison }];

  return (
    <div className="space-y-6">
      <div className={compact ? 'space-y-5' : 'grid gap-6 lg:grid-cols-2'}>
        <div>
          <p className="mb-1 text-sm font-semibold text-[#172f50]">Loadings</p>
          <ChartLegend items={legend} />
          <ResponsiveContainer width="100%" height={height}>
            <BarChart data={loadingRows} layout="vertical" barGap={2} margin={{ top: 4, right: 16, left: 8, bottom: 0 }}>
              <CartesianGrid stroke={LAB_COLORS.grid} horizontal={false} />
              <XAxis type="number" tick={axisTick} axisLine={false} tickLine={false} tickFormatter={(v: number) => num(v, 1)} />
              <YAxis type="category" dataKey="factor" width={compact ? 120 : 150} tick={axisTick} axisLine={false} tickLine={false} />
              <Tooltip content={<ChartTooltip format={(v: number) => num(v)} />} cursor={{ fill: '#f4f6f9' }} />
              <ReferenceLine x={0} stroke={LAB_COLORS.axis} />
              {portfolios.map((p, i) => (
                <Bar key={p.name} dataKey={`p${i}`} name={p.name} fill={SERIES_COLORS[i]} maxBarSize={12} radius={[0, 4, 4, 0]} isAnimationActive={false} />
              ))}
              <Bar dataKey="bench" name={benchmark.name} fill={chartSeries.comparison} maxBarSize={12} radius={[0, 4, 4, 0]} isAnimationActive={false} />
            </BarChart>
          </ResponsiveContainer>
        </div>
        <div>
          <p className="mb-1 text-sm font-semibold text-[#172f50]">Tilt vs the S&amp;P 500 (z-score)</p>
          <ChartLegend items={legend.slice(0, portfolios.length)} />
          {scale ? (
            <ResponsiveContainer width="100%" height={height}>
              <BarChart data={zRows} layout="vertical" barGap={2} margin={{ top: 4, right: 16, left: 8, bottom: 0 }}>
                <CartesianGrid stroke={LAB_COLORS.grid} horizontal={false} />
                <XAxis type="number" tick={axisTick} axisLine={false} tickLine={false} domain={[(min: number) => Math.min(-2.5, Math.floor(min)), (max: number) => Math.max(2.5, Math.ceil(max))]} tickFormatter={(v: number) => num(v, 1)} />
                <YAxis type="category" dataKey="factor" width={compact ? 120 : 150} tick={axisTick} axisLine={false} tickLine={false} />
                <Tooltip content={<ChartTooltip format={(v: number) => `${v >= 0 ? '+' : ''}${num(v)}σ`} />} cursor={{ fill: '#f4f6f9' }} />
                <ReferenceLine x={0} stroke={LAB_COLORS.axis} />
                <ReferenceArea x1={-0.2} x2={0.2} fill="#94a3b8" fillOpacity={0.14} ifOverflow="extendDomain" />
                {[-0.2, 0.2].map((x) => <ReferenceLine key={x} x={x} stroke="#94a3b8" strokeWidth={1} />)}
                {[-2, -1, 1, 2].map((x) => <ReferenceLine key={x} x={x} stroke={LAB_COLORS.axis} strokeDasharray="3 3" />)}
                {portfolios.map((p, i) => (
                  <Bar key={p.name} dataKey={`p${i}`} name={p.name} fill={SERIES_COLORS[i]} maxBarSize={12} radius={[0, 4, 4, 0]} isAnimationActive={false} />
                ))}
              </BarChart>
            </ResponsiveContainer>
          ) : (
            <p className="text-sm text-[#63768e]">Tilt scale unavailable.</p>
          )}
        </div>
      </div>
      {hideTable ? (
        <p className="text-xs text-[#63768e]">
          Tilt z = (portfolio loading − S&amp;P 500 loading) ÷ the spread of that loading across S&amp;P 500 stocks (duration and credit: across the bond and alternative ETFs). Inside ±0.2σ (shaded) the tilt is negligible; beyond ±1σ it is clear and beyond ±2σ strong.
        </p>
      ) : (
      <div className="overflow-x-auto">
        <table className="w-full">
          <thead>
            <tr className="border-b border-[#d7e0eb]">
              <th className="py-2 pr-3 text-left text-[11px] font-semibold uppercase tracking-wide text-[#63768e]">Factor</th>
              {portfolios.map((p) => (
                <th key={p.name} colSpan={2} className="py-2 pr-3 text-right text-[11px] font-semibold uppercase tracking-wide text-[#63768e]">{p.name}: loading · z</th>
              ))}
              <th className="py-2 pr-3 text-right text-[11px] font-semibold uppercase tracking-wide text-[#63768e]">{benchmark.name}</th>
            </tr>
          </thead>
          <tbody>
            {usable.map((f) => (
              <tr key={f} className="border-b border-[#eef2f6]">
                <td className="py-2 pr-3 text-sm text-[#334155]">{labels[f] ?? f}</td>
                {portfolios.flatMap((p) => [
                  <td key={`${p.name}l`} className="py-2 pr-1 text-right text-sm font-semibold tabular-nums text-[#172f50]">{num(p.loadings[f] ?? NaN)}</td>,
                  <td key={`${p.name}z`} className="py-2 pr-3 text-right text-sm tabular-nums text-[#334155]">{(() => { const v = z(p, f); return v === null ? '—' : `${v >= 0 ? '+' : ''}${num(v, 1)}σ`; })()}</td>,
                ])}
                <td className="py-2 pr-3 text-right text-sm tabular-nums text-[#334155]">{num(benchmark.loadings[f] ?? NaN)}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <p className="mt-2 text-xs text-[#63768e]">
          z = (portfolio loading − S&amp;P 500 loading) ÷ the spread of that loading across S&amp;P 500 stocks (duration and credit: across the bond and alternative ETFs). Inside ±0.2σ (shaded) the tilt is negligible; beyond ±1σ it is clear and beyond ±2σ strong.
        </p>
      </div>
      )}
    </div>
  );
}
