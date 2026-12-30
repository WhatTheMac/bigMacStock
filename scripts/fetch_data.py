"""Fetch every source series, normalise to monthly, write data/data.js.

All sources are free and need no API key:
  FRED (St. Louis Fed)         Nikkei 225, NASDAQ Composite, USD/JPY, US CPI
  e-Stat (総務省統計局)          Japan CPI, monthly, linked long-term series
  Shiller (shillerdata.com)    S&P 500 price, dividends, CPI, total return
  The Economist big-mac-data   Big Mac local prices (Japan, US)

Usage:  python scripts/fetch_data.py            (writes data/data.js)
        python scripts/fetch_data.py --keep-raw (also keeps raw downloads)

Every raw download is hashed (sha256) and the hash is stored in the output
so that a result can be traced back to the exact bytes it was built from.
"""

from __future__ import annotations

import argparse
import csv
import datetime as dt
import hashlib
import html
import io
import json
import re
import statistics
import sys
import time
import urllib.request
from collections import defaultdict
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "data" / "data.js"
RAW = ROOT / "data" / "raw"
UA = "bigMacStock-data-fetcher/1.0 (open-source research tool)"

FRED_CSV = "https://fred.stlouisfed.org/graph/fredgraph.csv?id={}"
ESTAT_LIST = (
    "https://www.e-stat.go.jp/stat-search/files?page=1&layout=datalist&toukei=00200573"
    "&tstat=000001243876&cycle=0&tclass1=000001243880&tclass2=000001243881"
    "&tclass3=000001243883&tclass4=000001243886&tclass5val=0"
)
ESTAT_FILE = "https://www.e-stat.go.jp/stat-search/file-download?statInfId={}&fileKind=1"
SHILLER_HOME = "https://shillerdata.com/"
BIGMAC_CSV = (
    "https://raw.githubusercontent.com/TheEconomist/big-mac-data/master/"
    "output-data/big-mac-full-index.csv"
)

provenance: list[dict] = []


# --------------------------------------------------------------------------- io
def get(url: str, name: str, keep_raw: bool, tries: int = 3) -> bytes:
    last = None
    for i in range(tries):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": UA})
            with urllib.request.urlopen(req, timeout=120) as r:
                body = r.read()
            break
        except Exception as e:  # noqa: BLE001 - retry on any network error
            last = e
            time.sleep(2 * (i + 1))
    else:
        raise RuntimeError(f"download failed: {url}: {last}")
    provenance.append(
        {
            "name": name,
            "url": url,
            "bytes": len(body),
            "sha256": hashlib.sha256(body).hexdigest(),
            "retrieved_at": dt.datetime.now(dt.timezone.utc).isoformat(timespec="seconds"),
        }
    )
    if keep_raw:
        RAW.mkdir(parents=True, exist_ok=True)
        (RAW / name).write_bytes(body)
    print(f"  got {name:28s} {len(body):>9,d} bytes", file=sys.stderr)
    return body


def ym(y: int, m: int) -> str:
    return f"{y:04d}-{m:02d}"


def rnd(x: float) -> float:
    return float(f"{x:.6g}")


# ------------------------------------------------------------------------ FRED
def fred_daily(sid: str, keep_raw: bool) -> list[tuple[str, float]]:
    text = get(FRED_CSV.format(sid), f"fred_{sid}.csv", keep_raw).decode("utf-8")
    rows = list(csv.reader(io.StringIO(text)))[1:]
    out = []
    for d, v in rows:
        if v in ("", "."):
            continue
        out.append((d, float(v)))
    return out


def to_monthly(daily: list[tuple[str, float]]) -> tuple[dict, dict]:
    """Return (monthly mean, month-end close) from daily observations."""
    buckets: dict[str, list[float]] = defaultdict(list)
    for d, v in daily:
        buckets[d[:7]].append(v)  # daily list is chronological
    mean = {k: rnd(statistics.fmean(v)) for k, v in buckets.items()}
    last = {k: rnd(v[-1]) for k, v in buckets.items()}
    return mean, last


def fred_monthly_level(sid: str, keep_raw: bool) -> dict:
    return {d[:7]: v for d, v in fred_daily(sid, keep_raw)}


# ---------------------------------------------------------------------- e-Stat
def estat_ids(keep_raw: bool) -> dict[str, str]:
    """Map table titles on the e-Stat monthly long-term CPI page to file ids.

    File ids change when the Statistics Bureau republishes, so they are
    discovered from the listing page each run instead of being hard-coded.
    """
    page = get(ESTAT_LIST, "estat_list.html", keep_raw).decode("utf-8", "replace")
    text = html.unescape(re.sub(r"<[^>]+>", " ", page))
    text = re.sub(r"\s+", " ", text)
    titles = re.findall(r"表番号 \S+ (.{0,60}?) 調査年月", text)
    ids = re.findall(r"statInfId=(\d+)(?:&amp;|&)fileKind=1", page)
    titles = [re.sub(r"^.*全国 表番号 \S+ ", "", t).strip() for t in titles]
    if len(titles) != len(ids) or not ids:
        raise RuntimeError(f"e-Stat listing changed: {len(titles)} titles vs {len(ids)} files")
    return dict(zip(titles, ids))


def estat_csv(stat_id: str, name: str, keep_raw: bool):
    raw = get(ESTAT_FILE.format(stat_id), name, keep_raw)
    rows = list(csv.reader(io.StringIO(raw.decode("cp932"))))
    header = rows[0]
    data = [r for r in rows if r and re.fullmatch(r"\d{6}", r[0].strip())]
    return header, data, rows


def estat_column(header, data, label) -> dict:
    j = header.index(label)
    out = {}
    for r in data:
        v = r[j].strip() if j < len(r) else ""
        if v and v not in ("-", "…", "***"):
            k = r[0].strip()
            out[ym(int(k[:4]), int(k[4:]))] = float(v)
    return out


# Spending categories for the personal CPI.  Each maps to one or more CPI
# classes (by official class code).  The 19 categories partition
# "All items, less imputed rent" (code 0163): their official weights sum to
# that index's weight, which fetch() verifies.
PERSONAL = [
    ("food", "食料品（外食・酒類を除く）", ["0003", "0008", "0013", "0016", "0021", "0027", "0030", "0033", "0034", "0037"]),
    ("eatout", "外食", ["0042"]),
    ("alcohol", "酒類", ["0041"]),
    ("rent", "家賃（賃貸）", ["0165"]),
    ("repair", "住宅の修繕・維持", ["0051"]),
    ("elec", "電気代", ["0056"]),
    ("gas", "ガス代", ["0057"]),
    ("fuel", "灯油など", ["0058"]),
    ("water", "上下水道", ["0059"]),
    ("furn", "家具・家事用品", ["0060"]),
    ("cloth", "被服・履物", ["0082"]),
    ("health", "保健医療", ["0107"]),
    ("transit", "電車・バス・飛行機など", ["0112"]),
    ("car", "自動車関係（ガソリン・車両・保険など）", ["0113"]),
    ("comm", "通信（スマホ・ネットなど）", ["0117"]),
    ("edu", "教育", ["0118"]),
    ("leisure", "教養娯楽", ["0122"]),
    ("misc", "理美容・たばこ・その他", ["0145"]),
]
PERSONAL_TOTAL = "0163"


def personal_classes(rows) -> dict:
    """Leaf class series + official weights from the middle-class CSV."""
    header, codes, weights = rows[0], rows[2], rows[4]
    data = [r for r in rows if r and re.fullmatch(r"\d{6}", r[0].strip())]
    col = {c.strip(): j for j, c in enumerate(codes)}

    def ser(code):
        j = col[code]
        vals = {}
        for r in data:
            v = r[j].strip() if j < len(r) else ""
            if v and v not in ("-", "…", "***"):
                k = r[0].strip()
                vals[ym(int(k[:4]), int(k[4:]))] = float(v)
        ks = sorted(vals)
        months = []
        y, m = int(ks[0][:4]), int(ks[0][5:])
        while ym(y, m) <= ks[-1]:
            months.append(vals.get(ym(y, m)))
            y, m = (y + 1, 1) if m == 12 else (y, m + 1)
        return {"code": code, "label": header[j].strip(), "weight": int(weights[j]), "start": ks[0], "v": months}

    cats = []
    for cid, label, codes_ in PERSONAL:
        cats.append({"id": cid, "label": label, "leaves": [ser(c) for c in codes_]})
    total = ser(PERSONAL_TOTAL)
    s = sum(l["weight"] for c in cats for l in c["leaves"])
    if abs(s - total["weight"]) > total["weight"] * 1e-3:
        raise RuntimeError(f"personal categories no longer partition {PERSONAL_TOTAL}: {s} vs {total['weight']}")
    return {"categories": cats, "official": total, "base": "2025=100",
            "weight_note": "ウエイトは2025年基準（家計調査等にもとづく全国平均の支出構成）"}


def find_title(ids: dict[str, str], prefix: str) -> str:
    for t, i in ids.items():
        if t.startswith(prefix):
            return i
    raise RuntimeError(f"e-Stat table not found: {prefix}  (have: {list(ids)})")


# --------------------------------------------------------------------- Shiller
def shiller(keep_raw: bool) -> dict:
    import xlrd  # only dependency outside the standard library

    home = get(SHILLER_HOME, "shiller_home.html", keep_raw).decode("utf-8", "replace")
    m = re.search(r'href="([^"]*ie_data\.xls[^"]*)"', home)
    if not m:
        raise RuntimeError("ie_data.xls link not found on shillerdata.com")
    url = html.unescape(m.group(1))
    if url.startswith("//"):
        url = "https:" + url
    book = xlrd.open_workbook(file_contents=get(url, "shiller_ie_data.xls", keep_raw))
    ws = book.sheet_by_name("Data")
    hdr = [str(ws.cell_value(7, c)).strip() for c in range(ws.ncols)]
    # Fixed layout documented by Shiller; verify the columns we rely on.
    want = {"P": 1, "D": 2, "CPI": 4}
    for k, c in want.items():
        if hdr[c] != k:
            raise RuntimeError(f"Shiller layout changed: col {c} is {hdr[c]!r}, expected {k!r}")
    if not (str(ws.cell_value(5, 9)).strip() == "Total" and hdr[9] == "Price"):
        raise RuntimeError("Shiller layout changed: real total return price column moved")
    price, div, cpi, real_tr = {}, {}, {}, {}
    for r in range(8, ws.nrows):
        d = ws.cell_value(r, 0)
        if not isinstance(d, float):
            continue
        y = int(d)
        mo = int(round((d - y) * 100))
        k = ym(y, mo)
        p, dv, c, tr = (ws.cell_value(r, i) for i in (1, 2, 4, 9))
        if isinstance(p, float):
            price[k] = rnd(p)
        if isinstance(dv, float):
            div[k] = rnd(dv)
        if isinstance(c, float):
            cpi[k] = rnd(c)
        if isinstance(tr, float):
            real_tr[k] = tr
    # Shiller's "Real Total Return Price" is in latest-month dollars.  Turn it
    # back into a nominal total-return index so the app can deflate it with
    # any deflator: nominal_t = real_t * CPI_t / CPI_last.
    last = max(real_tr)
    tr_nominal = {k: rnd(v * cpi[k] / cpi[last]) for k, v in real_tr.items() if k in cpi}
    notes = [
        str(ws.cell_value(r, c)).strip()
        for r in range(ws.nrows - 3, ws.nrows)
        for c in range(ws.ncols)
        if isinstance(ws.cell_value(r, c), str) and len(str(ws.cell_value(r, c)).strip()) > 8
    ]
    return {
        "price": price,
        "tr": tr_nominal,
        "cpi": cpi,
        "div_last": max(div) if div else None,
        "notes": notes,
        "url": url,
    }


# ---------------------------------------------------------------------- BigMac
def bigmac(keep_raw: bool) -> dict:
    text = get(BIGMAC_CSV, "bigmac_full_index.csv", keep_raw).decode("utf-8")
    out = {"JPN": {}, "USA": {}}
    for r in csv.DictReader(io.StringIO(text)):
        if r["iso_a3"] in out and r["local_price"]:
            out[r["iso_a3"]][r["date"][:7]] = float(r["local_price"])
    return out


# ------------------------------------------------------------------------ main
def series(id_, label, kind, currency, values, source, url, **extra) -> dict:
    keys = sorted(values)
    return {
        "id": id_,
        "label": label,
        "kind": kind,  # index | deflator | fx
        "currency": currency,
        "first": keys[0],
        "last": keys[-1],
        "source": source,
        "url": url,
        **extra,
        "data": [[k, values[k]] for k in keys],
    }


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--keep-raw", action="store_true", help="save raw downloads in data/raw/")
    keep = ap.parse_args().keep_raw
    print("fetching...", file=sys.stderr)

    nk_mean, nk_last = to_monthly(fred_daily("NIKKEI225", keep))
    nq_mean, nq_last = to_monthly(fred_daily("NASDAQCOM", keep))
    fx_mean, _ = to_monthly(fred_daily("DEXJPUS", keep))
    us_cpi = fred_monthly_level("CPIAUCNS", keep)

    ids = estat_ids(keep)
    h, d, mid_rows = estat_csv(find_title(ids, "中分類指数（1970年1月"), "estat_cpi_monthly.csv", keep)
    personal = personal_classes(mid_rows)
    jp_all = estat_column(h, d, "総合")
    jp_core = estat_column(h, d, "生鮮食品を除く総合")
    jp_cc = estat_column(h, d, "生鮮食品及びエネルギーを除く総合")
    h2, d2, _ = estat_csv(find_title(ids, "持家の帰属家賃を除く総合指数（1946年8月"), "estat_cpi_long.csv", keep)
    jp_long = estat_column(h2, d2, "持家の帰属家賃を除く総合")

    sh = shiller(keep)
    bm = bigmac(keep)

    fred = "FRED, Federal Reserve Bank of St. Louis"
    fu = "https://fred.stlouisfed.org/series/{}"
    estat = "総務省統計局「消費者物価指数」2025年基準 長期時系列（e-Stat）"
    eu = "https://www.e-stat.go.jp/stat-search/files?tstat=000001243876"
    shl = "Robert J. Shiller, Irrational Exuberance data (shillerdata.com)"
    bmu = "https://github.com/TheEconomist/big-mac-data"

    S = [
        series("nikkei", "日経平均株価", "index", "JPY", nk_mean, fred + " (NIKKEI225; 日本経済新聞社)", fu.format("NIKKEI225"),
               agg="mean", alt={"last": [[k, nk_last[k]] for k in sorted(nk_last)]}, total_return=False,
               note="価格指数（配当を含まない）。月次値は日次終値の月中平均（月末値も選択可）。"),
        series("sp500", "S&P 500（価格）", "index", "USD", sh["price"], shl, SHILLER_HOME,
               agg="mean", total_return=False,
               note="Shillerデータ。月次値は日次終値の月中平均（最新月は月途中の値）。"),
        series("sp500tr", "S&P 500（配当再投資）", "index", "USD", sh["tr"], shl, SHILLER_HOME,
               agg="mean", total_return=True,
               note="Shillerの Real Total Return Price を名目に戻したもの。配当再投資。"
                    f"配当の実績値は {sh['div_last']} まで、以降はShillerによる推計を含む。"),
        series("nasdaq", "NASDAQ総合", "index", "USD", nq_mean, fred + " (NASDAQCOM)", fu.format("NASDAQCOM"),
               agg="mean", alt={"last": [[k, nq_last[k]] for k in sorted(nq_last)]}, total_return=False,
               note="価格指数（配当を含まない）。"),
        series("jp_cpi", "日本CPI 総合", "deflator", "JPY", jp_all, estat, eu, base="2025=100"),
        series("jp_core", "日本CPI 生鮮食品を除く総合（コア）", "deflator", "JPY", jp_core, estat, eu, base="2025=100"),
        series("jp_cc", "日本CPI 生鮮食品及びエネルギーを除く総合", "deflator", "JPY", jp_cc, estat, eu, base="2025=100"),
        series("jp_long", "日本CPI 持家の帰属家賃を除く総合（1946年〜）", "deflator", "JPY", jp_long, estat, eu, base="2025=100"),
        series("us_cpi", "米国CPI-U 都市消費者（季節調整なし）", "deflator", "USD", us_cpi, fred + " (CPIAUCNS; BLS)", fu.format("CPIAUCNS"),
               base="1982-84=100"),
        series("shiller_cpi", "米国CPI（Shiller接続系列, 1871年〜）", "deflator", "USD", sh["cpi"], shl, SHILLER_HOME,
               note="1913年以前はWarren-Pearsonの卸売物価指数に接続。直近月は推計値を含む。"),
        series("bigmac_jp", "ビッグマック価格（日本, 円）", "deflator", "JPY", bm["JPN"], "The Economist, Big Mac index", bmu,
               sparse=True, note="単一商品の価格。年1〜2回の観測を月次に対数線形補間。物価指数ではなく参考表示。"),
        series("bigmac_us", "ビッグマック価格（米国, ドル）", "deflator", "USD", bm["USA"], "The Economist, Big Mac index", bmu,
               sparse=True, note="同上。"),
        series("usdjpy", "ドル円（1ドル＝円, 月中平均）", "fx", "JPY/USD", fx_mean, fred + " (DEXJPUS)", fu.format("DEXJPUS")),
    ]

    out = {
        "generated_at": dt.datetime.now(dt.timezone.utc).isoformat(timespec="seconds"),
        "series": S,
        "personal": personal,
        "provenance": provenance,
        "shiller_notes": sh["notes"],
    }
    OUT.parent.mkdir(parents=True, exist_ok=True)
    js = "window.BMS_DATA = " + json.dumps(out, ensure_ascii=False, separators=(",", ":")) + ";\n"
    OUT.write_text(js, encoding="utf-8")
    print(f"wrote {OUT.relative_to(ROOT)} ({len(js):,} bytes)", file=sys.stderr)
    for s in S:
        print(f"  {s['id']:12s} {s['first']} .. {s['last']}  n={len(s['data'])}", file=sys.stderr)


if __name__ == "__main__":
    main()
