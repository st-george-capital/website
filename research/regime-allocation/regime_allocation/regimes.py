"""Macro regime detection.

Features (monthly, point-in-time): each FRED indicator is transformed, lagged by its publication
delay, and standardised with a rolling 10-year z-score that only uses data up to that month:
    z_t = (x_t − mean(x_{t−119..t})) / sd(x_{t−119..t}),  clipped to [−4, 4]
(at least 60 months required). Rolling rather than expanding windows keep "high inflation" relative
to the recent decade instead of the 1970s. Indicators are signed and averaged into four composites:
growth, inflation, monetary tightness and financial stress; the HMM uses growth, inflation and stress.

Model: a Gaussian hidden Markov model with K states and full covariances,
    s_t | s_{t−1} ~ A[s_{t−1}, ·],   z_t | s_t = k ~ N(μ_k, Σ_k),
fitted by Baum-Welch (hmmlearn) with several random restarts. It is refitted every January on an
expanding window. Regime probabilities are FILTERED (forward recursion only):
    α_t(k) ∝ N(z_t; μ_k, Σ_k) Σ_j α_{t−1}(j) A[j, k],
so the probability at month t uses no data after t. States are named by matching their means to
economic archetypes (Hungarian assignment), so names are stable across refits.
Baseline: a rule-based growth × inflation quadrant with a stress override.
"""
from __future__ import annotations

from dataclasses import dataclass

import numpy as np
import pandas as pd
from hmmlearn.hmm import GaussianHMM
from scipy.optimize import linear_sum_assignment
from scipy.special import logsumexp
from scipy.stats import multivariate_normal

from . import data
from .config import COMPOSITES, EXPERIMENT, HMM_FEATURES, MACRO_SERIES, REGIMES

# Economic archetypes in (growth, inflation, stress) z-space, used only to name fitted states.
ARCHETYPES = pd.DataFrame(
    {
        "Goldilocks": [0.5, -1.0, -0.5],
        "Expansion": [0.4, 0.3, -0.5],
        "Inflationary slowdown": [-0.2, 0.9, 0.4],
        "Contraction": [-1.2, -0.3, 1.1],
    },
    index=HMM_FEATURES,
).T


def _month_end(s: pd.Series, how: str = "last") -> pd.Series:
    s = s.copy()
    if how == "last":
        return s.resample("ME").last()
    return s.resample("ME").mean()


def raw_indicators(refresh: bool = False) -> pd.DataFrame:
    f = lambda k: _month_end(data.fred(k, refresh))  # noqa: E731
    df = pd.DataFrame({
        "CFNAI": f("CFNAI"), "INDPRO": f("INDPRO"), "UNRATE": f("UNRATE"), "CPIAUCSL": f("CPIAUCSL"),
        "CPILFESL": f("CPILFESL"), "FEDFUNDS": f("FEDFUNDS"), "NFCI": f("NFCI"),
    })
    df["CURVE"] = f("GS10") - f("TB3MS")
    df["BAASPREAD"] = f("BAA") - f("GS10")
    return df


def _transform(x: pd.Series, kind: str) -> pd.Series:
    if kind == "ma3":
        return x.rolling(3).mean()
    if kind == "ann6":
        return (x / x.shift(6)) ** 2 - 1
    if kind == "yoy":
        return x / x.shift(12) - 1
    if kind == "diff6":
        return x - x.shift(6)
    if kind == "sahm":
        m3 = x.rolling(3).mean()
        return m3 - m3.rolling(12).min()
    return x


def rolling_z(x: pd.Series, window: int, min_periods: int) -> pd.Series:
    m = x.rolling(window, min_periods=min_periods).mean()
    s = x.rolling(window, min_periods=min_periods).std()
    return ((x - m) / s).clip(-4, 4)


def composites(refresh: bool = False, burn: int | None = None) -> tuple[pd.DataFrame, pd.DataFrame]:
    """Returns (composites, signed indicator z-scores), monthly from the macro start date."""
    burn = burn or EXPERIMENT.dates.zscore_burn_in_months
    raw = raw_indicators(refresh)
    zs = {}
    for name, spec in MACRO_SERIES.items():
        x = _transform(raw[name], spec["transform"]).shift(spec["lag"])
        x = x[x.index >= pd.Timestamp(EXPERIMENT.dates.macro_start)]
        zs[name] = spec["sign"] * rolling_z(x, EXPERIMENT.dates.zscore_window_months, burn)
    z = pd.DataFrame(zs)
    comp = pd.DataFrame({c: z[[n for n, s in MACRO_SERIES.items() if s["composite"] == c]].mean(axis=1) for c in COMPOSITES})
    comp = comp.dropna()
    return comp, z.loc[comp.index]


# ------------------------------------------------------------------------------------------ HMM
def hmm_input(comp: pd.DataFrame) -> pd.DataFrame:
    """HMM features, winsorised at ±hmm_input_clip σ so that extreme months (e.g. April 2020) do not
    dominate one high-variance state."""
    return comp[HMM_FEATURES].clip(-EXPERIMENT.hmm_input_clip, EXPERIMENT.hmm_input_clip)


def fit_hmm(X: np.ndarray, k: int, restarts: int, seed: int) -> GaussianHMM:
    best, best_ll = None, -np.inf
    for r in range(restarts):
        m = GaussianHMM(n_components=k, covariance_type="full", n_iter=500, tol=1e-5, random_state=seed + r,
                        min_covar=1e-3, init_params="stmc", params="stmc")
        try:
            m.fit(X)
            ll = m.score(X)
        except (ValueError, np.linalg.LinAlgError):
            continue
        if np.isfinite(ll) and ll > best_ll:
            best, best_ll = m, ll
    if best is None:
        raise RuntimeError("HMM failed to converge in every restart.")
    return best


def emission_logpdf(model: GaussianHMM, X: np.ndarray) -> np.ndarray:
    return np.column_stack([multivariate_normal.logpdf(X, model.means_[k], model.covars_[k], allow_singular=True)
                            for k in range(model.n_components)])


def forward_filter(model: GaussianHMM, X: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """Filtered state probabilities P(s_t | z_1..t) and one-step predictive log densities log p(z_t | z_1..t−1)."""
    logB = emission_logpdf(model, X)
    logA = np.log(np.maximum(model.transmat_, 1e-300))
    T, K = logB.shape
    alpha = np.zeros((T, K))
    pred_ll = np.zeros(T)
    prior = np.log(np.maximum(model.startprob_, 1e-300))
    for t in range(T):
        if t > 0:
            prior = logsumexp(np.log(np.maximum(alpha[t - 1], 1e-300))[:, None] + logA, axis=0)
        joint = prior + logB[t]
        pred_ll[t] = logsumexp(joint)
        alpha[t] = np.exp(joint - pred_ll[t])
    return alpha, pred_ll


def name_states(model: GaussianHMM) -> list[str]:
    """Assigns each state the archetype nearest to its mean (one-to-one)."""
    means = pd.DataFrame(model.means_, columns=HMM_FEATURES)
    cost = np.array([[np.linalg.norm(means.iloc[i].values - ARCHETYPES.loc[a].values) for a in REGIMES] for i in range(len(means))])
    rows, cols = linear_sum_assignment(cost)
    names = [""] * len(means)
    for r, c in zip(rows, cols):
        names[r] = REGIMES[c]
    return names


@dataclass
class RegimeFit:
    year: int
    fit_end: pd.Timestamp
    model: GaussianHMM
    names: list[str]
    probs: pd.DataFrame  # filtered probabilities (named columns) for all months up to the end of `year`
    pred_ll: pd.Series

    def transmat(self) -> pd.DataFrame:
        order = [self.names.index(r) for r in REGIMES]
        A = self.model.transmat_[np.ix_(order, order)]
        return pd.DataFrame(A, index=REGIMES, columns=REGIMES)

    def means(self) -> pd.DataFrame:
        order = [self.names.index(r) for r in REGIMES]
        return pd.DataFrame(self.model.means_[order], index=REGIMES, columns=HMM_FEATURES)


def walk_forward_regimes(comp: pd.DataFrame, first_year: int, last_year: int, k: int | None = None) -> dict[int, RegimeFit]:
    """One HMM per calendar year, fitted on data up to the previous December, filtered through that year."""
    k = k or EXPERIMENT.hmm_states
    fits: dict[int, RegimeFit] = {}
    for year in range(first_year, last_year + 1):
        fit_end = pd.Timestamp(f"{year - 1}-12-31")
        X = hmm_input(comp)
        train = X[X.index <= fit_end]
        model = fit_hmm(train.values, k, EXPERIMENT.hmm_restarts, EXPERIMENT.seed + year)
        names = name_states(model)
        upto = X[X.index <= pd.Timestamp(f"{year}-12-31")]
        alpha, pll = forward_filter(model, upto.values)
        probs = pd.DataFrame(alpha, index=upto.index, columns=names)[REGIMES]
        fits[year] = RegimeFit(year, fit_end, model, names, probs, pd.Series(pll, index=upto.index))
    return fits


def point_in_time_probs(fits: dict[int, RegimeFit]) -> pd.DataFrame:
    """For each month, the filtered probabilities from the fit in force that month."""
    rows = []
    for year, fit in sorted(fits.items()):
        rows.append(fit.probs[fit.probs.index.year == year])
    return pd.concat(rows)


def hysteresis_labels(probs: pd.DataFrame, threshold: float | None = None) -> pd.Series:
    """Most likely regime, switching only when the new regime's probability exceeds the threshold."""
    threshold = threshold or EXPERIMENT.hmm_switch_threshold
    labels, current = [], None
    for _, p in probs.iterrows():
        top = p.idxmax()
        if current is None or (top != current and p[top] >= threshold):
            current = top
        labels.append(current)
    return pd.Series(labels, index=probs.index, name="regime")


def rule_based(comp: pd.DataFrame, stress_override: float = 1.0) -> pd.Series:
    g, i, s = comp["growth"], comp["inflation"], comp["stress"]
    lab = np.where(g > 0, np.where(i > 0, "Expansion", "Goldilocks"), np.where(i > 0, "Inflationary slowdown", "Contraction"))
    lab = np.where(s > stress_override, "Contraction", lab)
    return pd.Series(lab, index=comp.index, name="regime")


def rule_predictive_ll(comp: pd.DataFrame, labels: pd.Series, eval_index: pd.DatetimeIndex) -> pd.Series:
    """One-step predictive log density for the rule-based model: a Markov chain over the rule labels with
    Gaussian emissions per label, all estimated on data before the month being scored."""
    comp = hmm_input(comp)
    out = {}
    for t in eval_index:
        hist = comp[comp.index < t]
        lab = labels.loc[hist.index]
        prev = lab.iloc[-1]
        trans = pd.crosstab(lab.shift(1), lab).reindex(index=REGIMES, columns=REGIMES, fill_value=0) + 1
        p_next = (trans.loc[prev] / trans.loc[prev].sum()).reindex(REGIMES)
        dens = []
        for r in REGIMES:
            x = hist[lab == r]
            if len(x) < 8:
                dens.append(-np.inf)
                continue
            cov = np.cov(x.values.T) + 1e-3 * np.eye(len(HMM_FEATURES))
            dens.append(np.log(p_next[r]) + multivariate_normal.logpdf(comp.loc[t].values, x.mean().values, cov))
        out[t] = logsumexp(dens)
    return pd.Series(out)


def information_criteria(comp: pd.DataFrame, ks=(2, 3, 4, 5, 6)) -> pd.DataFrame:
    """Full-sample log-likelihood, AIC, BIC and a holdout predictive log score (fit on first 70%)."""
    X = hmm_input(comp).values
    n, d = X.shape
    split = int(0.7 * n)
    rows = []
    for k in ks:
        m = fit_hmm(X, k, EXPERIMENT.hmm_restarts, EXPERIMENT.seed)
        ll = m.score(X)
        p = (k - 1) + k * (k - 1) + k * d + k * d * (d + 1) / 2
        m_train = fit_hmm(X[:split], k, EXPERIMENT.hmm_restarts, EXPERIMENT.seed)
        _, pll = forward_filter(m_train, X)
        rows.append({"k": k, "params": int(p), "loglik": ll, "aic": 2 * p - 2 * ll, "bic": p * np.log(n) - 2 * ll,
                     "oos_logscore_per_month": float(pll[split:].mean())})
    return pd.DataFrame(rows).set_index("k")
