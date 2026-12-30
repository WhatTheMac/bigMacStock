# bigMacStock

株価を物価で割って、インフレ調整後の「実質」で見るツール。自分の支出から、自分の家計の物価上昇率も計算できる。

**https://whatthemac.github.io/bigMacStock/**

- 日経平均・S&P 500（配当込みあり）・NASDAQを、日本／米国の物価やビッグマック価格で実質化
- 支出を入れると、全国平均と比べた自分の物価上昇率と、何が押し上げたかを表示
- データは毎週自動更新。すべて無料・APIキー不要の公的データ

## 使い方（ローカル）

```sh
pip install -r requirements.txt
python scripts/fetch_data.py   # data/data.js を生成
```

`index.html` をブラウザで開く。テストは `node --test tests/*.test.cjs`。

## データ

[FRED](https://fred.stlouisfed.org/)（日経平均・NASDAQ・ドル円・米CPI）、[e-Stat](https://www.e-stat.go.jp/stat-search/files?tstat=000001243876)（日本CPI）、[Shiller](https://shillerdata.com/)（S&P 500）、[The Economist](https://github.com/TheEconomist/big-mac-data)（ビッグマック）。各データは出典の利用条件に従う。

## 限界

日経平均は配当を含まない、個人の物価は品目構成と地域差を反映しない、など。詳しくは [docs/limitations.md](docs/limitations.md)。方法は [docs/methodology.md](docs/methodology.md)。
