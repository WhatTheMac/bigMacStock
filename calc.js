// Pure calculation functions. No DOM. Loaded by index.html and by tests (node).
(function (root) {
  "use strict";

  const toMap = (pairs) => new Map(pairs);
  const mIndex = (k) => +k.slice(0, 4) * 12 + (+k.slice(5, 7) - 1);
  const mKey = (i) => `${String(Math.floor(i / 12)).padStart(4, "0")}-${String((i % 12) + 1).padStart(2, "0")}`;

  // Sparse observations (e.g. Big Mac, 1-2 per year) -> monthly, log-linear
  // interpolation between observations, no extrapolation past either end.
  function interpLog(map) {
    const ks = [...map.keys()].sort();
    const out = new Map();
    for (let j = 0; j < ks.length - 1; j++) {
      const a = mIndex(ks[j]), b = mIndex(ks[j + 1]);
      const va = Math.log(map.get(ks[j])), vb = Math.log(map.get(ks[j + 1]));
      for (let i = a; i < b; i++) out.set(mKey(i), Math.exp(va + ((vb - va) * (i - a)) / (b - a)));
    }
    out.set(ks.at(-1), map.get(ks.at(-1)));
    return out;
  }

  function byId(data) {
    const o = {};
    for (const s of data.series) o[s.id] = s;
    return o;
  }

  // opts: {index, agg:'mean'|'last', ccy:'JPY'|'USD', deflator, base:'latest'|'YYYY-MM',
  //        divYield (annual, e.g. 0.02; only for price indices), start, end}
  function compute(data, opts) {
    const S = byId(data);
    const idx = S[opts.index];
    const def = S[opts.deflator];
    const warn = [];
    if (!idx || !def) throw new Error("unknown series");
    if (def.currency !== opts.ccy) throw new Error(`deflator ${def.id} is in ${def.currency}, not ${opts.ccy}`);

    let price = toMap(opts.agg === "last" && idx.alt?.last ? idx.alt.last : idx.data);
    if (opts.agg === "last" && !idx.alt?.last) warn.push("この指数は月中平均のみ提供されています（月末値は不可）。");

    if (idx.currency !== opts.ccy) {
      const fx = toMap(S.usdjpy.data); // JPY per USD
      const conv = new Map();
      for (const [k, v] of price) {
        const f = fx.get(k);
        if (f) conv.set(k, idx.currency === "JPY" ? v / f : v * f);
      }
      price = conv;
      warn.push(`${idx.currency}建ての指数を月中平均レート（${S.usdjpy.source}）で${opts.ccy}に換算しています。`);
    }

    let defl = toMap(def.data);
    if (def.sparse) defl = interpLog(defl);

    let ks = [...price.keys()].filter((k) => defl.has(k)).sort();
    if (opts.start) ks = ks.filter((k) => k >= opts.start);
    if (opts.end) ks = ks.filter((k) => k <= opts.end);
    if (!ks.length) return { rows: [], base: null, warn: warn.concat("選択期間に共通するデータがありません。") };

    const lastPrice = [...price.keys()].sort().at(-1);
    if (lastPrice > ks.at(-1) && !opts.end) {
      warn.push(`実質値はデフレーターが公表済みの${ks.at(-1)}まで。指数は${lastPrice}まで存在します。`);
    }

    const base = opts.base && opts.base !== "latest" && defl.has(opts.base) ? opts.base : ks.at(-1);
    if (opts.base && opts.base !== "latest" && !defl.has(opts.base)) warn.push(`基準月${opts.base}のデフレーターがないため最新月を基準にしました。`);
    const dBase = defl.get(base);

    const y = idx.total_return ? 0 : Math.max(0, +opts.divYield || 0);
    if (y > 0) warn.push(`配当利回り年${(y * 100).toFixed(1)}%を仮定して再投資した試算です（実績データではありません）。`);
    const tEnd = mIndex(ks.at(-1));

    const rows = ks.map((k) => {
      const adj = y > 0 ? Math.pow(1 + y, -(tEnd - mIndex(k)) / 12) : 1;
      const nominal = price.get(k) * adj;
      return { m: k, nominal, defl: defl.get(k), real: (nominal * dBase) / defl.get(k) };
    });
    return { rows, base, warn };
  }

  function cagr(a, b, months) {
    return months > 0 ? Math.pow(b / a, 12 / months) - 1 : NaN;
  }

  function stats(rows, compare) {
    if (!rows.length) return null;
    const last = rows.at(-1), first = rows[0];
    const maxBy = (f) => rows.reduce((a, r) => (f(r) > f(a) ? r : a));
    const realPeak = maxBy((r) => r.real);
    const nomPeak = maxBy((r) => r.nominal);
    const cmp = rows.find((r) => r.m === compare) || null;
    const n = mIndex(last.m) - mIndex(first.m);
    return {
      first, last, realPeak, nomPeak, cmp,
      vsCmpNominal: cmp ? last.nominal / cmp.nominal - 1 : null,
      vsCmpReal: cmp ? last.real / cmp.real - 1 : null,
      inflCmp: cmp ? last.defl / cmp.defl - 1 : null,
      vsRealPeak: last.real / realPeak.real - 1,
      cagrNominal: cagr(first.nominal, last.nominal, n),
      cagrReal: cagr(first.real, last.real, n),
      inflation: last.defl / first.defl - 1,
      months: n,
    };
  }

  const api = { compute, stats, interpLog, mIndex, mKey, byId };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.BMS = api;
})(typeof window !== "undefined" ? window : globalThis);
