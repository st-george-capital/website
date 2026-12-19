// Builds the S&P 500 universe for the Regime Allocation optimizer and stock filter.
//
//   node scripts/portfolio-lab/build-universe.cjs            writes reports/portfolio-lab/sp500-universe.json
//   node scripts/portfolio-lab/build-universe.cjs --refresh  re-downloads prices and fundamentals
//
// Sources: constituents and index weights from State Street's daily SPY holdings file; GICS sector and
// sub-industry from Wikipedia's "List of S&P 500 companies"; daily adjusted prices and company overview
// (valuation, profitability, growth) from Alpha Vantage. Factor loadings use the same estimator as the
// research (lib/portfolio-lab/loadings.ts) with the S&P 500 average loading as the prior.
// Reads factor data from the database (read-only). Raw downloads are cached in .cache/portfolio-lab.
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
require('@next/env').loadEnvConfig(process.cwd());
require('sucrase/register/ts');
const XLSX = require('xlsx');

const originalLoad = Module._load;
Module._load = function (id, parent, isMain) {
  return originalLoad.call(this, id.startsWith('@/') ? path.join(process.cwd(), id.slice(2)) : id, parent, isMain);
};
const { buildIndex } = require(path.join(process.cwd(), 'lib/portfolio-lab/prices.ts'));
const { estimateLoadings, factorSet, loadWeeklyFactors, weeklyReturns, K } = require(path.join(process.cwd(), 'lib/portfolio-lab/loadings.ts'));

const KEY = process.env.ALPHA_VANTAGE_API_KEY;
const CACHE = path.join(process.cwd(), '.cache', 'portfolio-lab');
const OUT = process.argv.includes('--out') ? process.argv[process.argv.indexOf('--out') + 1] : path.join(process.cwd(), 'reports', 'portfolio-lab', 'sp500-universe.json');
const UA = { 'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_6) research-client' };
const REFRESH = process.argv.includes('--refresh');
const MAX_AGE_DAYS = 5;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const num = (v) => (v === undefined || v === null || v === 'None' || v === '-' || v === '' ? null : Number.isFinite(Number(v)) ? Number(v) : null);

async function cached(file, fetcher) {
  const f = path.join(CACHE, file);
  if (!REFRESH && fs.existsSync(f) && (Date.now() - fs.statSync(f).mtimeMs) / 86_400_000 < MAX_AGE_DAYS) return JSON.parse(fs.readFileSync(f, 'utf8'));
  const data = await fetcher();
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, JSON.stringify(data));
  return data;
}

let lastCall = 0;
async function av(params) {
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const wait = 850 - (Date.now() - lastCall);
    if (wait > 0) await sleep(wait);
    lastCall = Date.now();
    const url = `https://www.alphavantage.co/query?${new URLSearchParams({ ...params, apikey: KEY })}`;
    const res = await fetch(url);
    const data = await res.json();
    if (data.Note || data.Information) {
      await sleep(15000 * (attempt + 1));
      continue;
    }
    return data;
  }
  throw new Error(`Alpha Vantage rate limit for ${params.symbol}`);
}

async function constituents() {
  const holdings = await cached('spy-holdings.json', async () => {
    const res = await fetch('https://www.ssga.com/us/en/intermediary/library-content/products/fund-data/etfs/us/holdings-daily-us-en-spy.xlsx', { headers: UA });
    const wb = XLSX.read(Buffer.from(await res.arrayBuffer()));
    const rows = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { header: 1, defval: null });
    const asOf = String(rows.find((r) => r && r[0] === 'Holdings:')?.[1] ?? '').replace('As of ', '');
    const h = rows.findIndex((r) => r && r.includes('Ticker'));
    const head = rows[h];
    const items = rows.slice(h + 1).filter((r) => r && /^[A-Z]{1,5}(\.[A-Z])?$/.test(String(r[head.indexOf('Ticker')])))
      .map((r) => ({ ticker: r[head.indexOf('Ticker')], name: r[head.indexOf('Name')], weight: Number(r[head.indexOf('Weight')]) / 100 }));
    return { asOf, items };
  });
  const wiki = await cached('sp500-wikipedia.json', async () => {
    const res = await fetch('https://en.wikipedia.org/w/api.php?action=parse&page=List_of_S%26P_500_companies&prop=text&format=json&formatversion=2', { headers: UA });
    const html = (await res.json()).parse.text;
    const table = html.slice(html.indexOf('<table'), html.indexOf('</table>'));
    const rows = [...table.matchAll(/<tr>([\s\S]*?)<\/tr>/g)].map((m) => [...m[1].matchAll(/<t[dh][^>]*>([\s\S]*?)<\/t[dh]>/g)]
      .map((c) => c[1].replace(/<[^>]+>/g, '').replace(/&amp;/g, '&').replace(/&#39;/g, "'").trim()));
    return rows.slice(1).map((r) => ({ ticker: r[0], name: r[1], sector: r[2], subIndustry: r[3] }));
  });
  const gics = new Map(wiki.map((w) => [w.ticker, w]));
  return { asOf: holdings.asOf, rows: holdings.items.map((h) => ({ ...h, ...(gics.get(h.ticker) ? { sector: gics.get(h.ticker).sector, subIndustry: gics.get(h.ticker).subIndustry, name: gics.get(h.ticker).name } : { sector: null, subIndustry: null }) })) };
}

function priceStats(dates, index) {
  const n = index.length;
  const at = (k) => (n - 1 - k >= 0 ? index[n - 1 - k] : NaN);
  const daily = index.slice(1).map((v, i) => v / index[i] - 1).slice(-252);
  const mean = daily.reduce((s, v) => s + v, 0) / daily.length;
  const vol = Math.sqrt(daily.reduce((s, v) => s + (v - mean) ** 2, 0) / (daily.length - 1)) * Math.sqrt(252);
  let peak = -Infinity;
  let mdd = 0;
  for (const v of index.slice(-252)) {
    peak = Math.max(peak, v);
    mdd = Math.min(mdd, v / peak - 1);
  }
  // Month-end levels for the screen signals (same definitions as the research screen).
  const monthEnds = [];
  for (let i = 0; i < n; i += 1) if (i === n - 1 || dates[i].slice(0, 7) !== dates[i + 1].slice(0, 7)) monthEnds.push(index[i]);
  const m = monthEnds.length;
  const trend = m >= 10 ? index[n - 1] / (monthEnds.slice(m - 10).reduce((s, v) => s + v, 0) / 10) - 1 : null;
  const mom6 = m >= 7 ? monthEnds[m - 2] / monthEnds[m - 7] - 1 : null;
  return { lastDate: dates[n - 1], ret1m: at(0) / at(21) - 1, ret12m: at(0) / at(252) - 1, mom12_1: at(21) / at(252) - 1, mom6_1: mom6, trend10m: trend, vol1y: vol, maxDrawdown1y: mdd };
}

(async () => {
  if (!KEY) throw new Error('ALPHA_VANTAGE_API_KEY is not set.');
  const { asOf: holdingsAsOf, rows: all } = await constituents();
  const limit = process.argv.includes('--limit') ? Number(process.argv[process.argv.indexOf('--limit') + 1]) : all.length;
  const rows = all.slice(0, limit);
  // --reverse downloads from the end of the list (a second worker can fill the shared cache).
  const order = process.argv.includes('--reverse') ? [...rows].reverse() : rows;
  console.log(`${rows.length} constituents (SPY holdings as of ${holdingsAsOf}); ${rows.filter((r) => !r.sector).length} without a GICS match`);

  const series = {};
  const shortOk = {};
  const overview = {};
  let done = 0;
  for (const r of order) {
    try {
      const fetchDaily = async () => {
        // Dual-class symbols are BF-B style on Alpha Vantage for some names; try the dot form first.
        let d = await av({ function: 'TIME_SERIES_DAILY_ADJUSTED', symbol: r.ticker, outputsize: 'full' });
        if (!d['Time Series (Daily)'] && r.ticker.includes('.')) d = await av({ function: 'TIME_SERIES_DAILY_ADJUSTED', symbol: r.ticker.replace('.', '-'), outputsize: 'full' });
        const ts = d['Time Series (Daily)'];
        if (!ts) throw new Error(`no price data: ${JSON.stringify(d).slice(0, 120)}`);
        // Keep five years: enough for 156-week loadings and one-year statistics.
        return Object.entries(ts).filter(([dt]) => dt >= '2021-06-01').sort(([a], [b]) => a.localeCompare(b))
          .map(([dt, v]) => [dt, Number(v['4. close']), Number(v['7. dividend amount']), Number(v['8. split coefficient'])]);
      };
      let daily = await cached(`av/${r.ticker}-daily.json`, fetchDaily);
      // A truncated response (a handful of rows for an established company) is re-fetched once.
      if (daily.length < 30 && !(r.ticker in shortOk)) {
        daily = await fetchDaily();
        fs.writeFileSync(path.join(CACHE, `av/${r.ticker}-daily.json`), JSON.stringify(daily));
        shortOk[r.ticker] = true;
      }
      const idx = buildIndex(daily.map(([d, c, dv, sp]) => ({ date: new Date(`${d}T00:00:00Z`), close: c, dividendAmt: dv, splitCoeff: sp })));
      series[r.ticker] = { ticker: r.ticker, currency: 'USD', dates: idx.dates, index: idx.index, source: 'alpha_vantage', lastClose: daily[daily.length - 1][1] };
      overview[r.ticker] = await cached(`av/${r.ticker}-overview.json`, () => av({ function: 'OVERVIEW', symbol: r.ticker }));
    } catch (e) {
      console.warn(`  ${r.ticker}: ${e.message}`);
    }
    done += 1;
    if (done % 50 === 0) console.log(`  ${done}/${rows.length}`);
  }

  const wf = await loadWeeklyFactors();
  // US stocks: Fama-French 5 + momentum only (research v2 factor set for US equity).
  const usEquity = factorSet('equity', 'US', false);
  const assets = rows.filter((r) => series[r.ticker]).map((r) => ({ ticker: r.ticker, assetClass: 'equity', weekly: weeklyReturns(series[r.ticker], null), factors: usEquity }));
  const eligible = assets.filter((a) => a.weekly.size >= 104);
  const { results, prior, windowEnd } = estimateLoadings(eligible, wf, {});
  const load = new Map(results.map((x) => [x.ticker, x]));

  const out = rows.map((r) => {
    const s = series[r.ticker];
    const o = overview[r.ticker] ?? {};
    const L = load.get(r.ticker);
    return {
      ticker: r.ticker, name: r.name, sector: r.sector ?? (o.Sector ? String(o.Sector) : 'Unclassified'), subIndustry: r.subIndustry ?? o.Industry ?? null,
      indexWeight: r.weight, marketCap: num(o.MarketCapitalization), pe: num(o.PERatio), forwardPe: num(o.ForwardPE), peg: num(o.PEGRatio),
      pb: num(o.PriceToBookRatio), evEbitda: num(o.EVToEBITDA), dividendYield: num(o.DividendYield), profitMargin: num(o.ProfitMargin),
      roe: num(o.ReturnOnEquityTTM), revenueGrowth: num(o.QuarterlyRevenueGrowthYOY), earningsGrowth: num(o.QuarterlyEarningsGrowthYOY),
      capmBeta: num(o.Beta), analystTarget: num(o.AnalystTargetPrice), price: s ? s.lastClose : null,
      ...(s ? priceStats(s.dates, s.index) : {}),
      loadings: L && L.beta.every(Number.isFinite) ? L.beta.map((v) => Math.round(v * 1e6) / 1e6) : null,
      residVar: L && Number.isFinite(L.residVar) ? L.residVar : null, r2: L && Number.isFinite(L.r2) ? L.r2 : null, weeks: L ? L.nObs : 0,
    };
  });
  const payload = {
    asOf: new Date().toISOString().slice(0, 10), holdingsAsOf, loadingsWindowEnd: windowEnd, equityPrior: prior.equity,
    factorSet: 'US equity: MKT, SMB, HML, RMW, CMA, MOM',
    // Cross-sectional standard deviation of each loading across the S&P 500 (for tilt z-scores).
    loadingStd: Array.from({ length: K }, (_, k) => {
      const v = out.filter((r) => r.loadings).map((r) => r.loadings[k]);
      const mu = v.reduce((a, b) => a + b, 0) / v.length;
      return Math.sqrt(v.reduce((a, b) => a + (b - mu) ** 2, 0) / (v.length - 1));
    }),
    sources: ['State Street SPY daily holdings', 'Wikipedia: List of S&P 500 companies (GICS)', 'Alpha Vantage TIME_SERIES_DAILY_ADJUSTED and OVERVIEW'],
    rows: out,
  };
  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  fs.writeFileSync(OUT, JSON.stringify(payload));
  const withLoad = out.filter((r) => r.loadings).length;
  console.log(`wrote ${OUT}: ${out.length} stocks, ${withLoad} with loadings (window to ${windowEnd}), ${out.filter((r) => r.pe !== null).length} with P/E`);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
