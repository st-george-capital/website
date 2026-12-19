"""Regime-aware screening strategy (ETF level, 2006-2026).

At each month-end T, for every eligible ETF (only data up to T):
  signals  mom12_1 = P_{T-1}/P_{T-12} − 1,  mom6_1 = P_{T-1}/P_{T-6} − 1,  lowvol = −σ(weekly returns, 52w),
           trend = P_T / mean(P_{T-9..T}) − 1,  regime_mu = factor-model expected return (regime mixture),
           value = HML loading,  quality = RMW loading
  z-scores across the asset class (winsorised at ±3).
Signal weights come from the information coefficient IC_{s,t} = Spearman(z_{s,t}, r_{t+1}) measured on past
months only. The regime-aware version averages ICs over past months in the current regime k, shrunk toward
the all-month mean with a 24-month prior:
  ĪC_{s,k} = (n_k IC_{s,k} + 24 IC_s) / (n_k + 24),   w_s ∝ max(ĪC_{s,k}, 0)
and the composite score is Σ_s w_s z_s. The static version uses IC_s only; the momentum version uses mom12_1.
Portfolio: the top K equity ETFs (equal or inverse-volatility weights) take the equity share E (80%, or
85/80/75% by regime); the top two fixed-income ETFs by the same method take 1 − E. Monthly rebalancing with
trading costs, drifted weights as in the walk-forward engine.
"""
from __future__ import annotations

import numpy as np
import pandas as pd
from scipy.stats import spearmanr

from .config import EXPERIMENT, FACTORS, REGIMES, UNIVERSE

ASSET = {a.ticker: a for a in UNIVERSE}
EQUITY_SIGNALS = ["mom12_1", "mom6_1", "lowvol", "trend", "regime_mu", "value", "quality"]
FI_SIGNALS = ["mom12_1", "mom6_1", "lowvol", "trend", "regime_mu"]
EQUITY_SHARE_BY_REGIME = {"Goldilocks": 0.85, "Expansion": 0.85, "Inflationary slowdown": 0.80, "Contraction": 0.75}
SHRINK = 24


def zscore(s: pd.Series) -> pd.Series:
    sd = s.std()
    if not np.isfinite(sd) or sd == 0:
        return s * 0
    return ((s - s.mean()) / sd).clip(-3, 3)


def raw_signals(T: pd.Timestamp, tickers: list[str], monthly: pd.DataFrame, weekly: pd.DataFrame, est=None) -> pd.DataFrame:
    lv = (1 + monthly.fillna(0)).cumprod()
    loc = monthly.index.get_loc(T)
    out = pd.DataFrame(index=tickers, dtype=float)
    ok = monthly.iloc[max(0, loc - 12): loc + 1][tickers].notna().all()
    out["mom12_1"] = lv.iloc[loc - 1][tickers] / lv.iloc[loc - 12][tickers] - 1 if loc >= 12 else np.nan
    out["mom6_1"] = lv.iloc[loc - 1][tickers] / lv.iloc[loc - 6][tickers] - 1 if loc >= 6 else np.nan
    out["trend"] = lv.iloc[loc][tickers] / lv.iloc[max(0, loc - 9): loc + 1][tickers].mean() - 1
    wk = weekly[weekly.index <= T].iloc[-52:][tickers]
    out["lowvol"] = -wk.std()
    out["regime_mu"] = out["value"] = out["quality"] = np.nan  # model-based signals need an estimate at T
    if est is not None:
        idx = {t: i for i, t in enumerate(est.tickers)}
        out["regime_mu"] = [est.mu[idx[t]] if t in idx else np.nan for t in tickers]
        out["value"] = [est.B[idx[t], FACTORS.index("HML")] if t in idx else np.nan for t in tickers]
        out["quality"] = [est.B[idx[t], FACTORS.index("RMW")] if t in idx else np.nan for t in tickers]
    out.loc[~ok.reindex(tickers).fillna(False).values] = np.nan
    return out


def information_coefficients(dates, universe_fn, monthly, weekly, ests, signals) -> pd.DataFrame:
    """IC_{s,t} for each month t (signal at t vs return in t+1), from cross-sections of eligible assets."""
    rows = {}
    for T in dates:
        loc = monthly.index.get_loc(T)
        if loc + 1 >= len(monthly.index):
            continue
        tickers = universe_fn(T)
        if len(tickers) < 5:
            continue
        sig = raw_signals(T, tickers, monthly, weekly, ests.get(T))
        nxt = monthly.iloc[loc + 1][tickers]
        rows[T] = {s: (spearmanr(sig[s], nxt, nan_policy="omit").statistic if sig[s].notna().sum() >= 5 else np.nan) for s in signals}
    return pd.DataFrame(rows).T


def weights_from_ic(ic_hist: pd.DataFrame, labels: pd.Series, T: pd.Timestamp, regime: str | None, mode: str, signals: list[str]) -> pd.Series:
    past = ic_hist[ic_hist.index < T]
    if mode == "momentum" or past.empty:
        return pd.Series({s: float(s == "mom12_1") for s in signals})
    all_mean = past[signals].mean()
    if mode == "regime" and regime is not None:
        lab = labels.reindex(past.index)
        sub = past[lab == regime][signals]
        n = len(sub)
        ic = (n * sub.mean().fillna(0) + SHRINK * all_mean) / (n + SHRINK) if n else all_mean
    else:
        ic = all_mean
    w = ic.clip(lower=0).fillna(0)
    return w / w.sum() if w.sum() > 0 else pd.Series({s: float(s == "mom12_1") for s in signals})


def composite(sig: pd.DataFrame, w: pd.Series) -> pd.Series:
    z = sig.apply(zscore)
    cols = [c for c in w.index if c in z.columns]
    return (z[cols].fillna(0) * w[cols]).sum(axis=1)


def run_screen(cfg: dict, dates, monthly, weekly, ests, labels, ic_eq, ic_fi, eq_universe, fi_universe, cost_rate):
    """cfg: k, weighting (equal|invvol), signals (momentum|static|regime), equity (fixed|regime)."""
    prev = None
    rets, turns, weights = {}, {}, {}
    for T in dates:
        loc = monthly.index.get_loc(T)
        regime = labels[labels.index <= T].iloc[-1]
        E = EQUITY_SHARE_BY_REGIME[regime] if cfg["equity"] == "regime" else 0.80
        eq, fi = eq_universe(T), fi_universe(T)
        est = ests.get(T)
        w_eq = weights_from_ic(ic_eq, labels, T, regime, cfg["signals"], EQUITY_SIGNALS)
        w_fi = weights_from_ic(ic_fi, labels, T, regime, cfg["signals"], FI_SIGNALS)
        s_eq = composite(raw_signals(T, eq, monthly, weekly, est), w_eq).sort_values(ascending=False)
        s_fi = composite(raw_signals(T, fi, monthly, weekly, est), w_fi).sort_values(ascending=False)
        pick_eq, pick_fi = list(s_eq.index[: cfg["k"]]), list(s_fi.index[:2])
        vol = weekly[weekly.index <= T].iloc[-52:].std()

        def sleeve(picks, share):
            if cfg["weighting"] == "invvol":
                iv = 1 / vol[picks].clip(lower=1e-4)
                return iv / iv.sum() * share
            return pd.Series(share / len(picks), index=picks)
        w = pd.concat([sleeve(pick_eq, E), sleeve(pick_fi, 1 - E)])
        pre = prev.reindex(w.index.union(prev.index)).fillna(0) if prev is not None else None
        tgt = w.reindex(pre.index).fillna(0) if pre is not None else w
        traded = (tgt - pre).abs() if pre is not None else pd.Series(0.0, index=w.index)
        cost = float((traded * pd.Series(cost_rate(list(traded.index)), index=traded.index)).sum()) if pre is not None else 0.0
        if loc + 1 < len(monthly.index):
            nxt = monthly.index[loc + 1]
            r = monthly.loc[nxt, w.index].fillna(0)
            gross = float((w * r).sum())
            rets[nxt] = (1 + gross) * (1 - cost) - 1
            turns[nxt] = float(traded.sum()) / 2
            prev = w * (1 + r) / (1 + gross)
        else:
            prev = w
        weights[T] = w.round(6).to_dict()
    return pd.Series(rets).sort_index(), pd.Series(turns).sort_index(), weights


GRID = [{"k": k, "weighting": wt, "signals": sg, "equity": eqm}
        for k in (3, 5, 8) for wt in ("equal", "invvol") for sg in ("momentum", "static", "regime") for eqm in ("fixed", "regime")]


def cfg_key(c: dict) -> str:
    return f"screen:k{c['k']}:{c['weighting']}:{c['signals']}:{c['equity']}"


def complexity(key: str) -> int:
    _, _, _, sg, eqm = key.split(":")
    return {"momentum": 0, "static": 1, "regime": 2}[sg] + (eqm == "regime")


def eligible_fn(bundle, asset_class: str):
    pool = [a.ticker for a in UNIVERSE if a.asset_class == asset_class]

    def fn(T):
        hist = bundle.weekly[bundle.weekly.index <= T][pool].notna().sum()
        loc = bundle.monthly.index.get_loc(T)
        window = bundle.monthly.iloc[max(0, loc - 12): loc + 1][pool]
        return [t for t in pool if hist[t] >= EXPERIMENT.dates.min_history_weeks and window[t].notna().all()]
    return fn
