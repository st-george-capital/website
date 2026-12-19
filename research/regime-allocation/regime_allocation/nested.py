"""Nested walk-forward evaluation (no selection look-ahead).

Every strategy's choices are re-made each January Y from the months before Y only (an expanding window
starting with the first backtest month, 2006), then held for year Y:
  - Regime model:        per-regime optimizer and constraint profile (select.select, one-SE rule).
  - Static:              one configuration, no regime information.
  - ETF regime screen:   one of the 36 screen variants.
  - Stock screen:        one of the 8 point-in-time stock-screen variants (stock_screen.py).
  - Stock screen + optimizer: the stock screen's picks (that year's variant) plus the research's fixed-income
                         and alternative ETFs, weighted by that year's optimizer for the regime.
The first year with a choice is FIRST_YEAR (three years of history). Reported periods:
  walk-forward out-of-sample  FIRST_YEAR-01 → (FINAL_YEAR-1)-12
  final test                  FINAL_YEAR-01 → last complete month (the last two calendar years)
Benchmarks: the 80/20 mandate (80% SPY, 20% IEF, monthly) and, as a survivorship-bias control for the stock
strategies, an equal-weight 80/20 portfolio of the same covered S&P 500 members.
"""
from __future__ import annotations

import numpy as np
import pandas as pd

from . import factor_model as FMOD
from . import optimizers as OPT
from . import stats_tests as st
from . import stock_screen as SS
from . import walkforward as W
from .config import OPTIMIZERS, REGIMES, UNIVERSE, Asset
from .select import excess, month_regimes, score_table, select

FIRST_YEAR = 2009
FINAL_YEARS = 2  # the last two calendar years are the final test
SPEC = {o.key: o for o in OPTIMIZERS}
STOCK_CAP = 0.05


def years_of(months: pd.DatetimeIndex) -> list[int]:
    return sorted({m.year for m in months if m.year >= FIRST_YEAR})


def nested_regime_selection(runs: dict, labels_by_month: pd.Series, rf: pd.Series, months: pd.DatetimeIndex) -> dict[int, dict]:
    out = {}
    for y in years_of(months):
        past = months[months < pd.Timestamp(f"{y}-01-01")]
        out[y] = select(runs, labels_by_month, rf, past)
    return out


def nested_pick(runs: dict, rf: pd.Series, months: pd.DatetimeIndex, complexity) -> dict[int, str]:
    """One variant per year: best Sortino over earlier months, one-SE rule toward the simplest."""
    out = {}
    for y in years_of(months):
        past = months[months < pd.Timestamp(f"{y}-01-01")]
        sc = score_table(runs, rf, past)
        best = sc["score"].idxmax()
        cand = sc[sc["score"] >= sc.loc[best, "score"] - sc.loc[best, "se"]].copy()
        cand["c"] = [complexity(k) for k in cand.index]
        out[y] = cand.sort_values(["c", "score"], ascending=[True, False]).index[0]
    return out


def stitch(runs: dict, picks: dict[int, str]) -> tuple[pd.Series, pd.Series]:
    """Returns of each year's chosen variant (variants are full-path runs; switching costs are ignored)."""
    r, t = [], []
    for y, k in picks.items():
        rr = runs[k].returns
        r.append(rr[rr.index.year == y])
        tt = runs[k].turnover
        t.append(tt[tt.index.year == y])
    return pd.concat(r).sort_index(), pd.concat(t).sort_index()


def evaluate(series: dict[str, pd.Series], turnover: dict[str, pd.Series], rf: pd.Series, months: pd.DatetimeIndex,
             metrics_fn, benchmark: str = "80/20 SPY/IEF") -> dict:
    last_year = months[-1].year
    final_start = pd.Timestamp(f"{last_year - FINAL_YEARS + 1}-01-01")
    wf = months[(months >= pd.Timestamp(f"{FIRST_YEAR}-01-01")) & (months < final_start)]
    fin = months[months >= final_start]
    full = months[months >= pd.Timestamp(f"{FIRST_YEAR}-01-01")]
    periods = {"walk_forward": wf, "final_test": fin, "oos_all": full}
    spy = series.get("SPY")
    out = {"periods": {k: [str(v[0].date()), str(v[-1].date())] for k, v in periods.items()}, "metrics": {}, "tests": {}}
    for p, ms in periods.items():
        out["metrics"][p] = {n: metrics_fn(s.reindex(ms), rf, spy, turnover.get(n)) for n, s in series.items()}
        b = excess(series[benchmark].reindex(ms).dropna(), rf)
        out["tests"][p] = {}
        for n, s in series.items():
            if n == benchmark:
                continue
            x = excess(s.reindex(ms).dropna(), rf)
            idx = x.index.intersection(b.index)
            if len(idx) < 12:
                continue
            out["tests"][p][n] = {**st.sharpe_diff_hac(x.reindex(idx).values, b.reindex(idx).values), "n": int(len(idx))}
    return out


# ------------------------------------------------------------------------- screen + regime-aware optimizer
# The screen is pre-specified (not tuned): the 30 highest regime scores among the 200 largest members.
SCREEN = {"n": 30, "size": 200, "weighting": "equal"}
# The screen score enters the optimizer as a modest return forecast (Grinold: alpha = IC x residual vol x z).
ALPHA_IC = 0.05
NON_EQUITY = [a.ticker for a in UNIVERSE if a.asset_class != "equity"]
MODELS = {
    "80/20 SPY/IEF": "80/20 benchmark",
    "Static optimizer (nested)": "No regime, single model (all universe)",
    "Regime model (nested)": "Regime-aware, no screen",
    "Screen + regime-aware (nested)": "Screen + regime-aware",
}


def register_assets(info: dict) -> None:
    """info: {ticker: (sector, region)}. Adds single stocks to every asset registry (worker processes too)."""
    for t, (sector, region) in info.items():
        if t in W.ASSET and not W.ASSET[t].max_weight:
            continue
        a = Asset(t, t, "equity", sector or "Other", region, cad=region == "Canada", max_weight=STOCK_CAP)
        for reg in (W.ASSET, FMOD.ASSET, OPT.ASSET):
            reg[t] = a


def screen_estimates(T, regime, sd, wf, fm, weekly, monthly, source, size=None, n=None):
    """Screen at T for the regime, then regime-aware estimates for the picks plus the FI/alt ETFs, with the
    screen score added to expected returns (and to every scenario) as alpha_i = IC * sqrt(resid var_i) * z_i."""
    sc = SS.scores_at(T, regime, sd, wf, size or SCREEN["size"])
    if sc.empty:
        return None, None
    hist = weekly[weekly.index <= T]
    top = sc.head(n or SCREEN["n"])
    stocks = [s for s in top.index if s in hist.columns and hist[s].iloc[-104:].notna().all()]
    loc = monthly.index.get_loc(T) if T in monthly.index else None
    nxt = monthly.index[loc + 1] if loc is not None and loc + 1 < len(monthly.index) else None
    etfs = [t for t in NON_EQUITY if t in hist.columns and hist[t].notna().sum() >= 156 and (nxt is None or pd.notna(monthly.loc[nxt].get(t)))]
    probs, trans = source.probs_and_transmat(T)
    est = fm.estimate(T, stocks + etfs, probs, trans)
    z = SS.zscore(top.loc[stocks, "score"]).values
    alpha = ALPHA_IC * np.sqrt(est.resid_var[: len(stocks)]) * z
    est.mu[: len(stocks)] += alpha
    est.scenarios[:, : len(stocks)] += alpha
    return est, {"regime": regime, "stocks": stocks, "scores": top.loc[stocks, "score"].round(4).to_dict()}


def _grid_chunk(configs, estimates, monthly, labels, assets):
    register_assets(assets)
    out = []
    for spec, profile in configs:
        out.append(W.simulate(f"screen:{spec.key}:{profile}", lambda _r, s=spec, p=profile: (s, p), estimates, monthly, labels, static=False))
    return out


def run(bundle, sources, grids, screen_runs, screen_complexity, est_hmm, rf_m, months, metrics_fn, log) -> dict:
    from joblib import Parallel, delayed
    src = sources["hmm"]
    labels_by_month = {"hmm": month_regimes(src.labels, months)}
    log("nested: regime-aware (no screen) selections by year")
    sel_hmm = nested_regime_selection(grids["hmm"], labels_by_month["hmm"], rf_m, months)
    sel_static = nested_pick(grids["static"], rf_m, months, lambda k: OPT_COMPLEXITY(k))

    def chooser(sel):
        def choose(regime, T):
            y = T.year if T.month < 12 else T.year + 1
            y = min(max(y, min(sel)), max(sel))
            _, opt, prof = sel[y]["per_regime"][regime]["key"].split(":")
            return SPEC[opt], prof
        return choose
    regime_run = W.simulate("hmm:nested", chooser(sel_hmm), est_hmm, bundle.monthly, src.labels, static=False, dated=True)
    static_ret, static_to = stitch(grids["static"], sel_static)

    log("nested: screen + regime-aware: screening and estimates")
    sd = SS.load(bundle.weekly_factors)
    wf = bundle.weekly_factors
    weekly = bundle.weekly.join(sd.weekly.drop(columns=[c for c in sd.weekly.columns if c in bundle.weekly.columns]), how="left")
    monthly = bundle.monthly.join(sd.monthly.drop(columns=[c for c in sd.monthly.columns if c in bundle.monthly.columns]), how="left")
    fm = FMOD.FactorModel(weekly, bundle.weekly_factors, bundle.monthly_factors)
    dates = [T for T in bundle.rebalance_dates if T >= pd.Timestamp("2007-01-31")]
    est_scr, picks, assets = {}, {}, {}
    for T in dates:
        regime = src.label(T)
        sc = SS.scores_at(T, regime, sd, wf, SCREEN["size"])
        tops = [t for t in sc.index[: SCREEN["n"]]] if not sc.empty else []
        for t in tops:
            assets[t] = (sd.sectors.get(t), "US")
        register_assets({t: assets[t] for t in tops})
        e, pk = screen_estimates(T, regime, sd, wf, fm, weekly, monthly, src)
        if e is not None:
            est_scr[T], picks[T] = e, pk
    log(f"nested: screen + regime-aware: {len(W.config_grid())} optimizer settings x {len(est_scr)} months on the screened stocks")
    cfgs = W.config_grid()
    chunks = [cfgs[i::8] for i in range(8)]
    results = Parallel(n_jobs=8, backend="loky", verbose=0)(delayed(_grid_chunk)(c, est_scr, monthly, src.labels, assets) for c in chunks)
    screen_grid = {r.key: r for chunk in results for r in chunk}
    scr_months = months[months >= pd.Timestamp("2007-02-28")]
    log("nested: screen + regime-aware: optimizer chosen per regime each January (on the screened stocks)")
    sel_scr = nested_regime_selection(screen_grid, month_regimes(src.labels, scr_months), rf_m, scr_months)
    register_assets(assets)
    scr_run = W.simulate("screen:nested", chooser(sel_scr), est_scr, monthly, src.labels, static=False, dated=True)

    bond = bundle.monthly["IEF"]
    covered = SS.covered_equal_weight(dates, sd, bond)
    bench = W.benchmarks(bundle, bundle.rebalance_dates)
    series = {
        "Screen + regime-aware (nested)": scr_run.returns,
        "Regime model (nested)": regime_run.returns,
        "Static optimizer (nested)": static_ret,
        "80/20 SPY/IEF": bench["80/20 SPY/IEF"],
        "Covered S&P 500 equal weight 80/20": covered,
        "SPY": bench["SPY"],
    }
    turnover = {"Screen + regime-aware (nested)": scr_run.turnover, "Regime model (nested)": regime_run.turnover, "Static optimizer (nested)": static_to}
    oos = months[months >= pd.Timestamp(f"{FIRST_YEAR}-01-01")]
    ev = evaluate(series, turnover, rf_m, oos, metrics_fn)

    all_runs = [r for g in grids.values() for r in g.values()] + list(screen_grid.values())
    sr = np.array([excess(r.returns.reindex(oos).dropna(), rf_m).pipe(lambda v: v.mean() / v.std(ddof=1)) for r in all_runs])
    sr = sr[np.isfinite(sr)]
    ev["dsr"] = {n: st.dsr(excess(s.reindex(oos).dropna(), rf_m).values, len(all_runs), float(np.var(sr, ddof=1)))
                 for n, s in series.items() if "nested" in n}
    ev["n_trials"] = len(all_runs)

    # What was in force each month and the choices by year.
    active = []
    for T in bundle.rebalance_dates:
        y = T.year if T.month < 12 else T.year + 1
        if y not in sel_hmm or y not in sel_scr:
            continue
        reg = src.label(T)
        active.append({"date": str(T.date()), "regime": reg, "optimizer": sel_scr[y]["per_regime"][reg]["key"],
                       "optimizerNoScreen": sel_hmm[y]["per_regime"][reg]["key"], "static": sel_static[y],
                       "picks": len(picks.get(T, {}).get("stocks", []))})
    by_year = {y: {"regime": {k: v["key"] for k, v in sel_scr[y]["per_regime"].items()},
                   "fallback": {k: v["fallback"] for k, v in sel_scr[y]["per_regime"].items()},
                   "noScreen": {k: v["key"] for k, v in sel_hmm[y]["per_regime"].items()},
                   "static": sel_static[y]} for y in sel_scr if y in sel_hmm}
    w_hist = [w for T, w in scr_run.weights.items() if T >= pd.Timestamp(f"{FIRST_YEAR - 1}-12-31")]
    eq_share = float(np.mean([sum(v for k, v in w.items() if k in W.ASSET and W.ASSET[k].max_weight) for w in w_hist])) if w_hist else None

    # ---- live: screen S&P 500 + TSX today, then the optimizer chosen for the current regime
    log("nested: live screen (S&P 500 + TSX) and current portfolio")
    from . import data as D
    tsx = SS.pit.tsx_live(D.fred("DEXCAUS"))
    T_now = bundle.current_date
    live_member = sd.member.copy()
    live_cap = sd.cap.copy()
    live_vol = sd.vol.copy()
    tw = tsx["weekly"].reindex(sd.weekly.index.union(tsx["weekly"].index))
    for t in tsx["weekly"].columns:
        live_member[t] = False
        live_cap[t] = np.nan
        live_vol[t] = np.nan
        if T_now in live_member.index and t in tsx["cap"]:
            live_member.loc[T_now, t] = True
            live_cap.loc[T_now, t] = tsx["cap"][t]
            live_vol.loc[T_now, t] = float(tw[t][tw.index <= T_now].iloc[-52:].std() * np.sqrt(52))
    sd_live = SS.StockData(live_member, sd.monthly, sd.weekly.join(tw, how="outer"), live_cap, live_vol,
                           {**sd.names, **tsx["names"]}, {**sd.sectors, **tsx["sectors"]})
    live = {}
    for reg in REGIMES:
        df = SS.current_picks(T_now, reg, sd_live, wf, SCREEN)
        live[reg] = [{"ticker": t.replace(".TRT", ".TO"), "name": r["name"], "sector": r["sector"], "weight": float(r["weight"]), "score": float(r["score"]),
                      "cap": None if pd.isna(r["cap"]) else float(r["cap"]), "exchange": "TSX" if t.endswith(".TRT") else "US",
                      "loadings": {f: float(r[f]) for f in SS.STOCK_FACTORS},
                      "contributions": {c[2:]: float(r[c]) for c in df.columns if c.startswith("c_")}} for t, r in df.iterrows()]
    cur_reg = src.label(T_now)
    weekly_live = weekly.join(tw.drop(columns=[c for c in tw.columns if c in weekly.columns]), how="outer")
    fm_live = FMOD.FactorModel(weekly_live, bundle.weekly_factors, bundle.monthly_factors)
    live_assets = {t: (sd_live.sectors.get(t), "Canada" if t.endswith(".TRT") else "US") for t in SS.scores_at(T_now, cur_reg, sd_live, wf, SCREEN["size"]).index[: SCREEN["n"]]}
    register_assets(live_assets)
    est_now, pk_now = screen_estimates(T_now, cur_reg, sd_live, wf, fm_live, weekly_live, monthly, src)
    y_now = max(sel_scr)
    pick_now = sel_scr[y_now]["per_regime"][cur_reg]["key"]
    _, opt, prof = pick_now.split(":")
    sol = OPT.optimize(SPEC[opt], est_now, prof, cur_reg, None, static=False)
    live_w = {t.replace(".TRT", ".TO"): round(float(w), 6) for t, w in zip(est_now.tickers, sol.weights) if w > 1e-4}
    coverage = pd.read_csv(SS.pit.PIT_DIR / "coverage.csv").to_dict(orient="records")
    ctrl = ev["metrics"]

    return {
        "first_year": FIRST_YEAR, "series": series, "turnover": turnover, "evaluation": ev, "active": active, "by_year": by_year,
        "models": MODELS, "screen": {**SCREEN, "alpha_ic": ALPHA_IC}, "stock_profiles": SS.PROFILES,
        "stock_grid": {k: r.returns for k, r in screen_grid.items()},
        "live_screen": {"asOf": str(T_now.date()), "variant": f"stock:n{SCREEN['n']}:top{SCREEN['size']}:{SCREEN['weighting']}", "picks": live,
                        "includesTsx": True},
        "live_portfolio": {"asOf": str(T_now.date()), "regime": cur_reg, "optimizer": pick_now, "weights": live_w, "exAnte": sol.ex_ante},
        "coverage": coverage, "equity_share": eq_share,
        "control": {p: ctrl[p].get("Covered S&P 500 equal weight 80/20") for p in ctrl},
    }


def OPT_COMPLEXITY(k: str) -> int:
    from .select import PROFILE_COMPLEXITY
    return PROFILE_COMPLEXITY[k.split(":")[-1]]
