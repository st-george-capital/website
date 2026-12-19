"""Builds the research report: figures (matplotlib, vector PDF), LaTeX tables and text from results.json,
rendered into report/main.tex.j2 and compiled with tectonic when it is available.

Usage: python -m regime_allocation.report [--run RUN_ID] [--no-compile]
Every number in the report comes from results.json; nothing is typed by hand.
"""
from __future__ import annotations

import argparse
import json
import shutil
import subprocess
from pathlib import Path

import jinja2
import matplotlib

matplotlib.use("Agg")
import matplotlib.pyplot as plt  # noqa: E402
import numpy as np  # noqa: E402
import pandas as pd  # noqa: E402

from .config import (ASSET_CLASS_BANDS, FACTORS, GEOGRAPHY_PROFILES, MACRO_SERIES, OPTIMIZERS, OUT_DIR, PROFILES, REGIMES,
                     REGIME_TILTS, REPORT_DIR, ROOT, UNIVERSE, EXPERIMENT)  # noqa: E402

# Validated categorical slots (dataviz palette checker), in fixed order.
C = {"main": "#257de0", "spy": "#f47230", "third": "#00b894", "fourth": "#f2a600", "grey": "#8a8a8a"}
REGIME_COLORS = dict(zip(REGIMES, [C["main"], C["spy"], C["third"], C["fourth"]]))
SERIES_COLORS = {"Regime model (HMM)": C["main"], "SPY": C["spy"], "80/20 SPY/IEF": C["third"], "Best static config": C["grey"]}
plt.rcParams.update({"font.family": "serif", "font.size": 9, "axes.spines.top": False, "axes.spines.right": False,
                     "axes.grid": True, "grid.color": "#e7e7e7", "grid.linewidth": 0.6, "axes.edgecolor": "#c2c2c2",
                     "legend.frameon": False, "lines.linewidth": 1.6})


# ------------------------------------------------------------------------------------- formatting
def esc(s) -> str:
    s = str(s)
    for a, b in (("\\", r"\textbackslash{}"), ("&", r"\&"), ("%", r"\%"), ("$", r"\$"), ("#", r"\#"), ("_", r"\_"),
                 ("{", r"\{"), ("}", r"\}"), ("~", r"\textasciitilde{}"), ("^", r"\textasciicircum{}"), ("→", r"$\to$"),
                 ("×", r"$\times$"), ("−", "-"), ("≥", r"$\geq$"), ("≤", r"$\leq$")):
        s = s.replace(a, b)
    return s


def pct(x, d=1, sign=False):
    if x is None or (isinstance(x, float) and not np.isfinite(x)):
        return "--"
    return f"{x * 100:{'+' if sign else ''}.{d}f}\\%"


def num(x, d=2, sign=False):
    if x is None or (isinstance(x, float) and not np.isfinite(x)):
        return "--"
    return f"{x:{'+' if sign else ''}.{d}f}"


def pv(p):
    if p is None or not np.isfinite(p):
        return "--"
    return "$<$0.001" if p < 0.001 else f"{p:.3f}"


def stars(p):
    if p is None or not np.isfinite(p):
        return ""
    return "$^{***}$" if p < 0.01 else "$^{**}$" if p < 0.05 else "$^{*}$" if p < 0.10 else ""


def cfg_label(key: str) -> str:
    _, opt, prof = key.split(":")
    names = {"cvar": "Mean-CVaR", "rmvo": "Robust MVO", "erc": "Risk budgeting"}
    spec = next(o for o in OPTIMIZERS if o.key == opt)
    p = spec.params
    detail = (f"$\\lambda$={p['lam']:g}, $\\alpha$={p['alpha']:g}" if spec.kind == "cvar" else
              f"$\\kappa$={p['kappa']:g}, $\\gamma$={p['gamma']:g}" if spec.kind == "rmvo" else f"{p['budgets']} budgets")
    return f"{names[spec.kind]} ({detail}), \\texttt{{{esc(prof)}}}"


def short_cfg(key: str) -> str:
    """Compact label for tables: RMVO κ1 γ8, CVaR λ5 α.95, ERC static; the profile when it is not base."""
    _, opt, prof = key.split(":")
    spec = next(o for o in OPTIMIZERS if o.key == opt)
    p = spec.params
    lab = (f"CVaR $\\lambda${p['lam']:g}" + (f" $\\alpha${p['alpha']:g}".replace("0.", ".") if p["alpha"] != 0.95 else "") if spec.kind == "cvar" else
           f"RMVO $\\kappa${p['kappa']:g} $\\gamma${p['gamma']:g}" if spec.kind == "rmvo" else f"ERC {p['budgets']}")
    return lab + ("" if prof == "base" else f" ({esc(prof)})")


# ------------------------------------------------------------------------------------------ figures
def figures(r: dict, fig_dir: Path, variant: dict | None):
    fig_dir.mkdir(parents=True, exist_ok=True)
    usrec = None
    try:
        from . import data
        usrec = data.fred("USREC")
        usrec.index = usrec.index + pd.offsets.MonthEnd(0)
    except Exception:
        pass

    def shade(ax, start=None):
        if usrec is None:
            return
        s = usrec[usrec.index >= (start or usrec.index[0])]
        on = None
        for d, v in s.items():
            if v == 1 and on is None:
                on = d
            if v == 0 and on is not None:
                ax.axvspan(on, d, color="#ececec", lw=0, zorder=0)
                on = None

    comp = pd.DataFrame(r["regime"]["composites_full"]).set_index("date")
    comp.index = pd.to_datetime(comp.index)
    fig, axes = plt.subplots(4, 1, figsize=(6.6, 6.2), sharex=True)
    for ax, c in zip(axes, ["growth", "inflation", "monetary", "stress"]):
        shade(ax, comp.index[0])
        ax.plot(comp.index, comp[c], color=C["main"], lw=1.1)
        ax.axhline(0, color="#c2c2c2", lw=0.8)
        ax.set_ylabel(c.capitalize() + (" (not in HMM)" if c == "monetary" else ""), fontsize=8)
    axes[0].set_title("Macro composites (rolling 10-year z-scores); grey bands are NBER recessions", fontsize=9)
    fig.tight_layout()
    fig.savefig(fig_dir / "composites.pdf")
    plt.close(fig)

    hist = pd.DataFrame(r["regime"]["history"]).set_index("date")
    hist.index = pd.to_datetime(hist.index)
    fig, (ax, ax2) = plt.subplots(2, 1, figsize=(6.6, 3.6), sharex=True, gridspec_kw={"height_ratios": [4, 1]})
    shade(ax, hist.index[0])
    ax.stackplot(hist.index, [hist[k] for k in REGIMES], labels=REGIMES, colors=[REGIME_COLORS[k] for k in REGIMES], alpha=0.9,
                 edgecolor="white", linewidth=0.3)
    ax.set_ylim(0, 1)
    ax.set_ylabel("Filtered probability")
    ax.legend(ncol=4, fontsize=7, loc="upper center", bbox_to_anchor=(0.5, 1.18))
    for k in REGIMES:
        m = hist["label"] == k
        ax2.scatter(hist.index[m], np.zeros(m.sum()), color=REGIME_COLORS[k], marker="|", s=120)
        m2 = hist["rule"] == k
        ax2.scatter(hist.index[m2], np.ones(m2.sum()), color=REGIME_COLORS[k], marker="|", s=120)
    ax2.set_yticks([0, 1], ["HMM", "Rules"])
    ax2.set_ylim(-0.6, 1.6)
    ax2.grid(False)
    fig.tight_layout()
    fig.savefig(fig_dir / "regimes.pdf")
    plt.close(fig)

    holdout_start = pd.Timestamp(r["data"]["holdout"][0])
    fig, (ax, ax2) = plt.subplots(2, 1, figsize=(6.6, 5.0), sharex=True, gridspec_kw={"height_ratios": [3, 2]})
    for name, color in SERIES_COLORS.items():
        c = pd.DataFrame(r["curves"][name], columns=["date", "v"]).set_index("date")["v"]
        c.index = pd.to_datetime(c.index)
        ax.plot(c.index, c.values, color=color, label=name, lw=1.6 if name != "Best static config" else 1.2,
                ls="-" if name != "Best static config" else "--")
        ax2.plot(c.index, c / c.cummax().clip(lower=1) - 1, color=color, lw=1.2, ls="-" if name != "Best static config" else "--")
    for a in (ax, ax2):
        a.axvline(holdout_start, color="#191919", lw=0.8, ls=":")
    ax.text(holdout_start, ax.get_ylim()[1] * 0.98, "  holdout $\\to$", fontsize=8, va="top")
    ax.set_yscale("log")
    ax.set_ylabel("Growth of \\$1 (log)")
    ax.legend(fontsize=7, loc="upper left")
    ax2.set_ylabel("Drawdown")
    ax2.yaxis.set_major_formatter(matplotlib.ticker.PercentFormatter(1.0, decimals=0))
    fig.tight_layout()
    fig.savefig(fig_dir / "performance.pdf")
    plt.close(fig)

    g = pd.DataFrame([{"key": x["key"], "src": x["source"], "val": x["validation"]["sharpe"], "hold": x["holdout"]["sharpe"]} for x in r["grid"]])
    g["opt"] = g.key.str.split(":").str[1].str.split("_").str[0]
    fig, ax = plt.subplots(figsize=(4.6, 3.6))
    for opt, color, marker in (("cvar", C["main"], "o"), ("rmvo", C["spy"], "s"), ("erc", C["third"], "^")):
        s = g[g.opt == opt]
        ax.scatter(s.val, s.hold, color=color, marker=marker, s=18, alpha=0.85, label={"cvar": "Mean-CVaR", "rmvo": "Robust MVO", "erc": "Risk budgeting"}[opt],
                   edgecolors="white", linewidths=0.4)
    spy = r["evaluation"]["holdout"]["SPY"]["sharpe"]
    ax.axhline(spy, color=C["spy"], lw=0.8, ls="--")
    ax.text(ax.get_xlim()[0], spy, " S&P 500 holdout Sharpe", fontsize=7, va="bottom")
    ax.set_xlabel("Validation Sharpe (2006-2017)")
    ax.set_ylabel("Holdout Sharpe (2018-2026)")
    ax.legend(fontsize=7, loc="lower right")
    fig.tight_layout()
    fig.savefig(fig_dir / "grid_scatter.pdf")
    plt.close(fig)

    w = pd.DataFrame(r["current"]["weights"]).sort_values("weight")
    colors = {"equity": C["main"], "fi": C["spy"], "alt": C["third"]}
    fig, ax = plt.subplots(figsize=(5.2, max(2.4, 0.2 * len(w) + 0.6)))
    ax.barh(w.ticker.str.replace(".TRT", " (TSX)", regex=False), w.weight, color=[colors[c] for c in w.asset_class], height=0.7)
    for i, v in enumerate(w.weight):
        ax.text(v + 0.002, i, f"{v * 100:.1f}%", va="center", fontsize=7)
    ax.xaxis.set_major_formatter(matplotlib.ticker.PercentFormatter(1.0, decimals=0))
    handles = [plt.Rectangle((0, 0), 1, 1, color=colors[k]) for k in ("equity", "fi", "alt")]
    ax.legend(handles, ["Equity", "Fixed income", "Alternatives"], fontsize=7, loc="lower right")
    ax.grid(axis="y", visible=False)
    fig.tight_layout()
    fig.savefig(fig_dir / "current_weights.pdf")
    plt.close(fig)

    fig, ax = plt.subplots(figsize=(6.6, 3.0))
    for name, color, ls in (("Regime screen", C["main"], "-"), ("Regime model (HMM)", C["grey"], "--"), ("SPY", C["spy"], "-"), ("80/20 SPY/IEF", C["third"], "-")):
        c = pd.DataFrame(r["curves"][name], columns=["date", "v"]).set_index("date")["v"]
        c.index = pd.to_datetime(c.index)
        c = c[c.index >= holdout_start]
        ax.plot(c.index, c.values / c.iloc[0], color=color, ls=ls, label=name, lw=1.5)
    ax.set_ylabel("Growth of \\$1 from Jan 2018")
    ax.legend(fontsize=7, loc="upper left")
    fig.tight_layout()
    fig.savefig(fig_dir / "screen.pdf")
    plt.close(fig)

    n = r.get("nested")
    if n:
        fig, axes = plt.subplots(1, 2, figsize=(6.8, 2.9), gridspec_kw={"width_ratios": [3, 1.2]})
        styles = (("Screen + regime-aware (nested)", C["main"], "-"), ("Regime model (nested)", C["third"], "-"),
                  ("Static optimizer (nested)", C["grey"], "--"), ("80/20 SPY/IEF", C["spy"], "-"))
        lab = {"Screen + regime-aware (nested)": "Screen + regime-aware", "Regime model (nested)": "Regime-aware, no screen",
               "Static optimizer (nested)": "No regime, single model", "80/20 SPY/IEF": "80/20 benchmark"}
        for ax, (p0, p1) in zip(axes, (n["evaluation"]["periods"]["walk_forward"], n["evaluation"]["periods"]["final_test"])):
            for name, color, ls in styles:
                c = pd.DataFrame(n["curves"][name], columns=["date", "v"]).set_index("date")["v"]
                c.index = pd.to_datetime(c.index)
                before = c[c.index < pd.Timestamp(p0)]
                base = before.iloc[-1] if len(before) else 1.0
                c = c[(c.index >= pd.Timestamp(p0)) & (c.index <= pd.Timestamp(p1))]
                ax.plot(c.index, c.values / base, color=color, ls=ls, lw=1.3, label=lab[name])
            ax.set_title(f"{p0[:4]}–{p1[:4]}", fontsize=8)
            ax.tick_params(labelsize=7)
        axes[0].set_ylabel("Growth of \\$1")
        axes[0].legend(fontsize=6, loc="upper left")
        fig.tight_layout()
        fig.savefig(fig_dir / "nested.pdf")
        plt.close(fig)


# ------------------------------------------------------------------------------------------ context
def context(r: dict, variant: dict | None) -> dict:
    ev = r["evaluation"]
    hold, val = ev["holdout"], ev["validation"]
    t = r["tests"]
    main = "Regime model (HMM)"
    order = ["Regime screen", "Regime model (HMM)", "Regime model (rules)", "Best single regime-aware config", "Best static config", "SPY", "80/20 SPY/IEF", "Equal weight"]

    def perf_rows(period):
        rows = []
        for n in order:
            m = ev[period][n]
            ci = t[period]["sharpe_ci"].get(n) if period in t else None
            rows.append(" & ".join([esc(n), pct(m["cagr"]), pct(m["vol"]), num(m["sharpe"]) + (f" [{num(ci['lo'])}, {num(ci['hi'])}]" if ci else ""),
                                    num(m["sortino"]), pct(m["max_drawdown"]), pct(m["cvar95_monthly"]),
                                    pct(m.get("turnover_annual"), 0) if m.get("turnover_annual") is not None else "--",
                                    num(m.get("beta")), (pct(m.get("alpha_annual")) + stars(m.get("alpha_p"))) if n != "SPY" else "--"]) + r" \\")
        return "\n".join(rows)

    def test_rows(period):
        rows = []
        for other, v in t[period]["vs"].items():
            rows.append(f"{esc(other)} & {num(v['sr_diff'] * np.sqrt(12), 3, True)} & {num(v['se'] * np.sqrt(12), 3)} & {num(v['z'], 2, True)} & {pv(v['p'])}{stars(v['p'])} \\\\")
        return "\n".join(rows)

    sig = r["regime"]["significance"]
    sig_rows = []
    for row in sig:
        cells = [esc(row["series"])]
        for k in REGIMES:
            tv = row.get(f"t_{k}")
            cells.append(pct(row.get(f"mean_{k}"), 1) + (f" ({num(tv, 1)})" if tv is not None else ""))
        cells += [pv(row["welch_p"]), pv(row["welch_p_holm"]), pv(row["kruskal_p"]), pv(row["levene_p_holm"])]
        sig_rows.append(" & ".join(cells) + r" \\")
    n_tests = len(sig)
    mean_sig_holm = sum(1 for x in sig if x["welch_p_holm"] < 0.05)
    var_sig_holm = sum(1 for x in sig if x["levene_p_holm"] < 0.05)
    mean_sig_bh = sum(1 for x in sig if x["welch_p_bh"] < 0.05)

    ic_rows = "\n".join(f"{x['k']} & {x['params']} & {num(x['loglik'], 1)} & {num(x['aic'], 1)} & {num(x['bic'], 1)} & {num(x['oos_logscore_per_month'], 3)} \\\\"
                        for x in r["regime"]["information_criteria"])
    lf = r["regime"]["latest_fit"]
    means_rows = "\n".join(f"{esc(k)} & {num(lf['means'][k]['growth'], 2, True)} & {num(lf['means'][k]['inflation'], 2, True)} & {num(lf['means'][k]['stress'], 2, True)} & "
                           + " & ".join(num(lf["transmat"][k][j], 3) for j in REGIMES) + f" & {num(lf['expected_duration_months'][k], 1)} \\\\" for k in REGIMES)

    sel = r["selection"]["hmm"]["per_regime"]
    sel_rows = []
    for k in REGIMES:
        s = sel[k]
        if s.get("fallback"):
            sel_rows.append(f"{esc(k)} & {s['months']} & {cfg_label(s['key'])} & \\multicolumn{{2}}{{l}}{{fallback: fewer than {EXPERIMENT.min_regime_months} months}} \\\\")
        else:
            sel_rows.append(f"{esc(k)} & {s['months']} & {cfg_label(s['key'])} & {num(s['score'])} $\\pm$ {num(s['se'])} & {cfg_label(s['best_key'])} ({num(s['best_score'])}) \\\\")

    g = pd.DataFrame([{"key": x["key"], "src": x["source"], "val": x["validation"]["sharpe"], "hold": x["holdout"]["sharpe"],
                       "vval": x["validation"]["vol"], "relax": x["relaxed_months"]} for x in r["grid"]])
    g["opt"] = g.key.str.split(":").str[1].str.split("_").str[0]
    g["prof"] = g.key.str.split(":").str[2]
    abl_opt = g.groupby(["src", "opt"])[["val", "hold"]].mean()
    abl_prof = g.groupby(["src", "prof"])[["val", "hold"]].mean()
    opt_names = {"cvar": "Mean-CVaR", "rmvo": "Robust MVO", "erc": "Risk budgeting"}
    abl_opt_rows = "\n".join(f"{opt_names[o]} & " + " & ".join(f"{num(abl_opt.loc[(s, o), 'val'])} & {num(abl_opt.loc[(s, o), 'hold'])}" for s in ("hmm", "rules", "static")) + r" \\"
                             for o in ("cvar", "rmvo", "erc"))
    abl_prof_rows = "\n".join(f"\\texttt{{{esc(p)}}} & " + " & ".join(f"{num(abl_prof.loc[(s, p), 'val'])} & {num(abl_prof.loc[(s, p), 'hold'])}" for s in ("hmm", "rules", "static")) + r" \\"
                              for p in PROFILES)
    corr_vh = float(g[["val", "hold"]].corr().iloc[0, 1])

    grid_rows = "\n".join(f"{esc(x.src)} & {cfg_label(x.key)} & {num(x.val)} & {num(x.hold)} & {pct(x.vval)} \\\\"
                          for x in g.sort_values(["src", "val"], ascending=[True, False]).itertuples())

    stress_rows = []
    for e in r["stress"]:
        cells = [esc(e["label"]) + (" (rally)" if e["kind"] == "rally" else "")]
        avail = False
        for n in ("Regime screen", "Regime model (HMM)", "Best static config", "80/20 SPY/IEF", "SPY"):
            v = e.get(n)
            cells.append(pct(v["return"]) if v else "--")
            avail = avail or bool(v)
        if avail:
            stress_rows.append(" & ".join(cells) + r" \\")

    rob_rows = "\n".join(f"{esc(x['variant'])} & {num(x['validation']['sharpe'])} & {pct(x['validation']['cagr'])} & {num(x['holdout']['sharpe'])} & {pct(x['holdout']['cagr'])} & {pct(x['holdout'].get('turnover_annual'), 0) if x['holdout'].get('turnover_annual') is not None else '--'} \\\\"
                         for x in r["robustness"])

    cur = r["current"]
    cur_rows = "\n".join(f"{esc(w['ticker'])} & {esc(w['name'])} & {esc({'equity': 'Equity', 'fi': 'Fixed income', 'alt': 'Alternative'}[w['asset_class']])} & {esc(w['group'])} & {pct(w['weight'])} \\\\"
                         for w in cur["weights"])
    betas = cur["ex_ante"].get("betas", {})

    pred_rows = "\n".join(f"{x['factor']} & {x['months']} & {pct(x['r2_oos'], 2)} & {num(x['cw_t'], 2)} & {pv(x['cw_p'])}{stars(x['cw_p'])} \\\\" for x in r["regime"]["predictive"])

    universe_rows = "\n".join(f"{esc(a.ticker)} & {esc(a.name)} & {esc({'equity': 'Equity', 'fi': 'Fixed income', 'alt': 'Alternative'}[a.asset_class])} & {esc(a.group)}"
                              f" & {esc(a.region or '--')} & {num(a.duration, 1) if a.duration else '--'} \\\\" for a in UNIVERSE)
    indicator_rows = "\n".join(f"{esc(k)} & {esc(v['composite'])} & {esc(v['transform'])} & {v['lag']} & {'+' if v['sign'] > 0 else '$-$'} \\\\" for k, v in MACRO_SERIES.items())
    floors = lambda v: ", ".join(f"{esc(f)} $\\geq$ 0" for f in v["factor_min"]) or "--"  # noqa: E731
    tilt_rows = "\n".join(f"{esc(k)} & [{v['beta'][0]:.2f}, {v['beta'][1]:.2f}] & {pct(v['cyclical_max'], 0)} & {pct(v['defensive_min'], 0)} & "
                          f"{floors(v)} & {pct(v['credit_max'], 0)} & {pct(v['tips_min'], 0)} \\\\" for k, v in REGIME_TILTS.items())

    rm = t["risk_model"]
    hs, vs = hold[main], val[main]
    vs_spy, vs_blend, vs_static = t["holdout"]["vs"]["SPY"], t["holdout"]["vs"]["80/20 SPY/IEF"], t["holdout"]["vs"]["Best static config"]
    findings = {
        "beats_spy_holdout": hs["sharpe"] > hold["SPY"]["sharpe"],
        "sig_worse_spy": vs_spy["p"] < 0.05 and vs_spy["sr_diff"] < 0,
        "sig_worse_blend": vs_blend["p"] < 0.05 and vs_blend["sr_diff"] < 0,
        "regime_adds_value": vs_static["p"] < 0.05 and vs_static["sr_diff"] > 0,
    }
    # Screen
    sc = t["screen"]
    sh, sv = hold["Regime screen"], val["Regime screen"]
    sc_ic_rows = []
    for row in sc["ic"]["equity"]:
        cells = [esc(row["signal"].replace("_", " ")), f"{num(row['all']['mean'], 3)} ({num(row['all']['t'], 1)})"]
        cells += [f"{num(row[k]['mean'], 3)} ({num(row[k]['t'], 1)})" for k in REGIMES]
        cells.append(pv(row["welch_p"]))
        sc_ic_rows.append(" & ".join(cells) + r" \\")
    sg = pd.DataFrame([{"key": x["key"], "val": x["validation"]["sharpe"], "hold": x["holdout"]["sharpe"], "cagr": x["holdout"]["cagr"]} for x in sc["grid"]])
    screen_label = lambda k: (lambda p: f"top {p[1][1:]}, {p[2].replace('invvol', 'inverse-vol')} weights, {p[3]} signals, {p[4]} equity share")(k.split(":"))  # noqa: E731
    sig_sorted = sg.assign(sig=sg.key.str.split(":").str[3]).groupby("sig")[["val", "hold"]].mean()
    screen_ctx = {
        "pick": screen_label(sc["pick"]), "best_raw": screen_label(r["selection_frozen"]["screen"]["best_raw"]),
        "sh": sh, "sv": sv, "dsr": sc["dsr"], "pbo": sc["pbo"], "n_trials": sc["n_trials_total"],
        "vs_hold": sc["vs"]["holdout"], "vs_val": sc["vs"]["validation"], "ic_rows": "\n".join(sc_ic_rows),
        "corr": float(sg[["val", "hold"]].corr().iloc[0, 1]), "n_grid": len(sg),
        "by_signal": {k: {"val": float(v["val"]), "hold": float(v["hold"])} for k, v in sig_sorted.iterrows()},
        "ic_sig_regime": sum(1 for row in sc["ic"]["equity"] if row["welch_p"] < 0.05),
        "weights_now": r["model_state"]["screen"]["weights"][r["model_state"]["currentRegime"]],
        "test_rows": "\n".join(f"{esc(o)} & {num(v['sr_diff'] * np.sqrt(12), 3, True)} & {num(v['se'] * np.sqrt(12), 3)} & {pv(v['p'])}{stars(v['p'])} \\\\"
                               for o, v in sc["vs"]["holdout"].items()),
    }
    # Version history: v1 (pre-registered) vs v2
    v1_ctx = None
    if variant:
        vh = variant["evaluation"]["holdout"]
        names = ("Regime model (HMM)", "Best static config")
        v1_ctx = {
            "bands": variant["config"]["asset_class_bands"], "run_id": variant["run_id"], "hash": variant["config_hash"],
            "rows": "\n".join([f"v1 & {esc(n)} & {pct(vh[n]['cagr'])} & {pct(vh[n]['vol'])} & {num(vh[n]['sharpe'])} & {pct(vh[n]['max_drawdown'])} \\\\" for n in names]
                              + [f"v2 & {esc(n)} & {pct(hold[n]['cagr'])} & {pct(hold[n]['vol'])} & {num(hold[n]['sharpe'])} & {pct(hold[n]['max_drawdown'])} \\\\" for n in names]
                              + [f"-- & {esc(n)} & {pct(hold[n]['cagr'])} & {pct(hold[n]['vol'])} & {num(hold[n]['sharpe'])} & {pct(hold[n]['max_drawdown'])} \\\\" for n in ("80/20 SPY/IEF", "SPY")]),
            "v1_sharpe": vh["Regime model (HMM)"]["sharpe"],
        }
    fs = r["model_state"]["factorSets"]
    factor_set_rows = "\n".join(f"{label} & {', '.join(fs[key])} \\\\" for label, key in (
        ("US equity", "equityUS"), ("International equity", "equityIntl"), ("Canadian equity", "equityCanada"),
        ("Fixed income", "fi"), ("Fixed income (CAD listed)", "fiCad"), ("Alternatives", "alt")))

    # Data-driven statements (nothing in the narrative is hard-coded).
    best = lambda df, col, src: df.loc[src][col].idxmax()  # noqa: E731
    by_opt = g.groupby(["src", "opt"])[["val", "hold"]].mean()
    by_prof = g[g.src == "hmm"].groupby("prof")[["val", "hold"]].mean()
    W = pd.DataFrame(r["meta_weights"]).T.fillna(0)
    cls = {a.ticker: a.asset_class for a in UNIVERSE}
    eq_share = W[[c for c in W.columns if cls.get(c) == "equity"]].sum(axis=1)
    ic = pd.DataFrame(r["regime"]["information_criteria"]).set_index("k")
    n_by_regime = [row.get(f"n_{k}") for row in sig if row["kind"] == "factor" for k in REGIMES]
    picked = [sel[k]["key"] for k in REGIMES]
    comp_dates = pd.to_datetime([x["date"] for x in r["regime"]["composites_full"]])
    gaps = pd.date_range(comp_dates[0], comp_dates[-1], freq="ME").difference(comp_dates)
    narrative = {
        "macro_gaps": [d.strftime("%B %Y") for d in gaps],
        "dur_min": float(min(r["regime"]["latest_fit"]["expected_duration_months"].values())),
        "dur_max": float(max(r["regime"]["latest_fit"]["expected_duration_months"].values())),
        "best_opt_val": opt_names[best(by_opt, "val", "hmm")], "best_opt_hold": opt_names[best(by_opt, "hold", "hmm")],
        "best_prof_val": by_prof["val"].idxmax(), "best_prof_hold": by_prof["hold"].idxmax(),
        "worst_prof_val": by_prof["val"].idxmin(), "prof_spread_val": float(by_prof["val"].max() - by_prof["val"].min()),
        "prof_spread_hold": float(by_prof["hold"].max() - by_prof["hold"].min()),
        "eq_mean": float(eq_share.mean()), "eq_min": float(eq_share.min()), "eq_max": float(eq_share.max()),
        "eq_at_floor": float((eq_share <= ASSET_CLASS_BANDS["equity"][0] + 0.02).mean()),
        "bic_monotone": bool(ic["bic"].is_monotonic_decreasing), "best_oos_k": int(ic["oos_logscore_per_month"].idxmax()),
        "best_bic_k": int(ic["bic"].idxmin()), "n_min": int(min(n_by_regime)), "n_max": int(max(n_by_regime)),
        "picked_optimizers": sorted({opt_names[k.split(":")[1].split("_")[0]] for k in picked}),
        "picked_profiles": sorted({k.split(":")[2] for k in picked}),
    }

    # ---- nested walk-forward and the point-in-time stock screen
    NW = None
    n = r.get("nested")
    if n:
        nev = n["evaluation"]
        names = ["Screen + regime-aware (nested)", "Regime model (nested)", "Static optimizer (nested)", "80/20 SPY/IEF"]
        labels = {"Screen + regime-aware (nested)": "Screen + regime-aware", "Regime model (nested)": "Regime-aware, no screen",
                  "Static optimizer (nested)": "No regime, single model (all universe)", "80/20 SPY/IEF": "80/20 benchmark"}

        def nrows(period):
            out = []
            for nm in names:
                m = nev["metrics"][period][nm]
                tt = nev["tests"][period].get(nm)
                out.append(f"{esc(labels[nm])} & {pct(m['cagr'])} & {pct(m['vol'])} & {num(m['sharpe'])} & {pct(m['max_drawdown'])} & "
                           + (f"{num(tt['sr_diff'] * np.sqrt(12), 2, True)} & {pv(tt['p'])}" if tt else "-- & --") + r" \\")
            return "\n".join(out)
        prof_rows = []
        for k in REGIMES:
            pr = n["stock_profiles"][k]
            prof_rows.append(f"{esc(k)} & " + " & ".join(num(pr.get(f), 1, True) if f in pr else "--" for f in ("MKT", "SMB", "HML", "RMW", "CMA", "MOM")) + r" \\")
        cov_rows = "\n".join(f"{c['year']} & {c['members']} & {c['with_prices']} & {pct(c['with_prices'] / c['members'], 0)} & {c['cap_reported']}" + r" \\"
                               for c in n["coverage"] if c["year"] >= n["first_year"] - 1)
        year_rows = []
        for y, b in sorted(n["by_year"].items()):
            year_rows.append(f"{y} & " + " & ".join(short_cfg(b["regime"][k]) + (r"$^\dagger$" if b["fallback"].get(k) else "") for k in REGIMES) + r" \\")
        m_wf, m_ft = nev["metrics"]["walk_forward"], nev["metrics"]["final_test"]
        t_wf, t_ft = nev["tests"]["walk_forward"], nev["tests"]["final_test"]
        sig = [k for k, v in t_wf.items() if k != "SPY" and v["p"] < 0.05 and v["sr_diff"] > 0]
        NW = {
            "periods": nev["periods"], "first_year": n["first_year"], "n_trials": nev["n_trials"],
            "rows_wf": nrows("walk_forward"), "rows_ft": nrows("final_test"), "rows_all": nrows("oos_all"),
            "prof_rows": "\n".join(prof_rows), "cov_rows": cov_rows, "year_rows": "\n".join(year_rows),
            "m_wf": m_wf, "m_ft": m_ft, "t_wf": t_wf, "t_ft": t_ft, "sig": sig, "n_ft": t_ft["Screen + regime-aware (nested)"]["n"],
            "dsr": {labels[k]: v["dsr"] for k, v in nev["dsr"].items()},
            "screen": n["screen"], "eq_share": n.get("equity_share") or 0, "control": n.get("control", {}),
            "live": n["live_portfolio"], "live_n": len(n["live_portfolio"]["weights"]),
            "cov_first": next(c for c in n["coverage"] if c["year"] == n["first_year"]), "cov_last": n["coverage"][-1],
        }

    return {
        "NW": NW,
        "N": narrative,
        "r": r, "ev": ev, "t": t, "hold": hold, "val": val, "main": main, "hs": hs, "vs": vs, "findings": findings,
        "pct": pct, "num": num, "pv": pv, "esc": esc, "stars": stars, "cfg": cfg_label, "np": np,
        "perf_val": perf_rows("validation"), "perf_hold": perf_rows("holdout"),
        "tests_hold": test_rows("holdout"), "tests_val": test_rows("validation"),
        "sig_rows": "\n".join(sig_rows), "n_tests": n_tests, "mean_sig_holm": mean_sig_holm, "mean_sig_bh": mean_sig_bh, "var_sig_holm": var_sig_holm,
        "ic_rows": ic_rows, "means_rows": means_rows, "sel_rows": "\n".join(sel_rows),
        "abl_opt_rows": abl_opt_rows, "abl_prof_rows": abl_prof_rows, "corr_vh": corr_vh, "grid_rows": grid_rows,
        "stress_rows": "\n".join(stress_rows), "rob_rows": rob_rows, "cur": cur, "cur_rows": cur_rows, "betas": betas,
        "pred_rows": pred_rows, "universe_rows": universe_rows, "indicator_rows": indicator_rows, "tilt_rows": tilt_rows,
        "rm": rm, "vs_spy": vs_spy, "vs_blend": vs_blend, "vs_static": vs_static, "v1": v1_ctx, "SC": screen_ctx,
        "factor_set_rows": factor_set_rows,
        "bands": ASSET_CLASS_BANDS, "geo": GEOGRAPHY_PROFILES, "factors": FACTORS, "regimes": REGIMES, "E": EXPERIMENT,
        "n_configs": len(r["grid"]), "ari_mean": float(np.mean([a["ari"] for a in r["regime"]["ari"]])),
        "ari_min": float(np.min([a["ari"] for a in r["regime"]["ari"]])), "profiles": PROFILES, "optimizers": OPTIMIZERS,
    }


def render(r: dict, variant: dict | None, build: Path) -> Path:
    env = jinja2.Environment(loader=jinja2.FileSystemLoader(str(REPORT_DIR)), block_start_string="<%", block_end_string="%>",
                             variable_start_string="<<", variable_end_string=">>", comment_start_string="<#", comment_end_string="#>",
                             trim_blocks=True, lstrip_blocks=True, undefined=jinja2.StrictUndefined)
    tex = env.get_template("main.tex.j2").render(**context(r, variant))
    out = build / "main.tex"
    out.write_text(tex)
    shutil.copy(REPORT_DIR / "refs.bib", build / "refs.bib")
    return out


def tectonic_path() -> str | None:
    local = ROOT / ".tools" / "tectonic"
    return str(local) if local.exists() else shutil.which("tectonic")


def main(run: str | None = None, compile_pdf: bool = True):
    run = run or (OUT_DIR / "LATEST").read_text().strip()
    r = json.loads((OUT_DIR / run / "results.json").read_text())
    var_file = OUT_DIR / "LATEST_v1"
    variant = json.loads((OUT_DIR / var_file.read_text().strip() / "results.json").read_text()) if var_file.exists() else None
    build = REPORT_DIR / "build"
    figures(r, build / "figures", variant)
    tex = render(r, variant, build)
    print(f"wrote {tex}")
    tec = tectonic_path()
    if compile_pdf and tec:
        subprocess.run([tec, "-X", "compile", "--keep-logs", str(tex)], check=True, cwd=build)
        pdf = build / "main.pdf"
        dest = ROOT.parents[1] / "reports" / "regime-allocation"
        dest.mkdir(parents=True, exist_ok=True)
        shutil.copy(pdf, dest / "report.pdf")
        print(f"compiled {pdf} → {dest / 'report.pdf'}")
    elif compile_pdf:
        print("tectonic not found: wrote LaTeX only (install tectonic to build the PDF).")


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--run")
    ap.add_argument("--no-compile", action="store_true")
    a = ap.parse_args()
    main(a.run, not a.no_compile)
