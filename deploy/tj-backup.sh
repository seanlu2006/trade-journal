#!/usr/bin/env bash
# tj-backup.sh — 每晚把 journal.db 做一份一致的線上備份（日誌照常運作），壓縮後傳到 Cloud Storage。
# 由 tj-backup.timer 叫。設定在 /etc/trade-journal/sync.env：BACKUP_BUCKET=gs://...
# 只留最新 14 份，更舊的自己刪掉。candles.db 可重抓，不備份。
set -euo pipefail

: "${BACKUP_BUCKET:?sync.env 缺 BACKUP_BUCKET}"
DB="${HOME}/trade-journal/data/journal.db"
tmp="$(mktemp -d)"; trap 'rm -rf "${tmp}"' EXIT
name="journal-$(date -u +%Y%m%d-%H%M).db"

sqlite3 "${DB}" ".backup '${tmp}/${name}'"
[ "$(sqlite3 "${tmp}/${name}" 'PRAGMA integrity_check')" = "ok" ] || { echo "備份檔檢查失敗"; exit 1; }
gzip -9 "${tmp}/${name}"
gcloud storage cp --quiet "${tmp}/${name}.gz" "${BACKUP_BUCKET}/" >/dev/null
echo "已備份 ${name}.gz（$(stat -c %s "${tmp}/${name}.gz") bytes）到 ${BACKUP_BUCKET}"

# 檔名帶日期，排序後保留最新 14 份
old="$(gcloud storage ls "${BACKUP_BUCKET}/journal-*.db.gz" | sort | head -n -14)"
if [ -n "${old}" ]; then
  echo "${old}" | xargs gcloud storage rm --quiet >/dev/null 2>&1
  echo "刪掉 $(echo "${old}" | wc -l) 份舊備份"
fi
