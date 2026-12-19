/**
 * Daily portfolio simulation for the Portfolio Lab.
 *
 * values[t][i] is asset i's simple return from the close of dates[t-1] to the close of dates[t].
 * The portfolio holds the start weights before dates[0], so dates[0]'s return counts. Weights drift
 * with prices; on a rebalance date they are reset to target at that day's close and the trading
 * cost (costBps per unit of value traded) is deducted from that day's return. The first build from
 * cash is not charged. Any weight not allocated (1 - Σw) is cash earning the risk-free rate.
 * Decisions only use data up to the current close, so there is no look-ahead.
 */

export type RebalanceFrequency = 'none' | 'monthly' | 'quarterly';

export interface AlignedReturns {
  tickers: string[];
  dates: string[];
  values: number[][];
}

export interface BacktestOptions {
  rebalance: RebalanceFrequency;
  costBps: number;
  /** Daily risk-free return aligned with dates (cash earns this). */
  rf?: number[];
}

export interface BacktestResult {
  dates: string[];
  returns: number[];
  rebalances: { date: string; turnover: number; cost: number }[];
  /** One-way turnover per year: Σ 0.5·Σ|Δw| over rebalances / years. */
  annualTurnover: number;
  totalCost: number;
  finalWeights: Record<string, number>;
}

function isPeriodEnd(dates: string[], t: number, freq: RebalanceFrequency): boolean {
  if (freq === 'none' || t >= dates.length - 1) return false;
  const cur = dates[t];
  const next = dates[t + 1];
  if (cur.slice(0, 7) === next.slice(0, 7)) return false;
  if (freq === 'monthly') return true;
  const month = Number(cur.slice(5, 7));
  return month % 3 === 0;
}

export function runBacktest(data: AlignedReturns, targetWeights: number[], opts: BacktestOptions): BacktestResult {
  const n = data.tickers.length;
  if (targetWeights.length !== n) throw new Error('One weight per ticker is required.');
  if (targetWeights.some((w) => w < -1e-12)) throw new Error('Weights must be non-negative (long-only).');
  const invested = targetWeights.reduce((s, w) => s + w, 0);
  if (invested > 1 + 1e-9) throw new Error('Weights cannot add up to more than 100%.');

  const rf = opts.rf ?? new Array(data.dates.length).fill(0);
  let w = [...targetWeights];
  let cash = 1 - invested;
  const returns: number[] = [];
  const rebalances: BacktestResult['rebalances'] = [];
  let totalCost = 0;

  for (let t = 0; t < data.dates.length; t += 1) {
    const r = data.values[t];
    let gross = cash * rf[t];
    for (let i = 0; i < n; i += 1) gross += w[i] * r[i];
    // Drift: each sleeve grows with its own return, then renormalise by portfolio growth.
    const growth = 1 + gross;
    w = w.map((x, i) => (x * (1 + r[i])) / growth);
    cash = (cash * (1 + rf[t])) / growth;

    let net = gross;
    if (isPeriodEnd(data.dates, t, opts.rebalance)) {
      let traded = Math.abs(1 - invested - cash);
      for (let i = 0; i < n; i += 1) traded += Math.abs(targetWeights[i] - w[i]);
      const oneWay = traded / 2;
      const cost = (traded * opts.costBps) / 1e4;
      net = (1 + gross) * (1 - cost) - 1;
      totalCost += cost;
      rebalances.push({ date: data.dates[t], turnover: oneWay, cost });
      w = [...targetWeights];
      cash = 1 - invested;
    }
    returns.push(net);
  }

  const years = data.dates.length / 252;
  return {
    dates: data.dates,
    returns,
    rebalances,
    annualTurnover: years > 0 ? rebalances.reduce((s, x) => s + x.turnover, 0) / years : 0,
    totalCost,
    finalWeights: Object.fromEntries(data.tickers.map((tk, i) => [tk, w[i]])),
  };
}
