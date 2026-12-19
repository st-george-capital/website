"""Walk-forward backtest engine.

Rebalance at each month-end T using only information available at T; hold for month T+1.
Pre-trade weights are the previous targets drifted by month-T returns. Trading cost per unit traded is
5 bps for US listings and 10 bps for TSX listings, deducted from the month-T+1 return.
"""
from __future__ import annotations

import warnings
from dataclasses import dataclass, field

import numpy as np
import pandas as pd
from joblib import Parallel, delayed

from . import data, regimes
from .config import EXPERIMENT, OPTIMIZERS, PROFILES, REGIMES, UNIVERSE, OptimizerSpec
from .factor_model import Estimates, FactorModel
from .optimizers import optimize

ASSET = {a.ticker: a for a in UNIVERSE}
warnings.filterwarnings("ignore", category=UserWarning)


# ----------------------------------------------------------------------------------- regime sources
class RegimeSource:
    """Point-in-time regime information for one model ('hmm', 'rules') or none ('static')."""

    def __init__(self, name: str, comp: pd.DataFrame, fits: dict | None = None):
        self.name = name
        self.comp = comp
        self.fits = fits
        if name == "hmm":
            self.labels = regimes.hysteresis_labels(regimes.point_in_time_probs(fits))
        elif name == "rules":
            self.labels = regimes.rule_based(comp)
        else:
            self.labels = None

    def label(self, T: pd.Timestamp) -> str | None:
        if self.labels is None:
            return None
        return self.labels[self.labels.index <= T].iloc[-1]

    def probs_and_transmat(self, T: pd.Timestamp) -> tuple[pd.DataFrame | None, pd.DataFrame | None]:
        if self.name == "static":
            return None, None
        if self.name == "hmm":
            fit = self.fits[T.year]
            return fit.probs[fit.probs.index <= T], fit.transmat()
        lab = self.labels[self.labels.index <= T]
        onehot = pd.get_dummies(lab).reindex(columns=REGIMES, fill_value=0).astype(float)
        trans = pd.crosstab(lab.shift(1), lab).reindex(index=REGIMES, columns=REGIMES, fill_value=0) + 1
        return onehot, trans.div(trans.sum(axis=1), axis=0)


# ----------------------------------------------------------------------------------- data bundle
@dataclass
class Bundle:
    monthly: pd.DataFrame
    weekly: pd.DataFrame
    weekly_factors: pd.DataFrame
    monthly_factors: pd.DataFrame
    rebalance_dates: list[pd.Timestamp]
    current_date: pd.Timestamp


def load_bundle(refresh: bool = False) -> Bundle:
    d = data.load_all(refresh)
    monthly = data.to_period_returns(d["prices"], "ME")
    weekly = data.to_period_returns(d["prices"], "W-FRI")
    wf = data.compound(d["factors_daily"], "W-FRI")
    mf = d["factors_monthly"]
    # Month-ends with a complete following month of returns.
    last_complete = monthly.index[-2] if d["prices"].index[-1] < monthly.index[-1] else monthly.index[-1]
    start = pd.Timestamp(EXPERIMENT.dates.validation_start)
    dates = [t for t in monthly.index if start <= t < last_complete]
    return Bundle(monthly, weekly, wf, mf, dates, last_complete)


def build_estimates(bundle: Bundle, source: RegimeSource, dates: list[pd.Timestamp]) -> dict[pd.Timestamp, Estimates]:
    fm = FactorModel(bundle.weekly, bundle.weekly_factors, bundle.monthly_factors)
    out = {}
    for T in dates:
        nxt = bundle.monthly.index[bundle.monthly.index.get_loc(T) + 1] if T < bundle.monthly.index[-1] else None
        next_ret = bundle.monthly.loc[nxt] if nxt is not None else bundle.monthly.loc[T]
        tickers = fm.eligible(T, next_ret if nxt is not None else bundle.monthly.loc[T])
        probs, trans = source.probs_and_transmat(T)
        out[T] = fm.estimate(T, tickers, probs, trans)
    return out


# ----------------------------------------------------------------------------------- simulation
@dataclass
class RunResult:
    key: str
    returns: pd.Series
    turnover: pd.Series
    weights: dict = field(default_factory=dict)
    relaxed: dict = field(default_factory=dict)
    ex_ante: dict = field(default_factory=dict)
    regimes: pd.Series | None = None


STOCK_COST_BPS = 10.0


def cost_rate(tickers: list[str]) -> np.ndarray:
    # Research ETFs: 5 bp (10 bp on the TSX); single stocks (not in the ETF universe): 10 bp.
    return np.array([(EXPERIMENT.costs.tsx_bps if t.endswith(".TRT") else EXPERIMENT.costs.us_bps if t in ASSET and not ASSET[t].max_weight
                      else STOCK_COST_BPS) / 1e4 for t in tickers])


def simulate(key: str, choose, estimates: dict[pd.Timestamp, Estimates], monthly: pd.DataFrame,
             labels: pd.Series | None, static: bool, dated: bool = False) -> RunResult:
    """choose(regime) -> (OptimizerSpec, profile), or choose(regime, T) when dated (nested walk-forward).
    Runs the walk-forward with costs and drift."""
    rets, turns, weights, relaxed, exa, regs = {}, {}, {}, {}, {}, {}
    prev: pd.Series | None = None
    for T, est in estimates.items():
        regime = None if labels is None else labels[labels.index <= T].iloc[-1]
        spec, profile = choose(regime, T) if dated else choose(regime)
        # Drifted current weights on today's eligible list (ETFs never drop out of this universe).
        w0 = prev.reindex(est.tickers).fillna(0.0).values if prev is not None else None
        sol = optimize(spec, est, profile, regime, w0, static=static)
        w = pd.Series(sol.weights, index=est.tickers)
        pre = prev.reindex(w.index.union(prev.index)).fillna(0) if prev is not None else None
        tgt = w.reindex(pre.index).fillna(0) if pre is not None else w
        traded = (tgt - pre).abs() if pre is not None else pd.Series(0.0, index=w.index)
        cost = float((traded * pd.Series(cost_rate(list(traded.index)), index=traded.index)).sum()) if pre is not None else 0.0
        loc = monthly.index.get_loc(T)
        if loc + 1 < len(monthly.index):
            nxt = monthly.index[loc + 1]
            r = monthly.loc[nxt, w.index].fillna(0.0)
            gross = float((w * r).sum())
            rets[nxt] = (1 + gross) * (1 - cost) - 1
            turns[nxt] = float(traded.sum()) / 2
            prev = w * (1 + r) / (1 + gross)
        else:
            prev = w
        weights[T] = w[w > 1e-6].round(6).to_dict()
        relaxed[T] = sol.relaxed
        exa[T] = sol.ex_ante
        regs[T] = regime
    return RunResult(key, pd.Series(rets).sort_index(), pd.Series(turns).sort_index(), weights, relaxed, exa,
                     pd.Series(regs) if labels is not None else None)


def config_grid() -> list[tuple[OptimizerSpec, str]]:
    return [(spec, profile) for spec in OPTIMIZERS for profile in PROFILES]


def run_grid(estimates: dict, monthly: pd.DataFrame, labels: pd.Series | None, static: bool, tag: str,
             n_jobs: int = -1) -> dict[str, RunResult]:
    def one(spec, profile):
        return simulate(f"{tag}:{spec.key}:{profile}", lambda _r, s=spec, p=profile: (s, p), estimates, monthly, labels, static)
    results = Parallel(n_jobs=n_jobs, backend="loky", verbose=0)(delayed(one)(s, p) for s, p in config_grid())
    return {r.key: r for r in results}


def benchmarks(bundle: Bundle, dates: list[pd.Timestamp]) -> dict[str, pd.Series]:
    m = bundle.monthly
    nxt = [m.index[m.index.get_loc(T) + 1] for T in dates if m.index.get_loc(T) + 1 < len(m.index)]
    spy = m.loc[nxt, "SPY"]
    blend = 0.8 * m.loc[nxt, "SPY"] + 0.2 * m.loc[nxt, "IEF"]  # monthly rebalanced 80/20
    ew = []
    for T in dates:
        loc = m.index.get_loc(T)
        if loc + 1 >= len(m.index):
            continue
        hist = bundle.weekly[bundle.weekly.index <= T].notna().sum()
        elig = [t for t in hist.index if hist[t] >= EXPERIMENT.dates.min_history_weeks and pd.notna(m.iloc[loc + 1][t])]
        ew.append((m.index[loc + 1], float(m.iloc[loc + 1][elig].mean())))
    return {"SPY": spy, "80/20 SPY/IEF": blend, "Equal weight": pd.Series(dict(ew))}
