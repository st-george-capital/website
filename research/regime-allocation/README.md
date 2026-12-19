# Regime Allocation research

This is the research behind the dashboard's Regime Allocation Model (Beta). A four-state hidden Markov model on point-in-time macro composites conditions a ten-factor return and risk model. That model feeds three optimizers (Mean-CVaR, robust MVO and risk budgeting) under six constraint profiles. Configurations are chosen per regime on 2006–2017, then evaluated once on 2018–2026.

```sh
npm run regime:setup      # once: Python 3.12 venv with requirements.lock.txt
npm run regime:run        # full pipeline (~3 minutes): out/<run_id>/results.json, selection.json
npm run regime:report     # figures, LaTeX and (with tectonic) report.pdf → reports/regime-allocation/
npm run regime:publish    # dashboard.json for the website; add -- --upload --apply to write the database
npm run regime:test       # unit tests
RA_VARIANT=mandate npm run regime:run   # post-holdout exploratory variant (mandate-centred bands)
```

| Module | Contents |
| --- | --- |
| `config.py` | Universe, macro indicators, dates, constraint profiles, optimizer grid. Its hash identifies every run. |
| `data.py` | Alpha Vantage, FRED and Kenneth French downloads (cached in `data/`). |
| `regimes.py` | Composites, HMM with forward filtering, archetype naming, rule-based baseline, diagnostics. |
| `factor_model.py` | Shrunk weekly loadings, regime-conditional factor moments, asset μ, Σ, Ω and CVaR scenarios. |
| `optimizers.py` | Mean-CVaR, robust MVO, risk budgeting and the shared constraint builder. |
| `walkforward.py` | Monthly walk-forward engine with drift and trading costs. |
| `select.py` | Per-regime selection on validation months with the one-standard-error rule. |
| `stats_tests.py` | Newey-West, Welch, Kruskal-Wallis, Brown-Forsythe, Box's M, Holm/BH, Ledoit-Wolf, PSR/DSR, PBO, Kupiec, Christoffersen, Acerbi-Székely, GRS, Campbell-Thompson/Clark-West, Diebold-Mariano. |
| `pipeline.py` | Orchestration. Selection is frozen to `selection.json` before any holdout statistic is computed. |
| `report.py`, `report/main.tex.j2` | The research report. Every number is generated from `results.json`. |
| `publish.py` | Writes the dashboard JSON and, optionally, the database run and paper track. |

`data/`, `out/`, `.venv/` and `report/build/` are local and not committed.
