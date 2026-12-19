import { InputError } from './analyze';
import { loadTotalReturnSeries, normalizeTicker } from './prices';
import { runOptimizer } from './optimizer-service';
import { describeSymbols } from './symbols';
import { modelById } from './models';

const display = (t: string) => t.replace(/\.TRT$/, '.TO').replace(/\.TRV$/, '.V');

/** Runs a portfolio model on a list of tickers; returns weights plus everything needed to reproduce it. */
export async function runModel(body: unknown) {
  const b = (body ?? {}) as Record<string, unknown>;
  const modelId = String(b.modelId ?? '');
  const model = modelById(modelId);
  if (!model?.runnable) throw new InputError('Choose a model that can be run on a list of tickers.');
  const tickers = Array.isArray(b.tickers) ? [...new Set((b.tickers as unknown[]).map((t) => String(t).trim().toUpperCase()).filter(Boolean))] : [];
  if (tickers.length < 2) throw new InputError('Add at least two tickers.');
  if (tickers.length > 600) throw new InputError('Use 600 tickers or fewer.');
  const params = (b.params && typeof b.params === 'object' ? b.params : {}) as Record<string, unknown>;
  const asOf = new Date().toISOString().slice(0, 10);

  if (modelId === 'regime-optimizer') {
    const r = await runOptimizer({ universe: 'selection', tickers, etfSleeve: params.etfSleeve !== false, ...params });
    return {
      modelId, modelVersion: String(r.runId), asOf: r.asOf, params: { ...params, tickers },
      dataVersion: { researchRun: r.runId, universe: r.universeAsOf, modelSource: r.modelSource },
      holdings: r.weights.map((w) => ({ ticker: display(w.ticker), weight: w.weight, name: w.name, assetClass: w.assetClass, sector: w.sector })),
      summary: { regime: r.regime, optimizer: r.choice, exAnte: r.exAnte }, notes: r.notes, skipped: r.skipped,
    };
  }

  const norm = tickers.map((t) => {
    try {
      return normalizeTicker(t);
    } catch {
      throw new InputError(`"${t}" is not a valid ticker.`);
    }
  });
  const names = await describeSymbols(norm.map(display));
  let weights: { ticker: string; weight: number }[];
  const skipped: { ticker: string; reason: string }[] = [];
  if (modelId === 'equal-weight') {
    weights = norm.map((t) => ({ ticker: t, weight: 1 / norm.length }));
  } else {
    const loaded = await loadTotalReturnSeries(norm, { topUp: true });
    const vols: { ticker: string; vol: number }[] = [];
    for (const t of norm) {
      const s = loaded.series[t];
      if (!s || s.index.length < 130) {
        skipped.push({ ticker: display(t), reason: loaded.errors[t] ?? 'Less than six months of prices' });
        continue;
      }
      const idx = s.index.slice(-253);
      const r = idx.slice(1).map((v, i) => v / idx[i] - 1);
      const m = r.reduce((a, x) => a + x, 0) / r.length;
      const vol = Math.sqrt(r.reduce((a, x) => a + (x - m) ** 2, 0) / (r.length - 1)) * Math.sqrt(252);
      if (vol > 0) vols.push({ ticker: t, vol });
    }
    if (vols.length < 2) throw new InputError('Fewer than two tickers have enough price history.');
    const inv = vols.reduce((a, v) => a + 1 / v.vol, 0);
    weights = vols.map((v) => ({ ticker: v.ticker, weight: 1 / v.vol / inv }));
  }
  return {
    modelId, modelVersion: null, asOf, params: { ...params, tickers },
    dataVersion: { prices: asOf, volatilityWindow: modelId === 'inverse-vol' ? '252 trading days' : null },
    holdings: weights.map((w) => ({ ticker: display(w.ticker), weight: w.weight, name: names[display(w.ticker)]?.name ?? null, assetClass: 'equity', sector: names[display(w.ticker)]?.sector ?? null })),
    summary: null, notes: [], skipped,
  };
}
