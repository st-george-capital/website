"""Reference solutions for the website's TypeScript optimizer (lib/portfolio-lab/regime-optimizer.ts).

Rebuilds the research estimate at the latest rebalance date (same code path as the pipeline), solves
several configurations with the research optimizers (cvxpy, Clarabel), and writes
scripts/portfolio-lab/fixtures/optimizer-reference.json with the inputs and expected weights.
  python -m regime_allocation.parity
"""
from __future__ import annotations

import json
import warnings

import numpy as np
import pandas as pd

from . import regimes, walkforward as W
from .config import OPTIMIZERS, OUT_DIR, ROOT, UNIVERSE
from .optimizers import optimize

warnings.filterwarnings("ignore")
ASSET = {a.ticker: a for a in UNIVERSE}
SPEC = {o.key: o for o in OPTIMIZERS}
CASES = [("rmvo_k1_g8", "base"), ("rmvo_k05_g4", "base"), ("cvar_l5_a975", "base"), ("cvar_l2", "base"), ("erc_static", "base"),
         ("rmvo_k1_g8", "full")]


def loadings_fixture(bundle, T, est):
    """Weekly inputs of the research loadings at T, so the TypeScript estimator can be checked exactly."""
    from .config import EXPERIMENT, FACTORS
    wf = bundle.weekly_factors[bundle.weekly_factors.index <= T].dropna(subset=FACTORS)
    end = wf.index[-1]
    win = wf.index[wf.index > end - pd.Timedelta(weeks=EXPERIMENT.dates.beta_window_weeks)]
    wa = bundle.weekly.loc[win, est.tickers]
    return {
        "weeks": [d.strftime("%Y-%m-%d") for d in win],
        "F": wf.loc[win, FACTORS].values.tolist(), "rf": wf.loc[win, "RF"].values.tolist(),
        "returns": {t: [None if pd.isna(v) else float(v) for v in wa[t].values] for t in est.tickers},
        "B": est.B.tolist(), "residVar": est.resid_var.tolist(),
    }


def main():
    r = json.loads((OUT_DIR / (OUT_DIR / "LATEST").read_text().strip() / "results.json").read_text())
    state = r["model_state"]
    from .config import GEOGRAPHY_PROFILES, RISK_BUDGETS_REGIME, RISK_BUDGETS_STATIC
    state["geography"] = GEOGRAPHY_PROFILES
    state["riskBudgets"] = {"static": RISK_BUDGETS_STATIC, "regime": RISK_BUDGETS_REGIME}
    bundle = W.load_bundle()
    comp, _ = regimes.composites()
    T = bundle.current_date
    fits = regimes.walk_forward_regimes(comp, T.year, T.year)
    src = W.RegimeSource("hmm", comp, fits)
    est = W.build_estimates(bundle, src, [T])[T]
    regime = src.label(T)
    cases = []
    for key, profile in CASES:
        sol = optimize(SPEC[key], est, profile, regime, None)
        cases.append({"key": key, "profile": profile, "kind": SPEC[key].kind, "params": SPEC[key].params,
                      "weights": [float(x) for x in sol.weights], "relaxed": sol.relaxed})
    out = {
        "asOf": str(T.date()), "regime": regime, "state": state,
        "tickers": est.tickers,
        "assets": [{"ticker": t, "name": ASSET[t].name, "assetClass": ASSET[t].asset_class, "sector": ASSET[t].group, "region": ASSET[t].region,
                    "duration": ASSET[t].duration, "credit": ASSET[t].credit, "core": ASSET[t].core, "isEtf": True,
                    "beta": [float(v) for v in est.B[i]], "residVar": float(est.resid_var[i])} for i, t in enumerate(est.tickers)],
        "moments": {"mu": est.mu.tolist(), "Sigma": est.cov.ravel().tolist(), "scen": est.scenarios.tolist(), "pi": est.scen_weights.tolist(),
                    "nEff": float(est.extras["n_eff"]), "q": est.q.tolist(), "factorMu": est.factor_mu.tolist(),
                    "factorCov": est.factor_cov.tolist()},
        "cases": cases,
        "loadings": loadings_fixture(bundle, T, est),
    }
    dest = ROOT.parents[1] / "scripts" / "portfolio-lab" / "fixtures" / "optimizer-reference.json"
    dest.write_text(json.dumps(out))
    print(f"wrote {dest} ({dest.stat().st_size / 1024:.0f} KB): {len(est.tickers)} assets, {len(cases)} cases, regime {regime}")


if __name__ == "__main__":
    main()
