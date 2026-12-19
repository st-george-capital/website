/**
 * "Update weights according to regime model": a proposal only. Takes the fund's current holdings (or a
 * sample basket for preview), runs the research-selected optimizer for the current regime on those
 * stocks plus the research's fixed-income and alternatives ETFs, and lists the trades that would move
 * the portfolio to the target. Nothing is booked; a Portfolio Manager books trades through the trade form.
 */
import { prepareInputs } from './analyze';
import { loadTotalReturnSeries } from './prices';
import { runOptimizer } from './optimizer-service';
import { describeSymbols } from './symbols';

export interface ProposedTrade {
  ticker: string;
  name: string;
  assetClass: string;
  sector: string;
  currentWeight: number;
  targetWeight: number;
  change: number;
  /** In USD; null when no price is available. */
  price: number | null;
  currency: 'USD' | 'CAD';
  shares: number | null;
  value: number;
  action: 'Buy' | 'Sell' | 'Hold';
}

const display = (t: string) => t.replace(/\.TRT$/, '.TO').replace(/\.TRV$/, '.V');
const PREVIEW_NAV = 1_000_000;

export async function proposeRebalance(body: unknown) {
  const b = (body ?? {}) as Record<string, unknown>;
  const source = b.source === 'basket' ? 'basket' : 'fund';
  const { prepared } = await prepareInputs({ source, holdings: b.holdings, currency: 'USD' });
  const fx = prepared.fx ? prepared.fx.rates[prepared.fx.rates.length - 1] : null;
  const usdPrice = (t: string, close: number, ccy: 'USD' | 'CAD') => (ccy === 'USD' ? close : fx ? close / fx : null);

  // Fund NAV in USD from current prices and cash; a sample basket is shown on $1,000,000.
  let nav = PREVIEW_NAV;
  if (source === 'fund') {
    const invested = prepared.weights.reduce((a, w) => a + w.weight, 0);
    const { prisma } = await import('@/lib/prisma');
    const rows = await prisma.holding.findMany({ where: { assetType: { not: 'Cash' } } });
    const value = rows.reduce((a, h) => {
      const s = Object.values(prepared.series).find((x) => display(x.ticker) === display(h.apiTicker || h.ticker));
      const p = s ? usdPrice(s.ticker, s.lastClose, s.currency) : null;
      return a + (p ? p * h.quantity : 0);
    }, 0);
    nav = invested > 0 ? value / invested : value;
  }

  const stockTickers = prepared.weights.map((w) => w.ticker);
  const opt = await runOptimizer({ universe: 'selection', tickers: stockTickers.map(display), etfSleeve: true, regime: 'current' });

  const current = new Map(prepared.weights.map((w) => [w.ticker, w.weight]));
  const target = new Map(opt.weights.map((w) => [w.ticker, w]));
  const all = [...new Set([...current.keys(), ...target.keys()])];
  const needPrices = all.filter((t) => !prepared.series[t]);
  const extra = needPrices.length ? await loadTotalReturnSeries(needPrices, { topUp: true }) : { series: {}, errors: {} };
  const series = { ...extra.series, ...prepared.series };
  const names = await describeSymbols(all.map(display));

  const trades: ProposedTrade[] = all.map((t): ProposedTrade => {
    const cw = current.get(t) ?? 0;
    const tw = target.get(t)?.weight ?? 0;
    const s = series[t];
    const price = s ? usdPrice(t, s.lastClose, s.currency) : null;
    const value = (tw - cw) * nav;
    const change = tw - cw;
    return {
      ticker: display(t),
      name: target.get(t)?.name && target.get(t)!.name !== t ? target.get(t)!.name : names[display(t)]?.name ?? display(t),
      assetClass: target.get(t)?.assetClass ?? 'equity',
      sector: target.get(t)?.sector ?? names[display(t)]?.sector ?? '—',
      currentWeight: cw,
      targetWeight: tw,
      change,
      price,
      currency: s?.currency ?? 'USD',
      shares: price ? Math.round(value / price) : null,
      value,
      action: Math.abs(change) < 0.0025 ? 'Hold' : change > 0 ? 'Buy' : 'Sell',
    };
  }).sort((a, b) => Math.abs(b.change) - Math.abs(a.change));

  return {
    source,
    nav,
    navIsPreview: source !== 'fund',
    cashWeight: prepared.cashWeight,
    regime: opt.regime,
    probabilities: opt.q,
    choice: opt.choice,
    exAnte: opt.exAnte,
    byAssetClass: opt.byAssetClass,
    factorExposure: opt.factorExposure,
    benchmarkExposure: opt.benchmarkExposure,
    tiltScale: opt.tiltScale,
    notes: opt.notes,
    skipped: opt.skipped,
    runId: opt.runId,
    asOf: opt.asOf,
    turnover: trades.reduce((a, t) => a + Math.abs(t.change), 0) / 2,
    trades,
  };
}
