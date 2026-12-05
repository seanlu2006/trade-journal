# Trade Journal

A self-hosted trading journal I built to stop paying for one. It covers what I actually used in TradeZella: daily P&L, per-trade notes, strategy rule checklists, reports, and bar-by-bar replay for manual backtesting. Trades sync from MetaTrader 5 on a schedule. It runs on a VM in Google Cloud's free tier and is reachable only from my own devices.

**Status: paused (December 2026).** It works end to end on a test account. I stopped before switching it over to my live journaling. See [what's done and what isn't](#status).

![Replay screen](docs/replay.jpg)

## Why

I trade XAUUSD with a support/resistance strategy and journal every trade. Apart from the trades themselves, the journaling subscription was the biggest cost in my setup. I also wanted to see how my stats were calculated, since I make decisions from them. Here the journal's formulas live in `server/stats.ts`, and the data is one SQLite file I own.

## What it does

- **Journal.** Dashboard, a calendar of daily results, trade list and per-trade page, notebook, and reports by symbol, weekday, hour, trade duration and month. Each trade can be checked against the rules of its strategy, and every rule gets its own win rate and P&L.
- **MT5 import.** MT5 exports deals, not trades. The importer groups deals by position into complete trades, including partial closes, and converts broker server time to UTC. A trade migrated from TradeZella gets the exact MT5 numbers and keeps its notes and rule checks.
- **Charts.** Each trade's chart shows 1-minute to 4-hour candles with its entries, exits, stop and target. Drawing tools: trend line, horizontal line and ray, rectangle, Fibonacci, long and short position, text and a ruler. Drawings have per-object style settings, undo and redo, and a magnet that snaps to candle prices. Candle colors, background and grid are configurable.
- **Replay.** Step through 1-minute history, one to sixteen steps a second, and trade it with market, limit and stop orders. Stops and targets can be dragged on the chart, and position size can be calculated from risk. You can click a bar to jump to it in either direction. If jumping back would delete anything, it asks for confirmation first, then removes every trade that wasn't finished by that point. A side panel holds notes and the strategy's rules while you replay. Closed replay trades land in a separate backtest account with the same reports.

## The parts that were hard

**Running MT5 with nobody at the keyboard.** MT5 is a Windows desktop app, and my broker offers no web terminal for its demo server. It now runs under Wine on a GitHub Actions Ubuntu runner. Ubuntu's own Wine 9 made the installer stop on an anti-debugger check, so it uses WineHQ's stable build. After that the terminal started fine and then never tried to log in, without logging a single error. A cloud Windows machine behaved the same way.

The cause turned out to be `servers.dat`. The installer's built-in server list didn't include my broker's demo server, and in that case the terminal silently skips the login. Copying `servers.dat` from a working Windows install fixed it, and the login took under a second. The terminal logs in with the investor password, which can read history but can't place trades. An MQL5 script exports deals and recent 1-minute candles, and the cloud VM picks up the files every hour. That workflow lives in a separate private repo because it holds credentials.

**Broker time is not one offset.** MT5 timestamps are in server time, and the export only knows today's offset. My broker runs at UTC+3 during US daylight saving time and UTC+2 otherwise. Importing summer trades with a winter offset puts them an hour off. I didn't want to assume the rule, so I checked candles against an independent price source. With the right offset the closes matched to about 0.2. With the wrong one they were off by 5 to 6. One week settled which rule applies: Europe had already left summer time and the US hadn't, and the broker followed the US. `serverOffsetAt` in `server/mt5.ts` applies that rule per timestamp.

**The candle source disappeared mid-project.** Replay originally downloaded history from Dukascopy. In October 2026 their API started answering every scripted request with 403 from bot protection. I didn't try to get around it. Candles now come from the same MT5 export as the trades, which also means replay shows my broker's prices. The export writes to a temporary file, appends an `# end` line, then renames it. The importer rejects any file without that line and only replaces the time range the file really covers, so a run that dies halfway can't erase good bars.

**Trusting the numbers.** After migrating my history out of the old app, I compared every dashboard figure and every per-rule stat against what the old app showed. All of them matched. The one difference is how many trading days each app counts, 72 here against 76 there, and I never found where the extra four come from. Both apps agree on winning and losing days, so the daily win rate is the same. `npm run import:tz -- --check` reruns the comparison and flags that line.

## Hosting for $0 (by design)

- One e2-micro VM on Google Cloud's always-free tier (us-east1, 30 GB standard disk).
- Node serves the API and the built frontend on `127.0.0.1` only. `tailscale serve` adds HTTPS inside my Tailscale network, so the journal has no public address.
- Every night a consistent SQLite backup goes to a Cloud Storage bucket. Restoring from it has been tested.
- `deploy/deploy.sh <host>` builds, uploads and restarts. `deploy/GCP-SETUP.md` (in Chinese) covers the one-time setup.
- Everything above sits inside the always-free limits. I haven't yet checked a billing statement to confirm it stays at $0.

## Run it locally

Tested on Node 25. It uses the built-in `node:sqlite` and runs the TypeScript server directly, without a build step.

```bash
npm install
npm run dev        # web on http://localhost:4310, API on 4311
npm test           # 51 tests: stats, MT5 import, time zones, candles, replay engine, drawings
npm run typecheck
```

Your data goes in `data/`, which is git-ignored. `docs/USAGE.zh-TW.md` is the original usage guide in Chinese, written before the move to the cloud.

## Status

Working and tested:
- Journal pages, migration from TradeZella, stats checked against the old app.
- Scheduled MT5 sync on GitHub Actions, imported hourly on the VM, with duplicates skipped. It has run on its own every day since late November.
- Replay with candles from MT5, checked in the browser.

Not done:
- Switching the sync from a test demo account to the account I actually journal.
- Technical indicators, spread and slippage in replay, partial closes in replay, attachments.

Not verified:
- Daily use from my phone.
- A billing statement showing $0.
- `mt5/ExportDeals.mq5`, the manual export script, on a real Windows machine.

## How it was built

I wrote the requirements, made the calls on scope and hosting, and tested each feature in the browser. The code was written with Claude Code. The investigations above, from the silent MT5 login to the time-zone rule, came out of that back-and-forth.

## Notes

Not affiliated with TradeZella or TradingView. Charts use TradingView's open-source [Lightweight Charts](https://github.com/tradingview/lightweight-charts) (Apache 2.0). My trade database (`data/`) is not in the repository.
