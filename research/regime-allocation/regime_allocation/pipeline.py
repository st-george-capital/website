"""End-to-end research run: regimes → estimates → grid backtests → selection (validation only) →
frozen selection → holdout forward test, significance tests, stress events, current portfolio.

Usage: python -m regime_allocation.pipeline [--refresh] [--jobs N]
Outputs: out/<run_id>/results.json (+ series.parquet, selection.json)
"""
from __future__ import annotations

import argparse
import json
import subprocess
import time
import warnings
from datetime import datetime, timezone

import numpy as np
import pandas as pd
from sklearn.metrics import adjusted_rand_score

from . import data, regimes, stats_tests as st, walkforward as W
from .config import (ASSET_CLASS_BANDS, EXPERIMENT, FACTORS, HMM_FEATURES, OPTIMIZERS, OUT_DIR, PROFILES, REGIMES, ROOT,
                     UNIVERSE, config_hash, config_payload)
from .select import excess, month_regimes, select, sortino_ann

warnings.filterwarnings("ignore")
ASSET = {a.ticker: a for a in UNIVERSE}
SPEC = {o.key: o for o in OPTIMIZERS}


def log(msg: str):
    print(f"[{datetime.now().strftime('%H:%M:%S')}] {msg}", flush=True)


# ------------------------------------------------------------------------------------------ metrics
def metrics(r: pd.Series, rf: pd.Series, bench: pd.Series | None = None, turnover: pd.Series | None = None) -> dict:
    r = r.dropna()
    x = excess(r, rf)
    wealth = (1 + r).cumprod()
    dd = wealth / wealth.cummax().clip(lower=1) - 1
    n = len(r)
    tail = np.sort(r.values)[: max(1, int(round(0.05 * n)))]
    out = {
        "months": n, "start": str(r.index[0].date()), "end": str(r.index[-1].date()),
        "cagr": float(wealth.iloc[-1] ** (12 / n) - 1), "vol": float(r.std(ddof=1) * np.sqrt(12)),
        "sharpe": float(x.mean() / x.std(ddof=1) * np.sqrt(12)), "sortino": sortino_ann(x.values),
        "max_drawdown": float(dd.min()), "cvar95_monthly": float(tail.mean()), "worst_month": float(r.min()),
        "skew": float(r.skew()), "positive_months": float((r > 0).mean()),
    }
    out["calmar"] = out["cagr"] / abs(out["max_drawdown"]) if out["max_drawdown"] < 0 else None
    if turnover is not None:
        t = turnover.reindex(r.index).fillna(0)
        out["turnover_annual"] = float(t.sum() / (n / 12))
    if bench is not None:
        b = bench.reindex(r.index)
        xb = excess(b, rf)
        beta = float(np.cov(x, xb)[0, 1] / np.var(xb, ddof=1))
        a = st.nw_mean_test((x - beta * xb).values)
        out.update({"beta": beta, "alpha_annual": a["mean"] * 12, "alpha_t": a["t"], "alpha_p": a["p"],
                    "tracking_error": float((r - b).std(ddof=1) * np.sqrt(12)),
                    "hit_rate": float((r > b).mean())})
    return out


def curve(r: pd.Series) -> list:
    w = (1 + r.dropna()).cumprod()
    return [[str(d.date()), round(float(v), 5)] for d, v in w.items()]


# ------------------------------------------------------------------------------- daily replay
def daily_strategy(weights_by_T: dict, prices: pd.DataFrame) -> pd.Series:
    """Daily returns of a monthly-rebalanced strategy (weights drift daily within each month)."""
    dr = prices.pct_change()
    out = []
    dates = sorted(weights_by_T)
    for i, T in enumerate(dates):
        end = dates[i + 1] if i + 1 < len(dates) else T + pd.offsets.MonthEnd(1)
        days = dr.index[(dr.index > T) & (dr.index <= end)]
        if not len(days):
            continue
        w = pd.Series(weights_by_T[T])
        sub = dr.loc[days, w.index].fillna(0)
        growth = (1 + sub).cumprod()
        value = (growth * w).sum(axis=1)
        prev = pd.concat([pd.Series([1.0]), value.iloc[:-1]]).values
        out.append(pd.Series(value.values / prev - 1, index=days))
    return pd.concat(out)


def event_table(series: dict[str, pd.Series], events: list[dict]) -> list[dict]:
    rows = []
    for ev in events:
        row = {"key": ev["key"], "label": ev["label"], "kind": ev["kind"], "start": ev["start"], "end": ev["end"]}
        for name, s in series.items():
            w = s[(s.index > pd.Timestamp(ev["start"])) & (s.index <= pd.Timestamp(ev["end"]))]
            if s.index[0] > pd.Timestamp(ev["start"]) or not len(w):
                row[name] = None
                continue
            path = (1 + w).cumprod()
            row[name] = {"return": float(path.iloc[-1] - 1), "max_drawdown": float((path / path.cummax().clip(lower=1) - 1).min())}
        rows.append(row)
    return rows


# ---------------------------------------------------------------------------------------- main
def main(refresh: bool = False, jobs: int = -1):
    t0 = time.time()
    from .config import VARIANT
    run_id = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ") + ("" if VARIANT == "primary" else f"-{VARIANT}")
    out = OUT_DIR / run_id
    out.mkdir(parents=True, exist_ok=True)
    git_sha = subprocess.run(["git", "rev-parse", "--short", "HEAD"], capture_output=True, text=True, cwd=ROOT).stdout.strip()
    log(f"run {run_id} config {config_hash()} git {git_sha}")

    bundle = W.load_bundle(refresh)
    prices = data.asset_total_returns(False)
    rf_m = bundle.monthly_factors["RF"]
    comp, zind = regimes.composites(refresh)
    last_year = bundle.current_date.year
    log("fitting regime models")
    fits = regimes.walk_forward_regimes(comp, 2006, last_year)
    probs = regimes.point_in_time_probs(fits)
    hmm_labels = regimes.hysteresis_labels(probs)
    rule_labels = regimes.rule_based(comp)

    # ---- regime diagnostics
    ic = regimes.information_criteria(comp)
    eval_idx = probs.index[(probs.index >= pd.Timestamp("2006-01-31")) & (probs.index <= bundle.current_date)]
    hmm_ll = pd.concat([f.pred_ll[f.pred_ll.index.year == y] for y, f in fits.items()]).reindex(eval_idx)
    rule_ll = regimes.rule_predictive_ll(comp, rule_labels, eval_idx)
    dm = st.diebold_mariano(-hmm_ll.values, -rule_ll.values)
    ari = []
    years = sorted(fits)
    for a, b in zip(years[:-1], years[1:]):
        common = fits[a].probs.index.intersection(fits[b].probs.index)
        ari.append({"year": b, "ari": float(adjusted_rand_score(fits[a].probs.loc[common].idxmax(1), fits[b].probs.loc[common].idxmax(1)))})
    usrec = data.fred("USREC")
    usrec.index = usrec.index + pd.offsets.MonthEnd(0)
    def nber(lab):
        lab = lab[(lab.index >= "2006-01-31") & (lab.index <= bundle.current_date)]
        rec = usrec.reindex(lab.index).fillna(0) == 1
        c = lab == "Contraction"
        return {"recession_months": int(rec.sum()), "contraction_months": int(c.sum()), "hits": int((c & rec).sum()),
                "precision": float((c & rec).sum() / max(c.sum(), 1)), "recall": float((c & rec).sum() / max(rec.sum(), 1))}
    runs_len = lambda s: float(s.groupby((s != s.shift()).cumsum()).size().mean())  # noqa: E731
    latest = fits[last_year]

    # ---- regime significance (full sample 1976+, smoothed? no: point-in-time labels from the latest fit's filter)
    lab_full = latest.probs.idxmax(axis=1)
    mf = bundle.monthly_factors.reindex(lab_full.index)
    sig_rows = []
    for f in FACTORS:
        groups = [mf.loc[lab_full == k, f].dropna().values for k in REGIMES]
        sig_rows.append({"series": f, "kind": "factor",
                         **{f"mean_{k}": float(np.mean(g) * 12) if len(g) else None for k, g in zip(REGIMES, groups)},
                         **{f"t_{k}": st.nw_mean_test(g)["t"] if len(g) > 10 else None for k, g in zip(REGIMES, groups)},
                         **{f"n_{k}": int(len(g)) for k, g in zip(REGIMES, groups)},
                         "welch_p": st.welch_anova(groups)["p"], "kruskal_p": st.kruskal(groups)["p"], "levene_p": st.levene(groups)["p"]})
    m_assets = bundle.monthly.reindex(lab_full.index)
    for t in ["SPY", "EFA", "EEM", "IEF", "TLT", "LQD", "HYG", "TIP", "GLD", "DBC", "XLE", "XLK", "XLP", "XLU"]:
        groups = [m_assets.loc[lab_full == k, t].dropna().values for k in REGIMES]
        if min(len(g) for g in groups) < 6:
            continue
        sig_rows.append({"series": t, "kind": "asset",
                         **{f"mean_{k}": float(np.mean(g) * 12) for k, g in zip(REGIMES, groups)},
                         **{f"t_{k}": st.nw_mean_test(g)["t"] if len(g) > 10 else None for k, g in zip(REGIMES, groups)},
                         **{f"n_{k}": int(len(g)) for k, g in zip(REGIMES, groups)},
                         "welch_p": st.welch_anova(groups)["p"], "kruskal_p": st.kruskal(groups)["p"], "levene_p": st.levene(groups)["p"]})
    for col in ("welch_p", "kruskal_p", "levene_p"):
        ps = [r[col] for r in sig_rows]
        for r, h, b in zip(sig_rows, st.adjust(ps, "holm"), st.adjust(ps, "bh")):
            r[col + "_holm"], r[col + "_bh"] = h, b
    boxm = st.box_m([mf.loc[lab_full == k, ["MKT", "SMB", "HML", "MOM", "TERM", "DEF"]].dropna().values for k in REGIMES])

    # Predictive value: does the regime forecast next month's market return better than the historical mean?
    pred_rows = []
    for f in ["MKT", "TERM", "DEF", "HML", "MOM"]:
        act, fc, bm = [], [], []
        for T in eval_idx[:-1]:
            fit = fits[T.year]
            P = fit.probs[fit.probs.index <= T]
            hist = bundle.monthly_factors[f].reindex(P.index)
            nxt = T + pd.offsets.MonthEnd(1)
            if nxt not in bundle.monthly_factors.index or pd.isna(bundle.monthly_factors.loc[nxt, f]):
                continue
            q = P.iloc[-1].values @ fit.transmat().values
            mk = [(np.nansum(P[k].values * hist.values) + EXPERIMENT.shrink_months * np.nanmean(hist.values)) /
                  (np.nansum(P[k].values * ~np.isnan(hist.values)) + EXPERIMENT.shrink_months) for k in REGIMES]
            act.append(bundle.monthly_factors.loc[nxt, f]); fc.append(float(q @ np.array(mk))); bm.append(float(np.nanmean(hist.values)))
        pred_rows.append({"factor": f, "months": len(act), **st.oos_r2(np.array(act), np.array(fc), np.array(bm))})

    # ---- estimates and grids
    sources = {"hmm": W.RegimeSource("hmm", comp, fits), "rules": W.RegimeSource("rules", comp), "static": W.RegimeSource("static", comp)}
    dates_all = bundle.rebalance_dates + [bundle.current_date]
    est = {}
    for name, src in sources.items():
        log(f"estimates: {name}")
        est[name] = W.build_estimates(bundle, src, dates_all)
    bt_est = {n: {T: e for T, e in E.items() if T in set(bundle.rebalance_dates)} for n, E in est.items()}
    grids = {}
    for name, src in sources.items():
        log(f"grid: {name} ({len(OPTIMIZERS) * len(PROFILES)} configurations × {len(bundle.rebalance_dates)} months)")
        grids[name] = W.run_grid(bt_est[name], bundle.monthly, src.labels, static=(name == "static"), tag=name, n_jobs=jobs)

    months = pd.DatetimeIndex(sorted(next(iter(grids["hmm"].values())).returns.index))
    val_months = months[(months > pd.Timestamp(EXPERIMENT.dates.validation_start)) & (months <= pd.Timestamp(EXPERIMENT.dates.validation_end))]
    hold_months = months[months >= pd.Timestamp(EXPERIMENT.dates.holdout_start)]

    # ---- selection on validation months only, then frozen
    log("selecting on validation months")
    lab_by_month = {n: month_regimes(sources[n].labels, months) for n in ("hmm", "rules")}
    sel = {n: select(grids[n], lab_by_month[n], rf_m, val_months) for n in ("hmm", "rules")}
    sel["static"] = select(grids["static"], pd.Series(index=months, dtype=object), rf_m, val_months)
    # ---- regime-aware screen (ETF level): ICs from 2001, grid of 36 configurations, validation selection
    log("regime screen")
    from . import screen as SC
    from .select import _pick, score_table
    early = fits[min(fits)].probs
    screen_labels = regimes.hysteresis_labels(pd.concat([early[early.index < probs.index[0]], probs]))
    eq_u, fi_u = SC.eligible_fn(bundle, "equity"), SC.eligible_fn(bundle, "fi")
    ic_dates = [d for d in bundle.monthly.index if pd.Timestamp("2000-12-31") <= d <= bundle.current_date]
    ic_eq = SC.information_coefficients(ic_dates, eq_u, bundle.monthly, bundle.weekly, est["hmm"], SC.EQUITY_SIGNALS)
    ic_fi = SC.information_coefficients(ic_dates, fi_u, bundle.monthly, bundle.weekly, est["hmm"], SC.FI_SIGNALS)

    class _Run:
        def __init__(self, key, returns, turnover, weights):
            self.key, self.returns, self.turnover, self.weights = key, returns, turnover, weights
    screen_runs = {}
    for cfg in SC.GRID:
        rr, tt, ww = SC.run_screen(cfg, bundle.rebalance_dates, bundle.monthly, bundle.weekly, est["hmm"], screen_labels,
                                   ic_eq, ic_fi, eq_u, fi_u, W.cost_rate)
        screen_runs[SC.cfg_key(cfg)] = _Run(SC.cfg_key(cfg), rr, tt, ww)
    screen_scores = score_table(screen_runs, rf_m, val_months)
    best = screen_scores["score"].idxmax()
    floor = screen_scores.loc[best, "score"] - screen_scores.loc[best, "se"]
    cand = screen_scores[screen_scores["score"] >= floor].copy()
    cand["complexity"] = [SC.complexity(k) for k in cand.index]
    screen_pick = cand.sort_values(["complexity", "score"], ascending=[True, False]).index[0]

    frozen = {
        "screen": {"pick": screen_pick, "best_raw": best},
        "run_id": run_id, "config_hash": config_hash(), "git_sha": git_sha, "frozen_at": datetime.now(timezone.utc).isoformat(),
        "validation": [str(val_months[0].date()), str(val_months[-1].date())],
        "hmm": {"overall": sel["hmm"]["overall"], "per_regime": {k: v["key"] for k, v in sel["hmm"]["per_regime"].items()}},
        "rules": {"overall": sel["rules"]["overall"], "per_regime": {k: v["key"] for k, v in sel["rules"]["per_regime"].items()}},
        "static": {"overall": sel["static"]["overall"]},
    }
    (out / "selection.json").write_text(json.dumps(frozen, indent=2))
    log(f"selection frozen: {json.dumps(frozen['hmm'])}")

    # ---- meta strategies (regime-switching) simulated on their own
    def meta(name):
        picks = {k: v["key"] for k, v in sel[name]["per_regime"].items()}
        def choose(regime):
            _, opt, prof = picks[regime].split(":")
            return SPEC[opt], prof
        return W.simulate(f"{name}:meta", choose, est[name], bundle.monthly, sources[name].labels, static=False)
    meta_runs = {n: meta(n) for n in ("hmm", "rules")}
    strategies = {
        "Regime screen": screen_runs[screen_pick],
        "Regime model (HMM)": meta_runs["hmm"],
        "Regime model (rules)": meta_runs["rules"],
        "Best single regime-aware config": grids["hmm"][sel["hmm"]["overall"]],
        "Best static config": grids["static"][sel["static"]["overall"]],
    }
    bench = W.benchmarks(bundle, bundle.rebalance_dates)
    spy = bench["SPY"]
    series = {k: v.returns for k, v in strategies.items()} | bench

    # ---- evaluation (validation and holdout)
    log("evaluating")
    def period(ms):
        res = {}
        for name, r in series.items():
            to = strategies[name].turnover if name in strategies else None
            res[name] = metrics(r.reindex(ms), rf_m, spy, to)
        return res
    evaluation = {"validation": period(val_months), "holdout": period(hold_months), "full": period(months)}

    tests = {}
    for label, ms in (("holdout", hold_months), ("validation", val_months)):
        x = {n: excess(s.reindex(ms).dropna(), rf_m) for n, s in series.items()}
        main_x = x["Regime model (HMM)"]
        tests[label] = {
            "vs": {other: st.sharpe_diff_hac(main_x.values, x[other].reindex(main_x.index).values)
                   for other in x if other != "Regime model (HMM)"},
            "psr": {n: st.psr(v.values) for n, v in x.items()},
            "sharpe_ci": {n: st.bootstrap_ci(lambda a: a.mean() / a.std(ddof=1) * np.sqrt(12), v.values, seed=EXPERIMENT.seed)
                          for n, v in x.items()},
            "cagr_ci": {n: st.bootstrap_ci(lambda a: np.prod(1 + a) ** (12 / len(a)) - 1, s.reindex(ms).dropna().values, seed=EXPERIMENT.seed)
                        for n, s in series.items()},
        }
    all_runs = [r for g in grids.values() for r in g.values()]
    val_sharpes = np.array([excess(r.returns.reindex(val_months), rf_m).pipe(lambda v: v.mean() / v.std(ddof=1)) for r in all_runs])
    tests["dsr"] = {
        "n_trials": len(all_runs), "sharpe_variance": float(np.var(val_sharpes, ddof=1)),
        **{w: st.dsr(excess(series["Regime model (HMM)"].reindex(ms).dropna(), rf_m).values, len(all_runs), float(np.var(val_sharpes, ddof=1)))
           for w, ms in (("holdout", hold_months), ("validation", val_months))},
    }
    M = np.column_stack([excess(r.returns.reindex(val_months), rf_m).values for r in all_runs])
    tests["pbo"] = st.pbo_cscv(M, S=16)
    # Screen-specific tests: all trials so far (optimizer grids + screen grid) for the deflated Sharpe.
    n_all = len(all_runs) + len(screen_runs)
    sv = np.array(list(val_sharpes) + [excess(r.returns.reindex(val_months), rf_m).pipe(lambda v: v.mean() / v.std(ddof=1)) for r in screen_runs.values()])
    xs = {p: excess(series["Regime screen"].reindex(ms).dropna(), rf_m) for p, ms in (("holdout", hold_months), ("validation", val_months))}
    tests["screen"] = {
        "pick": screen_pick, "n_trials_total": n_all,
        "dsr": {p: st.dsr(x.values, n_all, float(np.var(sv, ddof=1))) for p, x in xs.items()},
        "pbo": st.pbo_cscv(np.column_stack([excess(r.returns.reindex(val_months), rf_m).values for r in screen_runs.values()]), S=16),
        "vs": {p: {o: st.sharpe_diff_hac(xs[p].values, excess(series[o].reindex(xs[p].index), rf_m).values)
                   for o in ("80/20 SPY/IEF", "SPY", "Regime model (HMM)", "Best static config")} for p in xs},
        "grid": [{"key": k, "validation": metrics(r.returns.reindex(val_months), rf_m, spy, r.turnover),
                  "holdout": metrics(r.returns.reindex(hold_months), rf_m, spy, r.turnover)} for k, r in screen_runs.items()],
    }
    # Information coefficients by regime (full history, point-in-time labels) with Newey-West t-stats.
    lab_ic = screen_labels.reindex(ic_eq.index)
    tests["screen"]["ic"] = {
        sclass: [{"signal": sname, "all": st.nw_mean_test(ic[sname].dropna().values),
                  **{k: st.nw_mean_test(ic.loc[lab_ic.reindex(ic.index) == k, sname].dropna().values) for k in REGIMES},
                  "welch_p": st.welch_anova([ic.loc[lab_ic.reindex(ic.index) == k, sname].dropna().values for k in REGIMES])["p"]}
                 for sname in ic.columns]
        for sclass, ic in (("equity", ic_eq), ("fi", ic_fi))}

    # Risk-model backtest of the HMM strategy: ex-ante VaR / ES from the scenario distribution.
    rows, scen_r, scen_w = [], [], []
    hm = meta_runs["hmm"]
    for T, wd in hm.weights.items():
        nxt = T + pd.offsets.MonthEnd(1)
        if nxt not in hm.returns.index:
            continue
        e = est["hmm"][T]
        w = pd.Series(wd).reindex(e.tickers).fillna(0).values
        scen_r.append(e.scenarios @ w); scen_w.append(e.scen_weights); rows.append(hm.returns[nxt])
    realized = np.array(rows)
    az = st.acerbi_szekely_z2(realized, scen_r, scen_w, 0.95, sims=1000)
    exceed = realized < -az["var"]
    tests["risk_model"] = {"kupiec": st.kupiec_pof(exceed, 0.95), "christoffersen": st.christoffersen(exceed, 0.95),
                           "acerbi_szekely": {"Z2": az["Z2"], "p": az["p"]}, "months": int(len(realized))}

    # Factor model: GRS on a balanced panel of ETFs, monthly, 2010-01 to the last factor month.
    mf_all = bundle.monthly_factors
    span = mf_all.index[(mf_all.index >= "2010-01-31")]
    span = span[mf_all.loc[span, FACTORS].notna().all(axis=1)]
    panel = bundle.monthly.reindex(span).dropna(axis=1)
    panel = panel[[t for t in panel.columns if t in ASSET]]
    Xf = mf_all.loc[span, FACTORS].values
    Y = panel.values - mf_all.loc[span, "RF"].values[:, None]
    Xc = np.column_stack([np.ones(len(span)), Xf])
    coefs = np.linalg.lstsq(Xc, Y, rcond=None)[0]
    resid = Y - Xc @ coefs
    r2 = 1 - resid.var(0) / Y.var(0)
    tests["grs"] = {**st.grs(coefs[0], resid, Xf), "assets": list(panel.columns), "months": len(span),
                    "mean_abs_alpha_annual": float(np.mean(np.abs(coefs[0])) * 12),
                    "r2_by_class": {c: float(np.mean([r2[i] for i, t in enumerate(panel.columns) if ASSET[t].asset_class == c]))
                                    for c in ("equity", "fi", "alt") if any(ASSET[t].asset_class == c for t in panel.columns)}}

    # ---- stress events on daily data
    log("event replays")
    import json as _json
    events = _json.loads((ROOT.parents[1] / "config" / "portfolio-lab" / "stress-events.json").read_text())["events"]
    daily = {"Regime model (HMM)": daily_strategy(meta_runs["hmm"].weights, prices),
             "Regime screen": daily_strategy(screen_runs[screen_pick].weights, prices),
             "Best static config": daily_strategy(strategies["Best static config"].weights, prices),
             "SPY": prices["SPY"].pct_change().dropna()}
    d = prices[["SPY", "IEF"]].pct_change().dropna()
    daily["80/20 SPY/IEF"] = 0.8 * d["SPY"] + 0.2 * d["IEF"]
    stress = event_table(daily, events)

    # ---- robustness: frozen selection, perturbed implementation
    log("robustness")
    robust = []
    def meta_variant(name, cost_mult=1.0, threshold=None):
        lab = sources["hmm"].labels if threshold is None else regimes.hysteresis_labels(probs, threshold)
        picks = {k: v["key"] for k, v in sel["hmm"]["per_regime"].items()}
        def choose(regime):
            _, opt, prof = picks[regime].split(":")
            return SPEC[opt], prof
        old = (EXPERIMENT.costs.us_bps, EXPERIMENT.costs.tsx_bps)
        object.__setattr__(EXPERIMENT.costs, "us_bps", old[0] * cost_mult)
        object.__setattr__(EXPERIMENT.costs, "tsx_bps", old[1] * cost_mult)
        try:
            r = W.simulate(name, choose, bt_est["hmm"], bundle.monthly, lab, static=False)
        finally:
            object.__setattr__(EXPERIMENT.costs, "us_bps", old[0])
            object.__setattr__(EXPERIMENT.costs, "tsx_bps", old[1])
        return r
    for name, kw in (("Costs ×2", {"cost_mult": 2.0}), ("Costs ×4", {"cost_mult": 4.0}), ("Switch threshold 0.5", {"threshold": 0.5}),
                     ("Switch threshold 0.8", {"threshold": 0.8})):
        r = meta_variant(name, **kw)
        robust.append({"variant": name, **{p: metrics(r.returns.reindex(ms), rf_m, spy, r.turnover) for p, ms in (("validation", val_months), ("holdout", hold_months))}})
    for start in ("2008-01-31", "2010-01-31"):
        ms = hold_months
        vm = val_months[val_months > pd.Timestamp(start)]
        robust.append({"variant": f"Validation from {start[:4]}", "validation": metrics(meta_runs['hmm'].returns.reindex(vm), rf_m, spy),
                       "holdout": metrics(meta_runs['hmm'].returns.reindex(ms), rf_m, spy)})

    # ---- current regime and research portfolio
    T = bundle.current_date
    cur_regime = sources["hmm"].label(T)
    pick = sel["hmm"]["per_regime"][cur_regime]["key"]
    _, opt, prof = pick.split(":")
    from .optimizers import optimize
    prev = pd.Series(meta_runs["hmm"].weights[max(meta_runs["hmm"].weights)])
    e = est["hmm"][T]
    sol = optimize(SPEC[opt], e, prof, cur_regime, prev.reindex(e.tickers).fillna(0).values)
    cur_w = pd.Series(sol.weights, index=e.tickers)
    cur_w = cur_w[cur_w > 1e-4].sort_values(ascending=False)
    groups = lambda attr: cur_w.groupby([getattr(ASSET[t], attr) or "—" for t in cur_w.index]).sum().round(6).to_dict()  # noqa: E731
    current = {
        "as_of": str(T.date()), "regime": cur_regime, "regime_probs": {k: float(v) for k, v in probs.loc[probs.index <= T].iloc[-1].items()},
        "next_month_probs": dict(zip(REGIMES, map(float, e.q))), "config": pick, "relaxed": sol.relaxed,
        "weights": [{"ticker": t, "weight": float(w), "name": ASSET[t].name, "asset_class": ASSET[t].asset_class, "group": ASSET[t].group,
                     "region": ASSET[t].region} for t, w in cur_w.items()],
        "by_asset_class": groups("asset_class"), "by_group": groups("group"),
        "by_region": cur_w[[ASSET[t].asset_class == "equity" for t in cur_w.index]].groupby([ASSET[t].region for t in cur_w.index if ASSET[t].asset_class == "equity"]).sum().round(6).to_dict(),
        "ex_ante": sol.ex_ante, "composites": {k: float(v) for k, v in comp.loc[comp.index <= T].iloc[-1].items()},
    }

    from .config import FACTOR_SETS as FACTOR_SETS_MODE, factor_set as SC_factor_set
    # ---- model state for the website's stock optimizer (same estimator, optimizer and constraints)
    from .config import (ASSET_CLASS_BANDS as BANDS, MAX_CORE_POSITION, MAX_POSITION, VARIANT, EXPERIMENT as EXP,
                         REGIME_TILTS as TILTS)
    ex = e.extras
    def mat(a):
        return [[round(float(v), 10) for v in row] for row in np.asarray(a)]
    def vec(a):
        return [round(float(v), 10) for v in np.asarray(a)]
    spec_of = lambda key: (lambda o: {"key": o.key, "kind": o.kind, "params": o.params})(SPEC[key.split(":")[1]])  # noqa: E731
    model_state = {
        "asOf": str(T.date()), "factors": FACTORS, "rf": float(e.rf), "haircut": vec(ex["haircut"]), "tau": ex["tau"],
        "currentRegime": cur_regime, "regimeProbs": {k: float(v) for k, v in probs.loc[probs.index <= T].iloc[-1].items()},
        "nextMonthProbs": dict(zip(REGIMES, map(float, e.q))), "transmat": latest.transmat().round(8).to_dict("index"),
        "uncond": {"mu": vec(ex["uncond"]["mu"]), "cov": mat(ex["uncond"]["cov"]), "n": ex["uncond"]["n"]},
        "regimes": {k: {"mu": vec(v["mu"]), "cov": mat(v["cov"]), "n": float(v["n"])} for k, v in ex["regimes"].items()},
        "scenarios": {"months": ex["scenario_months"], "factors": mat(ex["scenario_factors"]),
                      "regimeProbs": mat(ex["scenario_regime_probs"])},
        "selection": {k: {"config": v["key"], "profile": v["key"].split(":")[2], **spec_of(v["key"])} for k, v in sel["hmm"]["per_regime"].items()},
        "constraints": {"variant": VARIANT, "assetClassBands": BANDS, "maxPosition": MAX_POSITION, "maxCorePosition": MAX_CORE_POSITION,
                        "durationBand": [2, 9], "creditMax": 0.15, "turnoverPenaltyBps": EXP.costs.turnover_penalty * 1e4,
                        "tilts": TILTS},
        "etfs": [{"ticker": t, "name": ASSET[t].name, "assetClass": ASSET[t].asset_class, "group": ASSET[t].group, "region": ASSET[t].region,
                  "duration": ASSET[t].duration, "credit": ASSET[t].credit, "core": ASSET[t].core,
                  "beta": vec(e.B[i]), "residVar": float(e.resid_var[i])} for i, t in enumerate(e.tickers)],
        "loadingWindowWeeks": EXP.dates.beta_window_weeks, "ridge": EXP.beta_ridge,
        "factorSets": {"mode": FACTOR_SETS_MODE,
                       "equityUS": SC_factor_set("equity", "US"), "equityIntl": SC_factor_set("equity", "Intl DM"),
                       "equityCanada": SC_factor_set("equity", "Canada", True), "fi": SC_factor_set("fi"), "fiCad": SC_factor_set("fi", None, True),
                       "alt": SC_factor_set("alt")},
        "screen": {"pick": screen_pick, "signals": SC.EQUITY_SIGNALS,
                   "weights": {k: SC.weights_from_ic(ic_eq, screen_labels, T + pd.Timedelta(days=1), k, "regime", SC.EQUITY_SIGNALS).round(6).to_dict() for k in REGIMES},
                   "staticWeights": SC.weights_from_ic(ic_eq, screen_labels, T + pd.Timedelta(days=1), None, "static", SC.EQUITY_SIGNALS).round(6).to_dict(),
                   "equityShare": SC.EQUITY_SHARE_BY_REGIME},
    }

    # ---- nested walk-forward (choices re-made each January from earlier months only) and the stock screen
    from . import nested as NW
    nres = NW.run(bundle, sources, grids, screen_runs, SC.complexity, est["hmm"], rf_m, months, metrics, log)
    oos = months[months >= pd.Timestamp(f"{NW.FIRST_YEAR}-01-01")]
    nested_out = {
        "first_year": nres["first_year"], "final_years": NW.FINAL_YEARS, "evaluation": nres["evaluation"],
        "curves": {n: curve(s.reindex(oos)) for n, s in nres["series"].items()},
        "monthly_returns": {n: {str(k.date()): round(float(v), 6) for k, v in s.reindex(oos).dropna().items()} for n, s in nres["series"].items()},
        "active": nres["active"], "by_year": {str(k): v for k, v in nres["by_year"].items()},
        "models": nres["models"], "screen": nres["screen"], "stock_profiles": nres["stock_profiles"],
        "stock_grid": [{"key": k, "oos": metrics(r.reindex(oos), rf_m, spy, None)} for k, r in nres["stock_grid"].items()],
        "live_screen": nres["live_screen"], "live_portfolio": nres["live_portfolio"], "coverage": nres["coverage"],
        "equity_share": nres["equity_share"], "control": nres["control"],
    }
    # Daily crisis replays for the nested strategies are not rebuilt; monthly crisis windows use the monthly series.
    nested_stress = []
    for e in stress:
        s0, s1 = pd.Timestamp(e["start"]), pd.Timestamp(e["end"])
        row = {"key": e["key"], "label": e["label"], "kind": e.get("kind"), "start": e["start"], "end": e["end"]}
        for n, srs in nres["series"].items():
            win = srs[(srs.index > s0) & (srs.index <= s1 + pd.offsets.MonthEnd(0))].dropna()
            row[n] = {"return": float((1 + win).prod() - 1)} if len(win) and srs.dropna().index[0] <= s0 + pd.offsets.MonthEnd(0) else None
        nested_stress.append(row)
    nested_out["stress_monthly"] = nested_stress

    # ---- assemble
    def sel_json(s):
        return {"overall": s["overall"],
                "overall_top": s["overall_table"].head(10).reset_index(names="key").to_dict("records"),
                "per_regime": {k: {kk: vv for kk, vv in v.items() if kk != "table"} | (
                    {"top": v["table"].head(6).reset_index(names="key").to_dict("records")} if v.get("table") is not None else {})
                    for k, v in s["per_regime"].items()}}
    grid_summary = []
    for name, g in grids.items():
        for key, r in g.items():
            grid_summary.append({"key": key, "source": name, **{p: metrics(r.returns.reindex(ms), rf_m, spy, r.turnover)
                                                                   for p, ms in (("validation", val_months), ("holdout", hold_months))},
                                 "relaxed_months": int(sum(1 for v in r.relaxed.values() if v))})
    results = {
        "run_id": run_id, "config_hash": config_hash(), "git_sha": git_sha, "created_at": datetime.now(timezone.utc).isoformat(),
        "runtime_seconds": round(time.time() - t0), "config": config_payload(), "selection_frozen": frozen,
        "data": {"prices_through": str(prices.index[-1].date()), "factors_through": str(bundle.monthly_factors.dropna(subset=["MKT"]).index[-1].date()),
                 "macro_through": str(comp.index[-1].date()), "rebalances": len(bundle.rebalance_dates),
                 "validation": [str(val_months[0].date()), str(val_months[-1].date())], "holdout": [str(hold_months[0].date()), str(hold_months[-1].date())]},
        "regime": {
            "features": HMM_FEATURES, "information_criteria": ic.reset_index().to_dict("records"),
            "latest_fit": {"year": latest.year, "means": latest.means().round(4).to_dict("index"), "transmat": latest.transmat().round(4).to_dict("index"),
                           "expected_duration_months": {k: float(1 / (1 - latest.transmat().loc[k, k])) for k in REGIMES}},
            "avg_duration_months": {"hmm": runs_len(hmm_labels), "rules": runs_len(rule_labels[rule_labels.index >= "2006-01-31"])},
            "counts": {"hmm": hmm_labels.value_counts().to_dict(), "rules": rule_labels[rule_labels.index >= "2006-01-31"].value_counts().to_dict()},
            "ari": ari, "nber": {"hmm": nber(hmm_labels), "rules": nber(rule_labels)},
            "log_score_test": {"hmm_mean": float(hmm_ll.mean()), "rules_mean": float(rule_ll.mean()), **dm, "months": int(len(eval_idx))},
            "history": [{"date": str(d.date()), "label": hmm_labels.get(d), "rule": rule_labels.get(d), **{k: round(float(probs.loc[d, k]), 4) for k in REGIMES},
                         **{c: round(float(comp.loc[d, c]), 3) for c in comp.columns}} for d in probs.index if d <= bundle.current_date],
            "composites_full": [{"date": str(d.date()), **{c: round(float(v), 3) for c, v in row.items()}} for d, row in comp.iterrows()],
            "significance": sig_rows, "box_m": boxm, "predictive": pred_rows,
        },
        "selection": {n: sel_json(sel[n]) for n in ("hmm", "rules", "static")},
        "evaluation": evaluation, "tests": tests,
        "curves": {n: curve(s.reindex(months)) for n, s in series.items()},
        "monthly_returns": {n: {str(k.date()): round(float(v), 6) for k, v in s.reindex(months).dropna().items()} for n, s in series.items()},
        "grid": grid_summary, "stress": stress, "robustness": robust, "current": current,
        "meta_weights": {str(T.date()): w for T, w in meta_runs["hmm"].weights.items()},
        "meta_regimes": {str(T.date()): r for T, r in meta_runs["hmm"].regimes.items()},
        "relaxations": {n: {str(T.date()): v for T, v in r.relaxed.items() if v} for n, r in meta_runs.items()},
        "model_state": model_state,
        "screen_weights": {str(T.date()): w for T, w in screen_runs[screen_pick].weights.items()},
        "nested": nested_out,
    }
    (out / "results.json").write_text(json.dumps(results, default=lambda o: o.item() if hasattr(o, "item") else str(o)))
    pd.DataFrame(series).to_parquet(out / "series.parquet")
    from .config import VARIANT
    (OUT_DIR / ("LATEST" if VARIANT == "primary" else f"LATEST_{VARIANT}")).write_text(run_id)
    log(f"done in {time.time() - t0:.0f}s → {out}")
    return results


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--refresh", action="store_true")
    ap.add_argument("--jobs", type=int, default=-1)
    a = ap.parse_args()
    main(a.refresh, a.jobs)
