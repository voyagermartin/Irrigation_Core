# Irrigation_Core Project Handbook

> **當前版本**: `v1.7.2` ｜ **GAS 部署**: Release `@72` ｜ **最後更新**: 2026/12/25

## ① Vision & System Architecture
個人自動化資產與資金調度系統（Irrigation_Core）。透過「實體銀行 × 名目用途」二維矩陣控管高利活儲、資金流轉與信用卡撥款，並搭配解耦的聊天室式「每日速記」達成零摩擦力記帳。

* **數據層 (Database)**: Google Sheets（分頁 4~10，分頁 5 為全系統唯一主檔 SSoT）。
* **邏輯層 (Backend)**: Google Apps Script (`Code.gs`) — Web App API、動態空白列寫入、`onEdit` 跨表連動、規則解析引擎、年終封存。
* **表現層 (Frontend)**:
  * **GitHub Pages PWA 外殼 (`index.html`, `manifest.json`, `sw.js`)**：離線快取 App Shell、GAS 動態 API 直通放行、Android/iOS 智慧安裝指引、右上角懸浮設定鈕 ⚙️、`.claspignore` 隔離部署。
  * **GAS Web App (`form.html`)**：Mobile-First 精簡頂部 Logo 佈局、四大導航頁籤（預設首頁為 `⚡ 每日速記`）。
* **安全性 & DevOps**: `robots.txt` + `meta robots` 防爬；Local IDE + Git + Clasp ➔ GAS Cloud & GitHub Pages。

---

## ② Database Schema (Google Sheets)

| 分頁 | 工作表名稱 | 起始列 | 核心欄位與設計重點 |
| :---: | :--- | :---: | :--- |
| **4** | `4. 儲蓄與分配紀錄` | 第 2 列 | 日期(A)、銀行(B)、戶頭(C)、名目(D)、說明(E)、收(F)、支(G) |
| **5** | `5. 帳戶資產淨值表` | 第 5 列 | **全系統主檔 (SSoT)**：銀行(A)、帳戶(B)、名目(C)、基準金額(D)、即時餘額(E，`SUMIFS`) |
| **6** | `6. 銀行活儲水位與條件` | 第 2 列 | 銀行(A)、帳戶(B)、累計總額(C)、計息上限(D)、滿額狀態(E，`>=100%` 紅字警示)、條件(F) |
| **7** | `7. 信用卡消費明細` | 第 2 列 | 核對Checkbox(A)、日期(B)、發卡行(C)、卡片(D)、項目(E)、通道(F)、金額(G)、撥款狀態(H)、調度日(I)、週期(J)、扣款名目(K)、備註(L)；M1/N1 待撥總額看板 |
| **8** | `8. 信用卡卡片主檔` | 第 2 列 | 發卡行(A)、暱稱(B)、末四碼(C)、辨識全名(D)、結帳日(E)、繳款日(F)、扣繳行(G)、扣繳帳戶(H，`onEdit`連動)、狀態(I)、備註(J) |
| **9** | `9. 每日消費流水` | 第 2 列 | **與分頁 5 解耦之日常速記**：消費日期(A)、項目(B)、實付金額(C)、類型(D：`支出`/`沖銷收回`)、原始速記字串(E) |
| **10** | `10. 待收款追蹤表` | 第 2 列 | **借款與代墊追蹤 (AR)**：發生日期(A)、債務對象(B)、款項事由(C)、應收總額(D)、已收金額(E)、回補目標(F：`銀行\|戶頭\|名目`)、狀態(G：`待收款`/`已結清`) |

> [!NOTE]
> 分頁 4/7/8 資料驗證全面採開口式動態範圍（如 `$A$5:$A`），由 `onEdit` 與分頁 5 即時同步；所有寫入皆動態定位首個真正空白列，禁止 `appendRow` 跳寫。

---

## ③ Backend API & Function Library (`Code.gs`)

* **主入口與一般帳務**
  * `doGet(e)`: 渲染 `form.html`（亦支援 `?action=diagnose` / `fixSheet4` 診斷）。
  * `getAccountOptions()`: 讀取分頁 5/7/8，回傳帳戶餘額、總資產淨值、卡片與下拉選單。
  * `recordTransaction(payload)`: 寫入分頁 4（單筆／資金平移雙筆拆解），採 `getNextEmptyRecordRow` 精準定位。
  * `getRecentTransactions(limit)`: 倒序讀取分頁 4 最新 N 筆一般交易（預設 50 筆）。
  * `searchGeneralTransactions(keyword, maxResults)`: 一般流水帳全表關鍵字檢索 API；無關鍵字時走 `getRecentTransactions(50)` 零延遲路徑，有關鍵字時以 `getDataRange().getValues()` 掃描分頁 4 第 2 列起全部有效紀錄，針對日期(A)、銀行(B)、戶頭(C)、名目(D)、說明(E) 進行不分大小寫模糊比對，依日期降冪回傳（上限 200 筆）並附帶命中筆數與累計總收入／總支出摘要（皆回傳真實 `rowIndex`）。
  * `updateGeneralTransaction(rowIndex, payload)` / `deleteGeneralTransaction(rowIndex)`: 驗證 `rowIndex >= 2` 後更新分頁 4 A~G 欄（日期、銀行、戶頭、名目、說明、收/支）或刪除該列，供手機端直接修正／刪除流水帳。
* **信用卡模組**
  * `getCreditCardDropdownOptions()`: 即時讀取分頁 7 `E2`（消費項目）與 `F2`（支付通道）之資料驗證清單（支援 `VALUE_IN_LIST` 與 `VALUE_IN_RANGE`），供 `getAccountOptions()` 與前端表單 100% 動態同步，不寫死任何預設項目。
  * `recordCreditCardTransaction(payload)`: 寫入分頁 7 刷卡明細（預設名目「日常開銷」、狀態「待撥款」）。
  * `getCreditCardTransactions(limit, statusFilter)`: 回傳最新明細（含 `rowIndex`）、全表待撥總額與各名目統計 `pendingByPurpose`。
  * `batchUpdateCreditCardTransfer(rowIndices, transferDate)`: 依列號陣列批次更新 H 欄為「已撥款」並填入 I 欄調度日。
  * `updateCreditCardTransaction(rowIndex, payload)` / `deleteCreditCardTransaction(rowIndex)`: 驗證 `rowIndex >= 2` 後更新分頁 7 B~L 欄（保留 A 欄 Checkbox，支援修正日期、金額、銀行/卡片、消費項目、支付通道、扣款名目、撥款狀態/調度日與備註）或刪除該列。
  * `batchMarkAsTransferred(targetBank, transferDate)`: 批次將指定銀行已核對項目更新為已撥款。
* **每日速記模組（分頁 9）**
  * `setupDailyLogSheet()`: 初始化分頁 9 表頭與格式（API 亦自動透過 `ensureDailyLogSheet_` 防呆建立）。
  * `parseAndSaveQuickLog(rawText, targetDate)`: 單行／多行解析寫入（日期跨年進退位、`B/L/D` 三餐翻譯、`+` 加總、`/` 分帳取實付、「收到」沖銷收回），直接回傳含真實 `rowIndex` 之 `addedItems` 供前端樂觀更新。
  * `getMonthlyDailyLogs(cycleYearMonth)`: 採 `getDataRange().getValues()` 高速讀取，合併分頁 9 與分頁 7 同週期（`MM/06 ~ 次月/05`）資料，動態組裝信用卡狀態字串（`-` 待撥／`-存` 已撥）。
  * `updateQuickLogRow(rowIndex, newRawText, newDate)` / `deleteQuickLogRow(rowIndex)`: 驗證 `rowIndex >= 2` 後重新解析覆寫 A~E 欄或刪除該列。
* **待收款專區模組（分頁 10）**
  * `setupReceivablesSheet()`: 初始化分頁 10 表頭與欄寬（API 亦透過 `ensureReceivablesSheet_` 自動防呆建立）。
  * `getReceivables()`: 讀取分頁 10 所有狀態為「待收款」之明細（含真實 `rowIndex`、剩餘未收金額 `D - E` 與解析後之預設回補水庫），並回傳待收總額與筆數。
  * `addReceivable(payload)`: 寫入分頁 10 建檔（狀態設為 `待收款`）；若 `deductNow` 為 `true`（預設勾選），同步於分頁 4 寫入對應支出紀錄（說明自動附帶 `[待收]` 標記），一次操作完成「扣款＋建檔」。
  * `settleReceivable(rowIndex, receivedAmount, targetBank, targetAccount, targetPurpose)`: 支援全額結清與部分還款；累加分頁 10 E 欄已收金額，達標即更新 G 欄為「已結清」，並自動於分頁 4 寫入收入紀錄（說明註明 `收回待收款：{對象}-{事由}`）回補指定水庫。
* **事件驅動與系統維運**
  * `onEdit(e)` / `refreshCardAccountDropdowns()`: 監聽分頁 5 與分頁 8 異動，即時刷新跨表選單驗證。
  * `archiveAndCompressYearly()`: 年終封存分頁 4 並將分頁 5 餘額固化至基準欄。
  * `diagnoseSystem()` / `fixRecordSheetRowPosition()` / `fixCreditCardSheetValidation()` / `fixCreditCardRecordsRowPosition()`: 系統健康診斷與落單列位／驗證修復工具。

---

## ④ Core Business Rules
1. **SSoT 與平帳原則**：分頁 5 為唯一帳戶真相源；歷史利息零頭不回溯，直接以流水帳平帳調整。
2. **資金平移與表單防呆**：平移拆為轉出（G 欄支）與轉入（F 欄收）雙筆；前端採 `novalidate` + JS 主動 Toast 驗證 + 單選項智慧預選。
3. **信用卡兩階段核銷與名目解耦**：「信用卡扣繳戶」為實體扣款戶而非支出名目；消費預設記入「日常開銷」（待撥款），對帳勾選後批次核銷為「已撥款」。
4. **餘額查詢雙視角**：`依實體帳戶` 提供三階篩選與動態篩選總餘額摘要列；`依名目用途` 由前端動態聚合跨行同名目資金，採無折疊直接展開卡片流並依總額降冪排序。
5. **每日速記解耦與 06~05 結算週期**：分頁 9 不扣減分頁 5 水庫餘額；採**每月 06 日 ～ 次月 05 日**結算（今日 `>=6` 屬當月週期、`<=5` 屬上月週期）；信用卡明細自分頁 7 即時合成（待撥 `-` / 已撥 `-存`）。
6. **樂觀更新與防誤觸長按**：速記送出 0ms 本地渲染上屏並背景補齊 `rowIndex`（搭配 `quickLogCache` 免重撈）；分頁 9 項目嚴禁單擊觸發，須**長按 500ms**（滑動 > 10px 取消）開啟 Bottom Sheet 修改或二次確認刪除，刪除時自動位移快取列號。
7. **待收款（Accounts Receivable）雙向連動**：分頁 10 獨立追蹤借款與代墊款項；建檔時可選擇同步自指定水庫扣款寫入分頁 4（標註 `[待收]`），收款時支援全額結清或部分還款並自動寫入分頁 4 收入回補原水庫（亦允許臨場改入其他戶頭）。
8. **下拉選單唯一真實來源原則**：分頁 7 的 **E 欄（消費項目）** 與 **F 欄（支付通道）** 以試算表內使用者自訂的資料驗證規則為唯一真實來源；嚴禁在 `Code.gs` 或 `form.html` 中寫死選項陣列，且所有初始化／刷新／修復函式均受 `ensureSheet7DropdownIfEmpty_` 保護（僅在 `getDataValidation() === null` 時才建立最簡初始規則，絕不覆蓋或清除既有清單）。

---

## ⑤ UI Structure (`form.html`)
頂部採左上角精簡 `32×32px` Logo（對稱右上角 ⚙️ 設定鈕）與四大放大導航頁籤：
* **`[⚡ 每日速記]`（預設首頁）**：頂部 `< YYYY年 MM月週期 >` 與本週期實付開銷 Badge ➔ 中間可捲動時間軸（自動捲底、當日小計、信用卡雙色狀態、長按 500ms 編輯彈窗）➔ 底部 Sticky Footer 輸入列（日期＋文字框＋Enter 送出）。
* **`[📝 新增記帳]`**：內建 `單筆記帳`、`資金平移`、`刷卡` 三子模式，支援三階連動選單與即時餘額 Badge。
* **`[💎 餘額查詢]`**：💎 總資產淨值卡片＋雙視角切換（`🏦 依實體帳戶` 含篩選總餘額摘要列 ／ `🎯 依名目用途` 跨行直接展開卡片流）。
* **`[📜 查詢紀錄]`**：次級切換 `一般流水帳`（預設最新 50 筆＋三階篩選、頂部全表關鍵字搜尋列與統計小卡、每筆卡片內建 `✏️ 編輯 / 刪除` Bottom Sheet 彈窗）、`💳 信用卡明細`（待撥總額、各名目 Chips 篩選、Checkbox 勾選與底部批次撥款列、每筆卡片內建 `✏️ 編輯 / 刪除` Bottom Sheet 彈窗）與 **`🤝 待收款專區`**（待收總額看板與筆數徽章、`+ 新增待收/代墊` 同步扣款建檔彈窗、每張卡片一鍵 `💰 確認收款` 結清並回補水庫）。

---

## ⑥ Release History & Roadmap

| 版本 | 日期 | 核心里程碑 |
| :--- | :---: | :--- |
| **v1.7.2** | 2026/12/25 | 「一般流水帳」與「信用卡明細」新增手機端修正／刪除功能：後端新增 `updateGeneralTransaction` / `deleteGeneralTransaction` / `updateCreditCardTransaction` / `deleteCreditCardTransaction` 並回傳 `rowIndex`；前端每筆卡片新增 `✏️ 編輯 / 刪除` Bottom Sheet 彈窗與自動同步餘額／待撥看板／速記快取。 |
| **v1.7.1** | 2026/12/17 | 確立分頁 7 E/F 欄「下拉選單唯一真實來源原則」：新增 `getCreditCardDropdownOptions()` 與 `ensureSheet7DropdownIfEmpty_` 防覆蓋保護，徹底移除前後端寫死選項，前端 100% 即時同步試算表自訂清單。 |
| **v1.7.0** | 2026/12/13 | 新增「💰 待收款專區（Accounts Receivable）」模組：分頁 10 自動建表、`getReceivables` / `addReceivable` / `settleReceivable` 全端整合、支援借款同步扣款建檔與部分／全額收款自動回補水庫。 |
| **v1.6.3** | 2026/12/13 | 「查詢紀錄 ➔ 一般流水帳」新增全表關鍵字搜尋（`searchGeneralTransactions` 全表模糊比對、日期降冪 200 筆上限、命中筆數與總收支統計小卡、一鍵清除自動恢復最新 50 筆）。 |
| **v1.6.2** | 2026/12/09 | 每日速記 0ms 樂觀更新、週期快取、`getDataRange` 加速、長按 500ms 修改／刪除彈窗、預設首頁改為每日速記、精簡左上 Logo 與右上 ⚙️ 設定鈕防重疊。 |
| **v1.6.1** | 2026/12/07 | 每日速記改採「每月 06 日 ～ 次月 05 日」結算週期、跨年日期行自動進退位與預設週期判斷。 |
| **v1.6.0** | 2026/12/07 | 新增獨立「⚡ 每日速記」模組（分頁 9、規則解析引擎、分頁 7 刷卡狀態動態同步、聊天室式介面）。 |
| **v1.5.3~4** | 2026/11~12 | 餘額查詢新增「依名目用途」跨行展開視角，以及「依實體帳戶」篩選動態總餘額摘要列。 |
| **v1.5.2** | 2026/11/18 | 完整 PWA 架構上線（Manifest、Service Worker 快取 App Shell、Android/iOS 安裝引導、`.claspignore`）。 |
| **v1.5.1** | 2026/11/01 | 一般交易改採首個空白列定位、表單主動 Toast 驗證、智慧單選預填與系統診斷修復 API。 |
| **v1.5.0** | 2026/11/01 | 信用卡全端模組上線（分頁 7/8、刷卡記帳、各名目待撥 Chips 看板、勾選批次核銷撥款）。 |
| **v1.0~1.4** | 2026/07~11 | 雙維架構奠基、餘額查詢、年終封存壓縮、分頁 6 高利活儲水位獨立、交易紀錄卡片流。 |

* **Next Sprint 待評估項目**：
  * [ ] Web App 端「活儲水位監控看板」（連動分頁 6，視覺化監控高利活儲上限與滿額警示）。
  * [ ] 信用卡「結帳週期與繳款提醒」動態推播／排程通知。
  * [ ] 「依名目用途」卡片點擊快速帶入資金平移調度。
