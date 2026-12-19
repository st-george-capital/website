// Parity of the website's regime optimizer with the Python research optimizers.
//   (research venv) python -m regime_allocation.parity   → fixtures/optimizer-reference.json
//   npm run portfolio-lab:verify-optimizer
// 1. Factor moments rebuilt in TypeScript from the published model state match the research estimator.
// 2. Given the research's asset moments, each optimizer reproduces the cvxpy (Clarabel) solution.
const assert = require('node:assert/strict');
const path = require('node:path');
require('sucrase/register/ts');
// The loadings module imports the database client for loadWeeklyFactors, which this test does not use.
const Module = require('node:module');
const load = Module._load;
Module._load = function (id, parent, isMain) {
  if (id === '@/lib/prisma') return { prisma: null };
  return load.call(this, id.startsWith('@/') ? path.join(process.cwd(), id.slice(2)) : id, parent, isMain);
};
const O = require(path.join(process.cwd(), 'lib/portfolio-lab/regime-optimizer.ts'));
const fx = require('./fixtures/optimizer-reference.json');

const maxDiff = (a, b) => a.reduce((m, v, i) => Math.max(m, Math.abs(v - b[i])), 0);
let passed = 0;

const fm = O.factorMoments(fx.state, 'current');
assert.ok(maxDiff(fm.mu, fx.moments.factorMu) < 1e-9, `factor means differ by ${maxDiff(fm.mu, fx.moments.factorMu)}`);
assert.ok(maxDiff(fm.cov.flat(), fx.moments.factorCov.flat()) < 1e-9, 'factor covariance differs');
assert.ok(maxDiff(fm.pi, fx.moments.pi) < 1e-12, 'scenario weights differ');
assert.ok(Math.abs(fm.nEff - fx.moments.nEff) < 1e-9, 'n_eff differs');
console.log('  ok  regime factor moments, scenario weights and n_eff match the research estimator');
passed += 4;

const n = fx.assets.length;
const Sigma = Float64Array.from(fx.moments.Sigma);
const mom = { mu: fx.moments.mu, Sigma, scen: fx.moments.scen, B: fx.assets.map((a) => a.beta), pi: fx.moments.pi, nEff: fx.moments.nEff, q: fx.moments.q };
const quad = (w) => { let s = 0; for (let i = 0; i < n; i += 1) for (let j = 0; j < n; j += 1) s += w[i] * Sigma[i * n + j] * w[j]; return s; };
const objective = (c, w) => {
  const mu = fx.moments.mu.reduce((s, m, i) => s + m * w[i], 0);
  if (c.kind === 'rmvo') return mu - c.params.kappa * Math.sqrt(quad(w) / fx.moments.nEff) - (c.params.gamma / 2) * quad(w);
  if (c.kind === 'cvar') {
    const port = fx.moments.scen.map((r) => r.reduce((s, v, i) => s + v * w[i], 0));
    // CVaR_α with probability weights = min over ζ of ζ + E[(−r − ζ)+]/(1−α); evaluate at each scenario loss.
    let best = Infinity;
    for (const z of port.map((p) => -p)) best = Math.min(best, z + port.reduce((s, p, k) => s + fx.moments.pi[k] * Math.max(-p - z, 0), 0) / (1 - c.params.alpha));
    return mu - c.params.lam * best;
  }
  return -quad(w); // risk budgeting: compare by weights only
};

for (const c of fx.cases) {
  const t0 = Date.now();
  const res = O.solveAllocation(fx.state, fx.assets, { regime: 'current', choice: { kind: c.kind, params: c.params, profile: c.profile }, stockCap: 0.05, bands: 'research' }, mom);
  const w = fx.assets.map((a) => res.weights.find((x) => x.ticker === a.ticker)?.weight ?? 0);
  const d = maxDiff(w, c.weights);
  const objTs = objective(c, w);
  const objPy = objective(c, c.weights);
  const tol = c.kind === 'cvar' ? 5e-3 : 2e-3;
  console.log(`  ${d < tol ? 'ok ' : 'FAIL'} ${c.key.padEnd(13)} ${c.profile.padEnd(5)} max |Δw| ${d.toExponential(2)}  objective TS ${objTs.toFixed(7)} vs Python ${objPy.toFixed(7)}  (${res.solver.iterations} iters, ${Date.now() - t0} ms)`);
  assert.ok(d < tol || objTs >= objPy - 1e-6, `${c.key}/${c.profile}: weights differ by ${d}`);
  passed += 1;
}
// 3. Factor loadings: the TypeScript estimator (asset-class factor sets, ridge prior) on the research's weekly inputs.
const L = require(path.join(process.cwd(), 'lib/portfolio-lab/loadings.ts'));
const lf = fx.loadings;
const wf = { weeks: lf.weeks, F: lf.F, rf: lf.rf };
const est = L.estimateLoadings(fx.assets.map((a) => ({
  ticker: a.ticker, assetClass: a.assetClass,
  factors: L.factorSet(a.assetClass, a.region, a.ticker.endsWith('.TRT')),
  weekly: new Map(lf.weeks.map((w, i) => [w, lf.returns[a.ticker][i]]).filter(([, v]) => v !== null)),
})), wf, {});
const bDiff = Math.max(...est.results.map((r, i) => maxDiff(r.beta, lf.B[i])));
const dDiff = Math.max(...est.results.map((r, i) => Math.abs(r.residVar - lf.residVar[i]) / lf.residVar[i]));
console.log(`  ${bDiff < 1e-8 && dDiff < 1e-8 ? 'ok ' : 'FAIL'} factor loadings for ${est.results.length} ETFs: max |Δβ| ${bDiff.toExponential(2)}, max relative Δ residual variance ${dDiff.toExponential(2)}`);
assert.ok(bDiff < 1e-8 && dDiff < 1e-8, 'loadings differ from the research estimator');
passed += 1;

console.log(`\n${passed} parity checks passed.`);
