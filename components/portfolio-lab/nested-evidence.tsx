'use client';

/**
 * Research evidence from the nested walk-forward: every choice is re-made each January from earlier months only.
 * Results are reported for the walk-forward years and, separately, the final two-year test, against 80/20.
 */
import { useMemo, useState } from 'react';
import { Bar, BarChart, CartesianGrid, Line, LineChart, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { chartSeries } from '@/lib/chart-theme';
import { ChartLegend, ChartTooltip, LAB_COLORS, fmtDate, num, pct } from '@/components/portfolio-lab/lab-charts';
import { REGIMES, REGIME_COLORS } from '@/components/portfolio-lab/regime-explainer';
import { Chip, Segmented, TickerCell } from '@/components/portfolio-lab/ui';

/* eslint-disable @typescript-eslint/no-explicit-any */
type Json = any;

export const BENCH = '80/20 SPY/IEF';
export const SCREEN_MODEL = 'Screen + regime-aware (nested)';
export const STRATEGIES: { key: string; label: string; color: string; dash?: string; what: string }[] = [
  { key: SCREEN_MODEL, label: 'Screen + regime-aware', color: chartSeries.primary,
    what: 'Each month: detect the regime, screen the largest S&P 500 stocks on that regime\'s factor profile and keep the top 30, then weight them (with the bond and alternative ETFs) using the optimizer chosen for that regime on the screened stocks themselves. The screen score is also given to the optimizer as a modest return forecast.' },
  { key: 'Regime model (nested)', label: 'Regime-aware, no screen', color: chartSeries.third,
    what: 'Each month: detect the regime and use the optimizer chosen for it, on the whole investable universe (39 sector, style, country, bond and alternative ETFs). No stock screen.' },
  { key: 'Static optimizer (nested)', label: 'No regime, single model', color: '#8a96a8', dash: '5 4',
    what: 'One optimizer setting, ignoring regimes, on the whole universe. Tests whether regime awareness adds anything.' },
  { key: BENCH, label: '80/20 benchmark', color: chartSeries.comparison,
    what: '80% SPY and 20% IEF, rebalanced monthly: the fund mandate every model is judged against.' },
];
const label = (k: string) => STRATEGIES.find((s) => s.key === k)?.label ?? k;
const OPT_KIND: Record<string, { name: string; color: string }> = {
  cvar: { name: 'Mean-CVaR', color: '#214a79' }, rmvo: { name: 'Robust MVO', color: '#5b8fd0' }, erc: { name: 'Risk budgeting', color: '#a9c6ea' },
};
const optOf = (key: string) => OPT_KIND[(key?.split(':')[1] ?? '').split('_')[0]] ?? { name: key, color: '#cbd5e1' };
const pv = (p: number | null | undefined) => (p == null || !Number.isFinite(p) ? '—' : p < 0.001 ? '<0.001' : p.toFixed(2));
type Period = 'walk_forward' | 'final_test' | 'oos_all';

export function periodLabel(n: Json, p: Period) {
  const [a, b] = n.periods[p];
  const yrs = `${a.slice(0, 4)}–${b.slice(0, 4)}`;
  return p === 'walk_forward' ? `Walk-forward ${yrs}` : p === 'final_test' ? `Final test ${yrs}` : `All out-of-sample ${yrs}`;
}

export function NestedSummary({ n }: { n: Json }) {
  const wf = n.metrics.walk_forward;
  const ft = n.metrics.final_test;
  const tw = n.tests.walk_forward;
  const models = STRATEGIES.map((x) => x.key).filter((k) => k !== BENCH);
  const best = Object.entries(tw as Record<string, Json>).filter(([k]) => models.includes(k)).sort((a, b) => b[1].srDiffAnnual - a[1].srDiffAnnual)[0];
  const anySig = Object.entries(tw as Record<string, Json>).some(([k, v]) => models.includes(k) && v.p < 0.05 && v.srDiffAnnual > 0);
  return (
    <div className="space-y-1 text-sm">
      <p className="font-semibold">Research model: not used for fund holdings and not a recommendation.</p>
      <p>
        Tested with a nested walk-forward against the fund&apos;s 80/20 mandate: every setting is re-chosen each January from earlier years only.
        Over {periodLabel(n, 'walk_forward').replace('Walk-forward ', '')} the 80/20 benchmark returned {pct(wf[BENCH].cagr)} a year (Sharpe {num(wf[BENCH].sharpe)});
        screen + regime-aware {pct(wf[SCREEN_MODEL].cagr)} (Sharpe {num(wf[SCREEN_MODEL].sharpe)}), regime-aware without the screen {pct(wf['Regime model (nested)'].cagr)} (Sharpe {num(wf['Regime model (nested)'].sharpe)}).
        {anySig ? '' : ' No model beat the benchmark by a statistically significant margin'}{best ? ` (closest: ${label(best[0])}, Sharpe ${best[1].srDiffAnnual >= 0 ? '+' : ''}${num(best[1].srDiffAnnual)}, p = ${pv(best[1].p)})` : ''}.
        In the {periodLabel(n, 'final_test').replace('Final test ', '')} final test: 80/20 {pct(ft[BENCH].cagr)}, screen + regime-aware {pct(ft[SCREEN_MODEL].cagr)}, regime-aware without the screen {pct(ft['Regime model (nested)'].cagr)} ({n.tests.final_test[SCREEN_MODEL]?.n ?? ''} months; too short to separate skill from luck).
      </p>
    </div>
  );
}

export function StrategyGuide() {
  return (
    <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-4">
      {STRATEGIES.map((s) => (
        <div key={s.key} className="rounded-xl border border-[#e3e9f1] bg-white p-4">
          <p className="flex items-center gap-2 text-sm font-semibold text-[#172f50]">
            <span className="inline-block h-[3px] w-5 rounded-full" style={{ background: s.dash ? `repeating-linear-gradient(90deg, ${s.color} 0 4px, transparent 4px 7px)` : s.color }} />{s.label}
          </p>
          <p className="mt-1.5 text-xs leading-relaxed text-[#63768e]">{s.what}</p>
        </div>
      ))}
    </div>
  );
}

/** Regime in force and the optimizer used each month, aligned under the chart. */
function ModelStrips({ active, from, to }: { active: Json[]; from: string; to: string }) {
  const rows = active.filter((a) => a.date >= from.slice(0, 7) && a.date <= to);
  if (!rows.length) return null;
  const kinds = [...new Set(rows.map((r) => optOf(r.optimizer).name))];
  return (
    <div className="space-y-1.5 pl-12 pr-4">
      {[['Regime', (r: Json) => REGIME_COLORS[r.regime], (r: Json) => r.regime], ['Optimizer', (r: Json) => optOf(r.optimizer).color, (r: Json) => `${optOf(r.optimizer).name} (${r.optimizer.split(':')[2]} constraints), chosen on the screened stocks`]].map(([name, color, text]) => (
        <div key={name as string} className="flex items-center gap-2">
          <span className="w-16 shrink-0 text-[10px] font-semibold uppercase tracking-[0.06em] text-[#63768e]">{name as string}</span>
          <div className="flex h-3.5 flex-1 overflow-hidden rounded">
            {rows.map((r) => (
              <span key={r.date} className="h-full flex-1" style={{ background: (color as (r: Json) => string)(r) }}
                title={`${r.date.slice(0, 7)}: ${(text as (r: Json) => string)(r)}; ${r.picks ?? 0} screened stocks`} />
            ))}
          </div>
        </div>
      ))}
      <div className="flex flex-wrap gap-x-4 gap-y-1 pl-[72px] pt-1 text-[11px] text-[#334155]">
        {REGIMES.map((r) => <span key={r} className="inline-flex items-center gap-1"><span className="h-2 w-2 rounded-full" style={{ background: REGIME_COLORS[r] }} />{r}</span>)}
        <span className="text-[#c7d2df]">|</span>
        {kinds.map((k) => <span key={k} className="inline-flex items-center gap-1"><span className="h-2 w-2 rounded-sm" style={{ background: Object.values(OPT_KIND).find((o) => o.name === k)?.color }} />{k}</span>)}
      </div>
    </div>
  );
}

export function NestedBacktest({ n }: { n: Json }) {
  const [period, setPeriod] = useState<Period>('walk_forward');
  const [shown, setShown] = useState<string[]>(STRATEGIES.map((x) => x.key));
  const [from, to] = n.periods[period] as [string, string];
  const data = useMemo(() => {
    const map = new Map<string, Json>();
    for (const s of STRATEGIES) {
      const pts = ((n.curves[s.key] ?? []) as [string, number][]).filter(([d]) => d <= to);
      const before = pts.filter(([d]) => d < from);
      // Curves start at $1 before their first month, so a period that starts there rebases from 1.
      const base = before.length ? before[before.length - 1][1] : 1;
      if (!base) continue;
      for (const [d, v] of pts) if (d >= from || d === before[before.length - 1]?.[0]) map.set(d, { ...(map.get(d) ?? { date: d }), [s.key]: v / base });
    }
    return [...map.values()].sort((a, b) => a.date.localeCompare(b.date));
  }, [n, from, to]);
  const m = n.metrics[period] as Record<string, Json>;
  const t = n.tests[period] as Record<string, Json>;
  const series = STRATEGIES.filter((s) => shown.includes(s.key));

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Segmented label="Period" value={period} onChange={setPeriod} options={(['walk_forward', 'final_test', 'oos_all'] as const).map((p) => [p, periodLabel(n, p)] as const)} />
        <div className="flex flex-wrap gap-1.5">
          {STRATEGIES.map((s) => {
            const on = shown.includes(s.key);
            return (
              <button key={s.key} aria-pressed={on} onClick={() => setShown((x) => (on ? x.filter((y) => y !== s.key) : [...x, s.key]))}
                className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-medium ${on ? 'border-[#c7d2df] bg-white text-[#172f50]' : 'border-transparent bg-[#f4f7fb] text-[#94a3b8]'}`}>
                <span className="inline-block h-[3px] w-3.5 rounded-full" style={{ background: on ? (s.dash ? `repeating-linear-gradient(90deg, ${s.color} 0 3px, transparent 3px 5px)` : s.color) : '#cbd5e1' }} />{s.label}
              </button>
            );
          })}
        </div>
      </div>
      <div>
        <ChartLegend items={series.map((s) => ({ label: s.label, color: s.color, dashed: !!s.dash }))} />
        <ResponsiveContainer width="100%" height={320}>
          <LineChart data={data} margin={{ top: 8, right: 16, left: 0, bottom: 0 }}>
            <CartesianGrid stroke={LAB_COLORS.grid} vertical={false} />
            <XAxis dataKey="date" tickFormatter={(d: string) => (period === 'final_test' ? `${['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][Number(d.slice(5, 7)) - 1]} ${d.slice(2, 4)}` : d.slice(0, 4))} minTickGap={40} tick={{ fontSize: 11, fill: LAB_COLORS.inkSecondary }} tickLine={false} />
            <YAxis scale="log" domain={['auto', 'auto']} tickFormatter={(v: number) => `$${v.toFixed(v < 10 ? 2 : 1)}`} tick={{ fontSize: 11, fill: LAB_COLORS.inkSecondary }} axisLine={false} tickLine={false} width={52} />
            <Tooltip content={<ChartTooltip format={(v: number) => `$${v.toFixed(2)}`} labelFormat={fmtDate} />} />
            {series.map((s) => <Line key={s.key} type="monotone" dataKey={s.key} name={s.label} stroke={s.color} strokeWidth={s.key === BENCH || !s.dash ? 2 : 1.5} strokeDasharray={s.dash} dot={false} isAnimationActive={false} connectNulls />)}
          </LineChart>
        </ResponsiveContainer>
        <ModelStrips active={n.active} from={from} to={to} />
      </div>
      <div className="overflow-x-auto">
        <table className="w-full">
          <thead>
            <tr className="bg-[#f7f9fc]">
              {['Strategy', 'CAGR', 'Volatility', 'Sharpe', 'Sortino', 'Max drawdown', 'Turnover / yr', 'Sharpe vs 80/20', 'p-value'].map((h, i) => (
                <th key={h} className={`px-3 py-2 text-[11px] font-semibold uppercase tracking-[0.06em] text-[#63768e] ${i ? 'text-right' : 'text-left'}`}>{h}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {STRATEGIES.filter((s) => m[s.key]).map((s) => {
              const x = m[s.key];
              const tt = t[s.key];
              return (
                <tr key={s.key} className={`border-t border-[#eef2f6] ${s.key === BENCH ? 'bg-[#fbfcfe]' : ''}`}>
                  <td className="px-3 py-2.5 text-sm font-semibold text-[#172f50]"><span className="mr-2 inline-block h-[3px] w-4 rounded-full align-middle" style={{ background: s.color }} />{s.label}</td>
                  <td className="px-3 py-2.5 text-right text-sm tabular-nums">{pct(x.cagr)}</td>
                  <td className="px-3 py-2.5 text-right text-sm tabular-nums">{pct(x.vol)}</td>
                  <td className="px-3 py-2.5 text-right text-sm font-semibold tabular-nums text-[#172f50]">{num(x.sharpe)}</td>
                  <td className="px-3 py-2.5 text-right text-sm tabular-nums">{num(x.sortino)}</td>
                  <td className="px-3 py-2.5 text-right text-sm tabular-nums">{pct(x.max_drawdown)}</td>
                  <td className="px-3 py-2.5 text-right text-sm tabular-nums">{x.turnover_annual == null ? '—' : pct(x.turnover_annual, 0)}</td>
                  <td className="px-3 py-2.5 text-right text-sm tabular-nums">{tt ? `${tt.srDiffAnnual >= 0 ? '+' : ''}${num(tt.srDiffAnnual)}` : '—'}</td>
                  <td className="px-3 py-2.5 text-right text-sm tabular-nums">{tt ? pv(tt.p) : '—'}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
        <p className="mt-2 text-xs text-[#63768e]">
          Sharpe difference with 80/20 and its p-value: Ledoit–Wolf (2008) HAC test, monthly returns net of trading costs. {n.nTrials} configurations were tried in total;
          the deflated Sharpe ratio (probability the strategy&apos;s Sharpe is above zero after that many trials) is {Object.entries(n.dsr as Record<string, number>).map(([k, v]) => `${label(k)} ${num(v)}`).join(', ')}.
        </p>
      </div>
    </div>
  );
}

export function ChoicesByYear({ n }: { n: Json }) {
  const years = Object.keys(n.byYear).sort();
  return (
    <div className="overflow-x-auto">
      <table className="w-full">
        <thead>
          <tr className="bg-[#f7f9fc]">
            <th className="px-3 py-2 text-left text-[11px] font-semibold uppercase tracking-[0.06em] text-[#63768e]">Year</th>
            {REGIMES.map((r) => <th key={r} className="px-3 py-2 text-left text-[11px] font-semibold uppercase tracking-[0.06em] text-[#63768e]"><span className="mr-1 inline-block h-2 w-2 rounded-full" style={{ background: REGIME_COLORS[r] }} />{r}</th>)}

          </tr>
        </thead>
        <tbody>
          {years.map((y) => {
            const b = n.byYear[y];
            return (
              <tr key={y} className="border-t border-[#eef2f6]">
                <td className="px-3 py-2 text-sm font-semibold tabular-nums text-[#172f50]">{y}</td>
                {REGIMES.map((r) => {
                  const k = b.regime[r];
                  return (
                    <td key={r} className="px-3 py-2 text-xs text-[#334155]">
                      <span className="inline-flex items-center gap-1.5"><span className="h-2 w-2 rounded-sm" style={{ background: optOf(k).color }} />{optOf(k).name}</span>
                      <span className="block text-[11px] text-[#94a3b8]">{k.split(':')[1].split('_').slice(1).join(' ')} · {k.split(':')[2]}{b.fallback?.[r] ? ' · fallback' : ''}</span>
                      {b.noScreen?.[r] && <span className="block text-[11px] text-[#b6c2d1]">no screen: {optOf(b.noScreen[r]).name}</span>}
                    </td>
                  );
                })}

              </tr>
            );
          })}
        </tbody>
      </table>
      <p className="mt-2 text-xs text-[#63768e]">Screen + regime-aware: the optimizer for each regime, chosen on 1 January from earlier months of the screened-stock results only (grey: the choice for the no-screen model on the ETF universe). &quot;Fallback&quot; means the regime had fewer than 24 past months, so the best overall setting was used.</p>
    </div>
  );
}

const CRISIS_SERIES = [SCREEN_MODEL, 'Regime model (nested)', 'Static optimizer (nested)', BENCH];
export function CrisisChart({ n }: { n: Json }) {
  const rows = (n.stress as Json[]).filter((e) => CRISIS_SERIES.every((k) => e[k])).map((e) => ({
    label: e.label.replace(/ \(.+\)/, ''), ...Object.fromEntries(CRISIS_SERIES.map((k) => [k, e[k].return])),
  }));
  const colors = [chartSeries.primary, chartSeries.third, '#8a96a8', chartSeries.comparison];
  if (!rows.length) return <p className="text-sm text-[#63768e]">No crisis windows fall inside the out-of-sample period.</p>;
  return (
    <div>
      <ChartLegend items={CRISIS_SERIES.map((k, i) => ({ label: label(k), color: colors[i] }))} />
      <ResponsiveContainer width="100%" height={Math.max(280, rows.length * 52)}>
        <BarChart data={rows} layout="vertical" barGap={1} margin={{ top: 4, right: 16, left: 8, bottom: 0 }}>
          <CartesianGrid stroke={LAB_COLORS.grid} horizontal={false} />
          <XAxis type="number" tickFormatter={(v: number) => `${Math.round(v * 100)}%`} tick={{ fontSize: 11, fill: LAB_COLORS.inkSecondary }} axisLine={false} tickLine={false} />
          <YAxis type="category" dataKey="label" width={190} tick={{ fontSize: 11, fill: LAB_COLORS.inkSecondary }} axisLine={false} tickLine={false} />
          <Tooltip content={<ChartTooltip format={(v: number) => pct(v)} />} cursor={{ fill: '#f4f6f9' }} />
          <ReferenceLine x={0} stroke={LAB_COLORS.axis} />
          {CRISIS_SERIES.map((k, i) => <Bar key={k} dataKey={k} name={label(k)} fill={colors[i]} maxBarSize={10} radius={[0, 3, 3, 0]} isAnimationActive={false} />)}
        </BarChart>
      </ResponsiveContainer>
      <p className="mt-1 text-xs text-[#63768e]">Return over each event window at monthly resolution (short events are rounded to whole months). Events before 2009 fall outside the walk-forward period.</p>
    </div>
  );
}

export function CoverageNote({ n }: { n: Json }) {
  const c = n.coverage as Json[];
  const at = (y: number) => c.find((r) => r.year === y);
  const first = at(n.firstYear) ?? c[0];
  const last = c[c.length - 1];
  return (
    <p className="text-xs leading-relaxed text-[#63768e]">
      <Chip>Data note</Chip>{' '}
      Stock strategies use point-in-time S&amp;P 500 membership (fja05680/sp500, MIT licence, plus Wikipedia&apos;s change log). Price data exists for {first.with_prices} of {first.members} members in {first.year}, rising to {last.with_prices} of {last.members} in {last.year};
      the missing ones are mostly companies that failed or were taken over before the data provider&apos;s records, so early stock-based results lean optimistic.
      {n.control?.walk_forward && <> As a check, an equal-weight 80/20 portfolio of every priced member returned {pct(n.control.walk_forward.cagr)} a year (Sharpe {num(n.control.walk_forward.sharpe)}) over the walk-forward, against {pct(n.metrics.walk_forward[BENCH].cagr)} for 80/20.</>}
      {' '}TSX stocks are in the live screen and optimizer but not the backtest (no point-in-time TSX membership is available).
    </p>
  );
}

/** Today's screen + regime-aware portfolio (S&P 500 + TSX screen, optimizer chosen for the regime on screened stocks). */
export function LivePortfolio({ n, onOptimize }: { n: Json; onOptimize?: (tickers: string[]) => void }) {
  const lp = n.livePortfolio;
  if (!lp) return null;
  const rows = Object.entries(lp.weights as Record<string, number>).sort((a, b) => b[1] - a[1]);
  const max = rows[0]?.[1] ?? 1;
  const stocks = rows.filter(([t]) => !['BIL', 'SHY', 'IEF', 'TLT', 'TIP', 'LQD', 'HYG', 'EMB', 'BNDX', 'XBB.TO', 'XSB.TO', 'GLD', 'DBC', 'VNQ', 'IGF', 'DBMF'].includes(t));
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2 text-sm text-[#334155]">
        <Chip tone="accent">{lp.regime}</Chip>
        <span>{optOf(lp.optimizer).name} ({lp.optimizer.split(':')[1].split('_').slice(1).join(' ')}, {lp.optimizer.split(':')[2]} constraints) · as of {lp.asOf} · {stocks.length} stocks, {rows.length - stocks.length} bond and alternative ETFs</span>
        {onOptimize && <button onClick={() => onOptimize(stocks.map(([t]) => t))} className="ml-auto rounded-lg border border-[#d7e0eb] bg-white px-3 py-1.5 text-xs font-medium text-[#172f50] hover:bg-[#f7f9fc]">Open these stocks in the optimizer</button>}
      </div>
      <div className="grid gap-x-6 gap-y-1 sm:grid-cols-2 lg:grid-cols-3">
        {rows.map(([t, w]) => (
          <div key={t} className="grid grid-cols-[minmax(0,1fr)_70px_48px] items-center gap-2 border-b border-[#f1f4f8] py-1.5">
            <TickerCell ticker={t} size={22} />
            <span className="block h-1.5 rounded-full bg-[#eef2f6]"><span className="block h-full rounded-full bg-[#257de0]" style={{ width: `${(w / max) * 100}%` }} /></span>
            <span className="text-right text-xs font-semibold tabular-nums text-[#172f50]">{pct(w, 1)}</span>
          </div>
        ))}
      </div>
      <p className="text-xs text-[#63768e]">Research portfolio, not a recommendation and not booked. The live screen includes large TSX companies alongside the S&amp;P 500.</p>
    </div>
  );
}
