/**
 * Holdings with less price history than the rest of the portfolio.
 *
 * By default the backtest starts when the youngest holding starts ("truncate"). When that cuts the
 * window by more than a year, the analysis reports the short holdings and the caller can rerun with:
 *  - "reallocate": before a holding existed, its weight is spread pro rata over the holdings that did
 *    exist. Implemented by filling the missing days with the weighted return of the available holdings,
 *    which is the same portfolio (with that sleeve rebalanced daily).
 *  - "proxy": before a holding existed, it is replaced by the ETF that tracks it most closely, scaled by
 *    its beta to that ETF (fit on the overlapping history).
 */
import { forwardFill, type TotalReturnSeries } from './prices';
import { PROXY_CANDIDATES, simpleFit } from './stress';
import type { PreparedInputs } from './analyze';

export type ShortHistoryMode = 'truncate' | 'reallocate' | 'proxy';

export const PROXY_NAMES: Record<string, string> = {
  SPY: 'S&P 500 (SPY)', XLK: 'Technology (XLK)', XLF: 'Financials (XLF)', XLV: 'Health care (XLV)', XLE: 'Energy (XLE)',
  XLI: 'Industrials (XLI)', XLY: 'Consumer discretionary (XLY)', XLP: 'Consumer staples (XLP)', IWM: 'US small caps (IWM)',
  EWC: 'Canada (EWC)', EWJ: 'Japan (EWJ)', EWG: 'Germany (EWG)', EWU: 'United Kingdom (EWU)', EEM: 'Emerging markets (EEM)',
  TLT: 'Long Treasuries (TLT)', GLD: 'Gold (GLD)',
};

export interface ShortHolding {
  ticker: string;
  firstDate: string;
  weight: number;
  proxy: { ticker: string; label: string; r2: number; beta: number } | null;
}

export interface ShortHistoryInfo {
  /** Start the backtest could have without the short holdings. */
  possibleStart: string;
  /** Start with every holding present (what "truncate" uses). */
  truncatedStart: string;
  holdings: ShortHolding[];
  mode: ShortHistoryMode;
}

const addDays = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86400e3).toISOString().slice(0, 10);
const returnsOf = (s: TotalReturnSeries) => s.index.map((v, i) => (i === 0 ? NaN : v / s.index[i - 1] - 1));

/** Finds holdings that start more than a year after the rest of the portfolio could. */
export function detectShortHistory(p: PreparedInputs, requestedStart?: string): ShortHistoryInfo | null {
  const firsts = p.weights.map((w) => ({ ...w, firstDate: p.series[w.ticker].dates[0] }));
  if (firsts.length < 2) return null;
  const benchStart = p.benchmark.dates[0];
  const floor = requestedStart && requestedStart > benchStart ? requestedStart : benchStart;
  const sorted = [...firsts].sort((a, b) => a.firstDate.localeCompare(b.firstDate));
  const truncatedStart = sorted[sorted.length - 1].firstDate > floor ? sorted[sorted.length - 1].firstDate : floor;
  // The start the portfolio could have: when holdings carrying at least half of the weight exist,
  // and no earlier than the requested start.
  let cum = 0;
  let median = sorted[0].firstDate;
  for (const h of sorted) {
    cum += h.weight;
    median = h.firstDate;
    if (cum >= 0.5) break;
  }
  const possibleStart = median > floor ? median : floor;
  const short = firsts.filter((h) => h.firstDate > addDays(possibleStart, 365));
  if (!short.length || short.length === firsts.length) return null;

  const holdings: ShortHolding[] = short.map((h) => {
    const s = p.series[h.ticker];
    const own = returnsOf(s);
    let best: ShortHolding['proxy'] = null;
    for (const t of PROXY_CANDIDATES) {
      const ps = p.series[t] ?? (t === 'SPY' ? p.benchmark : undefined);
      if (!ps || t === h.ticker || ps.dates[0] > possibleStart) continue;
      const lv = forwardFill(ps.dates, ps.index, s.dates);
      const pr = lv.map((v, i) => (i === 0 ? NaN : v / lv[i - 1] - 1));
      const fit = simpleFit(own, pr);
      if (fit && (!best || fit.r2 > best.r2)) best = { ticker: t, label: PROXY_NAMES[t] ?? t, r2: fit.r2, beta: fit.beta };
    }
    return { ticker: h.ticker, firstDate: h.firstDate, weight: h.weight, proxy: best };
  });
  return { possibleStart, truncatedStart, holdings, mode: 'truncate' };
}

/** Returns inputs whose short holdings are extended back to the possible start by the chosen method. */
export function extendShortHistory(p: PreparedInputs, info: ShortHistoryInfo, mode: ShortHistoryMode): PreparedInputs {
  if (mode === 'truncate') return p;
  const shortSet = new Set(info.holdings.map((h) => h.ticker));
  const calendar = p.benchmark.dates.filter((d) => d >= info.possibleStart);
  const series = { ...p.series };
  const warnings = [...p.warnings];

  // Daily returns of every holding on the calendar (NaN before it existed).
  const rets: Record<string, number[]> = {};
  for (const w of p.weights) {
    const s = p.series[w.ticker];
    const lv = forwardFill(s.dates, s.index, calendar);
    rets[w.ticker] = lv.map((v, i) => (i === 0 || !Number.isFinite(lv[i - 1]) ? NaN : v / lv[i - 1] - 1));
  }

  for (const h of info.holdings) {
    const s = p.series[h.ticker];
    const before = calendar.filter((d) => d < s.dates[0]);
    if (!before.length) continue;
    let fill: number[];
    if (mode === 'proxy' && h.proxy) {
      const ps = p.series[h.proxy.ticker] ?? p.benchmark;
      const lv = forwardFill(ps.dates, ps.index, calendar);
      fill = before.map((_, i) => (i === 0 ? 0 : h.proxy!.beta * (lv[i] / lv[i - 1] - 1)));
      warnings.push(`${h.ticker}: before ${s.dates[0]}, modelled as ${h.proxy.beta.toFixed(2)} × ${h.proxy.label} (R² ${h.proxy.r2.toFixed(2)} on the overlapping history).`);
    } else {
      // Weighted return of the holdings that existed that day: the short holding's weight is spread over them.
      fill = before.map((_, i) => {
        let num = 0;
        let den = 0;
        for (const w of p.weights) {
          if (shortSet.has(w.ticker)) continue;
          const r = rets[w.ticker][i];
          if (Number.isFinite(r)) {
            num += w.weight * r;
            den += w.weight;
          }
        }
        return den > 0 && i > 0 ? num / den : 0;
      });
      warnings.push(`${h.ticker}: before ${s.dates[0]}, its ${(h.weight * 100).toFixed(1)}% weight is spread pro rata over the holdings that existed.`);
    }
    // Rebuild the index backwards so it joins the real history at its first date.
    const idx = new Array(before.length).fill(0);
    let level = s.index[0];
    // The return into the first real date is unknown (no prior close), so the bridge day is flat.
    for (let i = before.length - 1; i >= 0; i -= 1) {
      idx[i] = level;
      level /= 1 + (fill[i] ?? 0);
    }
    series[h.ticker] = { ...s, dates: [...before, ...s.dates], index: [...idx, ...s.index] };
  }
  return { ...p, series, warnings };
}
