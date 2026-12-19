"""Unit tests for the regime-allocation math: optimizers, filtering, and statistical tests."""
import numpy as np
import pandas as pd
import pytest
from scipy import stats
import statsmodels.api as sm

from regime_allocation import stats_tests as st
from regime_allocation.config import FACTORS, OptimizerSpec
from regime_allocation.factor_model import Estimates
from regime_allocation.optimizers import build_constraints, ex_ante_risk, optimize
from regime_allocation import regimes as R


def toy_estimates(seed=0):
    rng = np.random.default_rng(seed)
    tickers = ["SPY", "XLK", "XLP", "XLU", "XLF", "EFA", "EEM", "IEF", "TLT", "LQD", "HYG", "TIP", "GLD"]
    n = len(tickers)
    B = rng.normal(0, 0.3, (n, len(FACTORS)))
    B[:7, 0] = 1.0
    D = np.full(n, 0.0004)
    Sf = np.diag(np.full(len(FACTORS), 0.0009))
    cov = B @ Sf @ B.T + np.diag(D)
    S = 400
    scen = rng.multivariate_normal(np.full(n, 0.006), cov, S)
    mu = np.linspace(0.002, 0.009, n)
    return Estimates(pd.Timestamp("2020-01-31"), tickers, mu, cov, cov / 200, B, D, scen, np.full(S, 1 / S),
                     np.zeros(len(FACTORS)), Sf, 0.001, None)


@pytest.mark.parametrize("kind,params", [("cvar", {"lam": 3.0, "alpha": 0.95}), ("rmvo", {"kappa": 1.0, "gamma": 4.0}),
                                          ("erc", {"budgets": "static"})])
@pytest.mark.parametrize("profile", ["base", "full"])
def test_solutions_satisfy_constraints(kind, params, profile):
    import cvxpy as cp
    est = toy_estimates()
    sol = optimize(OptimizerSpec("t", kind, params), est, profile, "Contraction", None)
    w = sol.weights
    assert abs(w.sum() - 1) < 1e-6 and (w >= -1e-8).all()
    # Re-check every constraint that was not relaxed at the solution.
    v = cp.Variable(len(w))
    v.value = w
    for c in build_constraints(v, est, profile, "Contraction", None, set(sol.relaxed)):
        assert c.violation().max() < 1e-4, str(c)


def test_cvar_objective_matches_brute_force():
    """The LP's CVaR at the optimum equals the empirical CVaR of the solution's scenario returns."""
    import cvxpy as cp
    est = toy_estimates(1)
    n, alpha = len(est.tickers), 0.95
    w, z = cp.Variable(n), cp.Variable()
    u = cp.Variable(len(est.scenarios), nonneg=True)
    cvar = z + cp.sum(u) / (len(est.scenarios) * (1 - alpha))
    cp.Problem(cp.Minimize(cvar), [u >= -est.scenarios @ w - z, w >= 0, cp.sum(w) == 1]).solve(solver=cp.CLARABEL)
    losses = np.sort(-(est.scenarios @ w.value))[::-1]
    k = int(round(len(losses) * (1 - alpha)))
    assert abs(cvar.value - losses[:k].mean()) < 1e-6
    assert abs(ex_ante_risk(est, w.value, alpha)["cvar95"] - losses[:k].mean()) < 1e-6


def test_robust_mvo_reduces_to_mvo_at_kappa_zero():
    import cvxpy as cp
    est = toy_estimates(2)
    sol = optimize(OptimizerSpec("t", "rmvo", {"kappa": 0.0, "gamma": 4.0}), est, "base", None, None)
    w = cp.Variable(len(est.tickers))
    cons = build_constraints(w, est, "base", None, None, set())
    cp.Problem(cp.Maximize(est.mu @ w - 2 * cp.quad_form(w, cp.psd_wrap(est.cov))), cons).solve(solver=cp.CLARABEL)
    assert np.allclose(sol.weights, w.value, atol=1e-4)


def test_forward_filter_is_causal():
    """Filtered probabilities up to t do not change when later observations are removed."""
    rng = np.random.default_rng(3)
    X = np.vstack([rng.normal(0, 1, (80, 3)), rng.normal(2, 1, (80, 3))])
    m = R.fit_hmm(X, 2, 3, 0)
    full, _ = R.forward_filter(m, X)
    part, _ = R.forward_filter(m, X[:100])
    assert np.allclose(full[:100], part)


def test_forward_filter_matches_hmmlearn_on_last_point():
    rng = np.random.default_rng(4)
    X = np.vstack([rng.normal(0, 1, (60, 3)), rng.normal(1.5, 1, (60, 3))])
    m = R.fit_hmm(X, 2, 2, 0)
    alpha, pll = R.forward_filter(m, X)
    # The last filtered and smoothed distributions coincide; total log-likelihood matches too.
    assert np.allclose(alpha[-1], m.predict_proba(X)[-1], atol=1e-6)
    assert abs(pll.sum() - m.score(X)) < 1e-6


def test_hac_mean_matches_statsmodels():
    rng = np.random.default_rng(5)
    x = np.convolve(rng.normal(size=300), [1, 0.5, 0.25], mode="same")
    fit = sm.OLS(x, np.ones(len(x))).fit(cov_type="HAC", cov_kwds={"maxlags": st.nw_lags(len(x)), "use_correction": False})
    assert abs(st.nw_mean_test(x)["se"] - fit.bse[0]) < 1e-10


def test_welch_anova_matches_two_group_welch_t():
    rng = np.random.default_rng(6)
    a, b = rng.normal(0, 1, 40), rng.normal(0.6, 2, 70)
    w = st.welch_anova([a, b])
    t = stats.ttest_ind(a, b, equal_var=False)
    assert abs(w["F"] - t.statistic ** 2) < 1e-8 and abs(w["p"] - t.pvalue) < 1e-8


def test_kupiec_known_value():
    e = np.zeros(250, bool)
    e[:5] = True  # 5 exceedances vs 12.5 expected at 95%
    r = st.kupiec_pof(e, 0.95)
    phat = 5 / 250
    lr = -2 * ((245 * np.log(0.95) + 5 * np.log(0.05)) - (245 * np.log(1 - phat) + 5 * np.log(phat)))
    assert abs(r["LR"] - lr) < 1e-10


def test_psr_half_at_benchmark_and_sharpe_test_symmetry():
    rng = np.random.default_rng(8)
    x = rng.normal(0.01, 0.04, 240)
    assert abs(st.psr(x, st.sharpe(x)) - 0.5) < 1e-12
    y = rng.normal(0.005, 0.04, 240)
    a, b = st.sharpe_diff_hac(x, y), st.sharpe_diff_hac(y, x)
    assert abs(a["z"] + b["z"]) < 1e-10 and abs(a["p"] - b["p"]) < 1e-12


def test_pbo_detects_noise():
    """Pure-noise strategies should have PBO near 0.5; a dominant strategy near 0."""
    rng = np.random.default_rng(9)
    noise = rng.normal(0, 0.02, (240, 20))
    assert 0.3 < st.pbo_cscv(noise, S=8)["pbo"] < 0.7
    skilled = noise.copy()
    skilled[:, 0] += 0.02
    assert st.pbo_cscv(skilled, S=8)["pbo"] < 0.05


def test_grs_zero_alphas_not_rejected():
    rng = np.random.default_rng(10)
    T, L, N = 240, 3, 5
    F = rng.normal(0.005, 0.04, (T, L))
    Bm = rng.normal(1, 0.3, (N, L))
    E = rng.normal(0, 0.02, (T, N))
    Y = F @ Bm.T + E
    X = sm.add_constant(F)
    coefs = np.linalg.lstsq(X, Y, rcond=None)[0]
    resid = Y - X @ coefs
    assert st.grs(coefs[0], resid, F)["p"] > 0.01


def test_nested_pick_uses_only_earlier_years():
    """A variant that is better only after 1 January Y must not be chosen for year Y."""
    import pandas as pd
    from regime_allocation import nested as N

    months = pd.date_range("2006-01-31", "2012-12-31", freq="ME")
    rng = np.random.default_rng(0)

    class R:
        def __init__(self, r):
            self.returns, self.turnover = r, r * 0
    early_good = pd.Series(np.where(months.year < 2010, 0.02, -0.02) + rng.normal(0, 0.01, len(months)), index=months)
    late_good = pd.Series(np.where(months.year < 2010, -0.02, 0.02) + rng.normal(0, 0.01, len(months)), index=months)
    runs = {"a": R(early_good), "b": R(late_good)}
    rf = pd.Series(0.0, index=months)
    picks = N.nested_pick(runs, rf, months, lambda k: 0)
    assert picks[2009] == "a" and picks[2010] == "a"  # 2010 is chosen on 2006-2009 only
    assert picks[2012] in ("a", "b")


def test_stock_loadings_ignore_future_data():
    """Loadings at T are identical whether or not data after T exists."""
    import pandas as pd
    from regime_allocation import stock_screen as SS

    idx = pd.date_range("2018-01-05", periods=200, freq="W-FRI")
    rng = np.random.default_rng(1)
    wf = pd.DataFrame(rng.normal(0, 0.01, (200, 6)), index=idx, columns=SS.STOCK_FACTORS)
    wf["RF"] = 0.0001
    ret = pd.DataFrame({"X": wf["MKT"] * 1.2 + rng.normal(0, 0.005, 200), "Y": wf["HML"] * 0.8 + rng.normal(0, 0.005, 200)}, index=idx)
    T = idx[150]
    full = SS.StockData(None, None, ret, None, None)
    cut = SS.StockData(None, None, ret[ret.index <= T], None, None)
    a = SS.loadings_at(T, ["X", "Y"], full, wf)
    b = SS.loadings_at(T, ["X", "Y"], cut, wf[wf.index <= T])
    assert np.allclose(a.values, b.values)
    assert abs(a.loc["X", "MKT"] - 1.2) < 0.15
