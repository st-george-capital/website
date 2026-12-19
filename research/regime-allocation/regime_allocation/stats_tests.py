"""Statistical tests used in the research report. Each function documents its formula and source.

Conventions: returns are simple monthly returns; Sharpe ratios are per period unless annualised.
"""
from __future__ import annotations

from itertools import combinations
from math import comb

import numpy as np
from scipy import stats
from statsmodels.stats.multitest import multipletests

EULER_GAMMA = 0.5772156649015329


def nw_lags(n: int) -> int:
    """Newey & West (1994) automatic bandwidth: floor(4 (n/100)^(2/9))."""
    return int(np.floor(4 * (n / 100) ** (2 / 9)))


def hac_cov(Z: np.ndarray, lags: int | None = None) -> np.ndarray:
    """Newey-West (Bartlett kernel) long-run covariance of the columns of Z (demeaned)."""
    Z = np.atleast_2d(Z)
    if Z.shape[0] < Z.shape[1]:
        Z = Z.T
    n = Z.shape[0]
    L = nw_lags(n) if lags is None else lags
    U = Z - Z.mean(0)
    S = U.T @ U / n
    for l in range(1, L + 1):
        G = U[l:].T @ U[:-l] / n
        S += (1 - l / (L + 1)) * (G + G.T)
    return S


def nw_mean_test(x: np.ndarray, lags: int | None = None) -> dict:
    """t-test of E[x] = 0 with a Newey-West standard error: t = x̄ / sqrt(S_NW / n)."""
    x = np.asarray(x, float)
    x = x[~np.isnan(x)]
    n = len(x)
    se = np.sqrt(hac_cov(x[:, None], lags)[0, 0] / n)
    t = x.mean() / se if se > 0 else np.nan
    return {"mean": float(x.mean()), "se": float(se), "t": float(t), "p": float(2 * stats.norm.sf(abs(t))), "n": n}


def welch_anova(groups: list[np.ndarray]) -> dict:
    """Welch (1951) one-way ANOVA for unequal variances.
    w_j = n_j / s_j², x̃ = Σ w_j x̄_j / Σ w_j, A = Σ w_j (x̄_j − x̃)² / (k − 1),
    Λ = Σ (1 − w_j/Σw)² / (n_j − 1), F = A / (1 + 2(k−2)Λ/(k²−1)), df = (k−1, (k²−1)/(3Λ))."""
    g = [np.asarray(x, float)[~np.isnan(x)] for x in groups if len(x) > 2]
    k = len(g)
    n = np.array([len(x) for x in g])
    m = np.array([x.mean() for x in g])
    v = np.array([x.var(ddof=1) for x in g])
    w = n / v
    xt = np.sum(w * m) / np.sum(w)
    A = np.sum(w * (m - xt) ** 2) / (k - 1)
    lam = np.sum((1 - w / w.sum()) ** 2 / (n - 1))
    F = A / (1 + 2 * (k - 2) * lam / (k ** 2 - 1))
    df2 = (k ** 2 - 1) / (3 * lam)
    return {"F": float(F), "df1": k - 1, "df2": float(df2), "p": float(stats.f.sf(F, k - 1, df2))}


def kruskal(groups: list[np.ndarray]) -> dict:
    h, p = stats.kruskal(*[np.asarray(x)[~np.isnan(x)] for x in groups])
    return {"H": float(h), "p": float(p)}


def levene(groups: list[np.ndarray]) -> dict:
    """Brown-Forsythe (median-centred Levene) test of equal variances."""
    s, p = stats.levene(*[np.asarray(x)[~np.isnan(x)] for x in groups], center="median")
    return {"W": float(s), "p": float(p)}


def box_m(groups: list[np.ndarray]) -> dict:
    """Box's M test of equal covariance matrices (chi-square approximation).
    M = (N−k) ln|S_p| − Σ (n_j − 1) ln|S_j|, c = (2p²+3p−1)/(6(p+1)(k−1)) (Σ 1/(n_j−1) − 1/(N−k)),
    χ² = M (1 − c), df = p(p+1)(k−1)/2."""
    g = [np.asarray(x, float) for x in groups]
    g = [x[~np.isnan(x).any(axis=1)] for x in g]
    k, p = len(g), g[0].shape[1]
    n = np.array([len(x) for x in g])
    S = [np.cov(x.T) for x in g]
    N = n.sum()
    Sp = sum((n[j] - 1) * S[j] for j in range(k)) / (N - k)
    M = (N - k) * np.linalg.slogdet(Sp)[1] - sum((n[j] - 1) * np.linalg.slogdet(S[j])[1] for j in range(k))
    c = (2 * p ** 2 + 3 * p - 1) / (6 * (p + 1) * (k - 1)) * (np.sum(1 / (n - 1)) - 1 / (N - k))
    chi2 = M * (1 - c)
    df = p * (p + 1) * (k - 1) / 2
    return {"M": float(M), "chi2": float(chi2), "df": float(df), "p": float(stats.chi2.sf(chi2, df))}


def adjust(pvals: list[float], method: str) -> list[float]:
    """Holm (FWER) or Benjamini-Hochberg (FDR) adjusted p-values."""
    return list(multipletests(pvals, method={"holm": "holm", "bh": "fdr_bh"}[method])[1])


# ------------------------------------------------------------------------------------- Sharpe tests
def sharpe(x: np.ndarray) -> float:
    x = np.asarray(x, float)
    return float(x.mean() / x.std(ddof=1))


def psr(x: np.ndarray, sr_star: float = 0.0) -> float:
    """Probabilistic Sharpe Ratio (Bailey & López de Prado 2012), per-period SR:
    PSR = Φ( (SR − SR*) √(n−1) / √(1 − γ₃ SR + (γ₄ − 1)/4 · SR²) )."""
    x = np.asarray(x, float)
    sr = sharpe(x)
    g3 = stats.skew(x)
    g4 = stats.kurtosis(x, fisher=False)
    denom = np.sqrt(max(1 - g3 * sr + (g4 - 1) / 4 * sr ** 2, 1e-12))
    return float(stats.norm.cdf((sr - sr_star) * np.sqrt(len(x) - 1) / denom))


def expected_max_sharpe(n_trials: int, sr_var: float) -> float:
    """E[max SR] across N independent trials (Bailey & López de Prado 2014):
    √V · ((1−γ) Φ⁻¹(1 − 1/N) + γ Φ⁻¹(1 − 1/(N e)))."""
    if n_trials < 2:
        return 0.0
    return float(np.sqrt(sr_var) * ((1 - EULER_GAMMA) * stats.norm.ppf(1 - 1 / n_trials)
                                    + EULER_GAMMA * stats.norm.ppf(1 - 1 / (n_trials * np.e))))


def dsr(x: np.ndarray, n_trials: int, sr_var: float) -> dict:
    """Deflated Sharpe Ratio: PSR evaluated at SR* = E[max SR] under the null of zero skill."""
    sr_star = expected_max_sharpe(n_trials, sr_var)
    return {"sr_star": sr_star, "dsr": psr(x, sr_star)}


def sharpe_diff_hac(x: np.ndarray, y: np.ndarray) -> dict:
    """Ledoit & Wolf (2008) HAC test of H0: SR_x = SR_y.
    With v = (μ_x, μ_y, γ_x, γ_y) (first and second moments), Δ = f(v) = μ_x/√(γ_x−μ_x²) − μ_y/√(γ_y−μ_y²),
    se(Δ) = √(∇fᵀ Ψ ∇f / T), Ψ the Newey-West long-run covariance of (x, y, x², y²)."""
    x, y = np.asarray(x, float), np.asarray(y, float)
    T = len(x)
    mx, my, gx, gy = x.mean(), y.mean(), (x ** 2).mean(), (y ** 2).mean()
    sx, sy = np.sqrt(gx - mx ** 2), np.sqrt(gy - my ** 2)
    diff = mx / sx - my / sy
    grad = np.array([gx / sx ** 3, -gy / sy ** 3, -mx / (2 * sx ** 3), my / (2 * sy ** 3)])
    Psi = hac_cov(np.column_stack([x, y, x ** 2, y ** 2]))
    se = float(np.sqrt(grad @ Psi @ grad / T))
    z = diff / se if se > 0 else np.nan
    return {"sr_diff": float(diff), "se": se, "z": float(z), "p": float(2 * stats.norm.sf(abs(z)))}


def stationary_bootstrap_indices(n: int, mean_block: float, rng: np.random.Generator) -> np.ndarray:
    """Politis & Romano (1994) stationary bootstrap: blocks of geometric length (mean `mean_block`)."""
    idx = np.empty(n, dtype=int)
    i = rng.integers(n)
    p = 1 / mean_block
    for t in range(n):
        if t > 0 and rng.random() < p:
            i = rng.integers(n)
        idx[t] = i
        i = (i + 1) % n
    return idx


def bootstrap_ci(stat, *series, reps: int = 2000, mean_block: float = 6, level: float = 0.95, seed: int = 7) -> dict:
    rng = np.random.default_rng(seed)
    arrs = [np.asarray(s, float) for s in series]
    n = len(arrs[0])
    draws = np.array([stat(*[a[ix] for a in arrs]) for ix in (stationary_bootstrap_indices(n, mean_block, rng) for _ in range(reps))])
    lo, hi = np.nanquantile(draws, [(1 - level) / 2, 1 - (1 - level) / 2])
    return {"estimate": float(stat(*arrs)), "lo": float(lo), "hi": float(hi), "se": float(np.nanstd(draws, ddof=1))}


def pbo_cscv(M: np.ndarray, S: int = 16, max_combos: int = 20000, seed: int = 11) -> dict:
    """Probability of Backtest Overfitting by combinatorially symmetric cross-validation
    (Bailey, Borwein, López de Prado & Zhu 2017). M is T×N (periods × strategy configurations).
    For each split of the S blocks into halves J (in-sample) and J̄ (out-of-sample), take the in-sample
    best configuration n*, its out-of-sample relative rank ω̄, and λ = ln(ω̄/(1−ω̄)). PBO = P(λ ≤ 0)."""
    T, N = M.shape
    blocks = np.array_split(np.arange(T - T % S), S)
    all_c = list(combinations(range(S), S // 2))
    rng = np.random.default_rng(seed)
    if len(all_c) > max_combos:
        all_c = [all_c[i] for i in rng.choice(len(all_c), max_combos, replace=False)]
    sr = lambda R: R.mean(0) / R.std(0, ddof=1)  # noqa: E731
    logits = []
    for c in all_c:
        ins = np.concatenate([blocks[b] for b in c])
        oos = np.concatenate([blocks[b] for b in range(S) if b not in c])
        best = int(np.argmax(sr(M[ins])))
        oos_sr = sr(M[oos])
        rank = (stats.rankdata(oos_sr)[best]) / (N + 1)
        logits.append(np.log(rank / (1 - rank)))
    logits = np.array(logits)
    return {"pbo": float(np.mean(logits <= 0)), "median_logit": float(np.median(logits)), "n_splits": len(logits),
            "total_splits": comb(S, S // 2)}


# ---------------------------------------------------------------------------------- risk backtests
def kupiec_pof(exceed: np.ndarray, alpha: float) -> dict:
    """Kupiec (1995) proportion-of-failures LR test; p = 1 − α expected exceedance rate."""
    e = np.asarray(exceed, bool)
    n, x = len(e), int(e.sum())
    p = 1 - alpha
    phat = x / n
    ll0 = (n - x) * np.log(1 - p) + x * np.log(p)
    ll1 = (n - x) * np.log(1 - phat) + x * np.log(phat) if 0 < x < n else 0.0
    lr = -2 * (ll0 - ll1)
    return {"exceedances": x, "expected": n * p, "rate": phat, "LR": float(lr), "p": float(stats.chi2.sf(lr, 1))}


def christoffersen(exceed: np.ndarray, alpha: float) -> dict:
    """Christoffersen (1998) independence and conditional-coverage LR tests."""
    e = np.asarray(exceed, int)
    n00 = n01 = n10 = n11 = 0
    for a, b in zip(e[:-1], e[1:]):
        n00 += (a == 0) & (b == 0)
        n01 += (a == 0) & (b == 1)
        n10 += (a == 1) & (b == 0)
        n11 += (a == 1) & (b == 1)
    pi0 = n01 / max(n00 + n01, 1)
    pi1 = n11 / max(n10 + n11, 1)
    pi = (n01 + n11) / max(n00 + n01 + n10 + n11, 1)
    def ll(p, a, b):
        return (a * np.log(1 - p) if a and p < 1 else 0) + (b * np.log(p) if b and p > 0 else 0)
    lr_ind = -2 * (ll(pi, n00 + n10, n01 + n11) - ll(pi0, n00, n01) - ll(pi1, n10, n11))
    pof = kupiec_pof(e.astype(bool), alpha)
    lr_cc = pof["LR"] + lr_ind
    return {"LR_ind": float(lr_ind), "p_ind": float(stats.chi2.sf(lr_ind, 1)), "LR_cc": float(lr_cc),
            "p_cc": float(stats.chi2.sf(lr_cc, 2))}


def acerbi_szekely_z2(realized: np.ndarray, scen_returns: list[np.ndarray], scen_weights: list[np.ndarray],
                      alpha: float = 0.95, sims: int = 2000, seed: int = 5) -> dict:
    """Acerbi & Székely (2014) Z2 test of Expected Shortfall:
    Z2 = Σ_t X_t I_t / (T (1−α) ES_t) + 1, with X the return, I_t = 1{X_t < −VaR_t}, ES_t > 0.
    Under H0 E[Z2] = 0; negative values mean the model understates tail losses. The p-value simulates Z2
    from each month's predictive (scenario) distribution."""
    rng = np.random.default_rng(seed)
    T = len(realized)
    var, es = np.zeros(T), np.zeros(T)
    for t in range(T):
        r, w = scen_returns[t], scen_weights[t]
        o = np.argsort(r)
        cw = np.cumsum(w[o])
        k = min(np.searchsorted(cw, 1 - alpha - 1e-12), len(r) - 1)
        var[t] = -r[o][k]
        tail = o[: k + 1]
        es[t] = -np.sum(r[tail] * w[tail]) / np.sum(w[tail])
    def z2(x):
        ind = x < -var
        return np.sum(x * ind / (T * (1 - alpha) * es)) + 1
    observed = z2(np.asarray(realized, float))
    sim = np.empty(sims)
    for s in range(sims):
        x = np.array([rng.choice(scen_returns[t], p=scen_weights[t]) for t in range(T)])
        sim[s] = z2(x)
    return {"Z2": float(observed), "p": float(np.mean(sim <= observed)), "var": var, "es": es}


# ----------------------------------------------------------------------------- model / forecast tests
def grs(alphas: np.ndarray, resid: np.ndarray, factors: np.ndarray) -> dict:
    """Gibbons, Ross & Shanken (1989): H0 all N alphas are zero.
    GRS = (T/N)((T−N−L)/(T−L−1)) · αᵀΣ̂⁻¹α / (1 + μ̄ᵀΩ̂⁻¹μ̄) ~ F(N, T−N−L)."""
    T, N = resid.shape
    L = factors.shape[1]
    Sigma = resid.T @ resid / (T - L - 1)
    mu = factors.mean(0)
    Omega = np.cov(factors.T, ddof=1)
    stat = (T / N) * ((T - N - L) / (T - L - 1)) * (alphas @ np.linalg.solve(Sigma, alphas)) / (1 + mu @ np.linalg.solve(Omega, mu))
    return {"GRS": float(stat), "df1": N, "df2": T - N - L, "p": float(stats.f.sf(stat, N, T - N - L))}


def oos_r2(actual: np.ndarray, forecast: np.ndarray, benchmark: np.ndarray) -> dict:
    """Campbell & Thompson (2008) out-of-sample R² vs the historical-mean forecast, with the
    Clark & West (2007) MSPE-adjusted test (one-sided)."""
    a, f, b = (np.asarray(v, float) for v in (actual, forecast, benchmark))
    r2 = 1 - np.sum((a - f) ** 2) / np.sum((a - b) ** 2)
    adj = (a - b) ** 2 - ((a - f) ** 2 - (b - f) ** 2)
    t = nw_mean_test(adj)
    return {"r2_oos": float(r2), "cw_t": t["t"], "cw_p": float(stats.norm.sf(t["t"]))}


def diebold_mariano(loss_a: np.ndarray, loss_b: np.ndarray) -> dict:
    """Diebold & Mariano (1995) test of equal predictive accuracy with a Newey-West variance.
    With negative log scores as losses this is the Amisano & Giacomini (2007) density-forecast test."""
    d = np.asarray(loss_a, float) - np.asarray(loss_b, float)
    t = nw_mean_test(d)
    return {"mean_diff": t["mean"], "t": t["t"], "p": t["p"]}
