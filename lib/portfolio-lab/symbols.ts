import { promises as fs } from 'fs';
import path from 'path';

/**
 * Ticker search by symbol or company name, tolerant of typos ("shopfy" finds Shopify).
 * Local index: reports/portfolio-lab/symbols.json (npm run portfolio-lab:build-symbols), all active US
 * stocks and ETFs plus common TSX names. Alpha Vantage SYMBOL_SEARCH adds names the index lacks.
 */
export interface SymbolHit {
  symbol: string; // display form: AAPL, RY.TO
  name: string;
  exchange: string;
  type: 'Stock' | 'ETF';
  sector: string | null;
  sp500: boolean;
  researchEtf: boolean;
  source: 'index' | 'alpha_vantage';
}

type Row = [string, string, string, 'Stock' | 'ETF', number, string?];

const FILE = path.join(process.cwd(), 'reports', 'portfolio-lab', 'symbols.json');
let cache: { rows: Row[]; norm: string[] } | null = null;

const STOP = /\b(inc|corp|corporation|co|company|ltd|limited|plc|holdings?|group|the|class [a-z]|common stock|ordinary shares|sa|nv|ag|se|lp|llc)\b\.?/g;
export function normalizeName(s: string): string {
  return s.toLowerCase().replace(/&/g, ' and ').replace(STOP, ' ').replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim();
}

async function load() {
  if (cache) return cache;
  const rows = (JSON.parse(await fs.readFile(FILE, 'utf8')) as { rows: Row[] }).rows;
  cache = { rows, norm: rows.map((r) => normalizeName(r[1])) };
  return cache;
}

function trigrams(s: string): Set<string> {
  const p = `  ${s} `;
  const out = new Set<string>();
  for (let i = 0; i < p.length - 2; i += 1) out.add(p.slice(i, i + 3));
  return out;
}

/** Dice similarity of character trigrams; 1 = identical. */
export function similarity(a: string, b: string): number {
  if (!a || !b) return 0;
  const ta = trigrams(a);
  const tb = trigrams(b);
  let common = 0;
  for (const t of ta) if (tb.has(t)) common += 1;
  return (2 * common) / (ta.size + tb.size);
}

function toHit(r: Row, source: SymbolHit['source'] = 'index'): SymbolHit {
  return { symbol: r[0], name: r[1], exchange: r[2], type: r[3], sector: r[5] ?? null, sp500: (r[4] & 1) === 1, researchEtf: (r[4] & 2) === 2, source };
}

export async function searchIndex(query: string, limit = 10): Promise<SymbolHit[]> {
  const { rows, norm } = await load();
  const qU = query.trim().toUpperCase().replace(/\.TRT$/, '.TO');
  const qN = normalizeName(query);
  if (!qU) return [];
  const scored: { i: number; s: number }[] = [];
  for (let i = 0; i < rows.length; i += 1) {
    const sym = rows[i][0];
    const name = norm[i];
    let s = 0;
    if (sym === qU || sym === `${qU}.TO`) s = 1000;
    else if (sym.startsWith(qU)) s = 800 - (sym.length - qU.length) * 10;
    else if (qN && name.startsWith(qN)) s = 700;
    else if (qN && name.split(' ').some((w) => w.startsWith(qN))) s = 600;
    else if (qN.length >= 3 && name.includes(qN)) s = 500;
    else if (qN.length >= 3) {
      // Typos and near-spellings: compare with the start of the name, word by word.
      const head = name.split(' ').slice(0, Math.max(1, qN.split(' ').length)).join(' ');
      const sim = Math.max(similarity(qN, head), similarity(qN, name.slice(0, qN.length + 4)));
      if (sim >= 0.45) s = 300 + sim * 200;
    }
    if (!s) continue;
    const flags = rows[i][4];
    s += (flags & 1 ? 60 : 0) + (flags & 2 ? 40 : 0) + (rows[i][2] === 'TSX' ? 20 : 0) + (rows[i][3] === 'Stock' ? 5 : 0);
    scored.push({ i, s });
  }
  scored.sort((a, b) => b.s - a.s || rows[a.i][0].length - rows[b.i][0].length);
  return scored.slice(0, limit).map(({ i }) => toHit(rows[i]));
}

const avCache = new Map<string, { at: number; hits: SymbolHit[] }>();

/** Alpha Vantage SYMBOL_SEARCH, limited to US and Toronto listings (the ones the Lab can price). */
export async function searchAlphaVantage(query: string): Promise<SymbolHit[]> {
  const key = process.env.ALPHA_VANTAGE_API_KEY;
  const q = query.trim().toLowerCase();
  if (!key || q.length < 2) return [];
  const hit = avCache.get(q);
  if (hit && Date.now() - hit.at < 86400e3) return hit.hits;
  const url = `https://www.alphavantage.co/query?function=SYMBOL_SEARCH&keywords=${encodeURIComponent(q)}&apikey=${key}`;
  const res = await fetch(url, { signal: AbortSignal.timeout(6000) });
  const json = (await res.json()) as { bestMatches?: Record<string, string>[] };
  const hits: SymbolHit[] = (json.bestMatches ?? []).flatMap((m) => {
    const region = m['4. region'];
    const type = m['3. type'] === 'ETF' ? 'ETF' : m['3. type'] === 'Equity' ? 'Stock' : null;
    if (!type) return [];
    if (region === 'United States') return [{ symbol: m['1. symbol'], name: m['2. name'], exchange: 'US', type, sector: null, sp500: false, researchEtf: false, source: 'alpha_vantage' as const }];
    if (region === 'Toronto') return [{ symbol: m['1. symbol'].replace(/\.TRT$/, '.TO'), name: m['2. name'], exchange: 'TSX', type, sector: null, sp500: false, researchEtf: false, source: 'alpha_vantage' as const }];
    return [];
  });
  if (avCache.size > 500) avCache.clear();
  avCache.set(q, { at: Date.now(), hits });
  return hits;
}

export async function searchSymbols(query: string, limit = 10): Promise<SymbolHit[]> {
  const local = await searchIndex(query, limit);
  const strong = local.filter((h) => h.symbol === query.trim().toUpperCase()).length > 0;
  let remote: SymbolHit[] = [];
  if (!strong && query.trim().length >= 3) remote = await searchAlphaVantage(query).catch(() => []);
  const seen = new Set(local.map((h) => h.symbol));
  // Remote names that the index lacks (mostly TSX listings) go after strong local matches.
  return [...local, ...remote.filter((h) => !seen.has(h.symbol))].slice(0, limit);
}

/** Looks up names for a list of tickers (for display next to logos). */
export async function describeSymbols(tickers: string[]): Promise<Record<string, { name: string; type: string; sector: string | null }>> {
  const { rows } = await load();
  const want = new Set(tickers.map((t) => t.toUpperCase().replace(/\.TRT$/, '.TO')));
  const out: Record<string, { name: string; type: string; sector: string | null }> = {};
  for (const r of rows) if (want.has(r[0])) out[r[0]] = { name: r[1], type: r[3], sector: r[5] ?? null };
  return out;
}
