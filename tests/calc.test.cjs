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
