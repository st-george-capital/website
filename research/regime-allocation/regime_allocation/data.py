"""Data layer: downloads and caches every input (Alpha Vantage, FRED, Kenneth French library).

All series are cached as parquet under data/. Pass refresh=True to re-download.
Prices: total-return index from raw close, dividends and splits, r_t = s_t (P_t + D_t) / P_{t-1} − 1,
which is stable when appended (Alpha Vantage's adjusted close is re-based after each dividend).
TSX listings are converted to USD with FRED DEXCAUS (CAD per USD).
"""
from __future__ import annotations

import io
import os
import time
import zipfile
from pathlib import Path

import numpy as np
import pandas as pd
import requests
from dotenv import load_dotenv

from .config import DATA_DIR, FRED_IDS, ROOT, TICKERS

load_dotenv(ROOT.parents[1] / ".env")
AV_URL = "https://www.alphavantage.co/query"
FRED_URL = "https://fred.stlouisfed.org/graph/fredgraph.csv?id="
KF_URL = "https://mba.tuck.dartmouth.edu/pages/faculty/ken.french/ftp/"
HEADERS = {"User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 14_6) research-client"}


def _cache(path: Path, refresh: bool, fetch):
    path.parent.mkdir(parents=True, exist_ok=True)
    if path.exists() and not refresh:
        return pd.read_parquet(path)
    df = fetch()
    df.to_parquet(path)
    return df


# --------------------------------------------------------------------------------------- prices
def av_daily(ticker: str, refresh: bool = False) -> pd.DataFrame:
    """Raw daily close, dividend and split coefficient for one ticker (Alpha Vantage, full history)."""
    def fetch():
        key = os.environ.get("ALPHA_VANTAGE_API_KEY")
        if not key:
            raise RuntimeError("ALPHA_VANTAGE_API_KEY is not set (website .env).")
        for attempt in range(3):
            r = requests.get(AV_URL, params={"function": "TIME_SERIES_DAILY_ADJUSTED", "symbol": ticker,
                                             "outputsize": "full", "apikey": key}, timeout=60, headers=HEADERS)
            data = r.json()
            ts = data.get("Time Series (Daily)")
            if ts:
                break
            if "Note" in data or "Information" in data:
                time.sleep(15 * (attempt + 1))
                continue
            raise RuntimeError(f"{ticker}: {data}")
        else:
            raise RuntimeError(f"{ticker}: rate limited")
        time.sleep(0.85)
        df = pd.DataFrame.from_dict(ts, orient="index")
        df.index = pd.to_datetime(df.index)
        out = pd.DataFrame({
            "close": df["4. close"].astype(float),
            "dividend": df["7. dividend amount"].astype(float),
            "split": df["8. split coefficient"].astype(float),
        }).sort_index()
        return out
    return _cache(DATA_DIR / "prices" / f"{ticker.replace('.', '_')}.parquet", refresh, fetch)


def total_return_index(raw: pd.DataFrame) -> pd.Series:
    raw = raw[raw["close"] > 0]
    split = raw["split"].where(raw["split"] > 0, 1.0)
    r = split * (raw["close"] + raw["dividend"]) / raw["close"].shift(1) - 1
    r.iloc[0] = 0.0
    return (1 + r).cumprod()


# ----------------------------------------------------------------------------------------- FRED
def fred(series_id: str, refresh: bool = False) -> pd.Series:
    def fetch():
        for attempt in range(4):
            try:
                r = requests.get(FRED_URL + series_id, timeout=150, headers=HEADERS)
                r.raise_for_status()
                break
            except requests.RequestException:
                if attempt == 3:
                    raise
                time.sleep(5 * (attempt + 1))
        df = pd.read_csv(io.StringIO(r.text))
        df.columns = ["date", "value"]
        df["value"] = pd.to_numeric(df["value"].replace({".": np.nan, "": np.nan}), errors="coerce")
        df["date"] = pd.to_datetime(df["date"])
        return df.dropna().set_index("date")
    return _cache(DATA_DIR / "fred" / f"{series_id}.parquet", refresh, fetch)["value"]


# --------------------------------------------------------------------------- Kenneth French library
def ken_french(file: str, refresh: bool = False) -> pd.DataFrame:
    """First table of a Ken French CSV zip, in decimals, indexed by date (daily) or month-end (monthly)."""
    def fetch():
        r = requests.get(KF_URL + file, timeout=120, headers=HEADERS)
        r.raise_for_status()
        z = zipfile.ZipFile(io.BytesIO(r.content))
        text = z.read([n for n in z.namelist() if n.lower().endswith(".csv")][0]).decode("latin-1")
        lines = text.splitlines()
        h = next(i for i, l in enumerate(lines) if l.strip().startswith(","))
        cols = [c.strip() for c in lines[h].split(",")[1:]]
        rows = []
        for line in lines[h + 1:]:
            parts = [p.strip() for p in line.split(",")]
            if not parts[0].isdigit() or len(parts[0]) not in (6, 8):
                break
            rows.append([parts[0]] + [float(x) for x in parts[1:len(cols) + 1]])
        df = pd.DataFrame(rows, columns=["date"] + cols)
        if len(df["date"].iloc[0]) == 8:
            df["date"] = pd.to_datetime(df["date"], format="%Y%m%d")
        else:
            df["date"] = pd.to_datetime(df["date"], format="%Y%m") + pd.offsets.MonthEnd(0)
        df = df.set_index("date")
        return df.where(df > -99.99) / 100.0
    return _cache(DATA_DIR / "kf" / f"{file.replace('.zip', '')}.parquet", refresh, fetch)


# ------------------------------------------------------------------------------------ bond factors
def par_bond_price(c: np.ndarray, y: np.ndarray, years: float) -> np.ndarray:
    k = 2 * years
    disc = (1 + y / 2) ** -k
    return np.where(np.abs(y) < 1e-10, 1 + c * years, (c / np.where(np.abs(y) < 1e-10, 1, y)) * (1 - disc) + disc)


def modified_duration(y: np.ndarray, years: float) -> np.ndarray:
    return (1 - (1 + y / 2) ** (-2 * years)) / y


def bond_factors(y10: pd.Series, baa: pd.Series, rf: pd.Series, periods_per_year: int) -> pd.DataFrame:
    """TERM = 10-year par bond return − rf; DEF = duration-hedged Baa−10y spread return. Yields in percent."""
    y = (y10 / 100).reindex(rf.index).ffill()
    b = (baa / 100).reindex(rf.index).ffill()
    c = y.shift(1)
    r10 = par_bond_price(c.values, y.values, 10) - 1 + c.values / periods_per_year
    term = pd.Series(r10, index=rf.index) - rf
    s = b - y
    dur = pd.Series(modified_duration(b.shift(1).values, 20), index=rf.index)
    deff = s.shift(1) / periods_per_year - dur * (s - s.shift(1))
    return pd.DataFrame({"TERM": term, "DEF": deff})


# ----------------------------------------------------------------------------------- assembled sets
def factors_daily(refresh: bool = False) -> pd.DataFrame:
    us = ken_french("F-F_Research_Data_5_Factors_2x3_daily_CSV.zip", refresh)
    mom = ken_french("F-F_Momentum_Factor_daily_CSV.zip", refresh)
    xus = ken_french("Developed_ex_US_5_Factors_Daily_CSV.zip", refresh)
    df = pd.DataFrame({"MKT": us["Mkt-RF"], "SMB": us["SMB"], "HML": us["HML"], "RMW": us["RMW"], "CMA": us["CMA"],
                       "RF": us["RF"]})
    df["MOM"] = mom.iloc[:, 0].reindex(df.index)
    df["XUS"] = xus["Mkt-RF"].reindex(df.index)
    bf = bond_factors(fred("DGS10", refresh), fred("DBAA", refresh), df["RF"], 252)
    df["TERM"], df["DEF"] = bf["TERM"], bf["DEF"]
    fx = fred("DEXCAUS", refresh).reindex(df.index).ffill()
    df["CAD"] = fx.shift(1) / fx - 1  # USD return of holding CAD
    return df


def factors_monthly(refresh: bool = False) -> pd.DataFrame:
    us = ken_french("F-F_Research_Data_5_Factors_2x3_CSV.zip", refresh)
    mom = ken_french("F-F_Momentum_Factor_CSV.zip", refresh)
    xus = ken_french("Developed_ex_US_5_Factors_CSV.zip", refresh)
    df = pd.DataFrame({"MKT": us["Mkt-RF"], "SMB": us["SMB"], "HML": us["HML"], "RMW": us["RMW"], "CMA": us["CMA"],
                       "RF": us["RF"]})
    df["MOM"] = mom.iloc[:, 0].reindex(df.index)
    df["XUS"] = xus["Mkt-RF"].reindex(df.index)
    gs10 = fred("GS10", refresh)
    baa = fred("BAA", refresh)
    gs10.index = gs10.index + pd.offsets.MonthEnd(0)
    baa.index = baa.index + pd.offsets.MonthEnd(0)
    bf = bond_factors(gs10, baa, df["RF"], 12)
    df["TERM"], df["DEF"] = bf["TERM"], bf["DEF"]
    fx = fred("DEXCAUS", refresh).resample("ME").last()
    df["CAD"] = (fx.shift(1) / fx - 1).reindex(df.index)
    return df


def asset_total_returns(refresh: bool = False, tickers: list[str] | None = None) -> pd.DataFrame:
    """Daily USD total-return indices for the universe (columns = tickers)."""
    fx = fred("DEXCAUS", refresh)
    out = {}
    for t in tickers or TICKERS:
        idx = total_return_index(av_daily(t, refresh))
        if t.endswith(".TRT"):
            f = fx.reindex(idx.index).ffill()
            idx = (idx / f).dropna()
            idx = idx / idx.iloc[0]
        out[t] = idx
    return pd.DataFrame(out).sort_index()


def to_period_returns(index_df: pd.DataFrame, rule: str) -> pd.DataFrame:
    """Compounded returns per period (rule "W-FRI" or "ME") from daily index levels; NaN before inception."""
    lv = index_df.resample(rule).last()
    first = index_df.apply(lambda s: s.first_valid_index())
    r = lv / lv.shift(1) - 1
    for t, d in first.items():
        if d is not None:
            r.loc[r.index <= d, t] = np.nan
    return r


def compound(daily: pd.DataFrame, rule: str) -> pd.DataFrame:
    """Compound daily factor returns into weekly or monthly returns (NaN where a factor has no data)."""
    return (1 + daily).resample(rule).prod(min_count=1) - 1


def load_all(refresh: bool = False) -> dict:
    """Downloads/loads every input the pipeline needs."""
    for s in FRED_IDS:
        fred(s, refresh)
    return {
        "prices": asset_total_returns(refresh),
        "factors_daily": factors_daily(refresh),
        "factors_monthly": factors_monthly(refresh),
    }
