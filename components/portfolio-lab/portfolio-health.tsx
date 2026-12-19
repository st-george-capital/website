'use client';

/**
 * Portfolio health at a glance: headline metrics against the S&P 500, plain-language checks
 * (concentration, diversification, risk, drawdown, factor tilts, crises, currency), growth, factor
 * exposures, crisis replays and holdings. Used on the Holdings dashboard and as the Lab's overview.
 */
import { CheckCircle2, CircleAlert, CircleDot } from 'lucide-react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { DrawdownChart, GrowthChart, PairedBars, num, pct } from '@/components/portfolio-lab/lab-charts';
import { FactorExposureChart } from '@/components/portfolio-lab/factor-exposure-chart';
import { Stat, TickerCell, WeightBar } from '@/components/portfolio-lab/ui';
import { useTickerNames } from '@/components/portfolio-lab/ticker-inputs';
import type { AnalysisResult } from '@/lib/portfolio-lab/analyze';
import type { StressReport } from '@/lib/portfolio-lab/stress';

type Status = 'good' | 'watch' | 'flag';
interface Check { label: string; status: Status; detail: string }

const STATUS = {
  good: { icon: CheckCircle2, text: 'Healthy', cls: 'text-[#1f7a4d]', bg: 'bg-[#e7f5ee]' },
  watch: { icon: CircleDot, text: 'Watch', cls: 'text-amber-700', bg: 'bg-amber-50' },
  flag: { icon: CircleAlert, text: 'Review', cls: 'text-[#b42318]', bg: 'bg-red-50' },
} as const;

const pts = (x: number) => `${x >= 0 ? '+' : '−'}${Math.abs(x * 100).toFixed(1)} pts`;

export function healthChecks(r: AnalysisResult, stress: StressReport | null): Check[] {
  const w = [...r.meta.weights].sort((a, b) => b.weight - a.weight);
  const top = w[0];
  const top5 = w.slice(0, 5).reduce((a, x) => a + x.weight, 0);
  const hhi = w.reduce((a, x) => a + x.weight ** 2, 0);
  const eff = hhi > 0 ? 1 / hhi : 0;
  const p = r.metrics.portfolio;
  const b = r.metrics.benchmark;
  const out: Check[] = [];
  out.push({
    label: 'Concentration',
    status: top && top.weight > 0.25 ? 'flag' : top && top.weight > 0.15 ? 'watch' : 'good',
    detail: top ? `Largest holding ${top.ticker.replace(/\.TRT$/, '.TO')} is ${pct(top.weight, 0)}; the top five are ${pct(top5, 0)}.` : 'No holdings.',
  });
  out.push({
    label: 'Diversification',
    status: eff >= 12 ? 'good' : eff >= 6 ? 'watch' : 'flag',
    detail: `Behaves like ${eff.toFixed(1)} equally weighted positions (from ${w.length} holdings).`,
  });
  const volRatio = b.annualVolatility ? p.annualVolatility / b.annualVolatility : 1;
  out.push({
    label: 'Risk vs the market',
    status: volRatio > 1.3 ? 'flag' : volRatio > 1.1 ? 'watch' : 'good',
    detail: `Volatility ${pct(p.annualVolatility)} vs ${pct(b.annualVolatility)} for the S&P 500; beta ${num(r.metrics.relative.beta)}.`,
  });
  const ddGap = p.drawdown.maxDrawdown - b.drawdown.maxDrawdown;
  out.push({
    label: 'Worst fall',
    status: ddGap < -0.1 ? 'flag' : ddGap < -0.03 ? 'watch' : 'good',
    detail: `Maximum drawdown ${pct(p.drawdown.maxDrawdown)} vs ${pct(b.drawdown.maxDrawdown)} for the S&P 500${p.drawdown.recoveryDate ? '' : '; not yet recovered'}.`,
  });
  out.push({
    label: 'Reward for risk',
    status: (p.sharpe ?? 0) >= (b.sharpe ?? 0) ? 'good' : (p.sharpe ?? 0) >= (b.sharpe ?? 0) - 0.2 ? 'watch' : 'flag',
    detail: `Sharpe ratio ${num(p.sharpe)} vs ${num(b.sharpe)} for the S&P 500 over the same period.`,
  });
  const f = r.factors;
  if (f.portfolio && f.benchmark && f.tiltScale) {
    const strong = f.portfolio.loadings
      .map((l, i) => ({ label: l.label.replace(/ \(.+\)/, ''), z: (l.beta - f.benchmark!.loadings[i].beta) / ((f.tiltScale as Record<string, number>)[l.factor] || NaN) }))
      .filter((x) => Number.isFinite(x.z) && Math.abs(x.z) >= 1)
      .sort((a, b2) => Math.abs(b2.z) - Math.abs(a.z));
    out.push({
      label: 'Factor tilts',
      status: strong.some((x) => Math.abs(x.z) >= 2) ? 'watch' : 'good',
      detail: strong.length ? `Leans ${strong.slice(0, 3).map((x) => `${x.z > 0 ? 'towards' : 'away from'} ${x.label.toLowerCase()} (${x.z > 0 ? '+' : '−'}${Math.abs(x.z).toFixed(1)}σ)`).join(', ')} relative to the S&P 500.` : 'No tilt beyond one standard deviation from the S&P 500.',
    });
  }
  if (stress) {
    const crises = stress.events.filter((e) => e.available && e.kind !== 'rally' && e.portfolioReturn !== null);
    const worst = [...crises].sort((a, b2) => (a.relativeReturn ?? 0) - (b2.relativeReturn ?? 0))[0];
    const better = crises.filter((e) => (e.relativeReturn ?? 0) > 0).length;
    if (worst) {
      out.push({
        label: 'Crisis resilience',
        status: better >= crises.length / 2 ? 'good' : better >= crises.length / 3 ? 'watch' : 'flag',
        detail: `Fell less than the S&P 500 in ${better} of ${crises.length} crises; worst relative result: ${worst.label} (${pts(worst.relativeReturn ?? 0)}).`,
      });
    }
  }
  const cad = r.allocation.byCurrency.CAD ?? 0;
  out.push({
    label: 'Currency',
    status: 'good',
    detail: cad > 0 ? `${pct(cad, 0)} in Canadian-dollar assets; the rest in US dollars${r.meta.cashWeight > 0 ? ' and cash' : ''}.` : 'All in US-dollar assets.',
  });
  return out;
}

export function PortfolioHealth({ result, stress, label = 'Portfolio' }: { result: AnalysisResult; stress: StressReport | null; label?: string }) {
  const p = result.metrics.portfolio;
  const b = result.metrics.benchmark;
  const checks = healthChecks(result, stress);
  const names = useTickerNames(result.allocation.holdings.map((h) => h.ticker));
  const f = result.factors;
  const crisis = stress?.events.filter((e) => e.available && e.portfolioReturn !== null).slice(-8) ?? [];
  const maxW = Math.max(...result.allocation.holdings.map((h) => h.weight), 0.01);
  const score = checks.reduce((a, c) => a + (c.status === 'good' ? 2 : c.status === 'watch' ? 1 : 0), 0) / (checks.length * 2);

  return (
    <div className="space-y-6">
      <div className="grid gap-3 sm:grid-cols-3 xl:grid-cols-6">
        <Stat label="Annual return" value={pct(p.cagr)} delta={`${pts(p.cagr - b.cagr)} vs S&P`} deltaGood={p.cagr >= b.cagr} sub={`${result.meta.start.slice(0, 4)}–${result.meta.end.slice(0, 4)}`} />
        <Stat label="Volatility" value={pct(p.annualVolatility)} delta={`${pts(p.annualVolatility - b.annualVolatility)} vs S&P`} deltaGood={p.annualVolatility <= b.annualVolatility} />
        <Stat label="Sharpe ratio" value={num(p.sharpe)} delta={`${num((p.sharpe ?? 0) - (b.sharpe ?? 0))} vs S&P`} deltaGood={(p.sharpe ?? 0) >= (b.sharpe ?? 0)} />
        <Stat label="Max drawdown" value={pct(p.drawdown.maxDrawdown)} delta={`${pts(p.drawdown.maxDrawdown - b.drawdown.maxDrawdown)} vs S&P`} deltaGood={p.drawdown.maxDrawdown >= b.drawdown.maxDrawdown} />
        <Stat label="Beta" value={num(result.metrics.relative.beta)} sub={`correlation ${num(result.metrics.relative.correlation)}`} />
        <Stat label="Alpha (annual)" value={pct(result.metrics.relative.alphaAnnual)} sub={f.portfolio ? `factor alpha ${pct(f.portfolio.alphaAnnual)} (t ${num(f.portfolio.alphaT, 1)})` : undefined} />
      </div>

      <div className="grid gap-6 xl:grid-cols-[1.35fr_1fr]">
        <Card hover={false}>
          <CardHeader>
            <CardTitle>Growth of $1 vs the S&amp;P 500</CardTitle>
            <CardDescription>Total return in {result.meta.base}, log scale, {result.meta.start} to {result.meta.end}.</CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <GrowthChart data={result.curves} benchmarkLabel="S&P 500" portfolioLabel={label} height={260} />
            <DrawdownChart data={result.curves} benchmarkLabel="S&P 500" portfolioLabel={label} />
          </CardContent>
        </Card>
        <Card hover={false}>
          <CardHeader>
            <div className="flex items-start justify-between gap-3">
              <div>
                <CardTitle>Health checks</CardTitle>
                <CardDescription>Plain-language read of the numbers.</CardDescription>
              </div>
              <div className="text-right">
                <p className="text-2xl font-semibold tabular-nums text-[#172f50]">{Math.round(score * 100)}</p>
                <p className="text-[11px] uppercase tracking-[0.06em] text-[#63768e]">health score</p>
              </div>
            </div>
          </CardHeader>
          <CardContent>
            <ul className="divide-y divide-[#eef2f6]">
              {checks.map((c) => {
                const s = STATUS[c.status];
                const Icon = s.icon;
                return (
                  <li key={c.label} className="flex gap-3 py-2.5">
                    <span className={`mt-0.5 inline-flex h-6 shrink-0 items-center gap-1 rounded-full px-2 text-[11px] font-semibold ${s.bg} ${s.cls}`}>
                      <Icon size={13} aria-hidden /> {s.text}
                    </span>
                    <span className="min-w-0">
                      <span className="block text-sm font-semibold text-[#172f50]">{c.label}</span>
                      <span className="block text-xs leading-relaxed text-[#63768e]">{c.detail}</span>
                    </span>
                  </li>
                );
              })}
            </ul>
            <p className="mt-3 text-[11px] text-[#94a3b8]">Score: 2 points per healthy check, 1 per watch, out of the maximum. Thresholds are rules of thumb, not limits.</p>
          </CardContent>
        </Card>
      </div>

      <div className="grid gap-6 xl:grid-cols-2">
        <Card hover={false}>
          <CardHeader>
            <CardTitle>Factor exposures</CardTitle>
            <CardDescription>What drives returns, next to the S&amp;P 500. Stocks on Fama-French factors and momentum; bonds on duration and credit.</CardDescription>
          </CardHeader>
          <CardContent>
            {f.portfolio ? (
              <FactorExposureChart compact factors={f.portfolio.loadings.map((l) => l.factor)} labels={Object.fromEntries(f.portfolio.loadings.map((l) => [l.factor, l.label.replace(/ \(.+\)/, '')]))}
                portfolios={[{ name: label, loadings: Object.fromEntries(f.portfolio.loadings.map((l) => [l.factor, l.beta])) }]}
                benchmark={{ name: 'S&P 500', loadings: Object.fromEntries((f.benchmark?.loadings ?? []).map((l) => [l.factor, l.beta])) }}
                scale={f.tiltScale} hideTable />
            ) : <p className="text-sm text-[#63768e]">{f.note ?? 'Factor exposures are not available.'}</p>}
          </CardContent>
        </Card>
        <Card hover={false}>
          <CardHeader>
            <CardTitle>Recent crises vs the S&amp;P 500</CardTitle>
            <CardDescription>Return through each event window, holding today&apos;s weights.</CardDescription>
          </CardHeader>
          <CardContent>
            {crisis.length ? (
              <PairedBars data={crisis.map((e) => ({ label: e.label.replace(/ \(.+\)/, ''), a: e.portfolioReturn, b: e.benchmarkReturn }))} categoryKey="label" aKey="a" bKey="b" aLabel={label} bLabel="S&P 500" horizontal />
            ) : <p className="text-sm text-[#63768e]">Stress tests are loading or unavailable.</p>}
          </CardContent>
        </Card>
      </div>

      <Card hover={false}>
        <CardHeader>
          <CardTitle>Holdings</CardTitle>
          <CardDescription>Current weights at market value, with the sector or market each holding tracks.</CardDescription>
        </CardHeader>
        <CardContent className="overflow-x-auto">
          <table className="w-full">
            <thead>
              <tr>
                <th className="bg-[#f7f9fc] px-3 py-2 text-left text-[11px] font-semibold uppercase tracking-[0.06em] text-[#63768e] first:rounded-l-md">Holding</th>
                <th className="bg-[#f7f9fc] px-3 py-2 text-left text-[11px] font-semibold uppercase tracking-[0.06em] text-[#63768e]">Sector / market</th>
                <th className="w-[28%] bg-[#f7f9fc] px-3 py-2 text-left text-[11px] font-semibold uppercase tracking-[0.06em] text-[#63768e]">Weight</th>
                <th className="bg-[#f7f9fc] px-3 py-2 text-right text-[11px] font-semibold uppercase tracking-[0.06em] text-[#63768e] last:rounded-r-md">Currency</th>
              </tr>
            </thead>
            <tbody>
              {[...result.allocation.holdings].sort((a, b2) => b2.weight - a.weight).map((h) => (
                <tr key={h.ticker} className="border-b border-[#eef2f6] last:border-0">
                  <td className="px-3 py-2.5"><TickerCell ticker={h.ticker} name={names[h.ticker]} /></td>
                  <td className="px-3 py-2.5 text-sm text-[#334155]">{h.group}{h.groupSource === 'statistical' && <span className="ml-1 text-xs text-[#94a3b8]">(by fit)</span>}</td>
                  <td className="px-3 py-2.5"><span className="flex items-center gap-3"><WeightBar value={h.weight} max={maxW} /><span className="w-14 text-right text-sm font-semibold tabular-nums text-[#172f50]">{pct(h.weight, 1)}</span></span></td>
                  <td className="px-3 py-2.5 text-right text-sm text-[#334155]">{h.currency}</td>
                </tr>
              ))}
              {result.meta.cashWeight > 0 && (
                <tr><td className="px-3 py-2.5 text-sm font-semibold text-[#172f50]">Cash</td><td className="px-3 py-2.5 text-sm text-[#334155]">Cash</td>
                  <td className="px-3 py-2.5"><span className="flex items-center gap-3"><WeightBar value={result.meta.cashWeight} max={maxW} color="#94a3b8" /><span className="w-14 text-right text-sm font-semibold tabular-nums text-[#172f50]">{pct(result.meta.cashWeight, 1)}</span></span></td>
                  <td className="px-3 py-2.5 text-right text-sm text-[#334155]">USD</td></tr>
              )}
            </tbody>
          </table>
        </CardContent>
      </Card>
    </div>
  );
}
