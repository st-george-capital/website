"""Point-in-time S&P 500 universe for the stock-screen backtest.

Membership: the fja05680/sp500 dataset (MIT licence) lists every member on every change date since
1996; Wikipedia's "Historical components of the S&P 500" log supplies changes after its last date.
A symbol whose price history starts after its membership began is treated as missing for those months
(guards against recycled tickers).

Prices: Alpha Vantage TIME_SERIES_WEEKLY_ADJUSTED for every company that was a member at any month-end
since 2005, including companies since delisted or acquired (Alpha Vantage keeps their history).
Market cap: raw close × common shares outstanding from the latest quarterly balance sheet that was at
least 60 days old at the time (filing lag). Delisted companies have no balance sheets in Alpha Vantage,
so their market cap is estimated from 3-month average dollar volume, scaled by that month's median
cap-to-dollar-volume ratio among members that have both. Both facts are reported in the coverage table.

    python -m regime_allocation.pit fetch      # membership + downloads (cached under data/pit)
    python -m regime_allocation.pit coverage   # how complete the data is, by year
"""
from __future__ import annotations

import io
import json
import os
import sys
import time
from pathlib import Path

import numpy as np
import pandas as pd
import requests
from bs4 import BeautifulSoup

from .config import DATA_DIR
from .data import AV_URL, HEADERS  # noqa: F401  (also loads the website .env)

PIT_DIR = DATA_DIR / "pit"
START = pd.Timestamp("2005-01-31")
WIKI = "https://en.wikipedia.org/w/api.php?action=parse&page=List_of_S%26P_500_companies&prop=text&format=json&formatversion=2"
WIKI_CHANGES = "https://en.wikipedia.org/w/api.php?action=parse&page=Historical_components_of_the_S%26P_500&prop=text&format=json&formatversion=2"
FILING_LAG_DAYS = 60


def _norm(t: str) -> str:
    return str(t).strip().upper().replace(".", "-")


def wiki_tables(refresh: bool = False) -> tuple[pd.DataFrame, pd.DataFrame]:
    path = PIT_DIR / "wikipedia.html"
    PIT_DIR.mkdir(parents=True, exist_ok=True)
    if refresh or not path.exists():
        r = requests.get(WIKI, headers=HEADERS, timeout=60)
        r.raise_for_status()
        path.write_text(r.json()["parse"]["text"])
    cpath = PIT_DIR / "historical.html"
    if refresh or not cpath.exists():
        r = requests.get(WIKI_CHANGES, headers=HEADERS, timeout=60)
        r.raise_for_status()
        cpath.write_text(r.json()["parse"]["text"])
    soup = BeautifulSoup(path.read_text(), "lxml")
    current_tbl = soup.find("table", {"id": "constituents"})
    changes_tbl = BeautifulSoup(cpath.read_text(), "lxml").find("table", {"id": "changes"})
    current = pd.read_html(io.StringIO(str(current_tbl)))[0]
    # Two header rows (Date | Added: Ticker, Security | Removed: Ticker, Security | Reason); parse rows by hand.
    recs = []
    for tr in changes_tbl.find_all("tr"):
        cells = [c.get_text(" ", strip=True) for c in tr.find_all("td")]
        if len(cells) >= 5:
            recs.append(cells[:6] + [""] * (6 - len(cells[:6])))
    changes = pd.DataFrame(recs, columns=["date", "added", "added_name", "removed", "removed_name", "reason"])
    changes["date"] = pd.to_datetime(changes["date"], errors="coerce", format="mixed")
    changes = changes.dropna(subset=["date"])
    current = current.rename(columns={"Symbol": "ticker", "Security": "name", "GICS Sector": "sector", "Date added": "date_added"})
    current["ticker"] = current["ticker"].map(_norm)
    current["date_added"] = pd.to_datetime(current["date_added"], errors="coerce")
    for c in ("added", "removed"):
        changes[c] = changes[c].where(changes[c].notna(), None).map(lambda x: _norm(x) if isinstance(x, str) and x.strip() else None)
    return current, changes.sort_values("date")


FJA = PIT_DIR / "fja" / "components.csv"
FJA_URL = "https://raw.githubusercontent.com/fja05680/sp500/master/S%26P%20500%20Historical%20Components%20%26%20Changes%20(Updated).csv"


def membership(refresh: bool = False) -> pd.DataFrame:
    """Month-end membership matrix (bool), START → last month-end.

    Primary source: fja05680/sp500 (MIT licence), the full member list on every change date since 1996.
    Changes after its last date come from Wikipedia's change log.
    """
    current, changes = wiki_tables(refresh)
    if refresh or not FJA.exists():
        FJA.parent.mkdir(parents=True, exist_ok=True)
        r = requests.get(FJA_URL, headers=HEADERS, timeout=120)
        r.raise_for_status()
        FJA.write_bytes(r.content)
    fja = pd.read_csv(FJA, parse_dates=["date"]).sort_values("date")
    fja["set"] = fja["tickers"].map(lambda x: {_norm(t) for t in str(x).split(",") if t.strip()})
    last_fja = fja["date"].iloc[-1]
    months = pd.date_range(START, pd.Timestamp.today().normalize() - pd.offsets.MonthEnd(0), freq="ME")
    rows = {}
    for m in months:
        snap = fja[fja["date"] <= m].iloc[-1]
        members = set(snap["set"])
        if m > last_fja:
            for _, c in changes[(changes["date"] > last_fja) & (changes["date"] <= m)].iterrows():
                if c["removed"]:
                    members.discard(c["removed"])
                if c["added"]:
                    members.add(c["added"])
        rows[m] = members
    tickers = sorted(set().union(*rows.values()))
    mat = pd.DataFrame(False, index=months, columns=tickers)
    for m, s2 in rows.items():
        mat.loc[m, list(s2)] = True
    sectors = dict(zip(current["ticker"], current["sector"]))
    names = dict(zip(current["ticker"], current["name"]))
    for _, c in changes.iterrows():
        if c["removed"] and c["removed"] not in names and isinstance(c.get("removed_name"), str):
            names[c["removed"]] = c["removed_name"]
    pd.Series(sectors).to_json(PIT_DIR / "sectors.json")
    pd.Series(names).to_json(PIT_DIR / "names.json")
    mat.to_parquet(PIT_DIR / "membership.parquet")
    return mat


def _av(params: dict) -> dict:
    key = os.environ.get("ALPHA_VANTAGE_API_KEY")
    if not key:
        raise RuntimeError("ALPHA_VANTAGE_API_KEY is not set (website .env).")
    for attempt in range(4):
        try:
            r = requests.get(AV_URL, params={**params, "apikey": key}, timeout=60, headers=HEADERS)
            data = r.json()
        except (requests.RequestException, ValueError):
            time.sleep(5 * (attempt + 1))
            continue
        if "Note" in data or ("Information" in data and "rate" in str(data["Information"]).lower()):
            time.sleep(15 * (attempt + 1))
            continue
        time.sleep(0.85)
        return data
    return {}


# Historical symbol → the symbol the same company trades under today (Alpha Vantage files history there).
ALIASES = {
    "ABC": "COR", "ANTM": "ELV", "BLL": "BALL", "CBS": "PARA", "COG": "CTRA", "CTL": "LUMN", "GPS": "GAP",
    "PKI": "RVTY", "TMK": "GL", "WLTW": "WTW", "RE": "EG", "CDAY": "DAY", "FBHS": "FBIN", "HFC": "DINO", "ADS": "BFH",
}
# Symbols that failed on a transient error rather than "invalid symbol" are retried once per run.
RETRY = {"APA", "EQR", "HST", "MMC", "ATGE", "NCR", "WRK", "PSKY", "IGT", "BIG", "JCP", "BBBY", "MOLX", "IAC"}


def weekly(ticker: str) -> pd.DataFrame | None:
    path = PIT_DIR / "weekly" / f"{ticker}.parquet"
    miss = PIT_DIR / "weekly" / f"{ticker}.missing"
    if path.exists():
        return pd.read_parquet(path)
    if miss.exists() and not (ticker in RETRY and "retried" not in miss.read_text()):
        return None
    path.parent.mkdir(parents=True, exist_ok=True)
    data = _av({"function": "TIME_SERIES_WEEKLY_ADJUSTED", "symbol": ALIASES.get(ticker, ticker)})
    ts = data.get("Weekly Adjusted Time Series")
    if not ts:
        miss.write_text(("retried " if ticker in RETRY else "") + json.dumps(data)[:300])
        return None
    df = pd.DataFrame.from_dict(ts, orient="index")
    df.index = pd.to_datetime(df.index)
    out = pd.DataFrame({
        "close": df["4. close"].astype(float),
        "adj": df["5. adjusted close"].astype(float),
        "volume": df["6. volume"].astype(float),
    }).sort_index()
    out.to_parquet(path)
    return out


def shares(ticker: str) -> pd.Series | None:
    """Common shares outstanding by fiscal quarter end (empty for delisted companies)."""
    path = PIT_DIR / "shares" / f"{ticker}.json"
    path.parent.mkdir(parents=True, exist_ok=True)
    if not path.exists():
        data = _av({"function": "BALANCE_SHEET", "symbol": ALIASES.get(ticker, ticker)})
        q = {r["fiscalDateEnding"]: r.get("commonStockSharesOutstanding") for r in data.get("quarterlyReports", [])}
        path.write_text(json.dumps(q))
    q = json.loads(path.read_text())
    s = pd.Series({pd.Timestamp(k): float(v) for k, v in q.items() if v not in (None, "None", "")}, dtype=float).sort_index()
    return s if len(s) else None


def fetch(refresh_membership: bool = False) -> None:
    mat = membership(refresh_membership)
    tickers = list(mat.columns)
    print(f"{len(tickers)} companies were members at some month-end since {START.date()}; {mat.iloc[-1].sum()} today")
    t0 = time.time()
    for i, t in enumerate(tickers):
        weekly(t)
        shares(t)
        if i % 50 == 0:
            print(f"  {i}/{len(tickers)}  {time.time() - t0:.0f}s", flush=True)
    coverage()


def panel() -> dict[str, pd.DataFrame]:
    """Month-end panels: membership, total return, close, dollar volume (3m avg), market cap (reported or estimated)."""
    mat = pd.read_parquet(PIT_DIR / "membership.parquet")
    ret, close, dvol, wk_ret = {}, {}, {}, {}
    dropped = []
    for t in mat.columns:
        w = weekly(t)
        if w is None or len(w) < 10:
            continue
        # Recycled or partial symbols: history must exist when membership starts, else drop the symbol.
        first_member = mat.index[mat[t]].min()
        if w.index.min() > first_member + pd.Timedelta(days=60):
            dropped.append(t)
            continue
        m = w.resample("ME").last()
        ret[t] = m["adj"].pct_change()
        close[t] = m["close"]
        dvol[t] = (w["close"] * w["volume"]).resample("ME").sum().rolling(3).mean()
        wk_ret[t] = w["adj"].pct_change()
    idx = mat.index
    R = pd.DataFrame(ret).reindex(idx)
    C = pd.DataFrame(close).reindex(idx)
    DV = pd.DataFrame(dvol).reindex(idx)
    cap = pd.DataFrame(np.nan, index=idx, columns=C.columns)
    for t in C.columns:
        s = shares(t)
        if s is None:
            continue
        avail = s.copy()
        avail.index = pd.DatetimeIndex(avail.index) + pd.Timedelta(days=FILING_LAG_DAYS)
        sh = avail.reindex(idx.union(avail.index)).sort_index().ffill().reindex(idx)
        cap[t] = C[t] * sh
    reported = cap.notna()
    ratio = (cap / DV).where(reported & DV.gt(0)).median(axis=1)
    est = DV.mul(ratio, axis=0)
    cap = cap.where(reported, est)
    weekly_returns = pd.DataFrame(wk_ret)
    pd.Series(dropped, dtype=str).to_csv(PIT_DIR / "dropped_late_history.csv", index=False)
    return {"member": mat.reindex(columns=C.columns, fill_value=False), "ret": R, "close": C, "dvol": DV, "cap": cap,
            "cap_reported": reported, "weekly": weekly_returns}


def coverage() -> pd.DataFrame:
    p = panel()
    mat = pd.read_parquet(PIT_DIR / "membership.parquet")
    rows = []
    for m in mat.index[mat.index.month == 12]:
        members = mat.columns[mat.loc[m]]
        have = [t for t in members if t in p["ret"].columns and pd.notna(p["ret"].loc[m, t])]
        rep = [t for t in have if p["cap_reported"].loc[m, t]]
        rows.append({"year": m.year, "members": len(members), "with_prices": len(have), "cap_reported": len(rep)})
    out = pd.DataFrame(rows).set_index("year")
    out.to_csv(PIT_DIR / "coverage.csv")
    print(out.to_string())
    return out


if __name__ == "__main__":
    cmd = sys.argv[1] if len(sys.argv) > 1 else "coverage"
    if cmd == "fetch":
        fetch("--refresh" in sys.argv)
    else:
        coverage()


# ------------------------------------------------------------------------------------- TSX (live only)
# Large TSX companies for the live screen. There is no free point-in-time TSX membership history, so TSX
# names are screened today but not backtested. Market cap comes from the company's US listing where it
# has one (Alpha Vantage OVERVIEW does not cover TSX symbols), otherwise from dollar volume.
TSX_SECTORS = {
    "RY": "Financials", "TD": "Financials", "BNS": "Financials", "BMO": "Financials", "CM": "Financials", "NA": "Financials",
    "SHOP": "Information Technology", "ENB": "Energy", "TRP": "Energy", "CNQ": "Energy", "SU": "Energy", "CVE": "Energy",
    "IMO": "Energy", "TOU": "Energy", "PPL": "Energy", "CP": "Industrials", "CNR": "Industrials", "BN": "Financials",
    "BAM": "Financials", "MFC": "Financials", "SLF": "Financials", "GWO": "Financials", "POW": "Financials", "IFC": "Financials",
    "FFH": "Financials", "TRI": "Industrials", "CSU": "Information Technology", "OTEX": "Information Technology",
    "ATD": "Consumer Staples", "L": "Consumer Staples", "DOL": "Consumer Discretionary", "MRU": "Consumer Staples",
    "QSR": "Consumer Discretionary", "WCN": "Industrials", "WSP": "Industrials", "CAE": "Industrials", "TFII": "Industrials",
    "NTR": "Materials", "AEM": "Materials", "FNV": "Materials", "WPM": "Materials", "CCO": "Energy", "FM": "Materials",
    "K": "Materials", "BCE": "Communication Services", "T": "Communication Services", "FTS": "Utilities", "EMA": "Utilities",
    "H": "Utilities", "MG": "Consumer Discretionary", "GIL": "Consumer Discretionary", "STN": "Industrials", "X": "Financials",
}
TSX_US = {"RY": "RY", "TD": "TD", "BNS": "BNS", "BMO": "BMO", "CM": "CM", "SHOP": "SHOP", "ENB": "ENB", "TRP": "TRP", "CNQ": "CNQ",
          "SU": "SU", "CVE": "CVE", "IMO": "IMO", "CP": "CP", "CNR": "CNI", "BN": "BN", "BAM": "BAM", "MFC": "MFC", "SLF": "SLF",
          "TRI": "TRI", "OTEX": "OTEX", "QSR": "QSR", "WCN": "WCN", "CAE": "CAE", "TFII": "TFII", "NTR": "NTR", "AEM": "AEM",
          "FNV": "FNV", "WPM": "WPM", "CCO": "CCJ", "K": "KGC", "BCE": "BCE", "T": "TU", "FTS": "FTS", "MG": "MGA", "GIL": "GIL",
          "STN": "STN", "PPL": "PBA"}


def tsx_live(fx_daily: pd.Series) -> dict:
    """Weekly USD returns, current USD market cap, names and sectors for large TSX stocks (live screen only)."""
    import json as _json
    names = {}
    sym = Path(__file__).resolve().parents[3] / "reports" / "portfolio-lab" / "symbols.json"
    if sym.exists():
        for row in _json.loads(sym.read_text())["rows"]:
            if row[2] == "TSX" and row[3] == "Stock":
                names[row[0].replace(".TO", "")] = row[1]
    fx_w = fx_daily.resample("W-FRI").last().ffill()
    weekly_usd, caps, dv = {}, {}, {}
    for base in TSX_SECTORS:
        t = f"{base}.TRT"
        w = weekly(t)
        if w is None or len(w) < 120:
            continue
        idx = w.index.to_period("W-FRI").to_timestamp("W-FRI")
        w = w.copy()
        w.index = idx
        w = w[~w.index.duplicated(keep="last")]
        fx = fx_w.reindex(w.index).ffill()
        usd = w["adj"] / fx
        weekly_usd[t] = usd.pct_change()
        dv[t] = float((w["close"] / fx * w["volume"]).iloc[-13:].mean())
        us = TSX_US.get(base)
        if us:
            path = PIT_DIR / "tsx_caps" / f"{us}.json"
            path.parent.mkdir(parents=True, exist_ok=True)
            if not path.exists():
                path.write_text(_json.dumps(_av({"function": "OVERVIEW", "symbol": us})))
            o = _json.loads(path.read_text())
            try:
                caps[t] = float(o.get("MarketCapitalization"))
            except (TypeError, ValueError):
                pass
    # Names without a US listing: dollar volume × the median cap / dollar-volume ratio of those with one.
    ratio = np.median([caps[t] / dv[t] for t in caps if dv.get(t)]) if caps else np.nan
    for t in weekly_usd:
        if t not in caps and dv.get(t) and np.isfinite(ratio):
            caps[t] = dv[t] * ratio
    return {"weekly": pd.DataFrame(weekly_usd), "cap": caps,
            "names": {f"{b}.TRT": names.get(f"{b}", b) for b in TSX_SECTORS},
            "sectors": {f"{b}.TRT": s for b, s in TSX_SECTORS.items()}}
