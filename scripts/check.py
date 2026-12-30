"""Independent cross-check of the numbers the web app shows.

Recomputes a few headline results straight from data/data.js in Python,
so that the JavaScript in app.js can be compared against a second
implementation (run tests/compare.mjs, or read the two outputs side by side).

    python scripts/check.py
"""

import json
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
raw = (ROOT / "data" / "data.js").read_text(encoding="utf-8")
D = {s["id"]: s for s in json.loads(raw[raw.index("{") : raw.rstrip().rindex("}") + 1])["series"]}


def m(i, alt=None):
    s = D[i]
    return dict(s["alt"][alt] if alt else s["data"])


def real(idx, defl, base=None):
    p, c = m(idx), m(defl)
    ks = sorted(k for k in p if k in c)
    base = base or ks[-1]
    return {k: p[k] * c[base] / c[k] for k in ks}, base


def report(idx, defl, compare):
    r, base = real(idx, defl)
    p = m(idx)
    last = max(r)
    peak = max(r, key=r.get)
    npeak = max(p, key=p.get)
    print(f"{idx} / {defl}  (in {base} prices)")
    print(f"  latest {last}: nominal {p[last]:,.0f}  real {r[last]:,.0f}")
    print(f"  nominal peak {npeak} {p[npeak]:,.0f};  real peak {peak} {r[peak]:,.0f}")
    print(f"  {compare}: nominal {p[compare]:,.0f}  real {r[compare]:,.0f}  "
          f"-> latest vs {compare}: nominal {p[last]/p[compare]-1:+.1%}  real {r[last]/r[compare]-1:+.1%}")
    c = m(defl)
    print(f"  price level {compare} -> {last}: {c[last]/c[compare]-1:+.1%}")


report("nikkei", "jp_cpi", "1989-12")
report("nikkei", "jp_cc", "1989-12")
report("sp500", "shiller_cpi", "2000-08")
report("sp500tr", "shiller_cpi", "2000-08")
report("nasdaq", "us_cpi", "2000-03")
