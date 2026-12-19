"""Regime-aware stock screen on the point-in-time S&P 500 (pit.py).

At each month-end T, using only information available at T:
  1. Universe: S&P 500 members at T with prices, at least 104 weeks of weekly returns and a market cap;
     keep the largest `size` by market cap (200 or 400).
  2. Factor exposures: OLS of the last 104 weekly excess returns on Fama-French five factors and momentum.
  3. Score: z-scored loadings (across the universe, winsorised at ±3) combined with the regime's profile
     weights, which were fixed in advance from published evidence rather than fitted:
        Goldilocks             high market beta, momentum, growth (negative value)       — risk-on
        Expansion              momentum, value, profitability, some beta
        Inflationary slowdown  profitability (quality), value, conservative investment, lower beta
        Contraction            low beta, profitability, conservative investment; no momentum
     (Momentum is dropped in Contraction because it crashes in rebounds: Daniel & Moskowitz 2016; quality
     and low beta are defensive: Asness, Frazzini & Pedersen 2019; Frazzini & Pedersen 2014.)
  4. Hold the top `n` stocks as the 80% equity sleeve (equal or inverse-volatility weights, each at most
     2/n), with 20% in IEF, matching the 80/20 benchmark's bond leg. Monthly rebalance, 10 bp per unit
     traded on stocks and 5 bp on IEF.

Variants: n ∈ {25, 50} × size ∈ {200, 400} × weighting ∈ {equal, invvol} (8). The nested walk-forward
(nested.py) picks a variant each January from earlier months only.
"""
from __future__ import annotations

from dataclasses import dataclass, field

import numpy as np
import pandas as pd

from . import pit

STOCK_FACTORS = ["MKT", "SMB", "HML", "RMW", "CMA", "MOM"]
PROFILES = {
    "Goldilocks": {"MKT": 1.0, "MOM": 1.0, "HML": -0.5},
    "Expansion": {"MOM": 1.0, "HML": 0.5, "RMW": 0.5, "MKT": 0.5},
    "Inflationary slowdown": {"RMW": 1.0, "HML": 1.0, "CMA": 0.5, "MKT": -0.5},
    "Contraction": {"MKT": -1.0, "RMW": 1.0, "CMA": 0.5},
}
GRID = [{"n": n, "size": s, "weighting": w} for n in (25, 50) for s in (200, 400) for w in ("equal", "invvol")]
WINDOW = 104
STOCK_BPS = 10
BOND_BPS = 5
EQUITY_SHARE = 0.8


def key(v: dict) -> str:
    return f"stock:n{v['n']}:top{v['size']}:{v['weighting']}"


def complexity(k: str) -> int:
    # Prefer fewer names from the larger universe with equal weights when scores are within one SE.
    _, n, size, w = k.split(":")
    return (0 if w == "equal" else 1) + (0 if n == "n50" else 1)


@dataclass
class StockData:
    member: pd.DataFrame
    monthly: pd.DataFrame       # month-end returns (from weekly adjusted closes)
    weekly: pd.DataFrame        # weekly returns, W-FRI
    cap: pd.DataFrame
    vol: pd.DataFrame           # 52-week volatility (annualised) at each month-end
    names: dict = field(default_factory=dict)
    sectors: dict = field(default_factory=dict)


def load(weekly_factors: pd.DataFrame) -> StockData:
    p = pit.panel()
    wk = p["weekly"].copy()
    wk.index = pd.DatetimeIndex(wk.index)
    wk = wk.resample("W-FRI").apply(lambda x: (1 + x).prod() - 1 if x.notna().any() else np.nan)
    wk = wk.reindex(weekly_factors.index.union(wk.index)).sort_index()
    vol = wk.rolling(52, min_periods=40).std().resample("ME").last() * np.sqrt(52)
    import json
    names = json.loads((pit.PIT_DIR / "names.json").read_text()) if (pit.PIT_DIR / "names.json").exists() else {}
    sectors = json.loads((pit.PIT_DIR / "sectors.json").read_text()) if (pit.PIT_DIR / "sectors.json").exists() else {}
    return StockData(p["member"], p["ret"], wk, p["cap"], vol.reindex(p["ret"].index), names, sectors)


def loadings_at(T: pd.Timestamp, tickers: list[str], sd: StockData, wf: pd.DataFrame) -> pd.DataFrame:
    """OLS loadings on the last WINDOW weeks ending at or before T; stocks need a complete window."""
    f = wf[wf.index <= T].dropna(subset=STOCK_FACTORS + ["RF"]).iloc[-WINDOW:]
    if len(f) < WINDOW:
        return pd.DataFrame(columns=STOCK_FACTORS)
    Y = sd.weekly.reindex(f.index)[tickers]
    ok = Y.notna().all()
    Y = Y.loc[:, ok]
    if Y.shape[1] == 0:
        return pd.DataFrame(columns=STOCK_FACTORS)
    X = np.column_stack([np.ones(len(f)), f[STOCK_FACTORS].values])
    B = np.linalg.lstsq(X, Y.values - f["RF"].values[:, None], rcond=None)[0]
    return pd.DataFrame(B[1:].T, index=Y.columns, columns=STOCK_FACTORS)


def universe_at(T: pd.Timestamp, sd: StockData, size: int) -> list[str]:
    if T not in sd.member.index:
        return []
    m = sd.member.loc[T]
    members = m.index[m.values]
    caps = sd.cap.loc[T, members].dropna() if T in sd.cap.index else pd.Series(dtype=float)
    return list(caps.sort_values(ascending=False).index[:size])


def zscore(s: pd.Series) -> pd.Series:
    sd = s.std(ddof=1)
    return ((s - s.mean()) / sd).clip(-3, 3) if sd and sd > 0 else s * 0


def scores_at(T, regime, sd, wf, size) -> pd.DataFrame:
    """Loadings, score and the contribution of each factor, for the size universe at T."""
    tick = universe_at(T, sd, size)
    L = loadings_at(T, tick, sd, wf)
    if L.empty or regime not in PROFILES:
        return pd.DataFrame()
    prof = PROFILES[regime]
    contrib = pd.DataFrame({f: w * zscore(L[f]) for f, w in prof.items()})
    out = L.copy()
    out["score"] = contrib.sum(axis=1)
    out["cap"] = sd.cap.loc[T, out.index]
    for f in prof:
        out[f"c_{f}"] = contrib[f]
    return out.sort_values("score", ascending=False)


def sleeve_weights(picks: list[str], T, sd: StockData, weighting: str) -> pd.Series:
    n = len(picks)
    if not n:
        return pd.Series(dtype=float)
    if weighting == "invvol":
        v = sd.vol.loc[T, picks].replace(0, np.nan)
        w = (1 / v).fillna((1 / v).median())
        w = w / w.sum()
        cap = 2 / n
        for _ in range(20):
            over = w > cap
            if not over.any():
                break
            excess = (w[over] - cap).sum()
            w[over] = cap
            w[~over] += excess * w[~over] / w[~over].sum()
    else:
        w = pd.Series(1 / n, index=picks)
    return w


@dataclass
class ScreenRun:
    key: str
    returns: pd.Series
    turnover: pd.Series
    weights: dict
    picks: dict


def run_variant(v: dict, dates: list[pd.Timestamp], labels: pd.Series, sd: StockData, wf: pd.DataFrame,
                bond: pd.Series) -> ScreenRun:
    rets, turns, weights, picks = {}, {}, {}, {}
    prev = None
    for T in dates:
        lab = labels[labels.index <= T]
        if not len(lab):
            continue
        regime = lab.iloc[-1]
        sc = scores_at(T, regime, sd, wf, v["size"])
        if sc.empty:
            continue
        top = list(sc.index[: v["n"]])
        eq = sleeve_weights(top, T, sd, v["weighting"]) * EQUITY_SHARE
        w = pd.concat([eq, pd.Series({"IEF": 1 - EQUITY_SHARE})])
        loc = sd.monthly.index.get_loc(T)
        if loc + 1 >= len(sd.monthly.index):
            break
        nxt = sd.monthly.index[loc + 1]
        r = sd.monthly.loc[nxt].reindex(top).fillna(0.0)  # delisted mid-month after its last price: 0
        r = pd.concat([r, pd.Series({"IEF": float(bond.get(nxt, 0.0))})])
        if prev is not None:
            allk = w.index.union(prev.index)
            traded = (w.reindex(allk).fillna(0) - prev.reindex(allk).fillna(0)).abs()
        else:
            traded = w.abs()
        cost = float(sum(traded.get(k, 0) * (BOND_BPS if k == "IEF" else STOCK_BPS) / 1e4 for k in traded.index))
        gross = float((w * r.reindex(w.index).fillna(0)).sum())
        rets[nxt] = (1 + gross) * (1 - cost) - 1
        turns[nxt] = float(traded.sum()) / 2
        prev = w * (1 + r.reindex(w.index).fillna(0)) / (1 + gross)
        weights[T] = w.round(6).to_dict()
        picks[T] = {"regime": regime, "tickers": top}
    return ScreenRun(key(v), pd.Series(rets).sort_index(), pd.Series(turns).sort_index(), weights, picks)


def covered_equal_weight(dates, sd: StockData, bond: pd.Series) -> pd.Series:
    """Bias control: equal weight of every covered member (80%) + IEF (20%), same data and survivorship."""
    out = {}
    for T in dates:
        loc = sd.monthly.index.get_loc(T)
        if loc + 1 >= len(sd.monthly.index) or T not in sd.member.index:
            continue
        nxt = sd.monthly.index[loc + 1]
        m = sd.member.loc[T]
        members = [t for t in m.index[m.values] if pd.notna(sd.monthly.loc[T, t])]
        r = sd.monthly.loc[nxt, members].fillna(0.0)
        out[nxt] = EQUITY_SHARE * float(r.mean()) + (1 - EQUITY_SHARE) * float(bond.get(nxt, 0.0))
    return pd.Series(out).sort_index()


def current_picks(T, regime, sd, wf, v) -> pd.DataFrame:
    sc = scores_at(T, regime, sd, wf, v["size"]).head(v["n"]).copy()
    w = sleeve_weights(list(sc.index), T, sd, v["weighting"])
    sc["weight"] = w * EQUITY_SHARE
    sc["name"] = [sd.names.get(t, t) for t in sc.index]
    sc["sector"] = [sd.sectors.get(t) for t in sc.index]
    return sc
