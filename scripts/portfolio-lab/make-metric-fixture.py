"""Reference values for the Portfolio Lab metric parity test, computed with empyrical-reloaded.

Run with the research venv:
  research/regime-allocation/.venv/bin/python scripts/portfolio-lab/make-metric-fixture.py
Writes scripts/portfolio-lab/fixtures/metrics-reference.json, which verify-metrics.cjs compares
against lib/portfolio-lab/metrics.ts.
"""
import json
from pathlib import Path

import empyrical as ep
import numpy as np
import pandas as pd
import statsmodels.api as sm
from scipy import stats

rng = np.random.default_rng(20261218)
n = 1500
dates = pd.bdate_range("2019-01-02", periods=n)
bench = rng.standard_t(df=4, size=n) * 0.009 + 0.0004
port = 0.8 * bench + rng.normal(0, 0.006, n) + 0.0002
rf_const = 0.00015

def rnd(x):
    return float(x)

ref = {
    "dates": [d.strftime("%Y-%m-%d") for d in dates],
    "portfolio": port.tolist(),
    "benchmark": bench.tolist(),
    "rf": rf_const,
    "expected": {
        "cumulativeReturn": rnd(ep.cum_returns_final(port)),
        "annualReturn": rnd(ep.annual_return(port)),
        "annualVolatility": rnd(ep.annual_volatility(port)),
        "sharpe": rnd(ep.sharpe_ratio(port, risk_free=rf_const)),
        "sortino": rnd(ep.sortino_ratio(port, required_return=rf_const)),
        "downsideRisk": rnd(ep.downside_risk(port, required_return=rf_const)),
        "maxDrawdown": rnd(ep.max_drawdown(port)),
        "calmar": rnd(ep.calmar_ratio(port)),
        "valueAtRisk": rnd(ep.value_at_risk(port, cutoff=0.05)),
        "conditionalValueAtRisk": rnd(ep.conditional_value_at_risk(port, cutoff=0.05)),
        "beta": rnd(ep.beta(port, bench, risk_free=rf_const)),
        "alpha": rnd(ep.alpha(port, bench, risk_free=rf_const)),
        "upCapture": rnd(ep.up_capture(port, bench)),
        "downCapture": rnd(ep.down_capture(port, bench)),
        "trackingError": rnd(np.std(port - bench, ddof=1) * np.sqrt(252)),
        "skew": rnd(stats.skew(port)),
        "excessKurtosis": rnd(stats.kurtosis(port)),
    },
}
# Newey-West reference: y on three regressors with Bartlett weights, lag 7, no small-sample correction.
X = rng.normal(0, 0.01, (n, 3))
y = 0.0001 + X @ np.array([1.2, -0.5, 0.3]) + rng.normal(0, 0.004, n)
fit = sm.OLS(y, sm.add_constant(X)).fit(cov_type="HAC", cov_kwds={"maxlags": 7, "use_correction": False})
ref["ols"] = {"y": y.tolist(), "X": X.T.tolist(), "lags": 7, "coef": fit.params.tolist(), "se": fit.bse.tolist(), "r2": float(fit.rsquared)}

out = Path(__file__).with_name("fixtures") / "metrics-reference.json"
out.write_text(json.dumps(ref))
print(f"wrote {out} with {len(ref['expected'])} reference metrics")
