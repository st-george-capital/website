/**
 * Reproducible portfolio CSV, shared by every export and import (Stock Screen, Lab, optimizers).
 *
 *   # sgc-portfolio v1
 *   # name: Regime optimizer, Expansion
 *   # model: regime-optimizer
 *   # model_version: 20261218T180653Z
 *   # as_of: 2026-11-30
 *   # params: {"regime":"current","stockCap":0.05}
 *   # data_version: {"researchRun":"20261218T180653Z","universe":"2026-12-18"}
 *   # created: 2026-12-19T10:00:00.000Z
 *   ticker,weight,name,asset_class,sector
 *   AAPL,0.050000,Apple Inc,equity,Information Technology
 *
 * Weights are fractions that sum to 1 (a screen without weights exports equal weights). Spreadsheet
 * programs ignore the "#" lines; the Lab reads them back to show and re-run the model.
 */
export interface PortfolioHolding {
  ticker: string;
  weight: number;
  name?: string | null;
  assetClass?: string | null;
  sector?: string | null;
}

export interface PortfolioFile {
  name: string;
  modelId: string;
  modelVersion?: string | null;
  asOf: string;
  params: Record<string, unknown>;
  dataVersion: Record<string, unknown>;
  created?: string;
  holdings: PortfolioHolding[];
}

const esc = (v: unknown) => {
  const s = v === null || v === undefined ? '' : String(v);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

export function toPortfolioCsv(p: PortfolioFile): string {
  const head = [
    '# sgc-portfolio v1',
    `# name: ${p.name.replace(/\n/g, ' ')}`,
    `# model: ${p.modelId}`,
    `# model_version: ${p.modelVersion ?? ''}`,
    `# as_of: ${p.asOf}`,
    `# params: ${JSON.stringify(p.params ?? {})}`,
    `# data_version: ${JSON.stringify(p.dataVersion ?? {})}`,
    `# created: ${p.created ?? new Date().toISOString()}`,
  ];
  const rows = p.holdings.map((h) => [h.ticker, h.weight.toFixed(6), h.name ?? '', h.assetClass ?? '', h.sector ?? ''].map(esc).join(','));
  return [...head, 'ticker,weight,name,asset_class,sector', ...rows].join('\n') + '\n';
}

function splitLine(line: string): string[] {
  const out: string[] = [];
  let cur = '';
  let q = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (q) {
      if (ch === '"' && line[i + 1] === '"') { cur += '"'; i += 1; } else if (ch === '"') q = false; else cur += ch;
    } else if (ch === '"') q = true;
    else if (ch === ',' || ch === ';' || ch === '\t') { out.push(cur); cur = ''; } else cur += ch;
  }
  out.push(cur);
  return out.map((c) => c.trim());
}

/** Reads a portfolio CSV: the sgc-portfolio format, or any CSV with a ticker (and optional weight) column. */
export function parsePortfolioCsv(text: string, fallbackName = 'Imported portfolio'): PortfolioFile {
  const lines = text.replace(/^﻿/, '').split(/\r?\n/);
  const meta: Record<string, string> = {};
  const body: string[] = [];
  for (const l of lines) {
    if (l.startsWith('#')) {
      const m = l.match(/^#\s*([a-z_]+):\s*(.*)$/i);
      if (m) meta[m[1].toLowerCase()] = m[2].trim();
    } else if (l.trim()) body.push(l);
  }
  if (!body.length) throw new Error('The file has no rows.');
  const header = splitLine(body[0]).map((h) => h.toLowerCase());
  const ti = header.findIndex((h) => ['ticker', 'symbol', 'code'].includes(h));
  const hasHeader = ti >= 0;
  const tickerCol = hasHeader ? ti : 0;
  const wi = header.findIndex((h) => h === 'weight' || h.startsWith('weight_') || h === 'target_weight');
  const col = (name: string) => header.indexOf(name);
  const rows = (hasHeader ? body.slice(1) : body).map(splitLine).filter((c) => c[tickerCol]);
  let holdings: PortfolioHolding[] = rows.map((c) => ({
    ticker: c[tickerCol].toUpperCase(),
    weight: wi >= 0 ? parseFloat(c[wi]) : NaN,
    name: col('name') >= 0 ? c[col('name')] || null : null,
    assetClass: col('asset_class') >= 0 ? c[col('asset_class')] || null : null,
    sector: col('sector') >= 0 ? c[col('sector')] || null : null,
  }));
  if (holdings.some((h) => !Number.isFinite(h.weight))) holdings = holdings.map((h) => ({ ...h, weight: 1 / holdings.length }));
  const total = holdings.reduce((a, h) => a + h.weight, 0);
  // Percent weights (e.g. 25, 25, 50) are rescaled to fractions.
  if (total > 0) holdings = holdings.map((h) => ({ ...h, weight: h.weight / total }));
  const json = (s: string | undefined) => {
    try {
      return s ? JSON.parse(s) : {};
    } catch {
      return {};
    }
  };
  return {
    name: meta.name || fallbackName,
    modelId: meta.model || 'manual',
    modelVersion: meta.model_version || null,
    asOf: meta.as_of || new Date().toISOString().slice(0, 10),
    params: json(meta.params),
    dataVersion: json(meta.data_version),
    created: meta.created,
    holdings,
  };
}

export function downloadPortfolioCsv(p: PortfolioFile) {
  const blob = new Blob([toPortfolioCsv(p)], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `${p.name.replace(/[^a-z0-9]+/gi, '-').replace(/^-|-$/g, '').toLowerCase() || 'portfolio'}-${p.asOf}.csv`;
  a.click();
  URL.revokeObjectURL(url);
}
