"""Factor-model return and risk estimator, conditional on the macro regime.

At each month-end rebalance T (using only data available at T):

1. Loadings. For each eligible ETF i, weekly excess returns over the last 156 weeks are regressed on
   ten factors f = (MKT, SMB, HML, RMW, CMA, MOM, TERM, DEF, XUS, CAD):
       r_{i,w} − rf_w = a_i + β_iᵀ f_w + ε_{i,w}.
   Loadings are shrunk toward the average loading of the ETF's asset class (ridge prior):
       β_i = (XᵀX + λI)⁻¹ (Xᵀy + λ β̄_class),  λ = ρ · tr(XᵀX) / K.
   Residual variances give D = diag(σ²_ε,i), scaled to months.

2. Regime-conditional factor moments. With filtered regime probabilities p_t(k) for past months
   t ≤ T from the regime model in force at T, and monthly factor returns f_t:
       n_k = Σ_t p_t(k),  m_k = Σ_t p_t(k) f_t / n_k,  S_k = Σ_t p_t(k)(f_t − m_k)(f_t − m_k)ᵀ / n_k,
   shrunk toward the unconditional moments (m, S) with prior weight τ months:
       μ_k = (n_k m_k + τ m) / (n_k + τ),   Σ_k = (n_k S_k + τ S) / (n_k + τ).

3. Next-month regime mixture. q = p_T A (one-step-ahead regime probabilities), then
       μ_f = Σ_k q_k μ_k,   Σ_f = Σ_k q_k (Σ_k + μ_k μ_kᵀ) − μ_f μ_fᵀ.
   The static (no-regime) estimator uses μ_f = m and Σ_f = S.

4. Asset moments: μ = rf + B (h ∘ μ_f) (alphas set to zero), Σ = B Σ_f Bᵀ + D, where h halves the
   long-short anomaly premia (SMB, HML, RMW, CMA, MOM) and keeps market, term, credit, international
   and currency premia whole (McLean & Pontiff 2016 post-publication decay).
   Estimation-error covariance of μ for robust MVO: Ω = (B Σ_f Bᵀ + D) / n_eff, n_eff = Σ_k q_k (n_k + τ).
   CVaR scenarios: r_s = rf + B f_s + ε_s for every month s since 1990-07, ε_s ~ N(0, D), with
   probability weights π_s = Σ_k q_k p_s(k) / n_k (uniform for the static estimator).
"""
from __future__ import annotations

from dataclasses import dataclass

import numpy as np
import pandas as pd

from .config import ANOMALY_FACTORS, EXPERIMENT, FACTOR_SETS, FACTORS, REGIMES, UNIVERSE, factor_set

ASSET = {a.ticker: a for a in UNIVERSE}


@dataclass
class Estimates:
    date: pd.Timestamp
    tickers: list[str]
    mu: np.ndarray
    cov: np.ndarray
    omega: np.ndarray
    B: np.ndarray
    resid_var: np.ndarray
    scenarios: np.ndarray
    scen_weights: np.ndarray
    factor_mu: np.ndarray
    factor_cov: np.ndarray
    rf: float
    q: np.ndarray | None  # next-month regime probabilities (None for static)
    # Model state exported to the website's stock optimizer (lib/portfolio-lab/regime-optimizer.ts).
    extras: dict | None = None


def nearest_psd(S: np.ndarray, floor: float = 1e-10) -> np.ndarray:
    S = (S + S.T) / 2
    w, V = np.linalg.eigh(S)
    return (V * np.maximum(w, floor)) @ V.T


def weighted_moments(F: np.ndarray, w: np.ndarray) -> tuple[np.ndarray, np.ndarray, float]:
    """Weighted mean and covariance with pairwise handling of missing factor values."""
    K = F.shape[1]
    mu = np.zeros(K)
    cov = np.zeros((K, K))
    for a in range(K):
        ok = ~np.isnan(F[:, a])
        mu[a] = np.sum(w[ok] * F[ok, a]) / max(np.sum(w[ok]), 1e-12)
    for a in range(K):
        for b in range(a, K):
            ok = ~np.isnan(F[:, a]) & ~np.isnan(F[:, b])
            ww = w[ok]
            c = np.sum(ww * (F[ok, a] - mu[a]) * (F[ok, b] - mu[b])) / max(np.sum(ww), 1e-12)
            cov[a, b] = cov[b, a] = c
    return mu, nearest_psd(cov), float(np.sum(w))


class FactorModel:
    def __init__(self, weekly_assets: pd.DataFrame, weekly_factors: pd.DataFrame, monthly_factors: pd.DataFrame):
        self.wa = weekly_assets
        self.wf = weekly_factors
        self.mf = monthly_factors
        self.rng_seed = EXPERIMENT.seed

    def eligible(self, T: pd.Timestamp, next_month_returns: pd.Series) -> list[str]:
        hist = self.wa[self.wa.index <= T]
        counts = hist.notna().sum()
        ok = counts[counts >= EXPERIMENT.dates.min_history_weeks].index
        return [t for t in ok if pd.notna(next_month_returns.get(t))]

    def loadings(self, T: pd.Timestamp, tickers: list[str]) -> tuple[np.ndarray, np.ndarray]:
        """Ridge-shrunk loadings. v2: each asset uses its asset-class factor set (config.factor_set);
        loadings on other factors are zero. v1: every asset uses all ten factors."""
        wf = self.wf[self.wf.index <= T].dropna(subset=FACTORS)
        end = wf.index[-1]
        win = wf.index[wf.index > end - pd.Timedelta(weeks=EXPERIMENT.dates.beta_window_weeks)]
        X_all = wf.loc[win, FACTORS].values
        rf = wf.loc[win, "RF"].values
        cols = {t: ([FACTORS.index(f) for f in factor_set(ASSET[t].asset_class, ASSET[t].region, ASSET[t].cad)]
                    if FACTOR_SETS == "by_class" else list(range(len(FACTORS)))) for t in tickers}
        ols, data = {}, {}
        for t in tickers:
            y = self.wa.loc[win, t].values - rf
            ok = ~np.isnan(y)
            X = X_all[ok][:, cols[t]]
            X = X - X.mean(0)
            yy = y[ok] - y[ok].mean()
            data[t] = (X, yy)
            b = np.zeros(len(FACTORS))
            b[cols[t]] = np.linalg.lstsq(X, yy, rcond=None)[0]
            ols[t] = b
        # Class prior per factor: mean OLS loading over the class members that use the factor.
        prior = {}
        for cls in ("equity", "fi", "alt"):
            members = [t for t in tickers if ASSET[t].asset_class == cls]
            if not members:
                continue
            p = np.zeros(len(FACTORS))
            for k in range(len(FACTORS)):
                users = [ols[t][k] for t in members if k in cols[t]]
                p[k] = np.mean(users) if users else 0.0
            prior[cls] = p
        B = np.zeros((len(tickers), len(FACTORS)))
        resid = np.zeros(len(tickers))
        for i, t in enumerate(tickers):
            X, yy = data[t]
            c = cols[t]
            XtX = X.T @ X
            lam = EXPERIMENT.beta_ridge * np.trace(XtX) / len(c)
            b = np.linalg.solve(XtX + lam * np.eye(len(c)), X.T @ yy + lam * prior[ASSET[t].asset_class][c])
            B[i, c] = b
            e = yy - X @ b
            resid[i] = e.var(ddof=len(c)) * 52 / 12  # weekly → monthly
        return B, resid

    def estimate(self, T: pd.Timestamp, tickers: list[str], regime_probs: pd.DataFrame | None,
                 transmat: pd.DataFrame | None) -> Estimates:
        B, D = self.loadings(T, tickers)
        mf = self.mf[(self.mf.index <= T)]
        mf = mf[mf.index >= regime_probs.index[0]] if regime_probs is not None else mf[mf.index >= pd.Timestamp("1976-01-31")]
        F = mf[FACTORS].values
        rf = float(mf["RF"].dropna().iloc[-1])
        m, S, _ = weighted_moments(F, np.ones(len(F)))
        tau = EXPERIMENT.shrink_months

        scen_mask = (mf.index >= pd.Timestamp(EXPERIMENT.dates.scenario_start)) & ~np.isnan(F).any(axis=1)
        Fs = F[scen_mask]
        regime_moments, Ps = {}, None
        if regime_probs is None:
            mu_f, Sigma_f, q, n_eff = m, S, None, len(F)
            pi = np.ones(len(Fs)) / len(Fs)
        else:
            P = regime_probs.reindex(mf.index).ffill().fillna(1 / len(REGIMES))[REGIMES].values
            p_T = regime_probs[REGIMES].iloc[-1].values
            q = p_T @ transmat.loc[REGIMES, REGIMES].values
            mus, covs, ns = [], [], []
            for k in range(len(REGIMES)):
                mk, Sk, nk = weighted_moments(F, P[:, k])
                mus.append((nk * mk + tau * m) / (nk + tau))
                covs.append((nk * Sk + tau * S) / (nk + tau))
                ns.append(nk)
                regime_moments[REGIMES[k]] = {"mu": mus[-1], "cov": covs[-1], "n": nk}
            mu_f = sum(q[k] * mus[k] for k in range(len(REGIMES)))
            Sigma_f = nearest_psd(sum(q[k] * (covs[k] + np.outer(mus[k], mus[k])) for k in range(len(REGIMES))) - np.outer(mu_f, mu_f))
            n_eff = float(sum(q[k] * (ns[k] + tau) for k in range(len(REGIMES))))
            Ps = P[scen_mask]
            nks = np.maximum(Ps.sum(0), 1e-9)
            pi = (Ps / nks) @ q
            pi = pi / pi.sum()

        # Haircut long-short anomaly premia (expected returns only; risk is unchanged).
        haircut = np.array([1 - EXPERIMENT.anomaly_haircut if f in ANOMALY_FACTORS else 1.0 for f in FACTORS])
        mu_f = mu_f * haircut
        mu = rf + B @ mu_f
        cov = nearest_psd(B @ Sigma_f @ B.T + np.diag(D))
        omega = nearest_psd(cov / n_eff)
        rng = np.random.default_rng(self.rng_seed + int(T.strftime("%Y%m")))
        eps = rng.standard_normal((len(Fs), len(tickers))) * np.sqrt(D)
        scenarios = rf + Fs @ B.T + eps
        extras = {
            "uncond": {"mu": m, "cov": S, "n": float(len(F))}, "regimes": regime_moments, "haircut": haircut, "tau": tau,
            "scenario_months": [d.strftime("%Y-%m-%d") for d in mf.index[scen_mask]], "scenario_factors": Fs,
            "scenario_regime_probs": Ps if Ps is not None else (P[scen_mask] if regime_probs is not None else None),
            "n_eff": n_eff, "loadings_through": None,
        }
        return Estimates(T, tickers, mu, cov, omega, B, D, scenarios, pi, mu_f, Sigma_f, rf, q, extras)
