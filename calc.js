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

  // ---- personal CPI ------------------------------------------------------
  // Lowe index, the formula of the official CPI: a fixed basket whose
  // quantities come from the household's spending in the reference period.
  //   q_i = e_c * (w_i / W_c) / I_i,ref     (spending of category c split over
  //                                          its CPI classes by official weight)
  //   P_t = 100 * sum q_i I_i,t / sum q_i I_i,ref
  // spend: {categoryId: yen per month}; ref: array of months to average
  // (default: latest month where every class with spending is published).
  function leafSeries(leaf) {
    const m = new Map(), s = mIndex(leaf.start);
    leaf.v.forEach((v, i) => { if (v != null) m.set(mKey(s + i), v); });
    return m;
  }

  function personal(data, spend, ref) {
    const P = data.personal;
    const legs = [];
    for (const c of P.categories) {
      const e = Math.max(0, +spend[c.id] || 0);
      if (!e) continue;
      const W = c.leaves.reduce((a, l) => a + l.weight, 0);
      for (const l of c.leaves) legs.push({ cat: c.id, share: (e * l.weight) / W, s: leafSeries(l) });
    }
    if (!legs.length) return null;
    // months where every class with spending is published
    let months = [...legs[0].s.keys()].filter((k) => legs.every((g) => g.s.has(k))).sort();
    const refs = (ref && ref.length ? ref : [months.at(-1)]).filter((k) => months.includes(k));
    if (!refs.length) return null;
    const refLevel = (g) => refs.reduce((a, k) => a + g.s.get(k), 0) / refs.length;
    for (const g of legs) g.q = g.share / refLevel(g);
    const denom = legs.reduce((a, g) => a + g.q * refLevel(g), 0); // = total spending
    const index = new Map(months.map((k) => [k, (100 * legs.reduce((a, g) => a + g.q * g.s.get(k), 0)) / denom]));
    return { index, legs, refs, first: months[0], last: months.at(-1) };
  }

  // Contribution of each category to the change between months a and b.
  // Contributions sum exactly to the total change of the personal index.
  function contributions(p, a, b) {
    const lvl = (k) => p.legs.reduce((s, g) => s + g.q * g.s.get(k), 0);
    const A = lvl(a), out = {};
    for (const g of p.legs) out[g.cat] = (out[g.cat] || 0) + (g.q * (g.s.get(b) - g.s.get(a))) / A;
    return { total: lvl(b) / A - 1, byCat: out };
  }

  const api = { compute, stats, interpLog, mIndex, mKey, byId, personal, contributions, leafSeries };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.BMS = api;
})(typeof window !== "undefined" ? window : globalThis);
