# bigMacStock — 実質株価ビューア

「株価が最高値」と言われるとき、物価の上昇を差し引くとどうなのか。株価指数を物価指数（またはビッグマック価格）で割って、インフレ調整後の実質値を表示する無料ツールです。データの取得・計算・表示を1つのリポジトリで行います。

例（2026年11月時点、月中平均）：日経平均は1989年12月比で名目+56%ですが、日本CPI総合で実質化すると+18%、ドル建て・米CPIで見ると−47%です。

## 使い方

```sh
pip install -r requirements.txt        # xlrd（Shillerの.xls読み込み用）のみ
python scripts/fetch_data.py           # data/data.js を最新化（APIキー不要）
# index.html をブラウザで開く（サーバー不要）
node --test tests/*.test.cjs                   # 計算の検証
```

`.github/workflows/update.yml` が毎週月曜（12:00 JST）と main への push のたびに、全データを取得し直し、テストに通ったものだけを GitHub Pages に公開します。手動で更新するときは Actions タブの「Run workflow」。取得やテストに失敗した場合は公開せず、前回の版が残ります。

`data/data.js` は生成物なのでリポジトリには含めません（第三者データの再配布を履歴に残さないため）。ローカルで使うときは上の `fetch_data.py` を実行してください。

## できること

- 指数：日経平均、S&P 500（価格／配当再投資）、NASDAQ総合
- 物価：日本CPI（総合／生鮮除く／生鮮・エネルギー除く／1946年からの長期系列）、米CPI、ビッグマック価格
- 円建て／ドル建ての切り替え、基準月・比較月・期間の指定、対数目盛
- 配当利回りの仮定による感応度分析（価格指数のみ）
- 表示中のデータのCSV出力、全系列の出典・取得日時・SHA-256

## ファイル

| パス | 役割 |
|---|---|
| `scripts/fetch_data.py` | FRED・e-Stat・Shiller・The Economistからデータを取得し `data/data.js` を作る |
| `calc.js` | 計算（DOMなし、ブラウザとNode共用） |
| `index.html` | 画面 |
| `scripts/check.py` | 独立したPython実装による検算 |
| `tests/calc.test.cjs` | 計算のテスト |
| `docs/needs-research.md` | ニーズ調査 |
| `docs/methodology.md` | 方法論・想定される反論・限界 |

## データの利用条件

各データは出典の利用条件に従います。FRED上の日経平均は日本経済新聞社の著作物です。公開・再配布する場合は各出典の規約を確認してください。
