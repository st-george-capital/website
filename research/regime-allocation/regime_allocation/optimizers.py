"""The three portfolio optimizers and the shared constraint builder (cvxpy, Clarabel).

All portfolios are long-only and fully invested, with a turnover penalty c·‖w − w₀‖₁ against the
drifted current weights w₀, and these constraints (Growth ~80/20 profile):
  asset classes   Σ_{i∈equity} w_i ∈ [0.55, 0.95], Σ_{fi} w_i ∈ [0.05, 0.40], Σ_{alt} w_i ∈ [0, 0.15]
  positions       w_i ≤ 0.15 (broad core ETFs ≤ 0.35)
  duration        2 Σ_{fi} w_i ≤ Σ_{fi} D_i w_i ≤ 9 Σ_{fi} w_i;  credit Σ_{credit} w_i ≤ c_max
  sector (opt.)   Σ_{cyclical} w_i ≤ s_max(regime),  Σ_{defensive} w_i ≥ s_min(regime)
  factor (opt.)   β_mkt(w) = Σ_i w_i (β_i,MKT + β_i,XUS) ∈ band(regime);  β_f(w) ≥ 0 for the regime's tilt
  geography (opt.) Σ_{region r} w_i ∈ [l_r, u_r] · Σ_{equity} w_i
  turnover        ‖w − w₀‖₁ ≤ 0.60

Mean-CVaR (Rockafellar & Uryasev 2000), with probability-weighted scenarios r_s:
  max μᵀw − λ (ζ + (1−α)⁻¹ Σ_s π_s u_s) − c‖w − w₀‖₁   s.t. u_s ≥ −r_sᵀw − ζ, u_s ≥ 0.
Robust MVO (ellipsoidal uncertainty on μ; Goldfarb & Iyengar 2003, Ceria & Stubbs 2006):
  max μᵀw − κ ‖Ω^{1/2} w‖₂ − (γ/2) wᵀΣw − c‖w − w₀‖₁   (a second-order cone program).
Risk budgeting (Spinu 2013): y* = argmin ½ yᵀΣy − Σ_i b_i log y_i, w_rb = y*/1ᵀy*, giving risk
  contributions w_i (Σw)_i ∝ b_i; then projected onto the constraint set in the Σ-norm:
  min (w − w_rb)ᵀΣ(w − w_rb) + c‖w − w₀‖₁.
If a problem is infeasible, constraint families are relaxed in the order factor → sector → geography
→ turnover, and the relaxation is recorded.
"""
from __future__ import annotations

from dataclasses import dataclass, field

import cvxpy as cp
import numpy as np

from .config import (ASSET_CLASS_BANDS, CYCLICAL, DEFENSIVE, EXPERIMENT, FACTORS, GEOGRAPHY_PROFILES, MAX_CORE_POSITION,
                     MAX_POSITION, PROFILES, REGIME_TILTS, RISK_BUDGETS_REGIME, RISK_BUDGETS_STATIC, UNIVERSE, OptimizerSpec)
from .factor_model import Estimates

ASSET = {a.ticker: a for a in UNIVERSE}
NEUTRAL_TILTS = {"beta": (0.6, 1.0), "cyclical_max": 0.40, "defensive_min": 0.03, "factor_min": {}, "credit_max": 0.12, "tips_min": 0.02}
RELAX_ORDER = ["factor", "sector", "geo", "turnover"]


@dataclass
class Solution:
    weights: np.ndarray
    status: str
    relaxed: list[str] = field(default_factory=list)
    ex_ante: dict = field(default_factory=dict)


def tilts_for(regime: str | None) -> dict:
    return REGIME_TILTS[regime] if regime in REGIME_TILTS else NEUTRAL_TILTS


def build_constraints(w: cp.Variable, est: Estimates, profile: str, regime: str | None, w0: np.ndarray | None,
                      drop: set[str]) -> list:
    tick = est.tickers
    spec = PROFILES[profile]
    tilt = tilts_for(regime)
    idx = lambda pred: [i for i, t in enumerate(tick) if pred(ASSET[t])]  # noqa: E731
    cons = [w >= 0, cp.sum(w) == 1]
    caps = np.array([ASSET[t].max_weight if ASSET[t].max_weight else (MAX_CORE_POSITION if ASSET[t].core else MAX_POSITION) for t in tick])
    cons.append(w <= caps)
    eq, fi, alt = idx(lambda a: a.asset_class == "equity"), idx(lambda a: a.asset_class == "fi"), idx(lambda a: a.asset_class == "alt")
    for members, (lo, hi) in ((eq, ASSET_CLASS_BANDS["equity"]), (fi, ASSET_CLASS_BANDS["fi"]), (alt, ASSET_CLASS_BANDS["alt"])):
        s = cp.sum(w[members]) if members else 0
        if members:
            cons += [s >= lo, s <= hi]
    # Fixed income: duration band and credit cap; the tilted FI profile adds a TIPS floor.
    if fi:
        dur = np.array([ASSET[tick[i]].duration or 0 for i in fi])
        cons += [dur @ w[fi] >= 2 * cp.sum(w[fi]), dur @ w[fi] <= 9 * cp.sum(w[fi])]
        credit = idx(lambda a: a.credit)
        credit_max = tilt["credit_max"] if spec["fi"] == "tilted" else 0.15
        if credit:
            cons.append(cp.sum(w[credit]) <= credit_max)
        if spec["fi"] == "tilted" and "TIP" in tick and tilt["tips_min"] > 0:
            cons.append(w[tick.index("TIP")] >= tilt["tips_min"])
    if spec["sector"] == "tilted" and "sector" not in drop:
        cyc = idx(lambda a: a.group in CYCLICAL)
        dfn = idx(lambda a: a.group in DEFENSIVE)
        if cyc:
            cons.append(cp.sum(w[cyc]) <= tilt["cyclical_max"])
        if dfn and tilt["defensive_min"] > 0:
            cons.append(cp.sum(w[dfn]) >= tilt["defensive_min"])
    if spec["factor"] == "tilted" and "factor" not in drop:
        b = est.B.T @ w  # portfolio factor loadings
        lo, hi = tilt["beta"]
        mkt = b[FACTORS.index("MKT")] + b[FACTORS.index("XUS")]
        cons += [mkt >= lo, mkt <= hi]
        for f, floor in tilt["factor_min"].items():
            cons.append(b[FACTORS.index(f)] >= floor)
    if spec["geo"] and "geo" not in drop and eq:
        bands = GEOGRAPHY_PROFILES[spec["geo"]]
        e = cp.sum(w[eq])
        for region, (lo, hi) in bands.items():
            members = idx(lambda a, r=region: a.asset_class == "equity" and a.region == r)
            s = cp.sum(w[members]) if members else 0
            cons += [s >= lo * e, s <= hi * e]
    if w0 is not None and "turnover" not in drop:
        cons.append(cp.norm1(w - w0) <= EXPERIMENT.costs.max_turnover)
    return cons


def _solve(prob: cp.Problem) -> str:
    for solver in (cp.CLARABEL, cp.SCS):
        try:
            prob.solve(solver=solver)
            if prob.status in (cp.OPTIMAL, cp.OPTIMAL_INACCURATE):
                return prob.status
        except cp.SolverError:
            continue
    return prob.status or "solver_error"


def risk_budget_weights(est: Estimates, regime: str | None, budgets: str) -> np.ndarray:
    tick = est.tickers
    table = RISK_BUDGETS_REGIME.get(regime, RISK_BUDGETS_STATIC) if budgets == "regime" else RISK_BUDGETS_STATIC
    classes = [ASSET[t].asset_class for t in tick]
    present = {c for c in classes}
    total = sum(table[c] for c in present)
    b = np.array([table[c] / total / classes.count(c) for c in classes])
    y = cp.Variable(len(tick), pos=True)
    prob = cp.Problem(cp.Minimize(0.5 * cp.quad_form(y, cp.psd_wrap(est.cov)) - b @ cp.log(y)))
    _solve(prob)
    yv = np.maximum(np.asarray(y.value).ravel(), 1e-12)
    return yv / yv.sum()


def optimize(spec: OptimizerSpec, est: Estimates, profile: str, regime: str | None, w0: np.ndarray | None,
             static: bool = False) -> Solution:
    n = len(est.tickers)
    c = EXPERIMENT.costs.turnover_penalty
    anchor = w0 if w0 is not None else np.zeros(n)
    # The static (no-regime) strategies use neutral tilts and static risk budgets.
    constraint_regime = None if static else regime
    Sigma = cp.psd_wrap(est.cov)
    relaxed: list[str] = []
    rb = risk_budget_weights(est, None if static else regime, spec.params.get("budgets", "static")) if spec.kind == "erc" else None
    for k in range(len(RELAX_ORDER) + 1):
        drop = set(RELAX_ORDER[:k])
        w = cp.Variable(n)
        turnover_pen = c * cp.norm1(w - anchor) if w0 is not None else 0
        extra = []
        if spec.kind == "cvar":
            alpha, lam = spec.params["alpha"], spec.params["lam"]
            zeta = cp.Variable()
            u = cp.Variable(len(est.scenarios), nonneg=True)
            extra = [u >= -est.scenarios @ w - zeta]
            cvar = zeta + (est.scen_weights @ u) / (1 - alpha)
            objective = cp.Maximize(est.mu @ w - lam * cvar - turnover_pen)
        elif spec.kind == "rmvo":
            L = np.linalg.cholesky(est.omega + 1e-12 * np.eye(n))
            objective = cp.Maximize(est.mu @ w - spec.params["kappa"] * cp.norm(L.T @ w, 2)
                                    - spec.params["gamma"] / 2 * cp.quad_form(w, Sigma) - turnover_pen)
        else:
            objective = cp.Minimize(cp.quad_form(w - rb, Sigma) + turnover_pen)
        cons = build_constraints(w, est, profile, constraint_regime, w0, drop) + extra
        prob = cp.Problem(objective, cons)
        status = _solve(prob)
        if status in (cp.OPTIMAL, cp.OPTIMAL_INACCURATE) and w.value is not None:
            wv = np.clip(np.asarray(w.value).ravel(), 0, None)
            wv = wv / wv.sum()
            return Solution(wv, status, sorted(drop), ex_ante=ex_ante_risk(est, wv))
        relaxed = sorted(drop)
    raise RuntimeError(f"{spec.key}/{profile} infeasible at {est.date.date()} even after relaxing {relaxed}")


def ex_ante_risk(est: Estimates, w: np.ndarray, alpha: float = 0.95) -> dict:
    """Model-implied monthly mean, volatility, VaR and CVaR (scenario based) for the chosen weights."""
    r = est.scenarios @ w
    order = np.argsort(r)
    cw = np.cumsum(est.scen_weights[order])
    var_idx = np.searchsorted(cw, 1 - alpha - 1e-12)
    var = -r[order][min(var_idx, len(r) - 1)]
    tail = order[: var_idx + 1]
    cvar = -np.sum(r[tail] * est.scen_weights[tail]) / max(np.sum(est.scen_weights[tail]), 1e-12)
    return {"mean": float(est.mu @ w), "vol": float(np.sqrt(w @ est.cov @ w)), "var95": float(var), "cvar95": float(cvar),
            "betas": {f: float(b) for f, b in zip(FACTORS, est.B.T @ w)}}
