import { prisma } from '@/lib/prisma';
import { modelById } from './models';
import { InputError } from './analyze';

/** Validates a saved-portfolio payload (from the Lab, the optimizers or the Stock Screen). */
export function parseSavedPortfolio(body: unknown) {
  const b = (body ?? {}) as Record<string, unknown>;
  const name = String(b.name ?? '').trim().slice(0, 80);
  if (!name) throw new InputError('Give the portfolio a name.');
  const modelId = String(b.modelId ?? 'manual');
  if (!modelById(modelId)) throw new InputError(`Unknown model "${modelId.slice(0, 40)}".`);
  if (!Array.isArray(b.holdings) || !b.holdings.length) throw new InputError('The portfolio has no holdings.');
  if (b.holdings.length > 600) throw new InputError('Save 600 holdings or fewer.');
  const holdings = (b.holdings as Record<string, unknown>[]).map((h) => {
    const ticker = String(h.ticker ?? '').trim().toUpperCase().slice(0, 16);
    const weight = Number(h.weight);
    if (!/^[A-Z0-9][A-Z0-9.\-]{0,15}$/.test(ticker)) throw new InputError(`"${ticker}" is not a valid ticker.`);
    if (!Number.isFinite(weight) || weight < 0) throw new InputError(`${ticker}: weight must be a non-negative number.`);
    return {
      ticker, weight,
      name: h.name ? String(h.name).slice(0, 120) : null,
      assetClass: h.assetClass ? String(h.assetClass).slice(0, 20) : null,
      sector: h.sector ? String(h.sector).slice(0, 60) : null,
    };
  });
  const total = holdings.reduce((a, h) => a + h.weight, 0);
  if (total <= 0) throw new InputError('Weights must add up to more than zero.');
  const asOf = typeof b.asOf === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(b.asOf) ? b.asOf : new Date().toISOString().slice(0, 10);
  const obj = (v: unknown) => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
  const params = obj(b.params);
  const dataVersion = obj(b.dataVersion);
  if (JSON.stringify(params).length > 20000 || JSON.stringify(dataVersion).length > 4000) throw new InputError('Settings are too large to save.');
  return {
    name, modelId,
    modelVersion: b.modelVersion ? String(b.modelVersion).slice(0, 80) : null,
    holdings: holdings.map((h) => ({ ...h, weight: h.weight / total })),
    asOfDate: new Date(`${asOf}T00:00:00Z`),
    params, dataVersion,
    notes: b.notes ? String(b.notes).slice(0, 1000) : null,
  };
}

export const listSaved = () =>
  prisma.savedPortfolio.findMany({ where: { archivedAt: null }, orderBy: { createdAt: 'desc' }, take: 200 });
