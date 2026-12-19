// Parity and known-answer tests for the Portfolio Lab math. No database access.
//   npm run portfolio-lab:verify-metrics
// Reference values come from empyrical-reloaded and statsmodels via make-metric-fixture.py.
const assert = require('node:assert/strict');
const path = require('node:path');
require('sucrase/register/ts');
const M = require(path.join(process.cwd(), 'lib/portfolio-lab/metrics.ts'));
const S = require(path.join(process.cwd(), 'lib/portfolio-lab/stats.ts'));
const B = require(path.join(process.cwd(), 'lib/portfolio-lab/backtest.ts'));
const ref = require('./fixtures/metrics-reference.json');

let passed = 0;
const close = (label, actual, expected, tol = 1e-9) => {
  const ok = Math.abs(actual - expected) <= tol * Math.max(1, Math.abs(expected));
  assert.ok(ok, `${label}: got ${actual}, expected ${expected}`);
  passed += 1;
};

// 1. Metrics vs empyrical-reloaded.
const { portfolio: r, benchmark: b, rf, dates, expected: e } = ref;
close('cumulative return', M.cumulativeReturn(r), e.cumulativeReturn);
close('annual return', M.annualReturn(r), e.annualReturn);
close('annual volatility', M.annualVolatility(r), e.annualVolatility);
close('Sharpe', M.sharpeRatio(r, rf), e.sharpe);
close('Sortino', M.sortinoRatio(r, rf), e.sortino);
close('downside risk', M.downsideRisk(r, rf), e.downsideRisk);
close('max drawdown', M.drawdownStats(r, dates).maxDrawdown, e.maxDrawdown);
close('Calmar', M.performanceMetrics(r, dates, rf).calmar, e.calmar);
close('VaR 95%', M.valueAtRisk(r), e.valueAtRisk);
close('CVaR 95%', M.conditionalValueAtRisk(r), e.conditionalValueAtRisk);
close('beta', M.beta(r, b, rf), e.beta);
close('alpha', M.alphaAnnual(r, b, rf), e.alpha);
close('up capture', M.captureRatio(r, b, 'up'), e.upCapture);
close('down capture', M.captureRatio(r, b, 'down'), e.downCapture);
close('tracking error', M.relativeMetrics(r, b, dates, rf).trackingError, e.trackingError);
close('skew', S.skewness(r), e.skew);
close('excess kurtosis', S.excessKurtosis(r), e.excessKurtosis);
console.log(`  ok  ${passed} metrics match empyrical-reloaded`);

// 2. OLS with Newey-West standard errors vs statsmodels HAC.
const ols = S.olsNeweyWest(ref.ols.y, ref.ols.X, { lags: ref.ols.lags });
ols.coef.forEach((c, i) => close(`OLS coef ${i}`, c, ref.ols.coef[i], 1e-8));
ols.se.forEach((c, i) => close(`HAC se ${i}`, c, ref.ols.se[i], 1e-8));
close('R²', ols.r2, ref.ols.r2, 1e-10);
console.log('  ok  OLS coefficients, Newey-West errors and R² match statsmodels');

// 3. Backtest known answers.
const prices = [100, 101, 99, 103, 104, 102, 108];
const rets = prices.slice(1).map((p, i) => p / prices[i] - 1);
const d = ['2024-01-30', '2024-01-31', '2024-02-01', '2024-02-29', '2024-03-01', '2024-03-04'];
const one = B.runBacktest({ tickers: ['A'], dates: d, values: rets.map((x) => [x]) }, [1], { rebalance: 'none', costBps: 0 });
close('buy-and-hold equals price ratio', M.cumulativeReturn(one.returns), 108 / 100 - 1, 1e-12);

const two = { tickers: ['A', 'B'], dates: d, values: rets.map((x, i) => [x, i % 2 ? 0.01 : -0.005]) };
const rebal = B.runBacktest(two, [0.6, 0.4], { rebalance: 'monthly', costBps: 0 });
// Manual: drift weights daily, reset to 60/40 at the close of each month end (01-31 and 02-29).
let w = [0.6, 0.4];
let wealth = 1;
for (let t = 0; t < d.length; t += 1) {
  const g = w[0] * two.values[t][0] + w[1] * two.values[t][1];
  wealth *= 1 + g;
  w = w.map((x, i) => (x * (1 + two.values[t][i])) / (1 + g));
  if (t < d.length - 1 && d[t].slice(0, 7) !== d[t + 1].slice(0, 7)) w = [0.6, 0.4];
}
close('monthly rebalance matches manual drift', M.cumulativeReturn(rebal.returns), wealth - 1, 1e-12);
assert.equal(rebal.rebalances.length, 2);

const costly = B.runBacktest(two, [0.6, 0.4], { rebalance: 'monthly', costBps: 25 });
const costFactor = costly.rebalances.reduce((acc, x) => acc * (1 - x.cost), 1);
close('costs reduce wealth by Π(1 − cost)', 1 + M.cumulativeReturn(costly.returns), (1 + M.cumulativeReturn(rebal.returns)) * costFactor, 1e-12);

const cash = B.runBacktest({ tickers: ['A'], dates: d, values: rets.map(() => [0]) }, [0.5], { rebalance: 'none', costBps: 0, rf: d.map(() => 0.001) });
close('unallocated weight earns the risk-free rate', M.cumulativeReturn(cash.returns), 0.5 * 1.001 ** d.length + 0.5 - 1, 1e-12);

// No look-ahead: changing returns after day 3 must not change any result up to day 3.
const perturbed = { ...two, values: two.values.map((row, t) => (t > 3 ? row.map((x) => x + 0.05) : row)) };
const p2 = B.runBacktest(perturbed, [0.6, 0.4], { rebalance: 'monthly', costBps: 25 });
for (let t = 0; t <= 3; t += 1) close(`no look-ahead day ${t}`, p2.returns[t], costly.returns[t], 1e-15);
console.log('  ok  backtest: buy-and-hold, rebalancing, costs, cash and no look-ahead');

// 4. Synthetic factor recovery.
let seed = 7;
const rand = () => ((seed = (seed * 16807) % 2147483647) / 2147483647 - 0.5);
const n = 2000;
const f = [0, 1, 2].map(() => Array.from({ length: n }, () => rand() * 0.03));
const y = f[0].map((_, t) => 0.0002 + 1.1 * f[0][t] - 0.4 * f[1][t] + 0.25 * f[2][t] + rand() * 0.004);
const fit = S.olsNeweyWest(y, f);
[1.1, -0.4, 0.25].forEach((beta, k) => close(`recovered loading ${k}`, fit.coef[k + 1], beta, 0.02));
console.log('  ok  known factor loadings are recovered');

console.log(`\n${passed} checks passed.`);
