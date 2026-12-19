"""Configuration for the Regime Allocation research pipeline.

Everything that defines the experiment lives here so that a run is fully described by this file
(its hash is recorded with every result). Changing anything here changes the config hash.
"""
from __future__ import annotations

import hashlib
import json
import os
from dataclasses import asdict, dataclass, field
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
DATA_DIR = ROOT / "data"
OUT_DIR = ROOT / "out"
REPORT_DIR = ROOT / "report"

# ---------------------------------------------------------------------------------------------
# Investable universe. asset_class: equity | fi | alt. region applies to equity only.
# duration: approximate effective duration (years) for FI ETFs, used in the duration band.
# Inception dates are the listing dates; TSX history from Alpha Vantage starts in 2005.
# ---------------------------------------------------------------------------------------------
@dataclass(frozen=True)
class Asset:
    ticker: str
    name: str
    asset_class: str
    group: str  # sector, style or sleeve
    region: str | None = None
    duration: float | None = None
    credit: bool = False
    cad: bool = False
    core: bool = False  # broad core holding (higher position cap)
    max_weight: float | None = None  # per-asset cap override (single stocks in the screen + optimizer strategy)


UNIVERSE: list[Asset] = [
    # US sectors (Select Sector SPDRs)
    Asset("XLK", "Technology Select Sector SPDR", "equity", "Technology", "US"),
    Asset("XLF", "Financial Select Sector SPDR", "equity", "Financials", "US"),
    Asset("XLV", "Health Care Select Sector SPDR", "equity", "Health Care", "US"),
    Asset("XLE", "Energy Select Sector SPDR", "equity", "Energy", "US"),
    Asset("XLI", "Industrial Select Sector SPDR", "equity", "Industrials", "US"),
    Asset("XLY", "Consumer Discretionary Select Sector SPDR", "equity", "Consumer Discretionary", "US"),
    Asset("XLP", "Consumer Staples Select Sector SPDR", "equity", "Consumer Staples", "US"),
    Asset("XLU", "Utilities Select Sector SPDR", "equity", "Utilities", "US"),
    Asset("XLB", "Materials Select Sector SPDR", "equity", "Materials", "US"),
    Asset("XLRE", "Real Estate Select Sector SPDR", "equity", "Real Estate", "US"),
    Asset("XLC", "Communication Services Select Sector SPDR", "equity", "Communication Services", "US"),
    # US style / factor
    Asset("MTUM", "iShares MSCI USA Momentum Factor", "equity", "Style", "US"),
    Asset("QUAL", "iShares MSCI USA Quality Factor", "equity", "Style", "US"),
    Asset("USMV", "iShares MSCI USA Min Vol Factor", "equity", "Style", "US"),
    Asset("VLUE", "iShares MSCI USA Value Factor", "equity", "Style", "US"),
    Asset("IWM", "iShares Russell 2000", "equity", "Style", "US"),
    # Broad and geographic equity
    Asset("SPY", "SPDR S&P 500", "equity", "Broad", "US", core=True),
    Asset("EWC", "iShares MSCI Canada", "equity", "Broad", "Canada"),
    Asset("XIU.TRT", "iShares S&P/TSX 60 (TSX)", "equity", "Broad", "Canada", cad=True),
    Asset("EFA", "iShares MSCI EAFE", "equity", "Broad", "Intl DM", core=True),
    Asset("VGK", "Vanguard FTSE Europe", "equity", "Broad", "Intl DM"),
    Asset("EWJ", "iShares MSCI Japan", "equity", "Broad", "Intl DM"),
    Asset("EEM", "iShares MSCI Emerging Markets", "equity", "Broad", "EM"),
    # Fixed income: rates, inflation, credit, international and Canada
    Asset("BIL", "SPDR 1-3 Month T-Bill", "fi", "Cash-like", duration=0.1),
    Asset("SHY", "iShares 1-3 Year Treasury", "fi", "Treasuries", duration=1.9),
    Asset("IEF", "iShares 7-10 Year Treasury", "fi", "Treasuries", duration=7.1),
    Asset("TLT", "iShares 20+ Year Treasury", "fi", "Treasuries", duration=16.5),
    Asset("TIP", "iShares TIPS Bond", "fi", "Inflation-linked", duration=6.7),
    Asset("LQD", "iShares iBoxx IG Corporate", "fi", "IG credit", duration=8.3, credit=True),
    Asset("HYG", "iShares iBoxx High Yield Corporate", "fi", "HY credit", duration=3.2, credit=True),
    Asset("EMB", "iShares JP Morgan USD EM Bond", "fi", "EM debt", duration=7.0, credit=True),
    Asset("BNDX", "Vanguard Total International Bond (hedged)", "fi", "International", duration=6.8),
    Asset("XBB.TRT", "iShares Core Canadian Universe Bond (TSX)", "fi", "Canada", duration=7.2, cad=True),
    Asset("XSB.TRT", "iShares Core Canadian Short Term Bond (TSX)", "fi", "Canada", duration=2.7, cad=True),
    # Alternatives
    Asset("GLD", "SPDR Gold Shares", "alt", "Gold"),
    Asset("DBC", "Invesco DB Commodity Index Tracking", "alt", "Commodities"),
    Asset("VNQ", "Vanguard Real Estate (REITs)", "alt", "Real estate"),
    Asset("IGF", "iShares Global Infrastructure", "alt", "Infrastructure"),
    Asset("DBMF", "iMGP DBi Managed Futures Strategy", "alt", "Managed futures"),
]
TICKERS = [a.ticker for a in UNIVERSE]
BENCHMARK = "SPY"
BOND_BENCHMARK = "IEF"

CYCLICAL = {"Financials", "Industrials", "Consumer Discretionary", "Materials", "Energy"}
DEFENSIVE = {"Consumer Staples", "Health Care", "Utilities"}

REGIMES = ["Goldilocks", "Expansion", "Inflationary slowdown", "Contraction"]

# ---------------------------------------------------------------------------------------------
# Macro indicators for regime detection (FRED, monthly). lag = months after the reference month
# before the value is assumed known at a month-end rebalance (publication lag).
# sign orients each indicator so that higher = more of the composite's concept.
# ---------------------------------------------------------------------------------------------
MACRO_SERIES = {
    # growth
    "CFNAI": {"composite": "growth", "lag": 1, "transform": "ma3", "sign": 1},
    "INDPRO": {"composite": "growth", "lag": 1, "transform": "ann6", "sign": 1},
    "UNRATE": {"composite": "growth", "lag": 1, "transform": "sahm", "sign": -1},
    # inflation
    "CPIAUCSL": {"composite": "inflation", "lag": 1, "transform": "yoy", "sign": 1},
    "CPILFESL": {"composite": "inflation", "lag": 1, "transform": "ann6", "sign": 1},
    # monetary (higher = tighter)
    "FEDFUNDS": {"composite": "monetary", "lag": 0, "transform": "diff6", "sign": 1},
    "CURVE": {"composite": "monetary", "lag": 0, "transform": "level", "sign": -1},  # GS10 − TB3MS; flatter = tighter
    # financial stress
    "NFCI": {"composite": "stress", "lag": 0, "transform": "level", "sign": 1},
    "BAASPREAD": {"composite": "stress", "lag": 0, "transform": "level", "sign": 1},  # BAA − GS10
}
FRED_IDS = ["CFNAI", "INDPRO", "UNRATE", "CPIAUCSL", "CPILFESL", "FEDFUNDS", "GS10", "TB3MS", "BAA", "NFCI",
            "USREC", "DEXCAUS", "DGS10", "DBAA", "T10Y3M", "VIXCLS"]
COMPOSITES = ["growth", "inflation", "monetary", "stress"]
# The HMM uses growth, inflation and stress. Monetary tightness is reactive (policy eases in both
# recessions and recoveries), so it is reported but not used to define regimes.
HMM_FEATURES = ["growth", "inflation", "stress"]

FACTORS = ["MKT", "SMB", "HML", "RMW", "CMA", "MOM", "TERM", "DEF", "XUS", "CAD"]
ANOMALY_FACTORS = ["SMB", "HML", "RMW", "CMA", "MOM"]
EQUITY_FACTORS = ["MKT", "SMB", "HML", "RMW", "CMA", "MOM"]


def factor_set(asset_class: str, region: str | None = None, cad: bool = False) -> list[str]:
    """Factors each asset is regressed on (v2). Equity: Fama-French 5 + momentum, plus the international
    market for non-US equity and the Canadian dollar for Canadian equity or CAD listings. Fixed income:
    duration (TERM) and credit (DEF), plus CAD for CAD listings. Alternatives: equity market, international
    market, duration and credit. Loadings on factors outside the set are zero."""
    if asset_class == "equity":
        out = list(EQUITY_FACTORS)
        if region and region != "US":
            out.append("XUS")
        if cad or region == "Canada":
            out.append("CAD")
        return out
    if asset_class == "fi":
        return ["TERM", "DEF"] + (["CAD"] if cad else [])
    return ["MKT", "XUS", "TERM", "DEF"] + (["CAD"] if cad else [])


@dataclass(frozen=True)
class Dates:
    macro_start: str = "1971-01-31"   # NFCI begins Jan 1971
    zscore_burn_in_months: int = 60
    zscore_window_months: int = 120  # rolling 10-year z-scores: "high relative to the last decade"
    validation_start: str = "2006-01-31"
    validation_end: str = "2017-12-31"
    holdout_start: str = "2018-01-31"
    scenario_start: str = "1990-07-31"  # all ten factors available from here
    min_history_weeks: int = 104
    beta_window_weeks: int = 156


@dataclass(frozen=True)
class Costs:
    us_bps: float = 5.0
    tsx_bps: float = 10.0
    turnover_penalty: float = 0.0010  # objective penalty per unit of two-way turnover
    max_turnover: float = 0.60  # two-way monthly turnover cap (relaxed if infeasible)


# Asset-class bands of total portfolio weight.
# v2 (primary): centred on the 80/20 mandate. Specified on 2026-12-18 AFTER the v1 forward test had been
#   seen, so its 2018-2026 results are not a clean out-of-sample test; the paper track is.
# v1 (RA_VARIANT=v1): the original pre-registered specification (55-95% equity, one factor model for all
#   assets), kept for reproducibility and reported as the first forward test.
VARIANT = os.environ.get("RA_VARIANT", "primary")
ASSET_CLASS_BANDS = {"equity": (0.75, 0.85), "fi": (0.15, 0.25), "alt": (0.0, 0.05)}
FACTOR_SETS = "by_class"
if VARIANT == "v1":
    ASSET_CLASS_BANDS = {"equity": (0.55, 0.95), "fi": (0.05, 0.40), "alt": (0.0, 0.15)}
    FACTOR_SETS = "unified"
MAX_POSITION = 0.15
MAX_CORE_POSITION = 0.35

# Regime-specific constraint parameters used by the "tilted" profiles.
REGIME_TILTS = {
    "Goldilocks": {"beta": (0.80, 1.05), "cyclical_max": 0.45, "defensive_min": 0.0, "factor_min": {"MOM": 0.0}, "credit_max": 0.15, "tips_min": 0.0},
    "Expansion": {"beta": (0.70, 1.0), "cyclical_max": 0.45, "defensive_min": 0.0, "factor_min": {"HML": 0.0}, "credit_max": 0.12, "tips_min": 0.02},
    "Inflationary slowdown": {"beta": (0.55, 0.90), "cyclical_max": 0.30, "defensive_min": 0.06, "factor_min": {"RMW": 0.0}, "credit_max": 0.08, "tips_min": 0.04},
    "Contraction": {"beta": (0.45, 0.80), "cyclical_max": 0.20, "defensive_min": 0.10, "factor_min": {"RMW": 0.0}, "credit_max": 0.05, "tips_min": 0.0},
}
GEOGRAPHY_PROFILES = {
    # share of the equity sleeve
    "acwi": {"US": (0.55, 0.75), "Canada": (0.03, 0.15), "Intl DM": (0.10, 0.30), "EM": (0.0, 0.12)},
    "home_bias": {"US": (0.45, 0.65), "Canada": (0.15, 0.30), "Intl DM": (0.05, 0.25), "EM": (0.0, 0.10)},
}
# Risk budgets by asset class for the risk-budgeting optimizer (shares of total risk).
RISK_BUDGETS_STATIC = {"equity": 0.70, "fi": 0.20, "alt": 0.10}
RISK_BUDGETS_REGIME = {
    "Goldilocks": {"equity": 0.80, "fi": 0.12, "alt": 0.08},
    "Expansion": {"equity": 0.72, "fi": 0.12, "alt": 0.16},
    "Inflationary slowdown": {"equity": 0.55, "fi": 0.22, "alt": 0.23},
    "Contraction": {"equity": 0.50, "fi": 0.40, "alt": 0.10},
}


@dataclass(frozen=True)
class OptimizerSpec:
    key: str
    kind: str  # cvar | rmvo | erc
    params: dict = field(default_factory=dict)


OPTIMIZERS = [
    OptimizerSpec("cvar_l2", "cvar", {"lam": 2.0, "alpha": 0.95}),
    OptimizerSpec("cvar_l5", "cvar", {"lam": 5.0, "alpha": 0.95}),
    OptimizerSpec("cvar_l5_a975", "cvar", {"lam": 5.0, "alpha": 0.975}),
    OptimizerSpec("rmvo_k05_g4", "rmvo", {"kappa": 0.5, "gamma": 4.0}),
    OptimizerSpec("rmvo_k15_g4", "rmvo", {"kappa": 1.5, "gamma": 4.0}),
    OptimizerSpec("rmvo_k1_g8", "rmvo", {"kappa": 1.0, "gamma": 8.0}),
    OptimizerSpec("erc_static", "erc", {"budgets": "static"}),
    OptimizerSpec("erc_regime", "erc", {"budgets": "regime"}),
]

# Constraint profiles, ordered from simplest to most constrained (used by the one-SE rule).
PROFILES = {
    "base": {"sector": None, "factor": None, "geo": None, "fi": "base"},
    "sector": {"sector": "tilted", "factor": None, "geo": None, "fi": "base"},
    "factor": {"sector": None, "factor": "tilted", "geo": None, "fi": "base"},
    "geo_acwi": {"sector": None, "factor": None, "geo": "acwi", "fi": "base"},
    "geo_home": {"sector": None, "factor": None, "geo": "home_bias", "fi": "base"},
    "full": {"sector": "tilted", "factor": "tilted", "geo": "acwi", "fi": "tilted"},
}


@dataclass(frozen=True)
class Experiment:
    dates: Dates = Dates()
    costs: Costs = Costs()
    hmm_states: int = 4
    hmm_restarts: int = 10
    hmm_switch_threshold: float = 0.6
    hmm_input_clip: float = 2.5  # winsorise composites (σ) so outliers do not capture a high-variance state
    shrink_months: int = 60
    beta_ridge: float = 0.10
    # Long-short anomaly premia (SMB, HML, RMW, CMA, MOM) are halved in expected returns: anomaly returns
    # decay ~26% out of sample and ~58% after publication (McLean & Pontiff 2016) and are gross of costs.
    anomaly_haircut: float = 0.5
    cvar_scenarios: int = 0  # 0 = all monthly factor scenarios since scenario_start
    min_regime_months: int = 24
    seed: int = 20261218


EXPERIMENT = Experiment()


def config_payload() -> dict:
    return {
        "variant": VARIANT,
        "factor_sets": FACTOR_SETS,
        "universe": [asdict(a) for a in UNIVERSE],
        "macro": MACRO_SERIES,
        "factors": FACTORS,
        "experiment": asdict(EXPERIMENT),
        "asset_class_bands": ASSET_CLASS_BANDS,
        "max_position": MAX_POSITION,
        "max_core_position": MAX_CORE_POSITION,
        "regime_tilts": REGIME_TILTS,
        "geography": GEOGRAPHY_PROFILES,
        "risk_budgets": {"static": RISK_BUDGETS_STATIC, "regime": RISK_BUDGETS_REGIME},
        "optimizers": [asdict(o) for o in OPTIMIZERS],
        "profiles": PROFILES,
    }


def config_hash() -> str:
    return hashlib.sha256(json.dumps(config_payload(), sort_keys=True, default=str).encode()).hexdigest()[:16]
