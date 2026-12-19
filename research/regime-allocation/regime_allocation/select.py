"""Model selection on the validation period only.

Per regime k, every configuration c (optimizer × hyper-parameters × constraint profile) is scored on the
validation months whose point-in-time regime label (at the rebalance date) is k. The score is the
annualised Sortino ratio of monthly excess returns. Its standard error comes from a stationary
bootstrap. One-standard-error rule: among configurations with score ≥ best − SE(best), take the least
constrained one (then the highest score). Regimes with fewer than 24 validation months fall back to
the best configuration over all validation months.
"""
from __future__ import annotations

import numpy as np
import pandas as pd

from . import stats_tests as st
from .config import EXPERIMENT, PROFILES, REGIMES

PROFILE_COMPLEXITY = {p: (0 if p == "base" else 4 if p == "full" else 1) for p in PROFILES}


def sortino_ann(x: np.ndarray) -> float:
    x = np.asarray(x, float)
    dd = np.sqrt(np.mean(np.minimum(x, 0) ** 2))
    return float(x.mean() * 12 / (dd * np.sqrt(12))) if dd > 0 else np.nan


def excess(returns: pd.Series, rf: pd.Series) -> pd.Series:
    return returns - rf.reindex(returns.index).ffill().fillna(0)


def month_regimes(run_regimes: pd.Series, months: pd.DatetimeIndex) -> pd.Series:
    """Regime label in force for each return month (label at the previous month-end rebalance)."""
    reb = run_regimes.sort_index()
    out = {}
    for m in months:
        prior = reb[reb.index < m]
        out[m] = prior.iloc[-1] if len(prior) else None
    return pd.Series(out)


def _pick(scores: pd.DataFrame) -> str:
    best = scores["score"].idxmax()
    floor = scores.loc[best, "score"] - scores.loc[best, "se"]
    cand = scores[scores["score"] >= floor].copy()
    cand["complexity"] = [PROFILE_COMPLEXITY[k.split(":")[-1]] for k in cand.index]
    return cand.sort_values(["complexity", "score"], ascending=[True, False]).index[0]


def score_table(runs: dict, rf: pd.Series, months: pd.DatetimeIndex, reps: int = 300) -> pd.DataFrame:
    rows = {}
    for key, r in runs.items():
        x = excess(r.returns.reindex(months).dropna(), rf).values
        if len(x) < 6:
            continue
        ci = st.bootstrap_ci(sortino_ann, x, reps=reps, seed=EXPERIMENT.seed)
        rows[key] = {"score": ci["estimate"], "se": ci["se"], "n": len(x), "sharpe": float(x.mean() / x.std(ddof=1) * np.sqrt(12))}
    return pd.DataFrame(rows).T


def select(runs: dict, labels_by_month: pd.Series, rf: pd.Series, val_months: pd.DatetimeIndex) -> dict:
    """Returns {"overall": key, "per_regime": {regime: {...}}} using validation months only."""
    overall_scores = score_table(runs, rf, val_months)
    overall = _pick(overall_scores)
    per = {}
    for k in REGIMES:
        months = val_months[labels_by_month.reindex(val_months).values == k]
        if len(months) < EXPERIMENT.min_regime_months:
            per[k] = {"key": overall, "months": int(len(months)), "fallback": True, "score": None, "se": None, "table": None}
            continue
        sc = score_table(runs, rf, months)
        pick = _pick(sc)
        per[k] = {"key": pick, "months": int(len(months)), "fallback": False, "score": float(sc.loc[pick, "score"]),
                  "se": float(sc.loc[pick, "se"]), "best_key": sc["score"].idxmax(), "best_score": float(sc["score"].max()),
                  "table": sc.sort_values("score", ascending=False)}
    return {"overall": overall, "overall_table": overall_scores.sort_values("score", ascending=False), "per_regime": per}
