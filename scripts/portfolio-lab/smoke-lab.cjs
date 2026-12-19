// End-to-end smoke test of the Portfolio Lab engine on a test basket, inside one database
// transaction that is always rolled back: factor and FX tables are created and filled inside it,
// and Alpha Vantage price top-ups are inserted inside it, so nothing persists.
//
//   node scripts/portfolio-lab/smoke-lab.cjs [--cad] [--json out.json]
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
require('@next/env').loadEnvConfig(process.cwd());
require('sucrase/register/ts');
const { PrismaClient } = require('@prisma/client');
const { buildRows } = require('./load-factors.cjs');

const client = new PrismaClient({ datasourceUrl: process.env.DIRECT_URL || process.env.DATABASE_URL });
let db;
const originalLoad = Module._load;
Module._load = function (id, parent, isMain) {
  if (id === '@/lib/prisma') return { prisma: db };
  if (id === '@/config/portfolio-lab/stress-events.json') return require(path.join(process.cwd(), 'config/portfolio-lab/stress-events.json'));
  return originalLoad.call(this, id.startsWith('@/') ? path.join(process.cwd(), id.slice(2)) : id, parent, isMain);
};

const BASKET = [
  { ticker: 'AAPL', weight: 15 }, { ticker: 'MSFT', weight: 15 }, { ticker: 'JPM', weight: 15 }, { ticker: 'XOM', weight: 10 },
  { ticker: 'JNJ', weight: 10 }, { ticker: 'NVDA', weight: 10 }, { ticker: 'META', weight: 15 }, { ticker: 'RY.TO', weight: 10 },
];
const ROLLBACK = new Error('SMOKE_ROLLBACK');
const pct = (x) => (x === null || x === undefined || !Number.isFinite(x) ? '   n/a' : `${(x * 100).toFixed(2)}%`);

(async () => {
  const currency = process.argv.includes('--cad') ? 'CAD' : 'USD';
  const out = process.argv.includes('--json') ? process.argv[process.argv.indexOf('--json') + 1] : null;
  const rows = await buildRows();
  const t0 = Date.now();
  try {
    await client.$transaction(async (tx) => {
      db = new Proxy(tx, { get: (t, k) => (k === '$transaction' ? async (fn) => fn(tx) : t[k]) });
      const sql = fs.readFileSync(path.join(process.cwd(), 'prisma/migrations/20261218000000_portfolio_lab/migration.sql'), 'utf8');
      for (const table of ['fx_rate_daily', 'factor_returns_daily']) {
        const stmt = sql.match(new RegExp(`CREATE TABLE IF NOT EXISTS "${table}"[\\s\\S]*?\\);`))[0];
        await tx.$executeRawUnsafe(stmt);
      }
      await tx.factorReturnDaily.createMany({ data: [...rows.usRows, ...rows.devRows], skipDuplicates: true });
      await tx.fxRateDaily.createMany({ data: rows.fxRows, skipDuplicates: true });

      const lab = require(path.join(process.cwd(), 'lib/portfolio-lab/analyze.ts'));
      const body = { source: 'basket', holdings: BASKET, rebalance: 'monthly', costBps: 10, currency, factorModel: 'equity' };
      const { req, prepared } = await lab.prepareInputs(body);
      const withSectors = await lab.withProxies(prepared);
      const result = lab.analyze(withSectors, { start: req.start, rebalance: req.rebalance, costBps: req.costBps, factorModel: req.factorModel });
      const stress = await lab.stressTest(prepared);

      const m = result.metrics;
      console.log(`\nTest basket (${currency}) ${result.meta.start} → ${result.meta.end}; limited by ${result.meta.limitingTicker}`);
      console.log(`warnings: ${result.meta.warnings.join(' | ') || 'none'}`);
      for (const [label, k] of [['CAGR', 'cagr'], ['Vol', 'annualVolatility'], ['Sharpe', 'sharpe'], ['Sortino', 'sortino'], ['Calmar', 'calmar'], ['VaR95 d', 'var95Daily'], ['CVaR95 d', 'cvar95Daily']]) {
        const f = (v) => (['sharpe', 'sortino', 'calmar'].includes(k) ? v.toFixed(2) : pct(v));
        console.log(`  ${label.padEnd(9)} portfolio ${f(m.portfolio[k]).padStart(8)}   S&P 500 ${f(m.benchmark[k]).padStart(8)}`);
      }
      console.log(`  MaxDD     portfolio ${pct(m.portfolio.drawdown.maxDrawdown)} (${m.portfolio.drawdown.peakDate}→${m.portfolio.drawdown.troughDate})   S&P ${pct(m.benchmark.drawdown.maxDrawdown)}`);
      console.log(`  beta ${m.relative.beta.toFixed(2)} alpha ${pct(m.relative.alphaAnnual)} TE ${pct(m.relative.trackingError)} IR ${m.relative.informationRatio.toFixed(2)} up/down capture ${m.relative.upCapture.toFixed(2)}/${m.relative.downCapture.toFixed(2)} turnover ${pct(m.annualTurnover)}/yr`);
      const f = result.factors;
      console.log(`\nFactor exposures ${f.window?.start}→${f.window?.end} (R² ${f.portfolio?.r2.toFixed(3)}; SPY R² ${f.benchmark?.r2.toFixed(3)}) ${f.note ?? ''}`);
      f.portfolio?.loadings.forEach((l, i) => console.log(`  ${l.label.padEnd(30)} ${l.beta.toFixed(3).padStart(7)} (t ${l.tStat.toFixed(1).padStart(5)})   SPY ${f.benchmark.loadings[i].beta.toFixed(3)}`));
      console.log(`  risk shares: ${f.riskDecomposition.map((r) => `${r.factor} ${(r.share * 100).toFixed(1)}%`).join(', ')}`);
      console.log(`  sum of shares = ${f.riskDecomposition.reduce((a, r) => a + r.share, 0).toFixed(6)}`);
      console.log(`  groups: ${result.allocation.holdings.map((h) => `${h.ticker}→${h.group} (R² ${h.fitR2?.toFixed(2)})`).join(', ')}`);
      console.log(`\nStress tests (${stress.base})`);
      for (const e of stress.events) {
        const tiers = e.holdings.filter((h) => h.tier !== 'actual').map((h) => `${h.ticker}:${h.tier}${h.via ? `(${h.via})` : ''}`).join(' ');
        console.log(`  ${e.label.padEnd(40)} port ${pct(e.portfolioReturn).padStart(8)} S&P ${pct(e.benchmarkReturn).padStart(8)} rel ${pct(e.relativeReturn).padStart(8)} mdd ${pct(e.portfolioMaxDrawdown).padStart(8)} rec ${String(e.portfolioRecoveryDays ?? '-').padStart(4)}d ${tiers}`);
      }
      console.log(`\nShocks:\n${stress.shocks.map((s) => `  ${s.label.padEnd(36)} with co-movement ${pct(s.portfolioImpact).padStart(8)} vs S&P ${pct(s.benchmarkImpact).padStart(8)} | direct ${pct(s.portfolioDirect).padStart(8)} vs ${pct(s.benchmarkDirect).padStart(8)}`).join('\n')}`);
      if (out) fs.writeFileSync(out, JSON.stringify({ result, stress }, null, 1));
      throw ROLLBACK;
    }, { timeout: 240000, maxWait: 10000 });
  } catch (e) {
    if (e !== ROLLBACK) throw e;
  } finally {
    await client.$disconnect();
  }
  console.log(`\nDone in ${((Date.now() - t0) / 1000).toFixed(1)}s. Everything rolled back.`);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
