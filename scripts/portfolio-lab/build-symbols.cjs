// Builds the local symbol index used by the ticker search (company-name and typo-tolerant lookup):
//   reports/portfolio-lab/symbols.json
// Sources: Alpha Vantage LISTING_STATUS (all active US stocks and ETFs), the S&P 500 universe file
// (GICS sectors), the research ETFs, and a short list of widely held TSX names (Alpha Vantage's
// listing file is US-only; other TSX names are found live through SYMBOL_SEARCH).
//
//   npm run portfolio-lab:build-symbols
require('@next/env').loadEnvConfig(process.cwd());
const fs = require('node:fs');
const path = require('node:path');

const CACHE = path.join(process.cwd(), '.cache/portfolio-lab/listing_status.csv');
const OUT = path.join(process.cwd(), 'reports/portfolio-lab/symbols.json');

const TSX = [
  ['RY', 'Royal Bank of Canada'], ['TD', 'Toronto-Dominion Bank'], ['BNS', 'Bank of Nova Scotia'], ['BMO', 'Bank of Montreal'],
  ['CM', 'Canadian Imperial Bank of Commerce'], ['NA', 'National Bank of Canada'], ['SHOP', 'Shopify Inc'], ['ENB', 'Enbridge Inc'],
  ['TRP', 'TC Energy Corp'], ['CNQ', 'Canadian Natural Resources Ltd'], ['SU', 'Suncor Energy Inc'], ['CVE', 'Cenovus Energy Inc'],
  ['IMO', 'Imperial Oil Ltd'], ['TOU', 'Tourmaline Oil Corp'], ['PPL', 'Pembina Pipeline Corp'], ['CP', 'Canadian Pacific Kansas City Ltd'],
  ['CNR', 'Canadian National Railway Co'], ['BN', 'Brookfield Corp'], ['BAM', 'Brookfield Asset Management Ltd'], ['MFC', 'Manulife Financial Corp'],
  ['SLF', 'Sun Life Financial Inc'], ['GWO', 'Great-West Lifeco Inc'], ['POW', 'Power Corporation of Canada'], ['IFC', 'Intact Financial Corp'],
  ['FFH', 'Fairfax Financial Holdings Ltd'], ['TRI', 'Thomson Reuters Corp'], ['CSU', 'Constellation Software Inc'], ['OTEX', 'Open Text Corp'],
  ['ATD', 'Alimentation Couche-Tard Inc'], ['L', 'Loblaw Companies Ltd'], ['DOL', 'Dollarama Inc'], ['MRU', 'Metro Inc'],
  ['QSR', 'Restaurant Brands International Inc'], ['WCN', 'Waste Connections Inc'], ['WSP', 'WSP Global Inc'], ['CAE', 'CAE Inc'],
  ['TFII', 'TFI International Inc'], ['NTR', 'Nutrien Ltd'], ['AEM', 'Agnico Eagle Mines Ltd'], ['FNV', 'Franco-Nevada Corp'],
  ['WPM', 'Wheaton Precious Metals Corp'], ['CCO', 'Cameco Corp'], ['FM', 'First Quantum Minerals Ltd'], ['K', 'Kinross Gold Corp'],
  ['BCE', 'BCE Inc'], ['T', 'TELUS Corp'], ['FTS', 'Fortis Inc'], ['EMA', 'Emera Inc'], ['H', 'Hydro One Ltd'], ['MG', 'Magna International Inc'],
  ['GIL', 'Gildan Activewear Inc'], ['STN', 'Stantec Inc'], ['X', 'TMX Group Ltd'],
  ['XIU', 'iShares S&P/TSX 60 Index ETF', 'ETF'], ['XIC', 'iShares Core S&P/TSX Capped Composite Index ETF', 'ETF'],
  ['XBB', 'iShares Core Canadian Universe Bond Index ETF', 'ETF'], ['XSB', 'iShares Core Canadian Short Term Bond Index ETF', 'ETF'],
  ['ZAG', 'BMO Aggregate Bond Index ETF', 'ETF'], ['VFV', 'Vanguard S&P 500 Index ETF', 'ETF'], ['ZSP', 'BMO S&P 500 Index ETF', 'ETF'],
  ['XEQT', 'iShares Core Equity ETF Portfolio', 'ETF'], ['VEQT', 'Vanguard All-Equity ETF Portfolio', 'ETF'], ['VGRO', 'Vanguard Growth ETF Portfolio', 'ETF'],
  ['XGRO', 'iShares Core Growth ETF Portfolio', 'ETF'], ['ZEB', 'BMO Equal Weight Banks Index ETF', 'ETF'], ['VCN', 'Vanguard FTSE Canada All Cap Index ETF', 'ETF'],
];

function parseCsvLine(line) {
  const out = [];
  let cur = '';
  let q = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (q) { if (ch === '"' && line[i + 1] === '"') { cur += '"'; i += 1; } else if (ch === '"') q = false; else cur += ch; }
    else if (ch === '"') q = true;
    else if (ch === ',') { out.push(cur); cur = ''; }
    else cur += ch;
  }
  out.push(cur);
  return out;
}

async function listing() {
  const fresh = fs.existsSync(CACHE) && Date.now() - fs.statSync(CACHE).mtimeMs < 7 * 86400e3;
  if (!fresh) {
    const key = process.env.ALPHA_VANTAGE_API_KEY;
    if (!key) throw new Error('ALPHA_VANTAGE_API_KEY is not set.');
    const res = await fetch(`https://www.alphavantage.co/query?function=LISTING_STATUS&apikey=${key}`);
    const text = await res.text();
    if (!text.startsWith('symbol,')) throw new Error(`Unexpected LISTING_STATUS response: ${text.slice(0, 120)}`);
    fs.mkdirSync(path.dirname(CACHE), { recursive: true });
    fs.writeFileSync(CACHE, text);
  }
  return fs.readFileSync(CACHE, 'utf8').split(/\r?\n/).slice(1).filter(Boolean).map(parseCsvLine);
}

(async () => {
  const rows = await listing();
  const universe = JSON.parse(fs.readFileSync(path.join(process.cwd(), 'reports/portfolio-lab/sp500-universe.json'), 'utf8'));
  const sp = new Map(universe.rows.map((r) => [r.ticker, r]));
  const dash = JSON.parse(fs.readFileSync(path.join(process.cwd(), 'reports/regime-allocation/dashboard.json'), 'utf8'));
  const etfs = new Map(dash.modelState.etfs.map((e) => [e.ticker.replace(/\.TRT$/, '.TO'), e]));

  // [symbol, name, exchange, type, flags]; flags: 1 = S&P 500 member, 2 = research ETF.
  const out = new Map();
  for (const [symbol, name, exchange, type, , , status] of rows) {
    if (status !== 'Active' || !/^[A-Z][A-Z0-9.\-]{0,9}$/.test(symbol)) continue;
    // Skip preferreds, warrants, rights and units: they rarely have usable adjusted history.
    if (/-(P|W|U|R)/.test(symbol) || /\b(warrants?|rights?|units?)\b/i.test(name) || / - (war|wt|rt|unit)/i.test(name)) continue;
    out.set(symbol, [symbol, name, exchange, type === 'ETF' ? 'ETF' : 'Stock', 0]);
  }
  for (const r of universe.rows) {
    // The S&P 500 file uses dotted share classes (BRK.B); drop the hyphenated duplicate.
    if (r.ticker.includes('.')) out.delete(r.ticker.replace('.', '-'));
    const cur = out.get(r.ticker);
    out.set(r.ticker, [r.ticker, cur?.[1] ?? r.name, cur?.[2] ?? 'NYSE', 'Stock', 1, r.sector]);
  }
  for (const [t, e] of etfs) {
    const cur = out.get(t);
    out.set(t, [t, cur?.[1] ?? e.name, cur?.[2] ?? (t.endsWith('.TO') ? 'TSX' : 'NYSE ARCA'), 'ETF', 2]);
  }
  for (const [t, name, type] of TSX) out.set(`${t}.TO`, [`${t}.TO`, name, 'TSX', type ?? 'Stock', etfs.has(`${t}.TO`) ? 2 : 0]);

  const list = [...out.values()].sort((a, b) => (b[4] ? 1 : 0) - (a[4] ? 1 : 0) || a[0].localeCompare(b[0]));
  fs.writeFileSync(OUT, JSON.stringify({ asOf: new Date().toISOString().slice(0, 10), source: 'Alpha Vantage LISTING_STATUS; S&P 500 universe; research ETFs; TSX list', rows: list }));
  console.log(`wrote ${OUT}: ${list.length} symbols (${universe.rows.length} S&P 500, ${etfs.size} research ETFs, ${TSX.length} TSX), ${(fs.statSync(OUT).size / 1024).toFixed(0)} KB`);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
