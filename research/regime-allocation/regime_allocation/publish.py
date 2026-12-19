"""Publishes a research run to the website.

  python -m regime_allocation.publish                 writes reports/regime-allocation/dashboard.json
  python -m regime_allocation.publish --upload        dry run: shows the database writes
  python -m regime_allocation.publish --upload --apply   writes regime_allocation_runs and the paper track

The paper track records the research portfolio at each refresh (never booked into fund holdings) and
fills in each earlier month's realised return once that month is complete.
"""
from __future__ import annotations

import argparse
import json
import os
import secrets

import numpy as np
import pandas as pd

from . import data
from .config import OUT_DIR, REGIMES, ROOT, UNIVERSE

ASSET = {a.ticker: a for a in UNIVERSE}
DEST = ROOT.parents[1] / "reports" / "regime-allocation"


def clean(o):
    """JSON for JavaScript: NaN and ±Infinity become null (Python would write invalid NaN tokens)."""
    if isinstance(o, dict):
        return {k: clean(v) for k, v in o.items()}
    if isinstance(o, (list, tuple)):
        return [clean(v) for v in o]
    if hasattr(o, "item"):
        o = o.item()
    if isinstance(o, float) and not np.isfinite(o):
        return None
    return o


def to_json(o) -> str:
    return json.dumps(clean(o), separators=(",", ":"), allow_nan=False, default=str)


def _load(name: str) -> dict | None:
    f = OUT_DIR / name
    if not f.exists():
        return None
    return json.loads((OUT_DIR / f.read_text().strip() / "results.json").read_text())


def dashboard(r: dict, variant: dict | None) -> dict:
    ev = r["evaluation"]
    keep = ["cagr", "vol", "sharpe", "sortino", "max_drawdown", "cvar95_monthly", "turnover_annual", "beta", "alpha_annual", "alpha_p", "hit_rate"]
    perf = {p: {n: {k: m.get(k) for k in keep} for n, m in ev[p].items()} for p in ("validation", "holdout")}
    t = r["tests"]
    g = pd.DataFrame([{"key": x["key"], "src": x["source"], "val": x["validation"]["sharpe"], "hold": x["holdout"]["sharpe"]} for x in r["grid"]])
    g["opt"] = g.key.str.split(":").str[1].str.split("_").str[0]
    g["prof"] = g.key.str.split(":").str[2]
    sig = r["regime"]["significance"]
    out = {
        "runId": r["run_id"], "configHash": r["config_hash"], "gitSha": r["git_sha"], "createdAt": r["created_at"],
        "data": r["data"],
        "current": r["current"],
        "regime": {
            "latestFit": r["regime"]["latest_fit"], "avgDuration": r["regime"]["avg_duration_months"], "nber": r["regime"]["nber"],
            "logScoreTest": r["regime"]["log_score_test"],
            "ariMean": float(np.mean([a["ari"] for a in r["regime"]["ari"]])),
            "history": [{k: h[k] for k in ("date", "label", "rule", *REGIMES, "growth", "inflation", "stress")} for h in r["regime"]["history"]],
            "significance": {
                "series": len(sig),
                "meansSignificantHolm": sum(1 for x in sig if x["welch_p_holm"] < 0.05),
                "variancesSignificantHolm": sum(1 for x in sig if x["levene_p_holm"] < 0.05),
                "boxM": r["regime"]["box_m"],
                "rows": [{k: x.get(k) for k in ("series", "kind", "welch_p", "welch_p_holm", "levene_p_holm", *[f"mean_{k}" for k in REGIMES])} for x in sig],
            },
            "predictive": r["regime"]["predictive"],
        },
        "selection": {k: {kk: v.get(kk) for kk in ("key", "months", "fallback", "score", "se", "best_key", "best_score")}
                      for k, v in r["selection"]["hmm"]["per_regime"].items()},
        "performance": perf,
        "tests": {
            "holdout": {o: {"srDiffAnnual": v["sr_diff"] * np.sqrt(12), "p": v["p"]} for o, v in t["holdout"]["vs"].items()},
            "validation": {o: {"srDiffAnnual": v["sr_diff"] * np.sqrt(12), "p": v["p"]} for o, v in t["validation"]["vs"].items()},
            "sharpeCI": {n: {"lo": v["lo"], "hi": v["hi"]} for n, v in t["holdout"]["sharpe_ci"].items()},
            "dsr": {"validation": t["dsr"]["validation"]["dsr"], "holdout": t["dsr"]["holdout"]["dsr"], "trials": t["dsr"]["n_trials"]},
            "pbo": t["pbo"]["pbo"],
            "riskModel": {"exceedances": t["risk_model"]["kupiec"]["exceedances"], "expected": t["risk_model"]["kupiec"]["expected"],
                          "kupiecP": t["risk_model"]["kupiec"]["p"], "christoffersenP": t["risk_model"]["christoffersen"]["p_cc"],
                          "acerbiZ2": t["risk_model"]["acerbi_szekely"]["Z2"], "acerbiP": t["risk_model"]["acerbi_szekely"]["p"]},
            "grs": {"stat": t["grs"]["GRS"], "p": t["grs"]["p"], "r2ByClass": t["grs"]["r2_by_class"]},
        },
        "ablation": {
            "optimizer": g.groupby(["src", "opt"])[["val", "hold"]].mean().round(4).reset_index().to_dict("records"),
            "profile": g.groupby(["src", "prof"])[["val", "hold"]].mean().round(4).reset_index().to_dict("records"),
            "valHoldCorrelation": float(g[["val", "hold"]].corr().iloc[0, 1]),
        },
        "curves": {n: r["curves"][n] for n in ("Regime screen", "Regime model (HMM)", "Best static config", "SPY", "80/20 SPY/IEF")},
        "stress": r["stress"],
        "robustness": [{"variant": x["variant"], "validationSharpe": x["validation"]["sharpe"], "holdoutSharpe": x["holdout"]["sharpe"],
                        "holdoutCagr": x["holdout"]["cagr"]} for x in r["robustness"]],
    }
    # Model state for the website's stock optimizer (lib/portfolio-lab/regime-optimizer.ts).
    from .config import GEOGRAPHY_PROFILES, OPTIMIZERS, RISK_BUDGETS_REGIME, RISK_BUDGETS_STATIC
    spec = {o.key: o for o in OPTIMIZERS}
    state = dict(r["model_state"])
    state["geography"] = GEOGRAPHY_PROFILES
    state["riskBudgets"] = {"static": RISK_BUDGETS_STATIC, "regime": RISK_BUDGETS_REGIME}
    out["modelState"] = state
    sc = r["tests"]["screen"]
    out["screen"] = {
        "pick": sc["pick"], "trials": sc["n_trials_total"], "pbo": sc["pbo"]["pbo"], "dsr": {k: v["dsr"] for k, v in sc["dsr"].items()},
        "holdoutTests": {o: {"srDiffAnnual": v["sr_diff"] * np.sqrt(12), "p": v["p"]} for o, v in sc["vs"]["holdout"].items()},
        "ic": [{"signal": x["signal"], "all": x["all"]["mean"], "allT": x["all"]["t"], "welchP": x["welch_p"],
                **{k: x[k]["mean"] for k in REGIMES}} for x in sc["ic"]["equity"]],
        "weightsNow": r["model_state"]["screen"]["weights"][r["model_state"]["currentRegime"]],
    }
    n = r.get("nested")
    if n:
        ev = n["evaluation"]
        keepm = ("cagr", "vol", "sharpe", "sortino", "max_drawdown", "turnover_annual", "beta", "alpha_annual", "hit_rate", "cvar95_monthly")
        out["nested"] = {
            "firstYear": n["first_year"], "finalYears": n["final_years"], "periods": ev["periods"], "nTrials": ev["n_trials"],
            "metrics": {p: {name: {k: m.get(k) for k in keepm} for name, m in ms.items()} for p, ms in ev["metrics"].items()},
            "tests": {p: {name: {"srDiffAnnual": v["sr_diff"] * np.sqrt(12), "p": v["p"], "n": v["n"]} for name, v in ts.items()} for p, ts in ev["tests"].items()},
            "dsr": {name: v["dsr"] for name, v in ev["dsr"].items()},
            "curves": n["curves"], "active": n["active"], "byYear": n["by_year"], "stress": n["stress_monthly"],
            "models": n["models"], "screen": n["screen"], "stockProfiles": n["stock_profiles"],
            "stockGrid": [{"key": x["key"], **{k: x["oos"].get(k) for k in keepm}} for x in n["stock_grid"]],
            "liveScreen": n["live_screen"], "livePortfolio": n["live_portfolio"], "coverage": n["coverage"],
            "equityShare": n.get("equity_share"), "control": {p: ({k: v.get(k) for k in keepm} if v else None) for p, v in n["control"].items()},
        }
    if variant:
        vh = variant["evaluation"]["holdout"]
        out["versions"] = {
            "v1": {"runId": variant["run_id"], "bands": variant["config"]["asset_class_bands"],
                   "holdout": {n: {k: vh[n].get(k) for k in keep} for n in ("Regime model (HMM)", "Best static config")}},
            "v2": {"runId": r["run_id"], "bands": r["config"]["asset_class_bands"]},
        }
    return out


def paper_track_updates(cur: dict, existing: list[dict]) -> list[dict]:
    """Realised next-month returns for earlier paper-track rows whose month is now complete."""
    prices = data.asset_total_returns(False)
    monthly = data.to_period_returns(prices, "ME")
    last_complete = monthly.index[-2] if prices.index[-1] < monthly.index[-1] else monthly.index[-1]
    out = []
    for row in existing:
        if row["realizedReturn"] is not None:
            continue
        as_of = pd.Timestamp(row["asOfDate"]).normalize() + pd.offsets.MonthEnd(0)
        nxt = as_of + pd.offsets.MonthEnd(1)
        if nxt > last_complete:
            continue
        w = pd.Series(row["weights"], dtype=float)
        r = monthly.loc[nxt, w.index].fillna(0)
        out.append({"id": row["id"], "realizedReturn": float((w * r).sum()), "benchmarkReturn": float(0.8 * monthly.loc[nxt, "SPY"] + 0.2 * monthly.loc[nxt, "IEF"]),  # 80/20 mandate
                    "realizedThrough": nxt})
    return out


def main(upload: bool, apply: bool):
    r = _load("LATEST")
    variant = _load("LATEST_v1")
    DEST.mkdir(parents=True, exist_ok=True)
    payload = dashboard(r, variant)
    (DEST / "dashboard.json").write_text(to_json(payload))
    print(f"wrote {DEST / 'dashboard.json'} ({(DEST / 'dashboard.json').stat().st_size / 1024:.0f} KB)")
    if not upload:
        return
    import psycopg
    from dotenv import load_dotenv
    load_dotenv(ROOT.parents[1] / ".env")
    url = os.environ.get("PORTFOLIO_LAB_MIGRATION_URL") or os.environ.get("DIRECT_URL")
    cur = r["current"]
    weights = {w["ticker"]: w["weight"] for w in cur["weights"]}
    summary = {"asOf": cur["as_of"], "regime": cur["regime"], "config": cur["config"],
               "holdoutSharpe": r["evaluation"]["holdout"]["Regime model (HMM)"]["sharpe"],
               "spyHoldoutSharpe": r["evaluation"]["holdout"]["SPY"]["sharpe"]}
    with psycopg.connect(url, connect_timeout=10) as conn, conn.cursor() as c:
        c.execute('select id, "asOfDate", weights, "realizedReturn" from regime_allocation_paper_track order by "asOfDate"')
        existing = [{"id": a, "asOfDate": b, "weights": w, "realizedReturn": rr} for a, b, w, rr in c.fetchall()]
        updates = paper_track_updates(cur, existing)
        print(f"run {r['run_id']} → regime_allocation_runs; paper track as of {cur['as_of']} ({cur['regime']}, {len(weights)} ETFs); "
              f"{len(updates)} earlier month(s) to realise")
        if not apply:
            print("Dry run. Add --apply to write.")
            return
        run_pk = "c" + secrets.token_hex(12)
        c.execute('insert into regime_allocation_runs (id, kind, status, "asOfDate", "gitSha", "configHash", summary, payload, "createdBy") '
                  'values (%s, %s, %s, %s, %s, %s, %s, %s, %s)',
                  (run_pk, "research", "completed", cur["as_of"], r["git_sha"], r["config_hash"], to_json(summary),
                   to_json(payload), "cli"))
        c.execute('insert into regime_allocation_paper_track (id, "runId", "asOfDate", regime, "regimeProbs", weights) values (%s, %s, %s, %s, %s, %s) '
                  'on conflict ("asOfDate") do update set "runId" = excluded."runId", regime = excluded.regime, '
                  '"regimeProbs" = excluded."regimeProbs", weights = excluded.weights',
                  ("c" + secrets.token_hex(12), run_pk, cur["as_of"], cur["regime"], to_json(cur["regime_probs"]), to_json(weights)))
        for u in updates:
            c.execute('update regime_allocation_paper_track set "realizedReturn" = %s, "benchmarkReturn" = %s, "realizedThrough" = %s where id = %s',
                      (u["realizedReturn"], u["benchmarkReturn"], u["realizedThrough"], u["id"]))
        conn.commit()
        print("Uploaded.")


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--upload", action="store_true")
    ap.add_argument("--apply", action="store_true")
    a = ap.parse_args()
    main(a.upload, a.apply)
