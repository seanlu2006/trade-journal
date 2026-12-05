# Trade Journal

自用的本機交易日誌：交易紀錄、統計、策略規則勾選、筆記。資料全部存在這台電腦的 `data/` 資料夾。

## 怎麼開

```bash
cd ~/Projects/trade-journal
npm run dev
```

然後瀏覽器開 http://localhost:4310 。關掉就在終端機按 `Ctrl+C`。

## 資料在哪、怎麼備份

- `data/journal.db`：所有交易、策略、規則勾選、筆記（一個 SQLite 檔）
- `data/import/`：當初從 TradeZella 匯出的原始檔
- `data/candles.db`：K 線圖的快取（從 Dukascopy 下載的 1 分鐘 K 線）。刪掉沒關係，開圖時會重新下載

**備份 = 把整個 `data/` 資料夾複製一份。** 這個資料夾刻意不進 git（裡面是個人交易資料）。

## 手動回放

左邊「Replay sessions」→「Create session」，選商品和一段時間就能開始。快捷鍵：空白鍵播放／暫停、`→` 前進一步、`←` 後退一步。
回放中平倉的交易會存成回測交易，把左上切到 Backtesting 就能看它們的統計。

## 新交易怎麼進來

看 `mt5/README.md`：在 Windows 的 MT5 跑匯出腳本 → 把 CSV 拿到 Mac → 在「Trading accounts」頁選檔匯入。

## 其他指令

| 指令 | 做什麼 |
|---|---|
| `npm test` | 跑統計與 MT5 匯入的自動測試 |
| `npm run import:tz -- --check` | 把目前的統計數字跟 TradeZella 的數字逐項對照 |
| `npm run typecheck` | 檢查程式型別 |

## 程式怎麼分

| 位置 | 內容 |
|---|---|
| `server/db.ts` | 資料庫結構（有哪些表） |
| `server/stats.ts` | 所有統計公式（勝率、獲利因子、回撤…） |
| `server/index.ts` | 後端 API |
| `server/mt5.ts` | MT5 CSV 匯入 |
| `server/candles.ts` | K 線下載、快取、合成週期 |
| `server/backtest.ts` | 手動回放的後端（場次、回測交易） |
| `server/import-tradezella.ts` | 一次性搬家程式 |
| `src/pages/` | 每一頁的畫面（`TradeChart.tsx` 是 K 線圖、`Drawings.tsx` 是畫圖工具） |
| `src/drawmath.ts` | 畫圖工具的座標換算與計算 |
| `src/replay.ts` | 手動回放的模擬引擎（成交、停損停利怎麼判定） |
| `src/ui.tsx`、`src/charts.tsx` | 共用元件與圖表 |
| `src/index.css` | 配色（改顏色改這裡） |

進度紀錄只留在作者本機，不在公開 repo 裡。
