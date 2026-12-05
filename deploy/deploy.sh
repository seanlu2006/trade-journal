#!/usr/bin/env bash
# deploy.sh — 在 Mac 上執行：打包網頁、把程式傳到雲端主機、裝好並重啟。改完程式就重跑這支。
#
#   bash deploy/deploy.sh <主機>                 只更新程式（雲端資料不動）
#   bash deploy/deploy.sh <主機> --migrate-data  第一次用：順便把 Mac 上的 journal.db、candles.db 搬上去
#                                                （雲端已經有 journal.db 就拒絕，避免蓋掉雲端資料）
# <主機> 是 ssh 連得到的名字，例如 Tailscale 的機器名稱。
set -euo pipefail

HOST="${1:?用法：deploy.sh <主機> [--migrate-data]}"
MIGRATE="${2:-}"
cd "$(dirname "$0")/.."
say() { echo "[deploy] $*"; }

say "打包網頁"
npm run build --silent >/dev/null

say "上傳程式到 ${HOST}:~/trade-journal（不含 data、node_modules）"
# 新主機可能沒裝 rsync（兩端都要有），先補上
ssh "${HOST}" 'mkdir -p ~/trade-journal; command -v rsync >/dev/null || { sudo apt-get update -qq && sudo DEBIAN_FRONTEND=noninteractive apt-get install -y -qq rsync >/dev/null; }'

# 第一次部署一定要帶 --migrate-data：不然服務會先建一個空資料庫，之後就搬不進去了
if [ "${MIGRATE}" != "--migrate-data" ] && ! ssh "${HOST}" 'test -f ~/trade-journal/data/journal.db'; then
  say "雲端還沒有資料庫。第一次請用：bash deploy/deploy.sh ${HOST} --migrate-data"; exit 1
fi
rsync -az --delete --exclude node_modules --exclude data --exclude .git --exclude .DS_Store ./ "${HOST}:trade-journal/"

if [ "${MIGRATE}" = "--migrate-data" ]; then
  if ssh "${HOST}" 'test -f ~/trade-journal/data/journal.db'; then
    say "雲端已經有 journal.db，不搬資料（要重搬請先自己處理雲端那份）"; exit 1
  fi
  tmp="$(mktemp -d)"; trap 'rm -rf "${tmp}"' EXIT
  # 用 SQLite 線上備份取一致的副本：Mac 上日誌開著也沒關係
  sqlite3 data/journal.db ".backup '${tmp}/journal.db'"
  [ -f data/candles.db ] && sqlite3 data/candles.db ".backup '${tmp}/candles.db'"
  ssh "${HOST}" 'mkdir -p ~/trade-journal/data && chmod 700 ~/trade-journal/data'
  rsync -az "${tmp}/" "${HOST}:trade-journal/data/"
  say "資料已搬上去：$(sqlite3 "${tmp}/journal.db" 'SELECT COUNT(*) FROM trades') 筆交易"
fi

say "在主機上安裝／重啟"
ssh "${HOST}" "bash ~/trade-journal/deploy/setup-vm.sh $(node --version)"
