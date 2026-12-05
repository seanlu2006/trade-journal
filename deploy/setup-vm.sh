#!/usr/bin/env bash
# setup-vm.sh — 在 GCP 雲端主機（Debian）上把交易日誌裝起來。可重複執行，跑第二次只會補沒做到的部分。
# 由 Mac 上的 deploy.sh 自動上傳並執行，不用手動跑。
#
# 做的事：
#   1. 開 1GB swap（e2-micro 只有 1GB 記憶體，裝套件時保險用）
#   2. 安裝和 Mac 同版本的 Node（官方檔，核對 SHA256）、sqlite3、unzip
#   3. 註冊三個 systemd 服務：日誌本體（常駐）、每小時同步 MT5 成交、每晚備份
#   4. 用 tailscale serve 把日誌掛到 https://<主機>.<tailnet>.ts.net（只有自己的 tailnet 連得到）
set -euo pipefail

NODE_VERSION="${1:?用法：setup-vm.sh <node 版本，例如 v25.9.0>}"
APP="${HOME}/trade-journal"
USER_NAME="$(id -un)"
say() { echo "[setup] $*"; }

# ---------- 1. swap ----------
if [ ! -f /swapfile ]; then   # swapon 在 /usr/sbin，一般使用者的 PATH 裡沒有，所以看檔案在不在
  say "建立 1GB swap"
  sudo fallocate -l 1G /swapfile && sudo chmod 600 /swapfile && sudo mkswap /swapfile >/dev/null && sudo swapon /swapfile
  grep -q '^/swapfile' /etc/fstab || echo '/swapfile none swap sw 0 0' | sudo tee -a /etc/fstab >/dev/null
fi

# ---------- 2. 套件與 Node ----------
need=()
# libatomic1：Node 25 在 Debian 上需要，沒有它 node 根本跑不起來
for p in sqlite3 unzip curl xz-utils libatomic1; do dpkg -s "$p" >/dev/null 2>&1 || need+=("$p"); done
if [ ${#need[@]} -gt 0 ]; then
  say "安裝 ${need[*]}"
  sudo apt-get update -qq && sudo DEBIAN_FRONTEND=noninteractive apt-get install -y -qq "${need[@]}" >/dev/null
fi

if [ "$(node --version 2>/dev/null || true)" != "${NODE_VERSION}" ]; then
  say "安裝 Node ${NODE_VERSION}"
  tmp="$(mktemp -d)"
  f="node-${NODE_VERSION}-linux-x64.tar.xz"
  curl -fsSL -o "${tmp}/${f}" "https://nodejs.org/dist/${NODE_VERSION}/${f}"
  curl -fsSL -o "${tmp}/SHASUMS256.txt" "https://nodejs.org/dist/${NODE_VERSION}/SHASUMS256.txt"
  (cd "${tmp}" && grep " ${f}\$" SHASUMS256.txt | sha256sum -c --quiet -) || { say "Node 安裝檔 SHA256 不符，停止"; exit 1; }
  sudo rm -rf /usr/local/lib/node_modules/npm   # 升級時清掉舊版 npm 的殘檔
  sudo tar -xJf "${tmp}/${f}" -C /usr/local --strip-components=1
  rm -rf "${tmp}"
fi
say "Node $(node --version)"

# ---------- 3. 相依套件 ----------
cd "${APP}"
say "安裝相依套件（只裝執行需要的）"
npm ci --omit=dev --no-audit --no-fund --loglevel=error

mkdir -p "${APP}/data" && chmod 700 "${APP}/data"
sudo install -d -m 700 -o "${USER_NAME}" /etc/trade-journal
[ -f /etc/trade-journal/sync.env ] || sudo install -m 600 -o "${USER_NAME}" /dev/null /etc/trade-journal/sync.env

# ---------- 4. systemd ----------
unit() { sed -e "s|@USER@|${USER_NAME}|g" -e "s|@APP@|${APP}|g" "${APP}/deploy/systemd/$1" | sudo tee "/etc/systemd/system/$1" >/dev/null; }
for u in trade-journal.service tj-sync.service tj-sync.timer tj-backup.service tj-backup.timer; do unit "$u"; done
sudo systemctl daemon-reload
sudo systemctl enable --now trade-journal.service tj-sync.timer tj-backup.timer >/dev/null
sudo systemctl restart trade-journal.service

for _ in $(seq 1 20); do curl -fsS -o /dev/null http://127.0.0.1:4311/api/meta && break; sleep 1; done
curl -fsS -o /dev/null http://127.0.0.1:4311/api/meta && say "日誌已啟動（127.0.0.1:4311）" || { say "日誌沒起來，最後的紀錄："; sudo journalctl -u trade-journal -n 30 --no-pager; exit 1; }

# ---------- 5. Tailscale HTTPS ----------
if command -v tailscale >/dev/null 2>&1; then
  # tailnet 沒開 HTTPS 憑證時，這行會印出一個開啟用的網址並等待；設 2 分鐘上限，訊息照樣印出來
  if ! sudo timeout 120 tailscale serve --bg --https=443 http://127.0.0.1:4311; then
    say "tailscale serve 沒成功：到 https://login.tailscale.com/admin/dns 開 MagicDNS 和 HTTPS Certificates，再重跑部署"; exit 1
  fi
  say "網址：https://$(tailscale status --json | python3 -c 'import sys,json;print(json.load(sys.stdin)["Self"]["DNSName"].rstrip("."))')"
fi
say "完成"
