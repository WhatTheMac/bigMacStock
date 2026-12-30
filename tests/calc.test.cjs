// node --test tests/*.test.cjs
// Checks calc.js against a second implementation (scripts/check.py) and
// against identities that must hold whatever the data.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const BMS = require("../calc.js");

const root = path.join(__dirname, "..");
const raw = fs.readFileSync(path.join(root, "data", "data.js"), "utf8");
const D = JSON.parse(raw.slice(raw.indexOf("{"), raw.lastIndexOf("}") + 1));
const close = (a, b, tol = 1e-9) => assert.ok(Math.abs(a - b) <= tol * Math.max(1, Math.abs(b)), `${a} != ${b}`);

test("real equals nominal in the base month", () => {
  const { rows, base } = BMS.compute(D, { index: "nikkei", ccy: "JPY", deflator: "jp_cpi" });
  const r = rows.find((x) => x.m === base);
  close(r.real, r.nominal);
});

test("rebasing scales the whole real series by one constant", () => {
  const a = BMS.compute(D, { index: "nikkei", ccy: "JPY", deflator: "jp_cpi" }).rows;
  const b = BMS.compute(D, { index: "nikkei", ccy: "JPY", deflator: "jp_cpi", base: "2000-01" }).rows;
  const k = a[0].real / b[0].real;
  a.forEach((r, i) => close(r.real / b[i].real, k));
});

test("matches the Python cross-check (scripts/check.py)", () => {
  const out = execFileSync("python", [path.join(root, "scripts", "check.py")], { encoding: "utf8", env: { ...process.env, PYTHONIOENCODING: "utf-8" } });
  const cases = [
    ["nikkei", "jp_cpi", "JPY", "1989-12"],
    ["nikkei", "jp_cc", "JPY", "1989-12"],
    ["sp500", "shiller_cpi", "USD", "2000-08"],
    ["sp500tr", "shiller_cpi", "USD", "2000-08"],
    ["nasdaq", "us_cpi", "USD", "2000-03"],
  ];
  const blocks = out.split(/\n(?=\S)/);
  for (const [index, deflator, ccy, cmp] of cases) {
    const st = BMS.stats(BMS.compute(D, { index, deflator, ccy }).rows, cmp);
    const blk = blocks.find((b) => b.startsWith(`${index} / ${deflator}`));
    const m = blk.match(/nominal ([+-][\d.]+)%\s+real ([+-][\d.]+)%/);
    assert.strictEqual((st.vsCmpNominal * 100).toFixed(1), (+m[1]).toFixed(1), `${index} nominal`);
    assert.strictEqual((st.vsCmpReal * 100).toFixed(1), (+m[2]).toFixed(1), `${index} real`);
  }
});

test("currency conversion: USD view of Nikkei uses USD/JPY", () => {
  const { rows } = BMS.compute(D, { index: "nikkei", ccy: "USD", deflator: "us_cpi" });
  const fx = new Map(D.series.find((s) => s.id === "usdjpy").data);
  const nk = new Map(D.series.find((s) => s.id === "nikkei").data);
  const r = rows.find((x) => x.m === "1990-01");
  close(r.nominal, nk.get("1990-01") / fx.get("1990-01"));
});

test("deflator currency must match", () => {
  assert.throws(() => BMS.compute(D, { index: "nikkei", ccy: "USD", deflator: "jp_cpi" }));
});

test("assumed dividend yield leaves the last month unchanged and lowers the past", () => {
  const a = BMS.compute(D, { index: "nikkei", ccy: "JPY", deflator: "jp_cpi" }).rows;
  const b = BMS.compute(D, { index: "nikkei", ccy: "JPY", deflator: "jp_cpi", divYield: 0.02 }).rows;
  close(a.at(-1).real, b.at(-1).real);
  const i = a.findIndex((r) => r.m === "2016-11");
  const months = BMS.mIndex(a.at(-1).m) - BMS.mIndex("2016-11");
  close(b[i].real / a[i].real, Math.pow(1.02, -months / 12));
});

test("total-return index ignores the assumed dividend yield", () => {
  const a = BMS.compute(D, { index: "sp500tr", ccy: "USD", deflator: "us_cpi" }).rows;
  const b = BMS.compute(D, { index: "sp500tr", ccy: "USD", deflator: "us_cpi", divYield: 0.03 }).rows;
  close(a[0].real, b[0].real);
});

test("sparse deflator interpolates between observations only", () => {
  const m = BMS.interpLog(new Map([["2000-01", 100], ["2001-01", 121]]));
  assert.strictEqual(m.size, 13);
  close(m.get("2000-07"), 110);
  assert.ok(!m.has("2001-02"));
});

// ---- personal CPI ----
const officialSpend = () => Object.fromEntries(D.personal.categories.map((c) => [c.id, c.leaves.reduce((a, l) => a + l.weight, 0)]));
const months2025 = Array.from({ length: 12 }, (_, i) => `2025-${String(i + 1).padStart(2, "0")}`);

test("personal CPI with the official basket reproduces the official index (2025 base)", () => {
  const p = BMS.personal(D, officialSpend(), months2025);
  const off = BMS.leafSeries(D.personal.official);
  let n = 0;
  for (const [k, v] of p.index) if (k >= "2025-01") { assert.ok(Math.abs(v - off.get(k)) < 0.1, `${k}: ${v} vs ${off.get(k)}`); n++; }
  assert.ok(n >= 12);
});

test("personal CPI: spending scale does not matter, ref month equals 100", () => {
  const s = officialSpend();
  const a = BMS.personal(D, s), b = BMS.personal(D, Object.fromEntries(Object.entries(s).map(([k, v]) => [k, v * 7.3])));
  close(a.index.get(a.last), 100);
  for (const [k, v] of a.index) close(v, b.index.get(k));
});

test("personal CPI: one category equals that class rescaled", () => {
  const p = BMS.personal(D, { elec: 10000 });
  const e = BMS.leafSeries(D.personal.categories.find((c) => c.id === "elec").leaves[0]);
  close(p.index.get("2000-01"), (100 * e.get("2000-01")) / e.get(p.last));
});

test("contributions add up to the total change", () => {
  const p = BMS.personal(D, { food: 60000, rent: 70000, elec: 9000, comm: 8000, car: 0, leisure: 20000 });
  const c = BMS.contributions(p, "2021-11", p.last);
  close(Object.values(c.byCat).reduce((a, b) => a + b, 0), c.total);
  close(c.total, p.index.get(p.last) / p.index.get("2021-11") - 1);
});

test("Big Mac deflation equals the change in Big Macs per index (value of one yen)", () => {
  const r = BMS.compute(D, { index: "nikkei", ccy: "JPY", deflator: "bigmac_jp", agg: "mean", base: "latest", start: "2000-04" });
  const a = r.rows[0], z = r.rows.at(-1);
  close(z.real / a.real, (z.nominal / z.defl) / (a.nominal / a.defl));
  close(z.real / a.real, (z.nominal * (1 / z.defl)) / (a.nominal * (1 / a.defl)));
});
