// Loads daily factor returns and USD/CAD into the Portfolio Lab tables.
//
//   npm run portfolio-lab:load-factors            (dry run: download, parse, summarise)
//   npm run portfolio-lab:load-factors -- --apply (upsert into factor_returns_daily and fx_rate_daily)
//
// Sources (public, no key):
//   Kenneth R. French Data Library: US and Developed ex-US Fama-French 5 factors (daily) and momentum (daily).
//   Region XUS (developed ex-US) matches the Regime Allocation research's international factor.
//   FRED: DGS10 (10-year Treasury), DBAA (Moody's Baa corporate yield), DEXCAUS (CAD per USD).
// TERM_t = r10_t − rf_t, where r10 is the daily return of a 10-year par bond repriced at the new yield
//          plus one day of coupon accrual.
// DEF_t  = s_{t−1}/252 − D_t · Δs_t, the duration-hedged return on the Baa−10y spread s (D = modified
//          duration of a 20-year par bond at the Baa yield). Values are stored as decimals.
require('@next/env').loadEnvConfig(process.cwd());
const JSZip = require('jszip');
const { Client } = require('pg');

const KF = 'https://mba.tuck.dartmouth.edu/pages/faculty/ken.french/ftp/';
const FRED = 'https://fred.stlouisfed.org/graph/fredgraph.csv?id=';
const UA = { 'User-Agent': 'sgc-portfolio-lab/1.0' };

async function kenFrench(file) {
  const res = await fetch(KF + file, { headers: UA });
  if (!res.ok) throw new Error(`${file}: HTTP ${res.status}`);
  const zip = await JSZip.loadAsync(Buffer.from(await res.arrayBuffer()));
  const name = Object.keys(zip.files).find((n) => /\.csv$/i.test(n));
  const text = await zip.files[name].async('string');
  const lines = text.split(/\r?\n/);
  const h = lines.findIndex((l) => /^\s*,/.test(l));
  const header = lines[h].split(',').slice(1).map((s) => s.trim());
  const rows = [];
  for (const line of lines.slice(h + 1)) {
    const parts = line.split(',').map((s) => s.trim());
    if (!/^\d{8}$/.test(parts[0])) break;
    const d = `${parts[0].slice(0, 4)}-${parts[0].slice(4, 6)}-${parts[0].slice(6, 8)}`;
    const vals = parts.slice(1).map(Number);
    // The library marks missing values as -99.99 or -999.
    rows.push({ date: d, ...Object.fromEntries(header.map((k, i) => [k, vals[i] <= -99.99 ? null : vals[i] / 100])) });
  }
  return rows;
}

async function fred(id) {
  const res = await fetch(FRED + id, { headers: UA });
  if (!res.ok) throw new Error(`FRED ${id}: HTTP ${res.status}`);
  const out = new Map();
  for (const line of (await res.text()).trim().split(/\r?\n/).slice(1)) {
    const [d, v] = line.split(',');
    // Missing observations are "." in older downloads and empty in current ones.
    if (v !== undefined && v.trim() !== '' && v !== '.' && Number.isFinite(Number(v))) out.set(d, Number(v));
  }
  return out;
}

/** Price of a par bond issued at coupon c (annual, semi-annual pay) and maturity n years, at yield y. */
function parBondPrice(c, y, n) {
  const k = 2 * n;
  if (Math.abs(y) < 1e-10) return 1 + c * n;
  const disc = (1 + y / 2) ** -k;
  return (c / y) * (1 - disc) + disc;
}
function modifiedDuration(y, n) {
  const k = 2 * n;
  return (1 - (1 + y / 2) ** -k) / y;
}

/** Carries the last observed yield forward onto each factor date. */
function onDates(dates, series) {
  const keys = [...series.keys()].sort();
  const out = [];
  let j = -1;
  for (const d of dates) {
    while (j + 1 < keys.length && keys[j + 1] <= d) j += 1;
    out.push(j >= 0 ? series.get(keys[j]) / 100 : null);
  }
  return out;
}

async function upsert(client, table, cols, conflict, rows) {
  for (let i = 0; i < rows.length; i += 1000) {
    const batch = rows.slice(i, i + 1000);
    const params = [];
    const tuples = batch.map((r, b) => `(${cols.map((c, k) => {
      // node-postgres sends a Date in the machine's local time zone, and the columns are TIMESTAMP
      // without zone, so 2018-01-02T00:00Z would be stored as 2018-01-01 19:00 in Toronto. Send UTC text.
      const v = r[c];
      params.push(v instanceof Date ? v.toISOString().replace('T', ' ').replace('Z', '') : v);
      return `$${b * cols.length + k + 1}`;
    }).join(',')})`);
    const updates = cols.filter((c) => !conflict.includes(c)).map((c) => `"${c}" = excluded."${c}"`).join(', ');
    await client.query(
      `insert into ${table} (${cols.map((c) => `"${c}"`).join(',')}) values ${tuples.join(',')}
       on conflict (${conflict.map((c) => `"${c}"`).join(',')}) do update set ${updates}`,
      params
    );
  }
}

/** Downloads and builds all rows (decimals). Exported for scripts/portfolio-lab/smoke-lab.cjs. */
async function buildRows() {
  const [usFF, usMom, devFF, devMom, dgs10, dbaa, dexcaus] = await Promise.all([
    kenFrench('F-F_Research_Data_5_Factors_2x3_daily_CSV.zip'),
    kenFrench('F-F_Momentum_Factor_daily_CSV.zip'),
    kenFrench('Developed_ex_US_5_Factors_Daily_CSV.zip'),
    kenFrench('Developed_ex_US_Mom_Factor_Daily_CSV.zip'),
    fred('DGS10'),
    fred('DBAA'),
    fred('DEXCAUS'),
  ]);

  const momUS = new Map(usMom.map((r) => [r.date, r.Mom]));
  const momDev = new Map(devMom.map((r) => [r.date, r.WML]));
  const usDates = usFF.map((r) => r.date);
  const y10 = onDates(usDates, dgs10);
  const baa = onDates(usDates, dbaa);

  const usRows = usFF.map((r, t) => {
    let term = null;
    let def = null;
    if (t > 0 && y10[t] !== null && y10[t - 1] !== null) {
      const c = y10[t - 1];
      const r10 = parBondPrice(c, y10[t], 10) - 1 + c / 252;
      term = r10 - (r.RF ?? 0);
    }
    if (t > 0 && baa[t] !== null && baa[t - 1] !== null && y10[t] !== null && y10[t - 1] !== null) {
      const s0 = baa[t - 1] - y10[t - 1];
      const s1 = baa[t] - y10[t];
      def = s0 / 252 - modifiedDuration(baa[t - 1], 20) * (s1 - s0);
    }
    return {
      region: 'US',
      date: new Date(`${r.date}T00:00:00Z`),
      mktRf: r['Mkt-RF'], smb: r.SMB, hml: r.HML, rmw: r.RMW, cma: r.CMA,
      mom: momUS.get(r.date) ?? null, rf: r.RF, term, def,
    };
  });
  const devRows = devFF.map((r) => ({
    region: 'XUS',
    date: new Date(`${r.date}T00:00:00Z`),
    mktRf: r['Mkt-RF'], smb: r.SMB, hml: r.HML, rmw: r.RMW, cma: r.CMA,
    mom: momDev.get(r.date) ?? null, rf: r.RF, term: null, def: null,
  }));
  const fxRows = [...dexcaus.entries()].map(([d, v]) => ({ pair: 'USDCAD', date: new Date(`${d}T00:00:00Z`), rate: v, source: 'fred' }));
  return { usRows, devRows, fxRows };
}

async function main() {
  const { usRows, devRows, fxRows } = await buildRows();

  const span = (rows, key) => `${rows[0][key].toISOString?.().slice(0, 10) ?? rows[0][key]} → ${rows[rows.length - 1][key].toISOString?.().slice(0, 10) ?? rows[rows.length - 1][key]}`;
  const stat = (rows, k) => {
    const v = rows.map((r) => r[k]).filter((x) => x !== null && Number.isFinite(x));
    const m = v.reduce((a, b) => a + b, 0) / v.length;
    const sd = Math.sqrt(v.reduce((a, b) => a + (b - m) ** 2, 0) / (v.length - 1));
    return `${k}: n=${v.length} ann.mean=${(m * 252 * 100).toFixed(2)}% ann.vol=${(sd * Math.sqrt(252) * 100).toFixed(2)}%`;
  };
  console.log(`US factors   ${usRows.length} days, ${span(usRows, 'date')}`);
  for (const k of ['mktRf', 'smb', 'hml', 'rmw', 'cma', 'mom', 'term', 'def']) console.log(`  ${stat(usRows, k)}`);
  console.log(`XUS factors  ${devRows.length} days, ${span(devRows, 'date')}`);
  for (const k of ['mktRf', 'mom']) console.log(`  ${stat(devRows, k)}`);
  console.log(`USD/CAD      ${fxRows.length} days, ${span(fxRows, 'date')}`);

  if (!process.argv.includes('--apply')) {
    console.log('\nDry run. Re-run with --apply to upsert into factor_returns_daily and fx_rate_daily.');
    return;
  }
  const url = process.env.PORTFOLIO_LAB_MIGRATION_URL || process.env.DIRECT_URL || process.env.DATABASE_POSTGRES_URL;
  const client = new Client({ connectionString: url, connectionTimeoutMillis: 8000 });
  await client.connect();
  try {
    const cols = ['region', 'date', 'mktRf', 'smb', 'hml', 'rmw', 'cma', 'mom', 'rf', 'term', 'def'];
    await upsert(client, 'factor_returns_daily', cols, ['region', 'date'], [...usRows, ...devRows]);
    await upsert(client, 'fx_rate_daily', ['pair', 'date', 'rate', 'source'], ['pair', 'date'], fxRows);
    console.log(`\nUpserted ${usRows.length + devRows.length} factor rows and ${fxRows.length} USD/CAD rows.`);
  } finally {
    await client.end();
  }
}

module.exports = { buildRows };

if (require.main === module) {
  main().catch((e) => {
    console.error(e.message || e);
    process.exit(1);
  });
}
