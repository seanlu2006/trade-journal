#!/usr/bin/env bash
# tj-sync.sh — 從 GitHub 抓最新一份 MT5 成交和 1 分鐘 K 線（同步用私人 repo 的 tj-deals artifact），交給本機日誌匯入。
# 由 tj-sync.timer 每小時叫一次。設定在 /etc/trade-journal/sync.env：
#   GH_TOKEN=...               fine-grained token，只給同步用的那個私人 repo 的 Actions: Read（自己建、自己填）
#   GH_REPO=<你的帳號>/<同步用的私人 repo>
#   SYNC_ACCOUNT_NAME=...      匯進哪個帳戶（換模擬帳號時改這裡，新舊資料就不會混在一起）
# 只印筆數，不印成交內容。
set -euo pipefail

: "${GH_TOKEN:?sync.env 缺 GH_TOKEN}" "${GH_REPO:?sync.env 缺 GH_REPO}"
NAME="${SYNC_ACCOUNT_NAME:-MT5 demo (auto sync)}"
STATE="${TJ_STATE:-${HOME}/trade-journal/data/.last_artifact}"
TJ_API="${TJ_API:-http://127.0.0.1:4311}"   # 測試時可指到別的埠
API="https://api.github.com/repos/${GH_REPO}/actions"
gh() { curl -fsSL -H "Authorization: Bearer ${GH_TOKEN}" -H "Accept: application/vnd.github+json" -H "X-GitHub-Api-Version: 2022-11-28" "$@"; }

# 最新一份、還沒過期的 artifact
read -r ID CREATED < <(gh "${API}/artifacts?name=tj-deals&per_page=10" | python3 -c '
import sys, json
arts = [a for a in json.load(sys.stdin)["artifacts"] if not a["expired"]]
arts.sort(key=lambda a: a["created_at"], reverse=True)
print(arts[0]["id"], arts[0]["created_at"]) if arts else print("none -")')

if [ "${ID}" = "none" ]; then echo "GitHub 上沒有可用的 tj-deals（最近 3 天都沒成功跑過？）"; exit 0; fi
if [ "$(cat "${STATE}" 2>/dev/null)" = "${ID}" ]; then echo "沒有新的匯出（最新的是 ${CREATED}，已匯入過）"; exit 0; fi

tmp="$(mktemp -d)"; trap 'rm -rf "${tmp}"' EXIT
gh -o "${tmp}/a.zip" "${API}/artifacts/${ID}/zip"
unzip -q "${tmp}/a.zip" -d "${tmp}"

# name 帶中文或空白時要編碼成網址格式
q="$(python3 -c 'import sys,urllib.parse;print(urllib.parse.quote(sys.argv[1]))' "${NAME}")"
res="$(curl -fsS -X POST --data-binary @"${tmp}/tj_deals.csv" "${TJ_API}/api/import/mt5-auto?name=${q}")"
echo "${CREATED} 的匯出 → ${res}"
# 同一份 artifact 裡的 1 分鐘 K 線（K 線圖和回放用）；舊版匯出沒有這個檔就跳過。
# 匯入失敗就整次算失敗、不記錄這份已處理，下次會重試（成交重複匯入會自動略過，重試是安全的）
if [ -f "${tmp}/tj_candles.csv" ]; then
  cres="$(curl -sS -X POST --data-binary @"${tmp}/tj_candles.csv" -w '\n%{http_code}' "${TJ_API}/api/import/candles")" || { echo "K 線匯入連不上日誌"; exit 1; }
  code="${cres##*$'\n'}"; cres="${cres%$'\n'*}"
  if [ "${code}" != "200" ]; then echo "K 線匯入失敗（HTTP ${code}）：${cres}"; exit 1; fi
  echo "K 線 → ${cres}"
fi
echo "${ID}" > "${STATE}"
