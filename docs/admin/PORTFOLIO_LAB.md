# Portfolio Lab and Regime Allocation (Beta)

Both tools are members-only dashboard pages under **Tools → Portfolio construction**. Nothing in them books trades or changes fund holdings, and nothing appears on the public site.

| Page | What it does |
| --- | --- |
| `/dashboard/tools/portfolio-lab` | Backtest a test basket or the fund's booked holdings: Sharpe, Sortino, drawdown, VaR/CVaR, turnover, Fama-French 5 + momentum exposures, 18 crisis replays and hypothetical shocks vs the S&P 500, in USD or CAD. |
| `/dashboard/tools/regime-allocation` | **Optimizer**: the allocation the research selected for the current regime, for any stock list or the whole S&P 500 plus fixed-income and alternative ETFs. **Stock filter**: screen the S&P 500 and download or send the list to the optimizer. **Research**: backtest, forward test, significance tests and the PDF report. |

## Portfolio Manager role

Only the Portfolio Manager can book trades (`POST /api/trades`), create, edit or delete holdings, record portfolio snapshots, or change `initialCash`. Being an admin is not enough.

The role is held **in addition to** a user's normal role and lives in the `portfolio_manager_grants` table. No API route or dashboard screen can grant it. Changes are made from a terminal with the migration-capable database connection (`DIRECT_URL`):

```sh
npm run portfolio-lab:grant-pm -- --list
npm run portfolio-lab:grant-pm -- --email someone@example.com            # dry run
npm run portfolio-lab:grant-pm -- --email someone@example.com --apply
npm run portfolio-lab:grant-pm -- --email someone@example.com --revoke --apply
```

The script refuses to add a second Portfolio Manager unless `--allow-multiple` is passed. Every request checks the grant in the database, so a revoke takes effect immediately. Every trade records `bookedById`, and every trade, holding change and `initialCash` change is written to `portfolio_audit_log`.

## One-time setup

```sh
npm run portfolio-lab:setup                # dry run: lists what exists
npm run portfolio-lab:setup -- --apply     # additive migration 20261218000000_portfolio_lab
npm run portfolio-lab:load-factors -- --apply   # Fama-French, momentum, TERM/DEF and USD/CAD history
```

Apply the migration **before** deploying this branch. The trade route writes the new `Transaction.bookedById` and `idempotencyKey` columns.

## Keeping data current

- **Prices.** The Lab tops up stale tickers from Alpha Vantage on first use and stores them in `ohlcv_daily`. Set `PORTFOLIO_LAB_OFFLINE=1` locally to download missing prices into memory only, so local testing never writes to the production database.
- **Factors.** Re-run `npm run portfolio-lab:load-factors -- --apply` monthly. The Kenneth French library updates with a one- to two-month lag.
  - Factor and FX dates are stored at UTC midnight. Loads before 18 December 2026 stored them in Toronto local time (one day early); `node scripts/portfolio-lab/repair-factor-dates.cjs` checks and repairs that (dry run by default, `--apply` to commit). Its check, that SPY correlates above 0.95 with the same day's Mkt-RF, is a quick way to confirm alignment after any load.
- **Regime model.** Run this monthly after month-end macro releases:
  - `npm run regime:refresh` re-runs the research, rebuilds the report and writes `reports/regime-allocation/dashboard.json`.
  - `npm run regime:publish -- --upload --apply` then records the run and the new paper-track month in the database.
  - The research environment needs a one-time `npm run regime:setup`. Compiling the PDF needs [tectonic](https://tectonic-typesetting.github.io).

## Tools

- **Stock Screen** (`/dashboard/tools/stock-screen`) filters the S&P 500 on size, valuation (P/E, forward P/E, PEG, P/B, EV/EBITDA, yield), quality and growth, momentum and risk, and factor loadings. It offers:
  - the backtested research regime screen, with an explanation and its results;
  - classic presets, each explained.

  Results export as a reproducible CSV, save to the library, or go to the Regime-Aware Optimizer or the Lab's Optimizer tab.
- **Portfolio Lab** has three tabs:
  - **Analyze & compare** backtests, measures risk and replays crises.
  - **Optimizer** runs any runnable model in `lib/portfolio-lab/models.ts` on tickers, a saved portfolio or the fund's holdings.
  - **Saved portfolios** is the shared library: load an entry as A or B, download it, import a CSV, or archive it.
- **Regime-Aware Optimizer** (`/dashboard/tools/regime-allocation`) has two tabs, Optimizer and Research. The Research tab shows the regime model, the optimizer per regime and the nested walk-forward evidence against 80/20.

Click any ticker (inside the tools and on Holdings) for news, multiples, recent performance and factor loadings (`/api/portfolio-lab/stock/[ticker]`), exportable as CSV or JSON.

### Reproducible portfolios

Every screen or optimizer result can be exported in the `sgc-portfolio v1` CSV format (`lib/portfolio-lab/portfolio-csv.ts`). It holds the weights plus a header with:
- the model id and version;
- the as-of date;
- the settings (JSON);
- the data version (research run, universe date).

The Lab reads the header back. Saved portfolios store the same fields in `saved_portfolios`, which is created by `npm run portfolio-lab:setup -- --apply` (additive). To add a model, add it to `PORTFOLIO_MODELS` and, if it can run on tickers, to `lib/portfolio-lab/run-model.ts`.

## Research: nested walk-forward and the stock screen

- `regime_allocation/pit.py` builds point-in-time S&P 500 membership (fja05680/sp500, MIT licence, plus Wikipedia's change log). It downloads weekly prices and quarterly share counts for every past member into `data/pit` (`python -m regime_allocation.pit fetch`, about 2,000 Alpha Vantage calls).
- `regime_allocation/stock_screen.py` is the regime stock screen: largest stocks by market cap, factor profile per regime, 8 variants.
- `regime_allocation/nested.py` re-makes every choice each January from earlier months only. It reports the walk-forward years and the last two years (final test) against 80/20, with an equal-weight control on the same stocks.

## Holdings dashboard analysis

The Holdings page has a **Portfolio analysis** section, visible to all members and read-only:
- **Portfolio health.** Performance, risk, crises and factor exposures against the S&P 500, plus plain-language health checks. It is recalculated from current market values. While the fund has no booked holdings, members can preview it on a labelled sample portfolio.
- **Update weights according to regime model.** This expands to show:
  - the regime and how confident the model is;
  - why it sees that regime (today's inputs against each regime's centre);
  - the optimizer and constraints for that regime;
  - the proposed weights and trades (`/api/portfolio-lab/rebalance`).

  It is a proposal only and books nothing. A Portfolio Manager books trades with the trade form.
- **Ideas from the regime screen.** These are S&P 500 stocks not held, ranked by the current regime's screen score.

## Tickers, logos and short histories

- **Search.** It finds stocks and ETFs by ticker or company name and tolerates typos. The local index is `reports/portfolio-lab/symbols.json` (`npm run portfolio-lab:build-symbols`: Alpha Vantage's US listing file plus common TSX names), and Alpha Vantage symbol search fills in TSX names the index lacks.
- **Logos.** They are self-hosted in `public/logos` (`npm run portfolio-lab:fetch-logos`, downloaded once from Financial Modeling Prep's public images and resized to 64 px). Other tickers show a letter badge.
- **Missing prices.** When a ticker has no usable prices, the API returns `422` with `badTickers`. The Lab highlights the row and offers a replacement search.
- **Short histories.** When a holding listed more than a year after the rest of the portfolio could start, the Lab asks whether to:
  - re-allocate its weight pro rata until it lists;
  - use its closest-fitting proxy ETF, scaled by its beta;
  - keep the later start.

  The logic is in `lib/portfolio-lab/history.ts`.

## Comparing portfolios

The Lab's **Compare with** option runs a second portfolio (B) against portfolio A (the fund's holdings or a test basket):
- **What is compared.** Both are backtested from the later of their two start dates and scored on the same factor model. Under "Auto", duration and credit are added to both when either holds bonds or alternatives. Both are replayed through the same crises, next to the S&P 500.
- **Where B comes from.** Typed holdings, a CSV upload (the first 25 rows), the latest regime-model portfolio, or the optimizer's "Backtest in Portfolio Lab" button.
- **Fund holdings.** When the fund has booked holdings, the Lab opens on them and analyses them automatically.

Factor tilts are shown as z-scores: (portfolio loading − S&P 500 loading) ÷ the cross-sectional spread of that loading across S&P 500 stocks. For duration and credit, the spread is across the bond and alternative ETFs.

To preview a research run locally before uploading it, start the dev server with `REGIME_RUN_SOURCE=file`. The Regime Allocation page and the optimizer then read `reports/regime-allocation/dashboard.json` instead of the latest database run. This is ignored in production.

## Regime optimizer and stock filter

The optimizer runs the research model on the website server (TypeScript on Vercel), so no Python service is needed:
- **Estimator.** The regime factor moments, CVaR scenarios and ETF loadings are published with each research run (`model_state`).
- **Stock loadings.** These use the same estimator as the research (`lib/portfolio-lab/loadings.ts`).
- **Optimizer choice.** It is the one the research chose for each regime, with the research's constraints, plus a per-stock cap (default 5%).
- **Custom settings.** Instead of the research preset, members can pick the optimizer and its parameters, regime tilts, asset-class bands, the bond sleeve's duration band and credit cap, and minimum and maximum weights per GICS sector (stocks and sector ETFs together). The request fields are `optimizer`, `customBands`, `customFi` and `sectorBounds`; impossible combinations are rejected with a message.

`npm run portfolio-lab:verify-optimizer` checks the TypeScript solvers against the Python research optimizers (cvxpy). Regenerate the fixture with `npm run regime:parity` after a refresh.

The S&P 500 universe (constituents, GICS sectors, fundamentals and factor loadings) lives in `reports/portfolio-lab/sp500-universe.json`. Rebuild it monthly, after the regime refresh, and commit it:

```sh
npm run portfolio-lab:build-universe          # about 1,000 Alpha Vantage calls; downloads are cached for 5 days
```

Tickers outside the S&P 500 (for example TSX names such as `RY.TO`) are downloaded and estimated on first use, up to 40 per request.

## Checks

```sh
npm run portfolio-lab:verify-metrics   # metrics vs empyrical, Newey-West vs statsmodels, backtest known answers
npm run portfolio-lab:verify-access    # who can book trades (real handlers, rolled-back transaction)
node scripts/portfolio-lab/verify-stress-dates.cjs
npm run portfolio-lab:smoke            # end-to-end Lab run on a test basket (rolled back)
npm run regime:test                    # optimizer, filter and statistical-test unit tests
npm run portfolio-lab:verify-optimizer # TypeScript optimizer vs the Python research optimizers
node scripts/portfolio-lab/verify-browser.cjs --base http://localhost:3000 --regime   # headless Chrome: Lab, comparison, optimizer, filter, research tab
```
