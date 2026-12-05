# 開雲端主機：要自己動手的部分

要綁卡、要登入你自己帳號的步驟，都得你親手做。其餘（裝程式、搬資料、設定排程）等你做完，我會從 Mac 遠端處理。
全程大約 30 分鐘。每做完一段回報一下，卡住就截圖給我。

> 原則：**只要畫面上出現費用，或某個選項跟這份清單寫的不一樣，就先停下來問我**。免費額度只涵蓋特定規格，選錯會開始計費。

---

## 一、Google Cloud 帳號與預算警示（約 10 分鐘）

1. 開 https://console.cloud.google.com ，用你的 Google 帳號登入，按「免費試用／Start free」。國家選台灣，填信用卡。
   - 新帳號有 90 天、$300 的試用金。這段期間就算設錯，也是先扣試用金，不會扣到卡。
   - ⚠️ **90 天到期前要按「啟用完整帳戶／Activate full account」**，不然主機會被停掉。啟用後，只要待在永久免費範圍內，一樣是 $0。我會把這件事記下來提醒你。
2. 左上角專案選單 →「新增專案」，名稱取 `trade-journal`，建好後切換過去。
3. 設預算警示：搜尋列打「Budgets」→「預算與快訊／Budgets & alerts」→「建立預算」
   - 範圍：這個專案
   - 金額：**$1**
   - 快訊門檻：50%、90%、100%（預設就有），寄到你的信箱

## 二、開主機（約 10 分鐘）

搜尋列打「VM instances」→ 第一次進去會要你啟用 Compute Engine API，按啟用（要等 1～2 分鐘）→「建立執行個體／Create instance」：

| 欄位 | 要選的值 | 注意 |
|---|---|---|
| 名稱 | `journal` | |
| 區域 Region | **us-west1 (Oregon)** | 免費只限美國三區，這區離台灣最近 |
| 可用區 Zone | 任一個 | |
| 機器設定 | E2 → **e2-micro**（共用核心） | 右邊估價可能會寫每月幾美元，那是還沒扣免費額度的價格 |
| 開機磁碟 → 變更 | 作業系統 **Debian**，版本 **Debian GNU/Linux 12 (bookworm)**，x86/64 | |
| 開機磁碟類型 | **標準永久磁碟 Standard persistent disk** | ⚠️ 預設是「平衡 Balanced」，**一定要改**，不改會計費 |
| 磁碟大小 | **30** GB | 免費上限就是 30 |
| 資料保護／備份 | **不要備份／No backups** | 快照要錢；備份我另外做 |
| 網路 → 防火牆 | HTTP、HTTPS **都不要勾** | 日誌只走 Tailscale，不對外開放 |
| 觀測 Observability | 「安裝 Ops Agent」**不要勾** | 會吃記憶體 |
| 安全性 → 存取範圍 Access scopes | 選「**為每個 API 設定存取權**」→ **Storage 改成「讀取寫入 Read Write」**，其他維持預設 | 每晚備份要用 |

按「建立」，等狀態變成綠色勾勾。

## 三、備份用的儲存空間（約 3 分鐘）

搜尋列打「Buckets」→「Cloud Storage」→「建立」：
- 名稱：`tj-backup-` 後面加幾個你自己想的英數字（名稱全世界不能重複），例如 `tj-backup-x7k2q9`
- 位置類型：**Region** → **us-west1**（跟主機同一區，免費額度只限美國區）
- 儲存空間級別：**Standard**
- 「禁止公開存取」**保持勾選**
- 「虛刪除／Soft delete」選「**不使用／None**」（被刪掉的舊備份才不會多佔空間）
- 按「建立」，**把 bucket 名稱記下來給我**
- 讓主機能寫進這個 bucket：
  1. 回 VM instances，點 `journal` 進去，往下找「服務帳戶／Service account」，複製那串 `...-compute@developer.gserviceaccount.com`
  2. 回到剛建好的 bucket →「權限／Permissions」→「授予存取權／Grant access」
  3. 新增主體：貼上剛剛那串；角色選「**Storage 物件管理員／Storage Object Admin**」→ 儲存

## 四、讓主機加入你的 Tailscale（約 5 分鐘）

1. 回到 VM instances，按 `journal` 那一行的「**SSH**」按鈕，會跳出一個瀏覽器終端機視窗。
2. 在那個視窗裡貼上下面這一行，按 Enter：
   ```
   curl -fsSL https://tailscale.com/install.sh | sh && sudo tailscale up --ssh --hostname=journal
   ```
3. 畫面會給一個網址，用瀏覽器打開，**登入你平常用的 Tailscale 帳號**（跟你其他裝置同一個）。
4. 再貼這一行，把結果告訴我（這是主機上的使用者名稱，我遠端連線時要用）：
   ```
   whoami
   ```
5. 到 Tailscale 管理頁 https://login.tailscale.com/admin/dns ：
   - 確認 **MagicDNS** 是開的
   - **HTTPS Certificates** 按「Enable」（日誌網址要用 https）
6. 手機上裝 Tailscale App，登入同一個帳號（之後用手機看日誌要先開它）。

## 五、GitHub 唯讀 token（約 3 分鐘）

主機每小時要從 GitHub 抓成交資料，需要一把**只能讀**的鑰匙：

1. 開 https://github.com/settings/personal-access-tokens/new
2. Token name：`tj-sync`；Expiration：選最長的那個（到期前我會提醒你換）
3. Repository access：**Only select repositories** → 只選放同步 workflow 的那個私人 repo
4. Permissions → Repository permissions → **Actions：Read-only**（Metadata 會自動變成 Read-only，其他全部維持 No access）
5. 按 Generate，**先複製起來，不要貼給我**。第六步你會自己把它填進主機。

## 六、等我裝好後，你填設定檔（約 2 分鐘）

第一～五步做完告訴我，**同時給我：主機使用者名稱（第四步的 whoami）和 bucket 名稱**。
我從 Mac 把日誌裝上去之後，會請你在主機的 SSH 視窗打：
```
nano /etc/trade-journal/sync.env
```
貼進下面四行（`GH_TOKEN=` 後面換成第五步複製的 token，`BACKUP_BUCKET` 換成你的 bucket 名稱），按 Ctrl+O、Enter 存檔，再按 Ctrl+X 離開：
```
GH_TOKEN=github_pat_貼在這裡
GH_REPO=<你的帳號>/<同步用的私人 repo>
SYNC_ACCOUNT_NAME="MT5 舊模擬（測試）"
BACKUP_BUCKET=gs://tj-backup-你取的名字
```
