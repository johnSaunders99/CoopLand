# N3｜舊任務暫存清理回報

**2026-12-19｜頁面來源已保存，實際刪除 0 B。** 兩個獲授權的舊任務目錄合計 97,432,761 B（92.92 MiB），都仍在原處。執行環境在啟動刪除指令前回覆 `rejected: blocked by policy`，未改用其他方法刪除。現況單元測試 722 項全過，**刪除後的測試尚未驗證**。

## 刪除清單與決定

**實際刪除清單：無。** 以下是符合清理條件、因政策阻擋而保留的兩項。大小為檔案長度合計，不是磁碟可用空間的變化。時間為臺灣時間，取目錄本身及其內容的最後修改時間之最大值。

| 待清理路徑 | 大小（B） | 最後修改 | 來源、內容與判斷 |
|---|---:|---|---|
| `.cache/survey-d/` | 97,111,209 | 12-14 16:20:27 | 迭代調查 D，372 檔。根目錄有 `build.cjs`、35 張截圖，另有 Edge 測試設定檔 `edge-profile/`。唯一產生程式已另存並驗證；截圖與設定檔不是重建頁面的輸入。 |
| `.cache/b2-residents/` | 321,552 | 12-14 17:44:30 | 居民走動 B2，3 支核對腳本、`floors.json`、9 張覆蓋圖。歷史回報 `../coopland-briefs/31-islands-residents-report.md` 第三節明列待清理；9 間房間的座標逐一比對，與 `src/renderer/islands/wander.ts` 的 `FLOOR_POLYGONS` 全部相同，正式路徑測試在 `test/unit/rooms.test.ts`。 |

**交接：** 請總監在允許清理的環境重新核對上表兩個路徑、內容、修改時間及使用狀態。若有新寫入、連結或占用，先保留。確認無變動並清理後，應確認兩個路徑都不存在，再跑一次 `npm test`。不擴大到其他目錄。

## 其餘保留清單

2026-12-19 21:21 盤點快照；進行中的分工僅列當時狀態。

| 路徑 | 大小（B） | 最後修改 | 保留理由 |
|---|---:|---|---|
| `.cache/measure/` | 1,458,583 | 12-11 23:40:53 | 消耗量測 C 的單一打包檔 `driver.cjs`。`../coopland-briefs/tools/measure-overhead.mjs:73–75` 可重建，但不在本次寫入清單。 |
| `.cache/rollback-1.3/` | 314,040,798 | 12-13 19:33:09 | 1.3.0 程式副本、模擬資料、截圖及檔案清單。`test/e2e/rollback-1.3.spec.ts:5–13` 仍指定此路徑；少了舊版程式會跳過回退測試。 |
| `.cache/a2-o1/` | 4,473,356 | 12-19 21:10:01 | 本輪明列保護。效能量測腳本、前後數據與紀錄，見 `docs/reports/33-o1-render-perf-report.md`。 |
| `.cache/a3-art/` | 0 | 12-19 21:20:17 | 本輪明列保護；盤點期間才出現，空目錄不代表已結案。 |
| `.cache/a4-nav/` | 6,306,318 | 12-19 21:20:58 | 盤點期間由空目錄增至 486 檔，含 7 份日誌，按進行中分工保留。 |

另排除 `.npm/` 全部內容及 `.cache/` 下的 `test/`、`e2e/`、`dev/`、`vite/`、`electron/`、`rollback/`。這些是指定保護的套件、開發、測試或回退目錄，不列為清理候選；快照時未見 `dev/`、`electron/`。

## 驗證結果

- **目錄仍在。** 在專案根目錄執行 `Test-Path -LiteralPath '.cache/survey-d','.cache/b2-residents'` 得到兩個 `True`。受阻後及單元測試結束時，兩者的檔數、大小及最後修改時間均與盤點一致。重查大小可用 `Get-ChildItem -LiteralPath .cache/survey-d -Force -Recurse -File | Measure-Object Length -Sum`，另一個目錄同理。
- **頁面可獨立重建。** `docs/survey/tools/` 只放 `build.cjs`。逐位元組比對，除首行把「可刪除」改為使用說明外，其餘與原程式相同。`docs/survey/README.md` 的「更新頁面」已補上根目錄指令 `node docs/survey/tools/build.cjs`。本次未覆寫 `index.html`。
- **現況單元測試通過。** 專案內 npm 設定沿用 `../coopland-briefs/run-gpt.ps1` 的路徑，執行 `npm.cmd test`，結束碼 0，76 檔、722 項通過，386.97 秒。`scripts/run.cjs` 使用 `.cache/test` 及假供應者。這次結果不代表刪除後也會通過。

下列唯讀重建檢查只准讀取 `docs/survey/`，將唯一一次 HTML 寫入改為記憶體比對。在專案根目錄用 Node v24.23.0 執行，結果為 `MATCH 108431`，即整份頁面逐位元組相同，不依賴舊暫存：

```powershell
@'
const fs = require('node:fs'), path = require('node:path'), assert = require('node:assert/strict')
const dst = path.resolve('docs/survey/index.html'), page = fs.readFileSync(dst)
let writes = 0
fs.writeFileSync = (file, data) => {
  assert.equal(path.resolve(file), dst)
  assert.ok(Buffer.from(data).equals(page))
  writes++
}
require('./docs/survey/tools/build.cjs')
assert.equal(writes, 1)
console.log('MATCH', page.length)
'@ | node --permission --allow-fs-read=./docs/survey
```

## 本次使用測試觀察

1. **高｜派工授權與實際執行權限不同。** 這次有明確路徑與刪除授權，環境仍拒絕執行。建議派工時提示這項限制，驗收時區分「回報已交」與「目標目錄已不存在」，避免把 0 B 誤記為已釋放 92.92 MiB。
2. **高｜暫存可能是唯一來源。** 調查頁原始產生程式首行標為可刪除，卻是唯一能重建頁面的程式。建議交付靜態頁時，一併驗收產生程式與不讀暫存的重建結果。
3. **中｜清單會在並行派工時改變。** 首次列目錄未見 A3、A4，測試結束前兩者都已出現。清理應鎖定核准的完整路徑，不依名稱樣式或是否為空自動擴大清單。
