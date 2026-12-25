/**
 * Irrigation_Core Backend Script
 * Google Apps Script Web App Core Logic
 */

// 試算表分頁名稱定義
const SHEET_NAMES = {
  RECORD: '4. 儲蓄與分配紀錄',
  ASSET: '5. 帳戶資產淨值表',
  SUMMARY: '6. 銀行活儲水位與條件',
  CC_RECORD: '7. 信用卡消費明細',
  CC_CARDS: '8. 信用卡卡片主檔',
  DAILY_LOG: '9. 每日消費流水',
  RECEIVABLES: '10. 待收款追蹤表'
};

/**
 * HTTP GET 請求入口，渲染 Web App 主頁面
 */
function doGet(e) {
  if (e && e.parameter && e.parameter.action) {
    let result = {};
    if (e.parameter.action === 'diagnose') {
      result = diagnoseSystem();
    } else if (e.parameter.action === 'fixSheet4') {
      result = fixRecordSheetRowPosition();
    }
    return ContentService.createTextOutput(JSON.stringify(result, null, 2))
      .setMimeType(ContentService.MimeType.JSON);
  }
  return HtmlService.createHtmlOutputFromFile('form')
    .setTitle('Irrigation_Core 資金調度系統')
    .addMetaTag('viewport', 'width=device-width, initial-scale=1.0')
    .setXFrameOptionsMode(HtmlService.XFrameOptionsMode.ALLOWALL);
}

/**
 * 取得試算表實例
 * 優先使用 getActiveSpreadsheet
 */
function getSpreadsheet() {
  return SpreadsheetApp.getActiveSpreadsheet();
}

/**
 * 讀取「5. 帳戶資產淨值表」A/B/C 欄 (從第 5 列開始)，封裝為下拉選單選項 JSON
 * @returns {Object} JSON 格式選單架構
 */
function getAccountOptions() {
  try {
    const ss = getSpreadsheet();
    const sheet = ss.getSheetByName(SHEET_NAMES.ASSET);
    if (!sheet) {
      throw new Error(`找不到分頁: ${SHEET_NAMES.ASSET}`);
    }

    const lastRow = sheet.getLastRow();
    if (lastRow < 5) {
      return { success: true, data: [], totalNetWorth: 0 };
    }

    // A欄:銀行, B欄:帳戶, C欄:身兼名目用途, D欄:基準金額, E欄:當前名目餘額 (從第 5 列開始)
    const rangeValues = sheet.getRange(5, 1, lastRow - 4, 5).getValues();

    const optionsMap = [];
    let totalNetWorth = 0;

    rangeValues.forEach(row => {
      const bank = String(row[0] || '').trim();
      const account = String(row[1] || '').trim();
      const purpose = String(row[2] || '').trim();
      const rawBalance = row[4];
      const balance = (typeof rawBalance === 'number' && !isNaN(rawBalance))
        ? rawBalance
        : (parseFloat(rawBalance) || 0);

      if (bank && account && purpose) {
        optionsMap.push({
          bank: bank,
          account: account,
          purpose: purpose,
          balance: balance
        });
        totalNetWorth += balance;
      }
    });

    // 讀取「8. 信用卡卡片主檔」，提取有效卡片清單（發卡銀行、卡片暱稱、末四碼、卡片辨識全名）
    const cardSheet = ss.getSheetByName(SHEET_NAMES.CC_CARDS);
    const creditCards = [];
    if (cardSheet) {
      const cardLastRow = cardSheet.getLastRow();
      if (cardLastRow >= 2) {
        const cardValues = cardSheet.getRange(2, 1, cardLastRow - 1, 10).getValues();
        cardValues.forEach(r => {
          const bank = String(r[0] || '').trim();
          const nick = String(r[1] || '').trim();
          const last4 = String(r[2] || '').trim();
          const fullName = String(r[3] || '').trim();
          const status = String(r[8] || '').trim();

          if (bank && status !== '已停用') {
            const displayName = fullName || (nick ? `${nick}${last4 ? ` (${last4})` : ''}` : bank);
            creditCards.push({
              bank: bank,
              nick: nick,
              last4: last4,
              fullName: displayName
            });
          }
        });
      }
    }

    // 提煉不重複的名目用途清單供信用卡扣款名目使用
    const purposeSet = new Set();
    optionsMap.forEach(item => {
      if (item.purpose) purposeSet.add(item.purpose);
    });
    const deductPurposes = Array.from(purposeSet);

    // 讀取「7. 信用卡消費明細」E 欄（消費項目）與 F 欄（支付通道）之即時資料驗證清單（唯一真實來源，絕不寫死）
    const ccDropdowns = getCreditCardDropdownOptions();
    const creditItems = ccDropdowns.success ? ccDropdowns.creditItems : [];
    const creditChannels = ccDropdowns.success ? ccDropdowns.creditChannels : [];

    return {
      success: true,
      data: optionsMap,
      totalNetWorth: totalNetWorth,
      creditCards: creditCards,
      deductPurposes: deductPurposes,
      creditItems: creditItems,
      creditChannels: creditChannels
    };
  } catch (error) {
    return {
      success: false,
      error: error.message || '讀取帳戶選單資料失敗'
    };
  }
}

/**
 * 動態讀取「7. 信用卡消費明細」E2（消費項目）與 F2（支付通道）的資料驗證清單
 * 支援 VALUE_IN_LIST 與 VALUE_IN_RANGE；嚴禁在程式碼中寫死任何預設項目陣列
 * @returns {Object} { success, creditItems, creditChannels }
 */
function getCreditCardDropdownOptions() {
  try {
    const ss = getSpreadsheet();
    if (!ss) throw new Error('無法取得試算表實例');
    const recordSheet = ss.getSheetByName(SHEET_NAMES.CC_RECORD);
    if (!recordSheet) {
      return { success: true, creditItems: [], creditChannels: [] };
    }

    function extractValidationOptions_(range) {
      if (!range) return [];
      try {
        const val = range.getDataValidation();
        if (!val) return [];
        const type = val.getCriteriaType();
        const vals = val.getCriteriaValues();
        if (type === SpreadsheetApp.DataValidationCriteria.VALUE_IN_LIST && vals && vals[0]) {
          return vals[0].map(v => String(v || '').trim()).filter(Boolean);
        } else if (type === SpreadsheetApp.DataValidationCriteria.VALUE_IN_RANGE && vals && vals[0]) {
          const rangeVals = vals[0].getValues();
          const flat = [];
          rangeVals.forEach(r => {
            r.forEach(cell => {
              const s = String(cell || '').trim();
              if (s) flat.push(s);
            });
          });
          return flat;
        }
      } catch (err) {
        Logger.log('extractValidationOptions_ 讀取異常: ' + err.message);
      }
      return [];
    }

    let creditItems = extractValidationOptions_(recordSheet.getRange('E2'));
    if (creditItems.length === 0) {
      creditItems = extractValidationOptions_(recordSheet.getRange('E3'));
    }

    let creditChannels = extractValidationOptions_(recordSheet.getRange('F2'));
    if (creditChannels.length === 0) {
      creditChannels = extractValidationOptions_(recordSheet.getRange('F3'));
    }

    return {
      success: true,
      creditItems: [...new Set(creditItems)],
      creditChannels: [...new Set(creditChannels)]
    };
  } catch (error) {
    Logger.log('getCreditCardDropdownOptions 失敗: ' + error.message);
    return {
      success: false,
      error: error.message || '讀取信用卡下拉選單失敗',
      creditItems: [],
      creditChannels: []
    };
  }
}

/**
 * 保護性輔助函式：僅在分頁 7 指定欄位（E 欄消費項目 / F 欄支付通道）
 * 完全沒有任何資料驗證規則（getDataValidation() === null）時，才建立最簡初始規則；
 * 若已存在規則，絕對禁止覆蓋或清除使用者的自訂清單。
 * @param {Sheet} recordSheet 分頁 7 工作表
 * @param {string} colLetter 'E' 或 'F'
 * @param {string} targetRangeA1 例如 'E2:E500'
 */
function ensureSheet7DropdownIfEmpty_(recordSheet, colLetter, targetRangeA1) {
  if (!recordSheet) return;
  const existingRule = recordSheet.getRange(`${colLetter}2`).getDataValidation();
  if (existingRule !== null) {
    Logger.log(`分頁 7 ${colLetter} 欄已存在資料驗證規則，保留使用者自訂清單（跳過寫入）。`);
    return;
  }
  const starterRule = SpreadsheetApp.newDataValidation()
    .requireValueInList(['其他'], true)
    .setAllowInvalid(true)
    .build();
  recordSheet.getRange(targetRangeA1).setDataValidation(starterRule);
}

/**
 * 寫入交易紀錄至「4. 儲蓄與分配紀錄」
 * @param {Object} payload 交易資料
 * @returns {Object} 執行結果
 */
function recordTransaction(payload) {
  try {
    const ss = getSpreadsheet();
    const sheet = ss.getSheetByName(SHEET_NAMES.RECORD);
    if (!sheet) {
      throw new Error(`找不到分頁: ${SHEET_NAMES.RECORD}`);
    }

    if (!payload || !payload.mode) {
      throw new Error('未提供有效的交易模式 (mode)');
    }

    const dateStr = payload.date || formatDate(new Date());

    // 取得寫入起始位置：從第 2 列起往下搜尋第一個「交易日期與實體銀行皆為空」的真正空白列
    // 杜絕因格式設定或開口驗證導致 getLastRow 誤判而跳寫至 500+ 列
    function getNextEmptyRecordRow(s) {
      let target = 2;
      const last = s.getLastRow();
      const rowsToCheck = Math.max(last, 2) - 1;

      if (rowsToCheck > 0) {
        const checkValues = s.getRange(2, 1, rowsToCheck, 2).getValues();
        let foundEmpty = false;
        for (let i = 0; i < checkValues.length; i++) {
          const d = checkValues[i][0];
          const b = checkValues[i][1];
          if ((d === '' || d === null || d === undefined) &&
              (b === '' || b === null || b === undefined)) {
            target = i + 2;
            foundEmpty = true;
            break;
          }
        }
        if (!foundEmpty) {
          target = rowsToCheck + 2;
        }
      }
      return target;
    }

    if (payload.mode === 'single') {
      // 單筆記帳
      const { bank, account, purpose, type, amount, description } = payload;

      if (!bank || !account || !purpose) {
        throw new Error('請選擇完整帳戶資訊（銀行/帳戶/名目）');
      }

      const numAmount = Number(amount);
      if (isNaN(numAmount) || numAmount <= 0) {
        throw new Error('請輸入大於 0 的有效金額');
      }

      const income = type === 'income' ? numAmount : '';
      const expense = type === 'expense' ? numAmount : '';

      const targetRow = getNextEmptyRecordRow(sheet);
      const maxRows = sheet.getMaxRows();
      if (targetRow > maxRows) {
        sheet.insertRowsAfter(maxRows, targetRow - maxRows);
      }

      const rowData = [
        dateStr,
        bank,
        account,
        purpose,
        description || '',
        income,
        expense
      ];

      sheet.getRange(targetRow, 1, 1, rowData.length).setValues([rowData]);

      // 確保格式正確
      sheet.getRange(targetRow, 1).setNumberFormat('yyyy/mm/dd').setHorizontalAlignment('center');
      if (income !== '') {
        sheet.getRange(targetRow, 6).setNumberFormat('#,##0');
      }
      if (expense !== '') {
        sheet.getRange(targetRow, 7).setNumberFormat('#,##0');
      }

      SpreadsheetApp.flush();

      return {
        success: true,
        message: '單筆記帳已成功寫入！'
      };

    } else if (payload.mode === 'transfer') {
      // 資金平移 (轉出 & 轉入)
      const {
        fromBank, fromAccount, fromPurpose,
        toBank, toAccount, toPurpose,
        amount, description
      } = payload;

      if (!fromBank || !fromAccount || !fromPurpose || !toBank || !toAccount || !toPurpose) {
        throw new Error('請選擇完整的轉出與轉入帳戶資訊');
      }

      const numAmount = Number(amount);
      if (isNaN(numAmount) || numAmount <= 0) {
        throw new Error('請輸入大於 0 的有效金額');
      }

      const baseDesc = description ? ` [${description}]` : '';

      const targetRow = getNextEmptyRecordRow(sheet);
      const maxRows = sheet.getMaxRows();
      if (targetRow + 1 > maxRows) {
        sheet.insertRowsAfter(maxRows, (targetRow + 1) - maxRows);
      }

      const rowsData = [
        [
          dateStr,
          fromBank,
          fromAccount,
          fromPurpose,
          `資金平移 ➔ 轉出至 ${toBank}-${toAccount}(${toPurpose})${baseDesc}`,
          '',
          numAmount
        ],
        [
          dateStr,
          toBank,
          toAccount,
          toPurpose,
          `資金平移 ⬅ 來自 ${fromBank}-${fromAccount}(${fromPurpose})${baseDesc}`,
          numAmount,
          ''
        ]
      ];

      sheet.getRange(targetRow, 1, 2, 7).setValues(rowsData);

      sheet.getRange(targetRow, 1, 2, 1).setNumberFormat('yyyy/mm/dd').setHorizontalAlignment('center');
      sheet.getRange(targetRow, 7).setNumberFormat('#,##0');
      sheet.getRange(targetRow + 1, 6).setNumberFormat('#,##0');

      SpreadsheetApp.flush();

      return {
        success: true,
        message: '資金平移兩筆紀錄已成功寫入！'
      };

    } else {
      throw new Error(`未知交易模式: ${payload.mode}`);
    }

  } catch (error) {
    Logger.log('recordTransaction 失敗: ' + error.message);
    return {
      success: false,
      error: error.message || '寫入交易資料失敗'
    };
  }
}

/**
 * 寫入信用卡刷卡交易紀錄至「7. 信用卡消費明細」
 * @param {Object} payload 信用卡交易資料
 * @returns {Object} 執行結果
 */
function recordCreditCardTransaction(payload) {
  try {
    const ss = getSpreadsheet();
    const sheet = ss.getSheetByName(SHEET_NAMES.CC_RECORD);
    if (!sheet) {
      throw new Error(`找不到分頁: ${SHEET_NAMES.CC_RECORD}`);
    }

    if (!payload) {
      throw new Error('未提供交易資料');
    }

    const date = payload.date; // YYYY/MM/DD or YYYY-MM-DD
    const bank = String(payload.bank || '').trim();
    const card = String(payload.card || '').trim();
    const item = String(payload.item || '').trim();
    const channel = String(payload.channel || '').trim();
    const amount = parseFloat(payload.amount);
    let purpose = String(payload.purpose || '').trim();
    // 信用卡消費為實質支出，若為空或為「信用卡扣繳戶」，預設校正為「日常開銷」
    if (!purpose || purpose === '信用卡扣繳戶') {
      purpose = '日常開銷';
    }
    const note = String(payload.note || '').trim();

    if (!date) throw new Error('請選擇消費日期');
    if (!bank) throw new Error('請選擇發卡銀行');
    if (!card) throw new Error('請選擇卡片');
    if (!item) throw new Error('請選擇消費項目');
    if (!channel) throw new Error('請選擇支付通道');
    if (isNaN(amount) || amount <= 0) throw new Error('請輸入有效的消費金額（需大於 0）');

    // 格式化日期為 YYYY/MM/DD
    const formattedDate = date.replace(/-/g, '/');

    // 計算帳單週期 (若有傳入則使用，否則依據消費日期預設為 YYYY-MM)
    const billCycle = payload.billCycle || formattedDate.substring(0, 7).replace('/', '-');

    // 取得寫入位置：從第 2 列起往下搜尋第一個「消費日期與發卡銀行皆為空」的真正空白列
    // 避免因 A 欄 Checkbox 或預設驗證導致 getLastRow 誤判為 500+ 列
    let targetRow = 2;
    const maxRows = sheet.getMaxRows();
    const lastRow = sheet.getLastRow();
    const rowsToCheck = Math.max(lastRow, 2) - 1;

    if (rowsToCheck > 0) {
      const checkValues = sheet.getRange(2, 2, rowsToCheck, 2).getValues();
      let foundEmpty = false;
      for (let i = 0; i < checkValues.length; i++) {
        const d = checkValues[i][0];
        const b = checkValues[i][1];
        if ((d === '' || d === null || d === undefined) &&
            (b === '' || b === null || b === undefined)) {
          targetRow = i + 2;
          foundEmpty = true;
          break;
        }
      }
      if (!foundEmpty) {
        targetRow = rowsToCheck + 2;
      }
    }

    if (targetRow > maxRows) {
      sheet.insertRowsAfter(maxRows, targetRow - maxRows);
    }

    // 12 欄結構定義：
    // A: 帳單核對 (FALSE)
    // B: 消費日期
    // C: 發卡銀行
    // D: 卡片
    // E: 消費項目
    // F: 支付通道
    // G: 消費金額
    // H: 撥款狀態 ('待撥款')
    // I: 撥款調度日期 ('')
    // J: 帳單週期 (billCycle)
    // K: 對應扣款名目 (purpose)
    // L: 備註 (note)
    const rowData = [
      false,         // A: 帳單核對
      formattedDate, // B: 消費日期
      bank,          // C: 發卡銀行
      card,          // D: 卡片
      item,          // E: 消費項目
      channel,       // F: 支付通道
      amount,        // G: 消費金額
      '待撥款',      // H: 撥款狀態
      '',            // I: 撥款調度日期
      billCycle,     // J: 帳單週期
      purpose,       // K: 對應扣款名目
      note           // L: 備註
    ];

    sheet.getRange(targetRow, 1, 1, rowData.length).setValues([rowData]);

    // 確保 A 欄配置原生 Checkbox 資料驗證
    const checkboxRule = SpreadsheetApp.newDataValidation()
      .requireCheckbox()
      .build();
    sheet.getRange(targetRow, 1).setDataValidation(checkboxRule).setHorizontalAlignment('center');

    // 確保 B 欄日期清除舊資料驗證（避免歷史發卡銀行範圍驗證殘留），並設定格式
    sheet.getRange(targetRow, 2).clearDataValidations();
    sheet.getRange(targetRow, 2).setNumberFormat('yyyy/mm/dd').setHorizontalAlignment('center');
    sheet.getRange(targetRow, 7).clearDataValidations();
    sheet.getRange(targetRow, 7).setNumberFormat('#,##0');
    sheet.getRange(targetRow, 8).setHorizontalAlignment('center');

    SpreadsheetApp.flush();

    return {
      success: true,
      message: `刷卡紀錄已成功寫入！金額：$${amount.toLocaleString()}（${card} - ${item}）`
    };
  } catch (error) {
    Logger.log('recordCreditCardTransaction 失敗: ' + error.message);
    return {
      success: false,
      error: error.message || '刷卡紀錄寫入失敗'
    };
  }
}

/**
 * 讀取「4. 儲蓄與分配紀錄」工作表最後 N 筆資料（預設 25 筆），依時間倒序傳回 JSON 陣列
 * @param {number} [limit=25] 讀取筆數上限
 * @returns {Object} 包含交易紀錄陣列之 JSON 物件
 */
function getRecentTransactions(limit) {
  try {
    const ss = getSpreadsheet();
    const sheet = ss.getSheetByName(SHEET_NAMES.RECORD);
    if (!sheet) {
      throw new Error(`找不到分頁: ${SHEET_NAMES.RECORD}`);
    }

    const lastRow = sheet.getLastRow();
    // 分頁第 1 列為標題列，資料從第 2 列開始
    if (lastRow <= 1) {
      return { success: true, data: [] };
    }

    const maxCount = (typeof limit === 'number' && limit > 0) ? Math.floor(limit) : 25;
    const totalDataRows = lastRow - 1;
    const fetchCount = Math.min(maxCount, totalDataRows);
    const startRow = lastRow - fetchCount + 1;

    // A: 交易日期, B: 實體銀行, C: 實體戶頭, D: 名目帳戶, E: 交易項目說明, F: 收 (+), G: 支 (-)
    const values = sheet.getRange(startRow, 1, fetchCount, 7).getValues();

    const transactions = [];

    // 依時間倒序（最新記錄排在最前）
    for (let i = values.length - 1; i >= 0; i--) {
      const row = values[i];
      const rawDate = row[0];
      let formattedDate = '';
      if (rawDate instanceof Date) {
        formattedDate = formatDate(rawDate);
      } else if (rawDate) {
        formattedDate = String(rawDate).trim();
      }

      const bank = String(row[1] || '').trim();
      const account = String(row[2] || '').trim();
      const purpose = String(row[3] || '').trim();
      const description = String(row[4] || '').trim();

      const rawIncome = row[5];
      const rawExpense = row[6];

      const hasIncome = rawIncome !== '' && rawIncome !== null && !isNaN(Number(rawIncome)) && Number(rawIncome) > 0;
      const hasExpense = rawExpense !== '' && rawExpense !== null && !isNaN(Number(rawExpense)) && Number(rawExpense) > 0;

      let type = 'expense';
      let amount = 0;

      if (hasIncome) {
        type = 'income';
        amount = Number(rawIncome);
      } else if (hasExpense) {
        type = 'expense';
        amount = Number(rawExpense);
      } else {
        const incVal = Number(rawIncome) || 0;
        const expVal = Number(rawExpense) || 0;
        if (incVal > expVal) {
          type = 'income';
          amount = incVal;
        } else {
          type = 'expense';
          amount = expVal;
        }
      }

      // 略過真正全空白列，避免下方落單空白列干擾
      if (!formattedDate && !bank && amount === 0) {
        continue;
      }

      transactions.push({
        rowIndex: startRow + i,
        date: formattedDate,
        bank: bank,
        account: account,
        purpose: purpose,
        description: description,
        type: type,
        amount: amount,
        income: hasIncome ? Number(rawIncome) : null,
        expense: hasExpense ? Number(rawExpense) : null
      });
    }

    return {
      success: true,
      data: transactions
    };
  } catch (error) {
    return {
      success: false,
      error: error.message || '讀取交易紀錄失敗'
    };
  }
}

/**
 * 全表關鍵字檢索「4. 儲蓄與分配紀錄」
 * - 無關鍵字時：維持預設行為，快速回傳最新 50 筆紀錄（零額外延遲）
 * - 有關鍵字時：以 getDataRange().getValues() 讀取第 2 列起全部有效資料，
 *   針對說明/備註(E)、名目帳戶(D)、實體銀行(B)、實體戶頭(C)、日期字串(A)進行不分大小寫模糊比對，
 *   依日期由新到舊降冪排序回傳（上限 200 筆），並附帶全表命中筆數與累計總收入/總支出統計。
 * @param {string} [keyword=''] 搜尋關鍵字
 * @param {number} [maxResults=200] 回傳筆數上限（預設 200）
 * @returns {Object} 搜尋結果與統計摘要 JSON
 */
function searchGeneralTransactions(keyword, maxResults) {
  try {
    const kw = String(keyword || '').trim();

    // 無關鍵字時，直接走既有高速路徑回傳最新 50 筆
    if (!kw) {
      const recentRes = getRecentTransactions(50);
      if (!recentRes.success) {
        return recentRes;
      }
      return {
        success: true,
        isSearch: false,
        keyword: '',
        data: recentRes.data || [],
        totalMatches: (recentRes.data || []).length,
        returnedCount: (recentRes.data || []).length,
        truncated: false,
        totalIncome: 0,
        totalExpense: 0
      };
    }

    const ss = getSpreadsheet();
    const sheet = ss.getSheetByName(SHEET_NAMES.RECORD);
    if (!sheet) {
      throw new Error(`找不到分頁: ${SHEET_NAMES.RECORD}`);
    }

    const lastRow = sheet.getLastRow();
    if (lastRow <= 1) {
      return {
        success: true,
        isSearch: true,
        keyword: kw,
        data: [],
        totalMatches: 0,
        returnedCount: 0,
        truncated: false,
        totalIncome: 0,
        totalExpense: 0
      };
    }

    const allValues = sheet.getDataRange().getValues();
    const lowerKw = kw.toLowerCase();
    const limit = (typeof maxResults === 'number' && maxResults > 0) ? Math.floor(maxResults) : 200;

    const matched = [];
    let totalIncome = 0;
    let totalExpense = 0;

    // 第 1 列 (index 0) 為標題列，有效資料從第 2 列 (index 1) 開始
    for (let i = 1; i < allValues.length; i++) {
      const row = allValues[i];
      const rawDate = row[0];
      let formattedDate = '';
      let sortTime = 0;

      if (rawDate instanceof Date) {
        formattedDate = formatDate(rawDate);
        sortTime = rawDate.getTime();
      } else if (rawDate) {
        formattedDate = String(rawDate).trim();
        const parsed = Date.parse(formattedDate.replace(/\//g, '-'));
        if (!isNaN(parsed)) {
          sortTime = parsed;
        }
      }

      const bank = String(row[1] || '').trim();
      const account = String(row[2] || '').trim();
      const purpose = String(row[3] || '').trim();
      const description = String(row[4] || '').trim();

      const rawIncome = row[5];
      const rawExpense = row[6];

      const hasIncome = rawIncome !== '' && rawIncome !== null && !isNaN(Number(rawIncome)) && Number(rawIncome) > 0;
      const hasExpense = rawExpense !== '' && rawExpense !== null && !isNaN(Number(rawExpense)) && Number(rawExpense) > 0;

      let type = 'expense';
      let amount = 0;

      if (hasIncome) {
        type = 'income';
        amount = Number(rawIncome);
      } else if (hasExpense) {
        type = 'expense';
        amount = Number(rawExpense);
      } else {
        const incVal = Number(rawIncome) || 0;
        const expVal = Number(rawExpense) || 0;
        if (incVal > expVal) {
          type = 'income';
          amount = incVal;
        } else {
          type = 'expense';
          amount = expVal;
        }
      }

      // 略過全空白列
      if (!formattedDate && !bank && amount === 0) {
        continue;
      }

      // 不分大小寫模糊比對：說明(E)、名目(D)、銀行(B)、戶頭(C)、日期(A)
      const dateDash = formattedDate.replace(/\//g, '-');
      const isMatch =
        description.toLowerCase().includes(lowerKw) ||
        purpose.toLowerCase().includes(lowerKw) ||
        bank.toLowerCase().includes(lowerKw) ||
        account.toLowerCase().includes(lowerKw) ||
        formattedDate.toLowerCase().includes(lowerKw) ||
        dateDash.toLowerCase().includes(lowerKw);

      if (!isMatch) {
        continue;
      }

      if (type === 'income') {
        totalIncome += amount;
      } else {
        totalExpense += amount;
      }

      matched.push({
        date: formattedDate,
        bank: bank,
        account: account,
        purpose: purpose,
        description: description,
        type: type,
        amount: amount,
        income: hasIncome ? Number(rawIncome) : null,
        expense: hasExpense ? Number(rawExpense) : null,
        _sortTime: sortTime,
        _rowIndex: i + 1
      });
    }

    // 依日期由新到舊（降冪）排序，同日則以較新寫入之列號優先
    matched.sort((a, b) => {
      if (b._sortTime !== a._sortTime) {
        return b._sortTime - a._sortTime;
      }
      return b._rowIndex - a._rowIndex;
    });

    const totalMatches = matched.length;
    const truncated = totalMatches > limit;
    const resultData = matched.slice(0, limit).map(item => ({
      rowIndex: item._rowIndex,
      date: item.date,
      bank: item.bank,
      account: item.account,
      purpose: item.purpose,
      description: item.description,
      type: item.type,
      amount: item.amount,
      income: item.income,
      expense: item.expense
    }));

    return {
      success: true,
      isSearch: true,
      keyword: kw,
      data: resultData,
      totalMatches: totalMatches,
      returnedCount: resultData.length,
      truncated: truncated,
      totalIncome: totalIncome,
      totalExpense: totalExpense
    };
  } catch (error) {
    Logger.log('searchGeneralTransactions 失敗: ' + error.message);
    return {
      success: false,
      error: error.message || '搜尋交易紀錄失敗'
    };
  }
}

/**
 * 更新「4. 儲蓄與分配紀錄」指定列之一般交易紀錄
 * @param {number} rowIndex 試算表實際列號 (>= 2)
 * @param {Object} payload 更新後之交易資料 { date, bank, account, purpose, type, amount, description }
 * @returns {Object} 執行結果
 */
function updateGeneralTransaction(rowIndex, payload) {
  try {
    const idx = parseInt(rowIndex, 10);
    if (isNaN(idx) || idx < 2) {
      return { success: false, error: '無效的列號（必須 >= 2）' };
    }

    const ss = getSpreadsheet();
    if (!ss) throw new Error('無法取得試算表實例');
    const sheet = ss.getSheetByName(SHEET_NAMES.RECORD);
    if (!sheet) throw new Error(`找不到分頁: ${SHEET_NAMES.RECORD}`);

    if (idx > sheet.getLastRow()) {
      return { success: false, error: `找不到第 ${idx} 列資料，請重新整理後再試` };
    }

    if (!payload) {
      return { success: false, error: '未提供更新資料' };
    }

    const rawDate = String(payload.date || '').trim();
    const bank = String(payload.bank || '').trim();
    const account = String(payload.account || '').trim();
    const purpose = String(payload.purpose || '').trim();
    const type = payload.type === 'income' ? 'income' : 'expense';
    const numAmount = Number(payload.amount);
    const description = String(payload.description || '').trim();

    if (!rawDate) return { success: false, error: '請選擇交易日期' };
    if (!bank || !account || !purpose) return { success: false, error: '請選擇完整帳戶資訊（銀行/帳戶/名目）' };
    if (isNaN(numAmount) || numAmount <= 0) return { success: false, error: '請輸入大於 0 的有效金額' };

    const formattedDate = rawDate.replace(/-/g, '/');
    const income = type === 'income' ? numAmount : '';
    const expense = type === 'expense' ? numAmount : '';

    sheet.getRange(idx, 1, 1, 7).setValues([[
      formattedDate,
      bank,
      account,
      purpose,
      description,
      income,
      expense
    ]]);
    sheet.getRange(idx, 1).setNumberFormat('yyyy/mm/dd').setHorizontalAlignment('center');
    sheet.getRange(idx, 6, 1, 2).setNumberFormat('#,##0');

    SpreadsheetApp.flush();

    return {
      success: true,
      updatedRowIndex: idx,
      message: '一般流水帳已成功更新！'
    };
  } catch (error) {
    Logger.log('updateGeneralTransaction 失敗: ' + error.message);
    return {
      success: false,
      error: error.message || '更新一般流水帳失敗'
    };
  }
}

/**
 * 刪除「4. 儲蓄與分配紀錄」指定列
 * @param {number} rowIndex 試算表實際列號 (>= 2)
 * @returns {Object} 執行結果
 */
function deleteGeneralTransaction(rowIndex) {
  try {
    const idx = parseInt(rowIndex, 10);
    if (isNaN(idx) || idx < 2) {
      return { success: false, error: '無效的列號（必須 >= 2）' };
    }

    const ss = getSpreadsheet();
    if (!ss) throw new Error('無法取得試算表實例');
    const sheet = ss.getSheetByName(SHEET_NAMES.RECORD);
    if (!sheet) throw new Error(`找不到分頁: ${SHEET_NAMES.RECORD}`);

    if (idx > sheet.getLastRow()) {
      return { success: false, error: `找不到第 ${idx} 列資料，請重新整理後再試` };
    }

    sheet.deleteRow(idx);
    SpreadsheetApp.flush();

    return {
      success: true,
      deletedRowIndex: idx,
      message: '已刪除該筆一般流水帳！'
    };
  } catch (error) {
    Logger.log('deleteGeneralTransaction 失敗: ' + error.message);
    return {
      success: false,
      error: error.message || '刪除一般流水帳失敗'
    };
  }
}

/**
 * 讀取「7. 信用卡消費明細」最新 N 筆資料（預設 30 筆），依時間倒序傳回 JSON 陣列與待撥款總額
 * @param {number} [limit=30] 讀取筆數上限
 * @param {string} [statusFilter=''] 撥款狀態篩選 ('待撥款' | '已撥款' | '')
 * @returns {Object} 包含信用卡交易陣列與待撥款總額之 JSON 物件
 */
function getCreditCardTransactions(limit, statusFilter) {
  try {
    const ss = getSpreadsheet();
    const sheet = ss.getSheetByName(SHEET_NAMES.CC_RECORD);
    if (!sheet) {
      throw new Error(`找不到分頁: ${SHEET_NAMES.CC_RECORD}`);
    }

    const lastRow = sheet.getLastRow();
    if (lastRow <= 1) {
      return {
        success: true,
        pendingAmount: 0,
        data: []
      };
    }

    const totalDataRows = lastRow - 1;
    // 讀取 A 到 L (12 欄)
    const allValues = sheet.getRange(2, 1, totalDataRows, 12).getValues();

    let pendingAmount = 0;
    const pendingByPurpose = {};
    const collected = [];

    // 計算待撥款總額與各名目待撥統計，並倒序收集符合條件的資料
    for (let i = allValues.length - 1; i >= 0; i--) {
      const row = allValues[i];
      const actualRowIndex = i + 2; // 試算表實際列號
      const isChecked = Boolean(row[0]);
      const rawDate = row[1];
      let formattedDate = '';
      if (rawDate instanceof Date) {
        formattedDate = formatDate(rawDate);
      } else if (rawDate) {
        formattedDate = String(rawDate).trim();
      }

      const bank = String(row[2] || '').trim();
      const card = String(row[3] || '').trim();
      const item = String(row[4] || '').trim();
      const channel = String(row[5] || '').trim();
      const amount = Number(row[6]) || 0;
      const status = String(row[7] || '').trim() || '待撥款';
      const transferDate = row[8] instanceof Date ? formatDate(row[8]) : String(row[8] || '').trim();
      const billCycle = String(row[9] || '').trim();
      const rawPurpose = String(row[10] || '').trim();
      // 信用卡消費為實質支出，若為空或誤記為「信用卡扣繳戶」，自動校正為「日常開銷」
      const purpose = (!rawPurpose || rawPurpose === '信用卡扣繳戶') ? '日常開銷' : rawPurpose;
      const note = String(row[11] || '').trim();

      // 累計待撥款總額與各名目待撥統計
      if (status === '待撥款') {
        pendingAmount += amount;
        pendingByPurpose[purpose] = (pendingByPurpose[purpose] || 0) + amount;
      }

      // 排除全空白列
      if (!bank && !card && !amount) {
        continue;
      }

      // 撥款狀態篩選
      if (statusFilter && status !== statusFilter) {
        continue;
      }

      collected.push({
        rowIndex: actualRowIndex,
        checked: isChecked,
        date: formattedDate,
        bank: bank,
        card: card,
        item: item,
        channel: channel,
        amount: amount,
        status: status,
        transferDate: transferDate,
        billCycle: billCycle,
        purpose: purpose,
        note: note
      });
    }

    const maxCount = (typeof limit === 'number' && limit > 0) ? Math.floor(limit) : 30;
    const data = collected.slice(0, maxCount);

    return {
      success: true,
      pendingAmount: pendingAmount,
      totalPending: pendingAmount,
      pendingByPurpose: pendingByPurpose,
      data: data,
      transactions: data
    };
  } catch (error) {
    Logger.log('getCreditCardTransactions 失敗: ' + error.message);
    return {
      success: false,
      error: error.message || '讀取信用卡消費紀錄失敗',
      pendingAmount: 0,
      totalPending: 0,
      pendingByPurpose: {},
      data: [],
      transactions: []
    };
  }
}

/**
 * 批次更新指定列號之信用卡消費明細為「已撥款」並寫入調度日期
 * @param {number[]} rowIndices 試算表列號陣列
 * @param {string} [transferDate] 撥款調度日期（格式 YYYY/MM/DD 或 YYYY-MM-DD，預設今日）
 * @returns {Object} 執行結果
 */
function batchUpdateCreditCardTransfer(rowIndices, transferDate) {
  try {
    const ss = getSpreadsheet();
    if (!ss) throw new Error('無法取得試算表實例');
    const sheet = ss.getSheetByName(SHEET_NAMES.CC_RECORD);
    if (!sheet) throw new Error(`找不到分頁: ${SHEET_NAMES.CC_RECORD}`);

    if (!rowIndices || !Array.isArray(rowIndices) || rowIndices.length === 0) {
      throw new Error('未提供欲標記為已撥款的紀錄列號');
    }

    const maxRows = sheet.getMaxRows();
    const validRows = rowIndices
      .map(r => Number(r))
      .filter(r => !isNaN(r) && r >= 2 && r <= maxRows);

    if (validRows.length === 0) {
      throw new Error('所提供的列號皆無效');
    }

    const dateStr = transferDate ? transferDate.replace(/-/g, '/') : formatDate(new Date());

    let updatedCount = 0;
    validRows.forEach(row => {
      // H 欄 (第 8 欄): 撥款狀態 ➔ 已撥款
      sheet.getRange(row, 8).setValue('已撥款');
      // I 欄 (第 9 欄): 撥款調度日期 ➔ dateStr
      sheet.getRange(row, 9).setValue(dateStr);
      sheet.getRange(row, 9).setNumberFormat('yyyy/mm/dd').setHorizontalAlignment('center');
      updatedCount++;
    });

    SpreadsheetApp.flush();

    return {
      success: true,
      updatedCount: updatedCount,
      message: `已成功將 ${updatedCount} 筆消費標記為已撥款！`
    };
  } catch (error) {
    Logger.log('batchUpdateCreditCardTransfer 失敗: ' + error.message);
    return {
      success: false,
      error: error.message || '批次撥款更新失敗'
    };
  }
}

/**
 * 更新「7. 信用卡消費明細」指定列之消費紀錄
 * @param {number} rowIndex 試算表實際列號 (>= 2)
 * @param {Object} payload 更新資料 { date, bank, card, item, channel, amount, purpose, status, transferDate, note }
 * @returns {Object} 執行結果
 */
function updateCreditCardTransaction(rowIndex, payload) {
  try {
    const idx = parseInt(rowIndex, 10);
    if (isNaN(idx) || idx < 2) {
      return { success: false, error: '無效的列號（必須 >= 2）' };
    }

    const ss = getSpreadsheet();
    if (!ss) throw new Error('無法取得試算表實例');
    const sheet = ss.getSheetByName(SHEET_NAMES.CC_RECORD);
    if (!sheet) throw new Error(`找不到分頁: ${SHEET_NAMES.CC_RECORD}`);

    if (idx > sheet.getLastRow()) {
      return { success: false, error: `找不到第 ${idx} 列資料，請重新整理後再試` };
    }

    if (!payload) {
      return { success: false, error: '未提供更新資料' };
    }

    const existingRow = sheet.getRange(idx, 1, 1, 12).getValues()[0];
    const existingStatus = String(existingRow[7] || '').trim() || '待撥款';
    const existingTransferDate = existingRow[8] instanceof Date
      ? formatDate(existingRow[8])
      : String(existingRow[8] || '').trim();
    const existingBillCycle = String(existingRow[9] || '').trim();

    const rawDate = String(payload.date || '').trim();
    const bank = String(payload.bank || '').trim();
    const card = String(payload.card || '').trim();
    const item = String(payload.item || '').trim();
    const channel = String(payload.channel || '').trim();
    const amount = parseFloat(payload.amount);
    let purpose = String(payload.purpose || '').trim();
    if (!purpose || purpose === '信用卡扣繳戶') {
      purpose = '日常開銷';
    }
    const status = (payload.status === '已撥款' || payload.status === '待撥款')
      ? payload.status
      : existingStatus;
    let transferDate = '';
    if (status === '已撥款') {
      const rawTransferDate = String(payload.transferDate || '').trim();
      transferDate = rawTransferDate
        ? rawTransferDate.replace(/-/g, '/')
        : (existingTransferDate || formatDate(new Date()));
    }
    const note = String(payload.note || '').trim();

    if (!rawDate) return { success: false, error: '請選擇消費日期' };
    if (!bank) return { success: false, error: '請選擇發卡銀行' };
    if (!card) return { success: false, error: '請選擇卡片' };
    if (!item) return { success: false, error: '請選擇消費項目' };
    if (!channel) return { success: false, error: '請選擇支付通道' };
    if (isNaN(amount) || amount <= 0) return { success: false, error: '請輸入有效的消費金額（需大於 0）' };

    const formattedDate = rawDate.replace(/-/g, '/');
    const billCycle = String(payload.billCycle || '').trim()
      || existingBillCycle
      || formattedDate.substring(0, 7).replace('/', '-');

    // 更新 B~L 欄（保留 A 欄帳單核對 Checkbox）
    sheet.getRange(idx, 2, 1, 11).setValues([[
      formattedDate, // B: 消費日期
      bank,          // C: 發卡銀行
      card,          // D: 卡片
      item,          // E: 消費項目
      channel,       // F: 支付通道
      amount,        // G: 消費金額
      status,        // H: 撥款狀態
      transferDate,  // I: 撥款調度日期
      billCycle,     // J: 帳單週期
      purpose,       // K: 對應扣款名目
      note           // L: 備註
    ]]);

    sheet.getRange(idx, 2).setNumberFormat('yyyy/mm/dd').setHorizontalAlignment('center');
    sheet.getRange(idx, 7).setNumberFormat('#,##0');
    sheet.getRange(idx, 8).setHorizontalAlignment('center');
    if (transferDate) {
      sheet.getRange(idx, 9).setNumberFormat('yyyy/mm/dd').setHorizontalAlignment('center');
    }

    SpreadsheetApp.flush();

    return {
      success: true,
      updatedRowIndex: idx,
      message: '信用卡明細已成功更新！'
    };
  } catch (error) {
    Logger.log('updateCreditCardTransaction 失敗: ' + error.message);
    return {
      success: false,
      error: error.message || '更新信用卡明細失敗'
    };
  }
}

/**
 * 刪除「7. 信用卡消費明細」指定列
 * @param {number} rowIndex 試算表實際列號 (>= 2)
 * @returns {Object} 執行結果
 */
function deleteCreditCardTransaction(rowIndex) {
  try {
    const idx = parseInt(rowIndex, 10);
    if (isNaN(idx) || idx < 2) {
      return { success: false, error: '無效的列號（必須 >= 2）' };
    }

    const ss = getSpreadsheet();
    if (!ss) throw new Error('無法取得試算表實例');
    const sheet = ss.getSheetByName(SHEET_NAMES.CC_RECORD);
    if (!sheet) throw new Error(`找不到分頁: ${SHEET_NAMES.CC_RECORD}`);

    if (idx > sheet.getLastRow()) {
      return { success: false, error: `找不到第 ${idx} 列資料，請重新整理後再試` };
    }

    sheet.deleteRow(idx);
    SpreadsheetApp.flush();

    return {
      success: true,
      deletedRowIndex: idx,
      message: '已刪除該筆信用卡明細！'
    };
  } catch (error) {
    Logger.log('deleteCreditCardTransaction 失敗: ' + error.message);
    return {
      success: false,
      error: error.message || '刪除信用卡明細失敗'
    };
  }
}

/**
 * 輔助函式：格式化日期為 YYYY/MM/DD
 */
function formatDate(dateObj) {
  const y = dateObj.getFullYear();
  const m = String(dateObj.getMonth() + 1).padStart(2, '0');
  const d = String(dateObj.getDate()).padStart(2, '0');
  return `${y}/${m}/${d}`;
}

/**
 * 自動年終數據封存與壓縮
 * 實現交易資料備份至獨立的全新試算表檔案、資產初始金額固化，並清空歷史流水帳。
 */
function archiveAndCompressYearly() {
  try {
    const ss = getSpreadsheet();
    let ui;
    try {
      ui = SpreadsheetApp.getUi();
    } catch (e) {
      Logger.log("無法取得 UI 介面，將略過彈窗提示。");
    }

    // 1. 取得當前年份，設定備份檔名稱
    const currentYear = new Date().getFullYear();
    const backupFileName = `${currentYear}_歷史紀錄`;

    // 取得當前試算表所在的資料夾
    const currentFileId = ss.getId();
    let folder = null;
    try {
      const currentFile = DriveApp.getFileById(currentFileId);
      const parents = currentFile.getParents();
      if (parents.hasNext()) {
        folder = parents.next();
      }
    } catch (e) {
      Logger.log("無法存取雲端硬碟資料夾資訊：" + e.message);
    }

    // 2. 防呆機制：檢查該資料夾（或雲端硬碟中）是否已有同名檔案
    let fileExists = false;
    if (folder) {
      const folderFiles = folder.getFilesByName(backupFileName);
      if (folderFiles.hasNext()) {
        fileExists = true;
      }
    } else {
      const driveFiles = DriveApp.getFilesByName(backupFileName);
      if (driveFiles.hasNext()) {
        fileExists = true;
      }
    }

    if (fileExists) {
      const msg = `備份失敗：備份檔案「${backupFileName}」已存在，請勿重複備份！\n（若上一次執行逾時中斷，請先前往雲端硬碟刪除該未完成之備份檔，再重新執行）`;
      if (ui) {
        ui.alert(msg);
      } else {
        Logger.log(msg);
      }
      return;
    }

    // 3. 歷史備份：複製分頁「4. 儲蓄與分配紀錄」到新建的獨立試算表檔案中
    const recordSheet = ss.getSheetByName(SHEET_NAMES.RECORD);
    if (!recordSheet) {
      throw new Error(`找不到分頁: ${SHEET_NAMES.RECORD}`);
    }

    // 建立新的試算表檔案
    const backupSS = SpreadsheetApp.create(backupFileName);
    const newSheet = recordSheet.copyTo(backupSS);
    newSheet.setName(backupFileName);

    // 刪除新檔預設的空白分頁 (工作表1 或 Sheet1)
    const defaultSheet = backupSS.getSheetByName("工作表1") || backupSS.getSheetByName("Sheet1");
    if (defaultSheet) {
      backupSS.deleteSheet(defaultSheet);
    }

    // 將新建立的備份檔移至與當前檔案相同的資料夾
    if (folder) {
      try {
        const backupFile = DriveApp.getFileById(backupSS.getId());
        backupFile.moveTo(folder);
      } catch (e) {
        Logger.log("移動檔案至目標資料夾失敗，備份檔將留在根目錄：" + e.message);
      }
    }

    // 4. 金額固化：
    // 讀取分頁「5. 帳戶資產淨值表」第 5 列起「E 欄」 (當前名目餘額) 的計算結果純數值
    // 將這些純數值覆蓋寫入「D 欄」 (初始金額/過去累積)
    const assetSheet = ss.getSheetByName(SHEET_NAMES.ASSET);
    if (!assetSheet) {
      throw new Error(`找不到分頁: ${SHEET_NAMES.ASSET}`);
    }

    const assetLastRow = assetSheet.getLastRow();
    if (assetLastRow >= 5) {
      const numRows = assetLastRow - 4;
      // D 欄為第 4 欄，E 欄為第 5 欄
      const currentBalances = assetSheet.getRange(5, 5, numRows, 1).getValues();
      assetSheet.getRange(5, 4, numRows, 1).setValues(currentBalances);
    }

    // 強制寫入並計算，確保初始金額已固化
    SpreadsheetApp.flush();

    // 5. 清空舊帳：
    // 清空分頁「4. 儲蓄與分配紀錄」第 2 列以後的所有交易明細（保留第 1 列標題欄）
    const recordLastRow = recordSheet.getLastRow();
    if (recordLastRow >= 2) {
      const lastColumn = recordSheet.getLastColumn() || 7;
      // 優先使用 clearContent 進行極速清空內容，防止公式大量重算導致逾時
      recordSheet.getRange(2, 1, recordLastRow - 1, lastColumn).clearContent();
      
      // 強制寫入清空結果，讓 SUMIFS 計算一次性歸零
      SpreadsheetApp.flush();

      // 嘗試刪除多餘列以保持版面乾淨。若列數極多，我們透過 try-catch 確保萬一逾時也不會中斷主程序
      try {
        recordSheet.deleteRows(2, recordLastRow - 1);
      } catch (err) {
        Logger.log("刪除多餘列時逾時或失敗（已成功清空內容）：" + err.message);
      }
    }

    // 6. 提示訊息：完成後跳出警示框提示作業成功完成
    const successMsg = `年終數據封存與壓縮作業已成功完成！\n1. 已建立獨立備份檔案「${backupFileName}」\n2. 已將帳戶初始金額固化\n3. 已清空當前交易明細。`;
    if (ui) {
      ui.alert(successMsg);
    } else {
      Logger.log(successMsg);
    }
  } catch (error) {
    const errorMsg = `年終備份作業失敗：${error.message || error}`;
    let ui;
    try { ui = SpreadsheetApp.getUi(); } catch (e) {}
    if (ui) {
      ui.alert(errorMsg);
    } else {
      Logger.log(errorMsg);
    }
  }
}

/**
 * 一次性初始化信用卡資料庫分頁：
 * 1. 讀取「5. 帳戶資產淨值表」提取不重複實體銀行清單
 * 2. 建立分頁「8. 信用卡卡片主檔」並自動帶入銀行與公式
 * 3. 建立分頁「7. 信用卡消費明細」並配置資料驗證下拉選單
 */
function initCreditCardSheetsWithAutoBanks() {
  try {
    const ss = getSpreadsheet();
    if (!ss) {
      throw new Error('無法取得試算表實例');
    }

    // 1. 動態讀取分頁 5 主檔
    const assetSheet = ss.getSheetByName(SHEET_NAMES.ASSET);
    if (!assetSheet) {
      throw new Error(`找不到分頁: ${SHEET_NAMES.ASSET}`);
    }

    const assetLastRow = assetSheet.getLastRow();
    if (assetLastRow < 5) {
      throw new Error(`分頁「${SHEET_NAMES.ASSET}」無足夠資料列 (列數 < 5)`);
    }

    // 讀取 A:銀行, B:帳戶, C:身兼名目用途 (從第 5 列開始)
    const assetValues = assetSheet.getRange(5, 1, assetLastRow - 4, 3).getValues();
    const bankSet = new Set();
    const defaultAccountMap = {};

    assetValues.forEach(row => {
      const bank = String(row[0] || '').trim();
      const account = String(row[1] || '').trim();
      const purpose = String(row[2] || '').trim();

      if (bank && 
          !bank.includes('合計') && 
          !bank.includes('總額') && 
          !bank.includes('淨值') && 
          !bank.includes('小計') && 
          !bank.includes('統計') && 
          !bank.includes('資產')) {
        bankSet.add(bank);

        if (!defaultAccountMap[bank]) {
          defaultAccountMap[bank] = account;
        }
        // 若在分頁 5 有找到「信用卡扣繳戶」，優先採用
        if (purpose.includes('信用卡') || purpose.includes('扣繳') || account.includes('扣繳')) {
          defaultAccountMap[bank] = account;
        }
      }
    });

    const bankList = Array.from(bankSet);
    if (bankList.length === 0) {
      throw new Error('未從分頁 5 讀取到任何實體銀行名稱');
    }

    const headerBgColor = '#1e3a8a'; // 深海藍底
    const headerFontColor = '#ffffff'; // 白字

    // 2. 建立分頁：「8. 信用卡卡片主檔」
    let cardSheet = ss.getSheetByName(SHEET_NAMES.CC_CARDS);
    if (!cardSheet) {
      cardSheet = ss.insertSheet(SHEET_NAMES.CC_CARDS);
    } else {
      const curLastRow = cardSheet.getLastRow();
      if (curLastRow >= 2) {
        cardSheet.getRange(2, 1, curLastRow - 1, 10).clearContent();
      }
    }

    cardSheet.setFrozenRows(1);

    const cardHeaders = [
      '發卡銀行', '卡片暱稱', '卡號末四碼', '卡片辨識全名',
      '每月結帳日', '每月繳款截止日', '扣繳銀行', '扣繳帳戶', '狀態', '備註/權益'
    ];

    // 設定標題列格式
    const cardHeaderRange = cardSheet.getRange(1, 1, 1, cardHeaders.length);
    cardHeaderRange.setValues([cardHeaders])
      .setBackground(headerBgColor)
      .setFontColor(headerFontColor)
      .setFontWeight('bold')
      .setHorizontalAlignment('center');

    // 自動帶入資料（A2 開始）
    const cardDataRows = [];
    for (let i = 0; i < bankList.length; i++) {
      const b = bankList[i];
      const rowIdx = i + 2;
      const formulaFullName = `=IF(B${rowIdx}<>"", B${rowIdx} & " (" & C${rowIdx} & ")", "")`;
      const deductBank = b;
      const formulaDeductAccount = `=IF(G${rowIdx}<>"", IFERROR(INDEX(FILTER('5. 帳戶資產淨值表'!$B$5:$B, '5. 帳戶資產淨值表'!$A$5:$A=G${rowIdx}, '5. 帳戶資產淨值表'!$C$5:$C="信用卡扣繳戶"), 1), IFERROR(XLOOKUP(G${rowIdx}, '5. 帳戶資產淨值表'!$A$5:$A, '5. 帳戶資產淨值表'!$B$5:$B), "")), "")`;
      cardDataRows.push([
        b,                    // 發卡銀行
        '',                   // 卡片暱稱
        '',                   // 卡號末四碼
        formulaFullName,      // 卡片辨識全名
        '',                   // 每月結帳日
        '',                   // 每月繳款截止日
        deductBank,           // 扣繳銀行
        formulaDeductAccount, // 扣繳帳戶
        '使用中',              // 狀態
        ''                    // 備註/權益
      ]);
    }

    if (cardDataRows.length > 0) {
      cardSheet.getRange(2, 1, cardDataRows.length, cardHeaders.length).setValues(cardDataRows);
    }

    // 設定資料驗證
    // A 欄 (發卡銀行) 與 G 欄 (扣繳銀行) 動態開放範圍連動分頁 5 A 欄
    const bankRule = SpreadsheetApp.newDataValidation()
      .requireValueInRange(assetSheet.getRange('A5:A'), true)
      .setAllowInvalid(true)
      .build();
    cardSheet.getRange('A2:A500').setDataValidation(bankRule);
    cardSheet.getRange('G2:G500').setDataValidation(bankRule);

    // I 欄 (狀態)
    const statusRule = SpreadsheetApp.newDataValidation()
      .requireValueInList(['使用中', '已停用'], true)
      .setAllowInvalid(false)
      .build();
    cardSheet.getRange('I2:I100').setDataValidation(statusRule);

    // 欄寬自訂優化
    cardSheet.setColumnWidth(1, 110); // 發卡銀行
    cardSheet.setColumnWidth(2, 120); // 卡片暱稱
    cardSheet.setColumnWidth(3, 100); // 卡號末四碼
    cardSheet.setColumnWidth(4, 160); // 卡片辨識全名
    cardSheet.setColumnWidth(5, 110); // 每月結帳日
    cardSheet.setColumnWidth(6, 130); // 每月繳款截止日
    cardSheet.setColumnWidth(7, 110); // 扣繳銀行
    cardSheet.setColumnWidth(8, 120); // 扣繳帳戶
    cardSheet.setColumnWidth(9, 90);  // 狀態
    cardSheet.setColumnWidth(10, 180); // 備註/權益

    // 3. 建立並升級分頁：「7. 信用卡消費明細」為 12 欄標準結構
    upgradeCreditCardCheckMechanism();

    SpreadsheetApp.flush();

    return {
      success: true,
      message: '信用卡模組分頁初始化成功！',
      bankCount: bankList.length,
      banks: bankList,
      sheetCreated: {
        cards: SHEET_NAMES.CC_CARDS,
        records: SHEET_NAMES.CC_RECORD
      }
    };
  } catch (error) {
    Logger.log('initCreditCardSheetsWithAutoBanks 失敗: ' + error.message);
    return {
      success: false,
      error: error.message || '信用卡模組分頁初始化失敗'
    };
  }
}

/**
 * 設定並升級分頁「7. 信用卡消費明細」之逐筆對帳 Check 與批次撥款機制：
 * 1. 調整標題列欄位結構（A: 帳單核對 ~ L: 備註）
 * 2. 注入 Google Sheets 原生 Checkbox 核取方塊
 * 3. 設定下拉選單與欄位格式（銀行/卡片/名目跨表連動）
 * 4. 頂部凍結區注入「已核對待撥款總額」看板公式
 * 5. 配置條件式格式：
 *    - A 欄為 TRUE 時，B~G 欄自動變為深灰色文字並加上刪除線
 *    - H 欄為「已撥款」時，A~L 欄自動變為淡灰底色
 */
function upgradeCreditCardCheckMechanism() {
  try {
    const ss = getSpreadsheet();
    if (!ss) throw new Error('無法取得試算表實例');

    const recordSheet = ss.getSheetByName(SHEET_NAMES.CC_RECORD);
    if (!recordSheet) throw new Error(`找不到分頁: ${SHEET_NAMES.CC_RECORD}`);

    const cardSheet = ss.getSheetByName(SHEET_NAMES.CC_CARDS);
    const assetSheet = ss.getSheetByName(SHEET_NAMES.ASSET);

    recordSheet.setFrozenRows(1);

    // 1. 標題列結構定義 (A~L 欄)
    const headers = [
      '帳單核對',      // A
      '消費日期',      // B
      '發卡銀行',      // C
      '卡片',          // D
      '消費項目',      // E
      '支付通道',      // F
      '消費金額',      // G
      '撥款狀態',      // H
      '撥款調度日期',  // I
      '帳單週期',      // J
      '對應扣款名目',  // K
      '備註'           // L
    ];

    const headerBgColor = '#1e3a8a';
    const headerFontColor = '#ffffff';

    // 寫入 A1:L1 標題
    recordSheet.getRange(1, 1, 1, headers.length)
      .setValues([headers])
      .setBackground(headerBgColor)
      .setFontColor(headerFontColor)
      .setFontWeight('bold')
      .setHorizontalAlignment('center');

    // 頂部看板摘要（M1: 標籤, N1: 公式）
    recordSheet.getRange('M1')
      .setValue('已核對待撥款總額')
      .setBackground('#065f46')
      .setFontColor('#a7f3d0')
      .setFontWeight('bold')
      .setHorizontalAlignment('center');

    recordSheet.getRange('N1')
      .setFormula('=SUMIFS(G:G, A:A, TRUE, H:H, "待撥款")')
      .setBackground('#064e3b')
      .setFontColor('#34d399')
      .setFontWeight('bold')
      .setHorizontalAlignment('center')
      .setNumberFormat('$#,##0');

    // 2. A 欄：插入原生 Checkbox 核取方塊 (A2:A500)
    const checkboxRule = SpreadsheetApp.newDataValidation()
      .requireCheckbox()
      .build();
    recordSheet.getRange('A2:A500')
      .setDataValidation(checkboxRule)
      .setHorizontalAlignment('center');

    // 3. 欄位格式化與資料驗證
    // B 欄 (消費日期): 清除歷史發卡銀行驗證，並設定日期格式
    recordSheet.getRange('B2:B500').clearDataValidations();
    recordSheet.getRange('B2:B500')
      .setNumberFormat('yyyy/mm/dd')
      .setHorizontalAlignment('center');

    // C 欄 (發卡銀行): 下拉選單連動分頁 8 A 欄動態開放範圍 (A2:A)
    if (cardSheet) {
      const bankRule = SpreadsheetApp.newDataValidation()
        .requireValueInRange(cardSheet.getRange('A2:A'), true)
        .setAllowInvalid(true)
        .build();
      recordSheet.getRange('C2:C500').setDataValidation(bankRule);
    }

    // D 欄 (卡片): 下拉選單連動分頁 8 D 欄動態開放範圍 (D2:D, 卡片辨識全名)
    if (cardSheet) {
      const cardRule = SpreadsheetApp.newDataValidation()
        .requireValueInRange(cardSheet.getRange('D2:D'), true)
        .setAllowInvalid(true)
        .build();
      recordSheet.getRange('D2:D500').setDataValidation(cardRule);
    }

    // E 欄 (消費項目) 與 F 欄 (支付通道)：保護既有規則，僅在完全無資料驗證時才建立最簡初始規則
    ensureSheet7DropdownIfEmpty_(recordSheet, 'E', 'E2:E500');
    ensureSheet7DropdownIfEmpty_(recordSheet, 'F', 'F2:F500');

    // G 欄 (消費金額): 數字千分位格式
    recordSheet.getRange('G2:G500').setNumberFormat('#,##0');

    // H 欄 (撥款狀態): 下拉選單 (待撥款 / 已撥款)
    const dispatchRule = SpreadsheetApp.newDataValidation()
      .requireValueInList(['待撥款', '已撥款'], true)
      .setAllowInvalid(false)
      .build();
    recordSheet.getRange('H2:H500')
      .setDataValidation(dispatchRule)
      .setHorizontalAlignment('center');

    // I 欄 (撥款調度日期): 日期格式
    recordSheet.getRange('I2:I500')
      .setNumberFormat('yyyy/mm/dd')
      .setHorizontalAlignment('center');

    // J 欄 (帳單週期): 純文字格式
    recordSheet.getRange('J2:J500')
      .setNumberFormat('@')
      .setHorizontalAlignment('center');

    // K 欄 (對應扣款名目): 下拉選單連動分頁 5 C 欄名目用途動態開放範圍 (C5:C)
    if (assetSheet) {
      const purposeRule = SpreadsheetApp.newDataValidation()
        .requireValueInRange(assetSheet.getRange('C5:C'), true)
        .setAllowInvalid(true)
        .build();
      recordSheet.getRange('K2:K500').setDataValidation(purposeRule);
    }

    // 4. 設定欄寬自訂優化
    recordSheet.setColumnWidth(1, 80);   // A: 帳單核對
    recordSheet.setColumnWidth(2, 110);  // B: 消費日期
    recordSheet.setColumnWidth(3, 110);  // C: 發卡銀行
    recordSheet.setColumnWidth(4, 160);  // D: 卡片
    recordSheet.setColumnWidth(5, 160);  // E: 消費項目
    recordSheet.setColumnWidth(6, 120);  // F: 支付通道
    recordSheet.setColumnWidth(7, 110);  // G: 消費金額
    recordSheet.setColumnWidth(8, 100);  // H: 撥款狀態
    recordSheet.setColumnWidth(9, 120);  // I: 撥款調度日期
    recordSheet.setColumnWidth(10, 110); // J: 帳單週期
    recordSheet.setColumnWidth(11, 140); // K: 對應扣款名目
    recordSheet.setColumnWidth(12, 180); // L: 備註
    recordSheet.setColumnWidth(13, 140); // M: 看板標籤
    recordSheet.setColumnWidth(14, 120); // N: 看板金額

    // 5. 配置條件式格式
    // 規則 1: 當 H 欄為「已撥款」時，A~L 欄套用淡灰底色 (#f1f5f9) 與淡灰文字 (#64748b)
    const ruleDispatched = SpreadsheetApp.newConditionalFormatRule()
      .whenFormulaSatisfied('=$H2="已撥款"')
      .setBackground('#f1f5f9')
      .setFontColor('#64748b')
      .setRanges([recordSheet.getRange('A2:L500')])
      .build();

    // 規則 2: 當 A 欄為 TRUE（已勾選核對）時，B~G 欄自動變為深灰色文字 (#9ca3af) 並加上刪除線
    const ruleChecked = SpreadsheetApp.newConditionalFormatRule()
      .whenFormulaSatisfied('=$A2=TRUE')
      .setFontColor('#9ca3af')
      .setStrikethrough(true)
      .setRanges([recordSheet.getRange('B2:G500')])
      .build();

    recordSheet.setConditionalFormatRules([ruleDispatched, ruleChecked]);

    SpreadsheetApp.flush();

    return {
      success: true,
      message: '分頁「7. 信用卡消費明細」對帳與撥款機制升級成功！',
      sheet: SHEET_NAMES.CC_RECORD,
      columnsCount: headers.length,
      headers: headers
    };
  } catch (error) {
    Logger.log('upgradeCreditCardCheckMechanism 失敗: ' + error.message);
    return {
      success: false,
      error: error.message || '升級分頁 7 失敗'
    };
  }
}

/**
 * 輔助函式：批次將指定銀行且已勾選帳單核對 (A 欄為 TRUE) 之待撥款交易更新為已撥款
 * @param {string} targetBank 目標發卡銀行（如：'永豐'、'富邦'，若傳入 'ALL' 或留空則針對全部已勾選銀行）
 * @param {string} [transferDate] 撥款調度日期（預設為今天 YYYY/MM/DD）
 * @returns {Object} 執行結果與更新筆數
 */
function batchMarkAsTransferred(targetBank, transferDate) {
  try {
    const ss = getSpreadsheet();
    const sheet = ss.getSheetByName(SHEET_NAMES.CC_RECORD);
    if (!sheet) {
      throw new Error(`找不到分頁: ${SHEET_NAMES.CC_RECORD}`);
    }

    const lastRow = sheet.getLastRow();
    if (lastRow < 2) {
      return { success: true, updatedCount: 0, message: '目前尚無交易明細' };
    }

    const dateStr = transferDate || formatDate(new Date());
    // 讀取 A 欄 (核對)、C 欄 (發卡銀行)、H 欄 (撥款狀態)
    const rangeValues = sheet.getRange(2, 1, lastRow - 1, 9).getValues();

    const rowsToUpdate = [];
    const filterBank = targetBank ? String(targetBank).trim() : '';

    for (let i = 0; i < rangeValues.length; i++) {
      const row = rangeValues[i];
      const isChecked = row[0] === true || String(row[0]).toUpperCase() === 'TRUE';
      const bank = String(row[2] || '').trim();
      const status = String(row[7] || '').trim();

      const bankMatch = !filterBank || filterBank === 'ALL' || bank === filterBank;
      const statusMatch = status === '待撥款' || status === '';

      if (isChecked && bankMatch && statusMatch) {
        rowsToUpdate.push(i + 2); // 實際列號 (1-based, header is row 1)
      }
    }

    if (rowsToUpdate.length === 0) {
      return {
        success: true,
        updatedCount: 0,
        message: `未找到符合條件（${filterBank || '全部銀行'}、已勾選核對且待撥款）的交易`
      };
    }

    // 批次寫入 H 欄 (已撥款) 與 I 欄 (撥款調度日期)
    rowsToUpdate.forEach(rowIdx => {
      sheet.getRange(rowIdx, 8).setValue('已撥款');
      sheet.getRange(rowIdx, 9).setValue(dateStr);
    });

    SpreadsheetApp.flush();

    return {
      success: true,
      updatedCount: rowsToUpdate.length,
      updatedRows: rowsToUpdate,
      bank: filterBank || '全部銀行',
      transferDate: dateStr,
      message: `已成功批次更新 ${rowsToUpdate.length} 筆交易為「已撥款」，撥款日期：${dateStr}`
    };
  } catch (error) {
    Logger.log('batchMarkAsTransferred 失敗: ' + error.message);
    return {
      success: false,
      error: error.message || '批次撥款更新失敗'
    };
  }
}

/**
 * 升級分頁「8. 信用卡卡片主檔」H 欄【扣繳帳戶】：
 * 將 H 欄改為自動化連動公式，依據 G 欄扣繳銀行自動至分頁 5 查找對應帳戶（優先比對「信用卡扣繳戶」名目）。
 * 支援手動覆蓋或自訂特殊帳戶。
 */
function upgradeCardDeductAccountFormula() {
  try {
    const ss = getSpreadsheet();
    if (!ss) throw new Error('無法取得試算表實例');

    const cardSheet = ss.getSheetByName(SHEET_NAMES.CC_CARDS);
    if (!cardSheet) throw new Error(`找不到分頁: ${SHEET_NAMES.CC_CARDS}`);

    const lastRow = Math.max(cardSheet.getLastRow(), 25);
    const formulas = [];

    for (let r = 2; r <= Math.max(lastRow, 100); r++) {
      const formula = `=IF(G${r}<>"", IFERROR(INDEX(FILTER('5. 帳戶資產淨值表'!$B$5:$B, '5. 帳戶資產淨值表'!$A$5:$A=G${r}, '5. 帳戶資產淨值表'!$C$5:$C="信用卡扣繳戶"), 1), IFERROR(XLOOKUP(G${r}, '5. 帳戶資產淨值表'!$A$5:$A, '5. 帳戶資產淨值表'!$B$5:$B), "")), "")`;
      formulas.push([formula]);
    }

    cardSheet.getRange(2, 8, formulas.length, 1).setFormulas(formulas);
    SpreadsheetApp.flush();

    return {
      success: true,
      message: '分頁「8. 信用卡卡片主檔」H 欄扣繳帳戶連動公式設定成功！',
      rowsUpdated: formulas.length
    };
  } catch (error) {
    Logger.log('upgradeCardDeductAccountFormula 失敗: ' + error.message);
    return {
      success: false,
      error: error.message || '扣繳帳戶公式升級失敗'
    };
  }
}

/**
 * 從「5. 帳戶資產淨值表」讀取各銀行所屬帳戶清單與推薦扣繳帳戶
 * @param {GoogleAppsScript.Spreadsheet.Spreadsheet} ss 試算表實例
 * @returns {Object} { [bankName]: { accounts: string[], preferred: string } }
 */
function getBankAccountsMapFromAssetSheet(ss) {
  const assetSheet = ss.getSheetByName(SHEET_NAMES.ASSET);
  if (!assetSheet) return {};

  const lastRow = assetSheet.getLastRow();
  if (lastRow < 5) return {};

  // A 欄: 銀行, B 欄: 帳戶, C 欄: 名目用途
  const values = assetSheet.getRange(5, 1, lastRow - 4, 3).getValues();
  const bankMap = {};

  values.forEach(row => {
    const bank = String(row[0] || '').trim();
    const account = String(row[1] || '').trim();
    const purpose = String(row[2] || '').trim();

    if (bank && account &&
        !bank.includes('合計') &&
        !bank.includes('總額') &&
        !bank.includes('淨值') &&
        !bank.includes('小計') &&
        !bank.includes('統計') &&
        !bank.includes('資產')) {

      if (!bankMap[bank]) {
        bankMap[bank] = { accounts: [], preferred: '' };
      }

      if (!bankMap[bank].accounts.includes(account)) {
        bankMap[bank].accounts.push(account);
      }

      // 若名目包含「信用卡」或「扣繳」，優先設為預設扣繳帳戶
      if (purpose.includes('信用卡') || purpose.includes('扣繳') || account.includes('扣繳')) {
        bankMap[bank].preferred = account;
      }
    }
  });

  // 若未標註信用卡扣繳，預設為第一個帳戶
  Object.keys(bankMap).forEach(bank => {
    if (!bankMap[bank].preferred && bankMap[bank].accounts.length > 0) {
      bankMap[bank].preferred = bankMap[bank].accounts[0];
    }
  });

  return bankMap;
}

/**
 * 更新單列 H 欄（扣繳帳戶）之連動下拉選單與預設值
 * @param {GoogleAppsScript.Spreadsheet.Sheet} cardSheet 卡片主檔分頁
 * @param {number} row 列號
 * @param {string} bank 銀行名稱
 * @param {Object} [bankMap] 預先提取的銀行帳戶映射表（選填）
 */
function updateCardAccountDropdownForRow(cardSheet, row, bank, bankMap) {
  if (!cardSheet || row < 2) return;

  const ss = cardSheet.getParent();
  if (!bankMap) {
    bankMap = getBankAccountsMapFromAssetSheet(ss);
  }

  const cellH = cardSheet.getRange(row, 8);
  const cleanBank = String(bank || '').trim();

  // 若無指定銀行或分頁 5 無對應帳戶，套用分頁 5 B 欄動態開放範圍 $B$5:$B
  if (!cleanBank || !bankMap[cleanBank] || bankMap[cleanBank].accounts.length === 0) {
    const assetSheet = ss.getSheetByName(SHEET_NAMES.ASSET);
    if (assetSheet) {
      const openRule = SpreadsheetApp.newDataValidation()
        .requireValueInRange(assetSheet.getRange('B5:B'), true)
        .setAllowInvalid(true)
        .build();
      cellH.setDataValidation(openRule);
    } else {
      cellH.clearDataValidations();
    }
    return;
  }

  const info = bankMap[cleanBank];
  const rule = SpreadsheetApp.newDataValidation()
    .requireValueInList(info.accounts, true)
    .setAllowInvalid(true)
    .build();

  cellH.setDataValidation(rule);

  const curVal = String(cellH.getValue() || '').trim();
  const curFormula = cellH.getFormula();

  // 若原先為公式、為空、或當前值不屬於該銀行的帳戶清單，則自動帶入推薦帳戶
  if (curFormula || !curVal || !info.accounts.includes(curVal)) {
    cellH.setValue(info.preferred || info.accounts[0]);
  }
}

/**
 * 試算表編輯事件觸發器 (Simple Trigger)
 * 1. 當使用者在「8. 信用卡卡片主檔」修改 G 欄（扣繳銀行）時，即時更新該列 H 欄（扣繳帳戶）之連動下拉選單
 * 2. 當使用者在「5. 帳戶資產淨值表」新增/修改銀行、帳戶或名目用途時，自動同步刷新全域下拉驗證清單
 */
function onEdit(e) {
  try {
    if (!e || !e.range) return;

    const sheet = e.range.getSheet();
    const sheetName = sheet.getName();

    // 1. 若在「8. 信用卡卡片主檔」編輯 G 欄（扣繳銀行）
    if (sheetName === SHEET_NAMES.CC_CARDS) {
      const row = e.range.getRow();
      const col = e.range.getColumn();

      // 僅監聽 G 欄（第 7 欄：扣繳銀行）且列數 >= 2
      if (col === 7 && row >= 2) {
        const bank = e.range.getValue();
        updateCardAccountDropdownForRow(sheet, row, bank);
      }
    } 
    // 2. 若在「5. 帳戶資產淨值表」編輯銀行、帳戶或名目 (第 5 列起，A/B/C 欄)
    else if (sheetName === SHEET_NAMES.ASSET) {
      const row = e.range.getRow();
      const col = e.range.getColumn();
      if (row >= 5 && (col === 1 || col === 2 || col === 3)) {
        refreshCardAccountDropdowns();
      }
    }
  } catch (err) {
    Logger.log('onEdit 執行失敗: ' + err.message);
  }
}

/**
 * 一次性修復與批次刷新分頁「8. 信用卡卡片主檔」與「7. 信用卡消費明細」下拉選單：
 * 1. 分頁 8 A 欄 (發卡銀行) 與 G 欄 (扣繳銀行)：動態開放範圍連動 '5. 帳戶資產淨值表'!$A$5:$A
 * 2. 分頁 8 H 欄 (扣繳帳戶)：預設開放範圍 '5. 帳戶資產淨值表'!$B$5:$B，並針對已選銀行注入最新連動過濾清單
 * 3. 分頁 7 C 欄 (發卡銀行)：動態開放範圍連動 '8. 信用卡卡片主檔'!$A$2:$A
 * 4. 分頁 7 D 欄 (卡片)：動態開放範圍連動 '8. 信用卡卡片主檔'!$D$2:$D
 * 5. 分頁 7 K 欄 (對應扣款名目)：動態開放範圍連動 '5. 帳戶資產淨值表'!$C$5:$C
 */
function refreshCardAccountDropdowns() {
  try {
    const ss = getSpreadsheet();
    if (!ss) throw new Error('無法取得試算表實例');

    const cardSheet = ss.getSheetByName(SHEET_NAMES.CC_CARDS);
    if (!cardSheet) throw new Error(`找不到分頁: ${SHEET_NAMES.CC_CARDS}`);

    const assetSheet = ss.getSheetByName(SHEET_NAMES.ASSET);
    if (!assetSheet) throw new Error(`找不到分頁: ${SHEET_NAMES.ASSET}`);

    const recordSheet = ss.getSheetByName(SHEET_NAMES.CC_RECORD);

    // 1. 分頁 8：A 欄 (發卡銀行) 與 G 欄 (扣繳銀行) 動態開放範圍 $A$5:$A
    const bankOpenRule = SpreadsheetApp.newDataValidation()
      .requireValueInRange(assetSheet.getRange('A5:A'), true)
      .setAllowInvalid(true)
      .build();
    cardSheet.getRange('A2:A500').setDataValidation(bankOpenRule);
    cardSheet.getRange('G2:G500').setDataValidation(bankOpenRule);

    // 2. 分頁 8：H 欄預設開放範圍 $B$5:$B
    const accountOpenRule = SpreadsheetApp.newDataValidation()
      .requireValueInRange(assetSheet.getRange('B5:B'), true)
      .setAllowInvalid(true)
      .build();
    cardSheet.getRange('H2:H500').setDataValidation(accountOpenRule);

    // 讀取分頁 5 最新銀行與帳戶映射表（依據 getLastRow 動態取得邊界）
    const bankMap = getBankAccountsMapFromAssetSheet(ss);
    const lastRow = Math.max(cardSheet.getLastRow(), 2);

    const updatedRows = [];
    for (let r = 2; r <= lastRow; r++) {
      const bank = String(cardSheet.getRange(r, 7).getValue() || '').trim();
      if (bank && bankMap[bank] && bankMap[bank].accounts.length > 0) {
        updateCardAccountDropdownForRow(cardSheet, r, bank, bankMap);
        const acc = cardSheet.getRange(r, 8).getValue();
        const choices = bankMap[bank].accounts;
        updatedRows.push({ row: r, bank, account: acc, availableChoices: choices });
      }
    }

    // 3. 分頁 7：同步確保連動下拉選單皆採用動態開放範圍
    if (recordSheet) {
      // C 欄 (發卡銀行) 連動分頁 8 A 欄開放範圍 A2:A
      const recBankRule = SpreadsheetApp.newDataValidation()
        .requireValueInRange(cardSheet.getRange('A2:A'), true)
        .setAllowInvalid(true)
        .build();
      recordSheet.getRange('C2:C500').setDataValidation(recBankRule);

      // D 欄 (卡片) 連動分頁 8 D 欄開放範圍 D2:D
      const recCardRule = SpreadsheetApp.newDataValidation()
        .requireValueInRange(cardSheet.getRange('D2:D'), true)
        .setAllowInvalid(true)
        .build();
      recordSheet.getRange('D2:D500').setDataValidation(recCardRule);

      // E 欄 (消費項目) 與 F 欄 (支付通道) 為使用者唯一真實來源：僅在無規則時建立，嚴禁覆蓋既有選單
      ensureSheet7DropdownIfEmpty_(recordSheet, 'E', 'E2:E500');
      ensureSheet7DropdownIfEmpty_(recordSheet, 'F', 'F2:F500');

      // K 欄 (對應扣款名目) 連動分頁 5 C 欄開放範圍 C5:C
      const recPurposeRule = SpreadsheetApp.newDataValidation()
        .requireValueInRange(assetSheet.getRange('C5:C'), true)
        .setAllowInvalid(true)
        .build();
      recordSheet.getRange('K2:K500').setDataValidation(recPurposeRule);
    }

    SpreadsheetApp.flush();

    return {
      success: true,
      message: `分頁 8 與分頁 7 動態開放範圍驗證清單全域更新成功！`,
      cardRowsProcessed: updatedRows.length,
      bankCountInAssetSheet: Object.keys(bankMap).length,
      bankMap: bankMap,
      details: updatedRows
    };
  } catch (error) {
    Logger.log('refreshCardAccountDropdowns 失敗: ' + error.message);
    return {
      success: false,
      error: error.message || '刷新動態下拉選單失敗'
    };
  }
}

/**
 * 一次性修復/分離分頁「7. 信用卡消費明細」之所有欄位資料驗證：
 * 1. 徹底清除 B 欄（消費日期）殘留的舊發卡銀行驗證（消除「輸入的值必須介於指定的範圍之間」警告）
 * 2. 獨立配置 E 欄（消費項目）與 F 欄（支付通道）之驗證清單
 * 3. 清除 G、I、J、L 欄非下拉欄位的多餘驗證
 */
function fixCreditCardSheetValidation() {
  try {
    const ss = getSpreadsheet();
    if (!ss) throw new Error('無法取得試算表實例');
    const recordSheet = ss.getSheetByName(SHEET_NAMES.CC_RECORD);
    if (!recordSheet) throw new Error(`找不到分頁: ${SHEET_NAMES.CC_RECORD}`);

    const cardSheet = ss.getSheetByName(SHEET_NAMES.CC_CARDS);
    const assetSheet = ss.getSheetByName(SHEET_NAMES.ASSET);

    // 1. 徹底清除 B 欄（消費日期）殘留的舊發卡銀行驗證，並設定日期格式
    recordSheet.getRange('B2:B1000').clearDataValidations();
    recordSheet.getRange('B2:B1000').setNumberFormat('yyyy/mm/dd').setHorizontalAlignment('center');

    // 2. 清除 G (金額), I (調度日), J (週期), L (備註) 的多餘驗證
    recordSheet.getRange('G2:G1000').clearDataValidations();
    recordSheet.getRange('G2:G1000').setNumberFormat('#,##0');
    recordSheet.getRange('I2:I1000').clearDataValidations();
    recordSheet.getRange('I2:I1000').setNumberFormat('yyyy/mm/dd').setHorizontalAlignment('center');
    recordSheet.getRange('J2:J1000').clearDataValidations();
    recordSheet.getRange('J2:J1000').setNumberFormat('@').setHorizontalAlignment('center');
    recordSheet.getRange('L2:L1000').clearDataValidations();

    // 3 & 4. E 欄（消費項目）與 F 欄（支付通道）：嚴禁覆蓋既有規則，僅於完全無規則時建立最簡初始規則
    ensureSheet7DropdownIfEmpty_(recordSheet, 'E', 'E2:E1000');
    ensureSheet7DropdownIfEmpty_(recordSheet, 'F', 'F2:F1000');

    // 5. 確保 C 欄（發卡銀行）與 D 欄（卡片）連動分頁 8
    if (cardSheet) {
      const bankRule = SpreadsheetApp.newDataValidation()
        .requireValueInRange(cardSheet.getRange('A2:A'), true)
        .setAllowInvalid(true)
        .build();
      recordSheet.getRange('C2:C1000').setDataValidation(bankRule);

      const cardRule = SpreadsheetApp.newDataValidation()
        .requireValueInRange(cardSheet.getRange('D2:D'), true)
        .setAllowInvalid(true)
        .build();
      recordSheet.getRange('D2:D1000').setDataValidation(cardRule);
    }

    // 6. 確保 H 欄（撥款狀態）與 K 欄（扣款名目）
    const dispatchRule = SpreadsheetApp.newDataValidation()
      .requireValueInList(['待撥款', '已撥款'], true)
      .setAllowInvalid(false)
      .build();
    recordSheet.getRange('H2:H1000').setDataValidation(dispatchRule).setHorizontalAlignment('center');

    if (assetSheet) {
      const purposeRule = SpreadsheetApp.newDataValidation()
        .requireValueInRange(assetSheet.getRange('C5:C'), true)
        .setAllowInvalid(true)
        .build();
      recordSheet.getRange('K2:K1000').setDataValidation(purposeRule);
    }

    SpreadsheetApp.flush();
    Logger.log('分頁 7 所有欄位資料驗證已徹底重整與修復完畢！（B欄舊發卡銀行驗證已清除）');
    return {
      success: true,
      message: '分頁 7 所有欄位資料驗證已徹底重整與修復完畢！（B欄舊發卡銀行驗證已清除）'
    };
  } catch (error) {
    Logger.log('fixCreditCardSheetValidation 失敗: ' + error.message);
    return {
      success: false,
      error: error.message || '修復資料驗證失敗'
    };
  }
}

/**
 * 檢查並修復分頁「7. 信用卡消費明細」中因 Checkbox 或預設驗證導致資料被寫在第 500+ 列的落單紀錄，
 * 自動將其移回從第 2 列起連續排列。
 */
function fixCreditCardRecordsRowPosition() {
  try {
    const ss = getSpreadsheet();
    if (!ss) throw new Error('無法取得試算表實例');
    const sheet = ss.getSheetByName(SHEET_NAMES.CC_RECORD);
    if (!sheet) throw new Error(`找不到分頁: ${SHEET_NAMES.CC_RECORD}`);

    const maxRows = sheet.getMaxRows();
    if (maxRows < 2) return { success: true, message: '分頁列數小於 2，無需調整' };

    // 讀取從第 2 列到最後一列的所有資料 (12 欄: A~L)
    const allValues = sheet.getRange(2, 1, maxRows - 1, 12).getValues();

    const validRows = [];
    const strayRowIndexes = [];

    for (let i = 0; i < allValues.length; i++) {
      const row = allValues[i];
      const actualRowNumber = i + 2;
      const date = row[1];
      const bank = String(row[2] || '').trim();
      const card = String(row[3] || '').trim();
      const amount = Number(row[6]) || 0;

      // 若有消費日期、發卡銀行或金額，視為有效交易紀錄
      if (date || bank || card || amount > 0) {
        // 若扣款名目為空或誤記為「信用卡扣繳戶」，自動校正為「日常開銷」
        const curPurpose = String(row[10] || '').trim();
        if (!curPurpose || curPurpose === '信用卡扣繳戶') {
          row[10] = '日常開銷';
        }
        validRows.push(row);
        if (actualRowNumber > validRows.length + 1) {
          strayRowIndexes.push(actualRowNumber);
        }
      }
    }

    if (validRows.length === 0) {
      return {
        success: true,
        message: '分頁 7 目前尚無任何已填寫的刷卡資料。'
      };
    }

    // 將所有有效資料依序重新寫入第 2 列起（含自動校正之名目）
    sheet.getRange(2, 1, validRows.length, 12).setValues(validRows);

    // 清除原本被填寫在下方的落單列 (從 validRows.length + 2 列到 maxRows)
    const rowsToClear = maxRows - validRows.length - 1;
    if (rowsToClear > 0) {
      sheet.getRange(validRows.length + 2, 1, rowsToClear, 12).clearContent();
    }

    SpreadsheetApp.flush();

    return {
      success: true,
      movedCount: validRows.length,
      strayOriginalRows: strayRowIndexes,
      message: `已成功將位於第 ${strayRowIndexes.join(', ')} 列的 ${validRows.length} 筆刷卡紀錄自動移回從第 2 列起排列！`
    };
  } catch (error) {
    Logger.log('fixCreditCardRecordsRowPosition 失敗: ' + error.message);
    return {
      success: false,
      error: error.message || '重整刷卡紀錄列位置失敗'
    };
  }
}

/**
 * 系統診斷函式：檢測分頁 4、5、7 的實際資料列數、第一空白列、落單紀錄及資料驗證狀態
 */
function diagnoseSystem() {
  try {
    const ss = getSpreadsheet();
    if (!ss) throw new Error('無法取得試算表實例');

    const s4 = ss.getSheetByName(SHEET_NAMES.RECORD);
    const s5 = ss.getSheetByName(SHEET_NAMES.ASSET);
    const s7 = ss.getSheetByName(SHEET_NAMES.CC_RECORD);

    const report = {
      timestamp: new Date().toISOString(),
      sheet4: {},
      sheet5: {},
      sheet7: {}
    };

    if (s4) {
      const lastRow = s4.getLastRow();
      const maxRows = s4.getMaxRows();
      report.sheet4.lastRow = lastRow;
      report.sheet4.maxRows = maxRows;

      let firstEmptyRow = 2;
      let validCount = 0;
      const strayRows = [];
      const checkRange = Math.max(lastRow, 2) - 1;

      if (rowsToCheck = checkRange > 0) {
        const vals = s4.getRange(2, 1, checkRange, 7).getValues();
        let foundEmpty = false;
        for (let i = 0; i < vals.length; i++) {
          const row = vals[i];
          const rowNum = i + 2;
          const hasDate = row[0] !== '' && row[0] !== null;
          const hasBank = String(row[1] || '').trim() !== '';
          const hasAmount = (row[5] !== '' && row[5] !== null && Number(row[5]) > 0) ||
                            (row[6] !== '' && row[6] !== null && Number(row[6]) > 0);

          if (hasDate || hasBank || hasAmount) {
            validCount++;
            if (foundEmpty) {
              strayRows.push({ row: rowNum, data: row });
            }
          } else {
            if (!foundEmpty) {
              firstEmptyRow = rowNum;
              foundEmpty = true;
            }
          }
        }
        if (!foundEmpty) {
          firstEmptyRow = checkRange + 2;
        }
      }

      report.sheet4.firstEmptyRow = firstEmptyRow;
      report.sheet4.validCount = validCount;
      report.sheet4.strayRowsCount = strayRows.length;
      report.sheet4.strayRowsPreview = strayRows.slice(0, 10);

      if (lastRow >= 2) {
        const topCount = Math.min(5, lastRow - 1);
        report.sheet4.head = s4.getRange(2, 1, topCount, 7).getValues();
        const btmCount = Math.min(5, lastRow - 1);
        report.sheet4.tail = s4.getRange(Math.max(2, lastRow - btmCount + 1), 1, btmCount, 7).getValues();
      }

      const validations = [];
      for (let c = 1; c <= 7; c++) {
        const rule = s4.getRange(2, c).getDataValidation();
        validations.push({
          col: c,
          hasRule: !!rule,
          criteriaType: rule ? String(rule.getCriteriaType()) : null
        });
      }
      report.sheet4.validations = validations;
    }

    if (s5) {
      report.sheet5.lastRow = s5.getLastRow();
    }
    if (s7) {
      report.sheet7.lastRow = s7.getLastRow();
    }

    return {
      success: true,
      report: report
    };
  } catch (error) {
    return {
      success: false,
      error: error.message || '診斷執行失敗'
    };
  }
}

/**
 * 檢查並修復分頁「4. 儲蓄與分配紀錄」中因格式設定或預設驗證導致資料被寫在第 500+ 列的落單紀錄，
 * 自動將其移回從第 2 列起連續排列。
 */
function fixRecordSheetRowPosition() {
  try {
    const ss = getSpreadsheet();
    if (!ss) throw new Error('無法取得試算表實例');
    const sheet = ss.getSheetByName(SHEET_NAMES.RECORD);
    if (!sheet) throw new Error(`找不到分頁: ${SHEET_NAMES.RECORD}`);

    const maxRows = sheet.getMaxRows();
    if (maxRows < 2) return { success: true, message: '分頁列數小於 2，無需調整' };

    const lastRow = sheet.getLastRow();
    const rowsToCheck = Math.max(lastRow, 2) - 1;
    const allValues = sheet.getRange(2, 1, rowsToCheck, 7).getValues();

    const validRows = [];
    const strayRowIndexes = [];

    for (let i = 0; i < allValues.length; i++) {
      const row = allValues[i];
      const actualRowNumber = i + 2;
      const date = row[0];
      const bank = String(row[1] || '').trim();
      const income = row[5];
      const expense = row[6];

      const hasDate = date !== '' && date !== null;
      const hasBank = bank !== '';
      const hasAmount = (income !== '' && income !== null && Number(income) > 0) ||
                        (expense !== '' && expense !== null && Number(expense) > 0);

      if (hasDate || hasBank || hasAmount) {
        validRows.push(row);
        if (actualRowNumber > validRows.length + 1) {
          strayRowIndexes.push(actualRowNumber);
        }
      }
    }

    if (validRows.length === 0) {
      return {
        success: true,
        message: '分頁 4 目前尚無任何已填寫的交易資料。'
      };
    }

    if (strayRowIndexes.length === 0) {
      return {
        success: true,
        message: `分頁 4 目前共有 ${validRows.length} 筆資料，且已依序從第 2 列起排列正常。`
      };
    }

    // 將所有有效資料依序重新寫入第 2 列起
    sheet.getRange(2, 1, validRows.length, 7).setValues(validRows);

    // 清除原本被填寫在下方的落單列
    const rowsToClear = rowsToCheck - validRows.length;
    if (rowsToClear > 0) {
      sheet.getRange(validRows.length + 2, 1, rowsToClear, 7).clearContent();
    }

    SpreadsheetApp.flush();

    return {
      success: true,
      movedCount: validRows.length,
      strayOriginalRows: strayRowIndexes,
      message: `已成功將位於第 ${strayRowIndexes.join(', ')} 列的 ${validRows.length} 筆交易紀錄自動移回從第 2 列起連續排列！`
    };
  } catch (error) {
    Logger.log('fixRecordSheetRowPosition 失敗: ' + error.message);
    return {
      success: false,
      error: error.message || '重整交易紀錄列位置失敗'
    };
  }
}

// ============================================================================
// ⚡ 每日速記模組 (v1.6.0) — 分頁 9：9. 每日消費流水
// ============================================================================

/**
 * 確保「9. 每日消費流水」工作表存在，若不存在則自動建立並初始化標題與格式
 * 欄位：A:消費日期 | B:消費項目 | C:實付金額 | D:類型 | E:原始速記字串
 * @param {Spreadsheet} ss
 * @returns {Sheet}
 */
function ensureDailyLogSheet_(ss) {
  let sheet = ss.getSheetByName(SHEET_NAMES.DAILY_LOG);
  if (!sheet) {
    sheet = ss.insertSheet(SHEET_NAMES.DAILY_LOG);
    const headers = ['消費日期', '消費項目', '實付金額', '類型', '原始速記字串'];
    const headerRange = sheet.getRange(1, 1, 1, headers.length);
    headerRange.setValues([headers]);
    headerRange.setFontWeight('bold')
      .setBackground('#1e293b')
      .setFontColor('#f8fafc')
      .setHorizontalAlignment('center');
    sheet.setFrozenRows(1);
    sheet.setColumnWidth(1, 115);
    sheet.setColumnWidth(2, 140);
    sheet.setColumnWidth(3, 100);
    sheet.setColumnWidth(4, 100);
    sheet.setColumnWidth(5, 220);
  }
  return sheet;
}

/**
 * 供手動執行的初始化函式：建立「9. 每日消費流水」分頁
 */
function setupDailyLogSheet() {
  const ss = getSpreadsheet();
  if (!ss) throw new Error('無法取得試算表實例');
  ensureDailyLogSheet_(ss);
  SpreadsheetApp.flush();
  return { success: true, message: `已確認分頁「${SHEET_NAMES.DAILY_LOG}」就緒。` };
}

/**
 * 動態向下搜尋「9. 每日消費流水」從第 2 列起第一個真正空白列 (A、B 欄皆空)
 * @param {Sheet} sheet
 * @returns {number} 實際列號 (1-indexed)
 */
function getNextEmptyDailyLogRow_(sheet) {
  const lastRow = sheet.getLastRow();
  if (lastRow < 2) return 2;
  const checkRows = lastRow - 1;
  const values = sheet.getRange(2, 1, checkRows, 2).getValues();
  for (let i = 0; i < values.length; i++) {
    const colA = values[i][0];
    const colB = String(values[i][1] || '').trim();
    if ((colA === '' || colA === null) && colB === '') {
      return i + 2;
    }
  }
  return lastRow + 1;
}

/**
 * 將任意日期值正規化為 { ymd: 'YYYY/MM/DD', year, month, day }
 * @param {Date|string} rawDate
 * @returns {Object|null}
 */
function normalizeDateInfo_(rawDate) {
  if (!rawDate) return null;
  let y, m, d;
  if (rawDate instanceof Date && !isNaN(rawDate.getTime())) {
    const formatted = Utilities.formatDate(rawDate, Session.getScriptTimeZone() || 'Asia/Taipei', 'yyyy/MM/dd');
    const parts = formatted.split('/');
    y = parseInt(parts[0], 10);
    m = parseInt(parts[1], 10);
    d = parseInt(parts[2], 10);
  } else {
    const str = String(rawDate).trim();
    const match = str.match(/^(\d{4})[\/\-](\d{1,2})[\/\-](\d{1,2})/);
    if (!match) return null;
    y = parseInt(match[1], 10);
    m = parseInt(match[2], 10);
    d = parseInt(match[3], 10);
  }
  if (isNaN(y) || isNaN(m) || isNaN(d) || m < 1 || m > 12 || d < 1 || d > 31) return null;
  const pad2 = n => (n < 10 ? '0' + n : String(n));
  return {
    ymd: `${y}/${pad2(m)}/${pad2(d)}`,
    year: y,
    month: m,
    day: d
  };
}

/**
 * 解析金額運算式：支援純數字、加法 (210+225)、分帳斜線 (846/1646)
 * @param {string} expr
 * @returns {number|null}
 */
function parseQuickAmountExpr_(expr) {
  if (!expr) return null;
  let cleaned = String(expr).replace(/[,，\s元$]/g, '').trim();
  if (!cleaned) return null;

  // 若包含斜線，取斜線前的實付金額部分 (如 846/1646 ➔ 846)
  if (cleaned.indexOf('/') !== -1) {
    cleaned = cleaned.split('/')[0].trim();
  }
  if (!cleaned) return null;

  // 若包含加號，加總所有項次 (如 210+225 ➔ 435)
  if (cleaned.indexOf('+') !== -1) {
    const parts = cleaned.split('+');
    let sum = 0;
    let validCount = 0;
    for (let i = 0; i < parts.length; i++) {
      const p = parts[i].trim();
      if (!p) continue;
      if (!/^\d+(\.\d+)?$/.test(p)) return null;
      const num = parseFloat(p);
      if (isNaN(num)) return null;
      sum += num;
      validCount++;
    }
    return validCount > 0 ? Math.round(sum * 100) / 100 : null;
  }

  // 純數字檢查（允許尾端附加非數字備註前之數值，但必須以數字開頭）
  const numMatch = cleaned.match(/^(\d+(?:\.\d+)?)/);
  if (!numMatch) return null;
  const val = parseFloat(numMatch[1]);
  return !isNaN(val) && val > 0 ? Math.round(val * 100) / 100 : null;
}

/**
 * 解析並儲存每日速記（支援單行或多行貼上）
/**
 * 解析單筆每日速記文字行（共用規則：三餐縮寫 B/L/D、+ 加總、/ 分帳、收到沖銷收回）
 * @param {string} rawLine 單行速記文字
 * @param {string} dateYMD 正規化日期 YYYY/MM/DD
 * @returns {Object} { ok: true, entry } 或 { ok: false, warning }
 */
function parseSingleQuickLogLine_(rawLine, dateYMD) {
  const line = String(rawLine || '').trim();
  if (!line) {
    return { ok: false, warning: '速記內容不可為空' };
  }

  const MEAL_MAP = {
    'B': '早餐',
    'L': '午餐',
    'D': '晚餐'
  };

  // 代墊收回辨識（含「收到」字眼，如：以上收到1050）
  if (line.indexOf('收到') !== -1) {
    const afterReceived = line.slice(line.indexOf('收到') + 2);
    const amtMatch = afterReceived.match(/(\d[\d,，.+\/]*)/) || line.match(/(\d[\d,，.+\/]*)/);
    const amt = amtMatch ? parseQuickAmountExpr_(amtMatch[1]) : null;
    if (amt && amt > 0) {
      return {
        ok: true,
        entry: {
          date: dateYMD,
          item: '代墊收回',
          amount: amt,
          type: '沖銷收回',
          raw: line
        }
      };
    }
    return { ok: false, warning: `「${line}」未偵測到收回金額，已略過` };
  }

  // 一般消費行解析（格式：項目-金額，如 B-75、L-210+225、D-846/1646、貝果-65）
  let rawItem = '';
  let amountPart = '';
  const dashIdx = line.search(/[-－—]/);

  if (dashIdx !== -1) {
    rawItem = line.slice(0, dashIdx).trim();
    amountPart = line.slice(dashIdx + 1).trim();
  } else {
    // 容錯：若以空白分隔品項與金額 (如「貝果 65」)
    const spaceMatch = line.match(/^(.+?)\s+(\d[\d,，.+\/]*)$/);
    if (spaceMatch) {
      rawItem = spaceMatch[1].trim();
      amountPart = spaceMatch[2].trim();
    } else {
      return { ok: false, warning: `「${line}」缺少金額或格式不符，已略過` };
    }
  }

  if (!rawItem) {
    return { ok: false, warning: `「${line}」缺少消費項目，已略過` };
  }

  const upperKey = rawItem.toUpperCase();
  const itemName = MEAL_MAP[upperKey] || rawItem;

  if (!amountPart) {
    return { ok: false, warning: `「${line}」尚未填寫金額，已略過` };
  }

  const amount = parseQuickAmountExpr_(amountPart);
  if (!amount || amount <= 0) {
    return { ok: false, warning: `「${line}」無法解析有效金額，已略過` };
  }

  return {
    ok: true,
    entry: {
      date: dateYMD,
      item: itemName,
      amount: amount,
      type: '支出',
      raw: line
    }
  };
}

/**
 * 解析並儲存每日速記（支援單行或多行貼上）
 * 寫入「9. 每日消費流水」並直接回傳含真實 rowIndex 之 addedItems 供前端樂觀更新補齊
 * @param {string} rawText 原始速記文字
 * @param {string} targetDate 目標基準日期 (YYYY-MM-DD 或 YYYY/MM/DD，預設今日)
 * @returns {Object}
 */
function parseAndSaveQuickLog(rawText, targetDate) {
  try {
    if (!rawText || !String(rawText).trim()) {
      return { success: false, error: '請輸入速記內容' };
    }

    const ss = getSpreadsheet();
    if (!ss) throw new Error('無法取得試算表實例');
    const sheet = ensureDailyLogSheet_(ss);

    const tz = Session.getScriptTimeZone() || 'Asia/Taipei';
    const todayInfo = normalizeDateInfo_(Utilities.formatDate(new Date(), tz, 'yyyy/MM/dd'));
    const baseDateInfo = normalizeDateInfo_(targetDate) || todayInfo;

    let currentDate = baseDateInfo.ymd;
    let currentYear = baseDateInfo.year;
    let currentMonth = baseDateInfo.month;
    const baseYear = baseDateInfo.year;
    const baseMonth = baseDateInfo.month;
    const baseDay = baseDateInfo.day;
    const pad2 = n => (n < 10 ? '0' + n : String(n));

    const lines = String(rawText).split(/\r?\n/);
    const parsedEntries = [];
    const warnings = [];

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i].trim();
      if (!line) continue;

      // 1. 忽略分隔線與結尾標記 (如 ---、()結()、--- ()結() ---)
      if (/^[-=─━\s]*(\(\s*\)結\(\s*\))?[-=─━\s]*$/.test(line) &&
          (line.indexOf('-') !== -1 || line.indexOf('─') !== -1 || line.indexOf('結') !== -1 || line.indexOf('=') !== -1)) {
        continue;
      }

      // 2. 日期行辨識 (如 12/07、2026/12/07、12/7 (日))，支援跨年週期 (12/06 ~ 01/05) 自動進位/退位
      const dateMatch = line.match(/^(?:(\d{4})[\/\-])?(\d{1,2})[\/\-](\d{1,2})(?:\s*[\(（]?[日一二三四五六週星期]{1,2}[\)）]?)?$/);
      if (dateMatch) {
        const m = parseInt(dateMatch[2], 10);
        const d = parseInt(dateMatch[3], 10);
        let y;
        if (dateMatch[1]) {
          y = parseInt(dateMatch[1], 10);
        } else if (baseMonth === 12 && m === 1 && d <= 5) {
          y = baseYear + 1;
        } else if (baseMonth === 1 && baseDay <= 5 && m === 12 && d >= 6) {
          y = baseYear - 1;
        } else if (currentMonth === 12 && m === 1 && d <= 5) {
          y = currentYear + 1;
        } else {
          y = baseYear;
        }
        if (m >= 1 && m <= 12 && d >= 1 && d <= 31) {
          currentYear = y;
          currentMonth = m;
          currentDate = `${y}/${pad2(m)}/${pad2(d)}`;
          continue;
        }
      }

      // 3. 單行消費 / 代墊收回解析
      const parsed = parseSingleQuickLogLine_(line, currentDate);
      if (parsed.ok) {
        parsedEntries.push(parsed.entry);
      } else if (parsed.warning) {
        warnings.push(parsed.warning);
      }
    }

    if (parsedEntries.length === 0) {
      return {
        success: false,
        savedCount: 0,
        addedItems: [],
        warnings: warnings,
        error: warnings.length > 0 ? warnings.join('；') : '未偵測到可寫入的消費紀錄'
      };
    }

    // 寫入「9. 每日消費流水」
    const startRow = getNextEmptyDailyLogRow_(sheet);
    const neededLastRow = startRow + parsedEntries.length - 1;
    if (neededLastRow > sheet.getMaxRows()) {
      sheet.insertRowsAfter(sheet.getMaxRows(), neededLastRow - sheet.getMaxRows() + 20);
    }

    const rowsToWrite = parsedEntries.map(e => [
      e.date,
      e.item,
      e.amount,
      e.type,
      e.raw
    ]);

    const targetRange = sheet.getRange(startRow, 1, rowsToWrite.length, 5);
    targetRange.setValues(rowsToWrite);
    sheet.getRange(startRow, 1, rowsToWrite.length, 1).setNumberFormat('yyyy/mm/dd');
    sheet.getRange(startRow, 3, rowsToWrite.length, 1).setNumberFormat('#,##0');

    SpreadsheetApp.flush();

    // 組裝回傳物件，每筆附上真實試算表列號 rowIndex
    const addedItems = parsedEntries.map((e, idx) => ({
      rowIndex: startRow + idx,
      source: 'daily',
      date: e.date,
      item: e.item,
      amount: e.amount,
      type: e.type,
      raw: e.raw,
      displayText: e.raw || `${e.item}-${e.amount}`,
      isCreditCard: false,
      isPending: false,
      isReimburse: e.type === '沖銷收回'
    }));

    let msg = `已寫入 ${addedItems.length} 筆每日速記`;
    if (warnings.length > 0) {
      msg += `（提醒：${warnings.join('；')}）`;
    }

    return {
      success: true,
      savedCount: addedItems.length,
      addedItems: addedItems,
      savedItems: addedItems,
      warnings: warnings,
      lastDate: addedItems[addedItems.length - 1].date,
      message: msg
    };
  } catch (error) {
    Logger.log('parseAndSaveQuickLog 失敗: ' + error.message);
    return {
      success: false,
      error: error.message || '寫入每日速記失敗'
    };
  }
}

/**
 * 更新「9. 每日消費流水」指定列之速記內容
 * @param {number} rowIndex 試算表實際列號 (>= 2)
 * @param {string} newRawText 新的原始速記字串
 * @param {string} newDate 新的消費日期 (YYYY-MM-DD 或 YYYY/MM/DD)
 * @returns {Object}
 */
function updateQuickLogRow(rowIndex, newRawText, newDate) {
  try {
    const idx = parseInt(rowIndex, 10);
    if (isNaN(idx) || idx < 2) {
      return { success: false, error: '無效的列號（必須 >= 2）' };
    }

    const ss = getSpreadsheet();
    if (!ss) throw new Error('無法取得試算表實例');
    const sheet = ensureDailyLogSheet_(ss);
    if (idx > sheet.getLastRow()) {
      return { success: false, error: `找不到第 ${idx} 列資料，請重新整理後再試` };
    }

    const existingDateRaw = sheet.getRange(idx, 1).getValue();
    const dateInfo = normalizeDateInfo_(newDate) || normalizeDateInfo_(existingDateRaw);
    if (!dateInfo) {
      return { success: false, error: '日期格式無效' };
    }

    const parsed = parseSingleQuickLogLine_(newRawText, dateInfo.ymd);
    if (!parsed.ok) {
      return { success: false, error: parsed.warning || '無法解析新的速記內容' };
    }

    const entry = parsed.entry;
    sheet.getRange(idx, 1, 1, 5).setValues([[
      entry.date,
      entry.item,
      entry.amount,
      entry.type,
      entry.raw
    ]]);
    sheet.getRange(idx, 1).setNumberFormat('yyyy/mm/dd');
    sheet.getRange(idx, 3).setNumberFormat('#,##0');
    SpreadsheetApp.flush();

    const updatedItem = {
      rowIndex: idx,
      source: 'daily',
      date: entry.date,
      item: entry.item,
      amount: entry.amount,
      type: entry.type,
      raw: entry.raw,
      displayText: entry.raw || `${entry.item}-${entry.amount}`,
      isCreditCard: false,
      isPending: false,
      isReimburse: entry.type === '沖銷收回'
    };

    return {
      success: true,
      updatedItem: updatedItem,
      message: '已更新速記內容！'
    };
  } catch (error) {
    Logger.log('updateQuickLogRow 失敗: ' + error.message);
    return {
      success: false,
      error: error.message || '更新速記失敗'
    };
  }
}

/**
 * 刪除「9. 每日消費流水」指定列
 * @param {number} rowIndex 試算表實際列號 (>= 2)
 * @returns {Object}
 */
function deleteQuickLogRow(rowIndex) {
  try {
    const idx = parseInt(rowIndex, 10);
    if (isNaN(idx) || idx < 2) {
      return { success: false, error: '無效的列號（必須 >= 2）' };
    }

    const ss = getSpreadsheet();
    if (!ss) throw new Error('無法取得試算表實例');
    const sheet = ensureDailyLogSheet_(ss);
    if (idx > sheet.getLastRow()) {
      return { success: false, error: `找不到第 ${idx} 列資料，請重新整理後再試` };
    }

    sheet.deleteRow(idx);
    SpreadsheetApp.flush();

    return {
      success: true,
      deletedRowIndex: idx,
      message: '已刪除該筆速記！'
    };
  } catch (error) {
    Logger.log('deleteQuickLogRow 失敗: ' + error.message);
    return {
      success: false,
      error: error.message || '刪除速記失敗'
    };
  }
}

/**
 * 讀取整週期每日消費流水（每月 06 日 ～ 次月 05 日，合併分頁 9 一般速記 + 分頁 7 信用卡消費動態狀態）
 * 全面採用 getDataRange().getValues() 一次性讀取並於記憶體內過濾以極大化效能
 * @param {string} cycleYearMonth 週期起始月份，格式 "YYYY-MM"（如 "2026-11" 代表 2026/11/06 - 2026/12/05；未傳則依今日日期自動判定）
 * @returns {Object}
 */
function getMonthlyDailyLogs(cycleYearMonth) {
  try {
    const ss = getSpreadsheet();
    if (!ss) throw new Error('無法取得試算表實例');

    const tz = Session.getScriptTimeZone() || 'Asia/Taipei';
    const now = new Date();
    const todayYear = parseInt(Utilities.formatDate(now, tz, 'yyyy'), 10);
    const todayMonth = parseInt(Utilities.formatDate(now, tz, 'MM'), 10);
    const todayDay = parseInt(Utilities.formatDate(now, tz, 'dd'), 10);

    // 預設依今日日期判定所屬週期：>= 6 號歸屬當月週期，<= 5 號歸屬上月開啟之週期
    let targetYear = todayYear;
    let targetMonth = todayMonth;
    if (todayDay <= 5) {
      if (targetMonth === 1) {
        targetYear -= 1;
        targetMonth = 12;
      } else {
        targetMonth -= 1;
      }
    }

    if (cycleYearMonth && /^\d{4}-\d{1,2}$/.test(String(cycleYearMonth).trim())) {
      const ymParts = String(cycleYearMonth).trim().split('-');
      targetYear = parseInt(ymParts[0], 10);
      targetMonth = parseInt(ymParts[1], 10);
    }

    const pad2 = n => (n < 10 ? '0' + n : String(n));
    const normalizedYM = `${targetYear}-${pad2(targetMonth)}`;

    // 計算週期起訖日：當月 06 日 ～ 次月 05 日（12 月自動跨年為隔年 01/05）
    const endYear = targetMonth === 12 ? targetYear + 1 : targetYear;
    const endMonth = targetMonth === 12 ? 1 : targetMonth + 1;
    const startYMD = `${targetYear}/${pad2(targetMonth)}/06`;
    const endYMD = `${endYear}/${pad2(endMonth)}/05`;
    const cycleRangeLabel = `${startYMD} - ${endYMD}`;
    const cycleShortLabel = `${pad2(targetMonth)}/06 ~ ${pad2(endMonth)}/05`;

    const dayMap = {};

    const ensureDayBucket = (dateInfo) => {
      if (!dayMap[dateInfo.ymd]) {
        const jsDate = new Date(dateInfo.year, dateInfo.month - 1, dateInfo.day);
        const weekdays = ['日', '一', '二', '三', '四', '五', '六'];
        dayMap[dateInfo.ymd] = {
          date: dateInfo.ymd,
          shortDate: `${pad2(dateInfo.month)}/${pad2(dateInfo.day)}`,
          weekday: weekdays[jsDate.getDay()],
          dayTotal: 0,
          entries: []
        };
      }
      return dayMap[dateInfo.ymd];
    };

    let monthlyTotalExpense = 0;
    let monthlyReimbursed = 0;
    let totalCount = 0;

    // 1. 一次性讀取「9. 每日消費流水」並於記憶體內過濾 [startYMD, endYMD]
    const dailySheet = ensureDailyLogSheet_(ss);
    const dailyAllValues = dailySheet.getDataRange().getValues();
    for (let i = 1; i < dailyAllValues.length; i++) {
      const row = dailyAllValues[i];
      const dateInfo = normalizeDateInfo_(row[0]);
      if (!dateInfo || dateInfo.ymd < startYMD || dateInfo.ymd > endYMD) continue;

      const item = String(row[1] || '').trim();
      const amount = Number(row[2]) || 0;
      const type = String(row[3] || '').trim() || '支出';
      const raw = String(row[4] || '').trim();
      if (!item && amount === 0) continue;

      const bucket = ensureDayBucket(dateInfo);
      const isReimburse = (type === '沖銷收回');

      bucket.entries.push({
        rowIndex: i + 1, // 試算表實際列號 (1-indexed，i=1 即第 2 列)
        source: 'daily',
        date: dateInfo.ymd,
        item: item,
        amount: amount,
        type: type,
        raw: raw,
        displayText: raw || `${item}-${amount}`,
        isCreditCard: false,
        isPending: false,
        isReimburse: isReimburse
      });

      if (isReimburse) {
        bucket.dayTotal -= amount;
        monthlyTotalExpense -= amount;
        monthlyReimbursed += amount;
      } else {
        bucket.dayTotal += amount;
        monthlyTotalExpense += amount;
      }
      totalCount++;
    }

    // 2. 一次性讀取「7. 信用卡消費明細」並於記憶體內過濾 [startYMD, endYMD]
    const ccSheet = ss.getSheetByName(SHEET_NAMES.CC_RECORD);
    if (ccSheet) {
      const ccAllValues = ccSheet.getDataRange().getValues();
      for (let i = 1; i < ccAllValues.length; i++) {
        const row = ccAllValues[i];
        const dateInfo = normalizeDateInfo_(row[1]); // B 欄：消費日期
        if (!dateInfo || dateInfo.ymd < startYMD || dateInfo.ymd > endYMD) continue;

        const bank = String(row[2] || '').trim();
        const card = String(row[3] || '').trim();
        const item = String(row[4] || '').trim();
        const channel = String(row[5] || '').trim();
        const amount = Number(row[6]) || 0;
        const status = String(row[7] || '').trim() || '待撥款';
        const note = String(row[11] || '').trim();

        if (!bank && !card && !item && amount === 0) continue;

        const isPending = (status === '待撥款');
        const cardLabel = card || bank;
        const payMethod = channel ? `${channel}+${cardLabel}` : cardLabel;
        const suffix = isPending ? '-' : '-存';
        const displayText = `*${item || '刷卡'}-${payMethod}-${amount}${suffix}`;

        const bucket = ensureDayBucket(dateInfo);
        bucket.entries.push({
          rowIndex: i + 1,
          source: 'credit',
          date: dateInfo.ymd,
          item: item || '刷卡',
          amount: amount,
          type: '支出',
          raw: displayText,
          displayText: displayText,
          channel: channel,
          card: cardLabel,
          status: status,
          note: note,
          isCreditCard: true,
          isPending: isPending,
          isReimburse: false
        });

        bucket.dayTotal += amount;
        monthlyTotalExpense += amount;
        totalCount++;
      }
    }

    // 依真實日期升冪排列 (MM/06 ➔ (MM+1)/05)
    const days = Object.keys(dayMap)
      .sort((a, b) => a.localeCompare(b))
      .map(key => {
        const b = dayMap[key];
        b.dayTotal = Math.round(b.dayTotal * 100) / 100;
        return b;
      });

    return {
      success: true,
      yearMonth: normalizedYM,
      cycleStart: startYMD,
      cycleEnd: endYMD,
      cycleRangeLabel: cycleRangeLabel,
      cycleShortLabel: cycleShortLabel,
      monthlyTotalExpense: Math.round(monthlyTotalExpense * 100) / 100,
      monthlyReimbursed: Math.round(monthlyReimbursed * 100) / 100,
      totalCount: totalCount,
      days: days
    };
  } catch (error) {
    Logger.log('getMonthlyDailyLogs 失敗: ' + error.message);
    return {
      success: false,
      error: error.message || '讀取整月每日速記失敗'
    };
  }
}

// ============================================================================
// 💰 待收款專區（Accounts Receivable）模組 — 分頁 10：10. 待收款追蹤表
// ============================================================================

/**
 * 確保「10. 待收款追蹤表」存在並具標準表頭（A~G 欄）
 * A: 發生日期, B: 債務對象, C: 款項事由, D: 應收總額, E: 已收金額, F: 回補目標, G: 狀態
 * @param {Spreadsheet} ss
 * @returns {Sheet}
 */
function ensureReceivablesSheet_(ss) {
  let sheet = ss.getSheetByName(SHEET_NAMES.RECEIVABLES);
  if (!sheet) {
    sheet = ss.insertSheet(SHEET_NAMES.RECEIVABLES);
    const headers = ['發生日期', '債務對象', '款項事由', '應收總額', '已收金額', '回補目標', '狀態'];
    const headerRange = sheet.getRange(1, 1, 1, headers.length);
    headerRange.setValues([headers]);
    headerRange.setFontWeight('bold')
      .setBackground('#1e293b')
      .setFontColor('#f8fafc')
      .setHorizontalAlignment('center');
    sheet.setFrozenRows(1);
    sheet.setColumnWidth(1, 115);
    sheet.setColumnWidth(2, 120);
    sheet.setColumnWidth(3, 180);
    sheet.setColumnWidth(4, 110);
    sheet.setColumnWidth(5, 110);
    sheet.setColumnWidth(6, 200);
    sheet.setColumnWidth(7, 90);
  }
  return sheet;
}

/**
 * 供手動執行的初始化函式：建立「10. 待收款追蹤表」分頁
 */
function setupReceivablesSheet() {
  const ss = getSpreadsheet();
  if (!ss) throw new Error('無法取得試算表實例');
  ensureReceivablesSheet_(ss);
  SpreadsheetApp.flush();
  return { success: true, message: `已確認分頁「${SHEET_NAMES.RECEIVABLES}」就緒。` };
}

/**
 * 動態向下搜尋「10. 待收款追蹤表」從第 2 列起第一個真正空白列 (A、B 欄皆空)
 * @param {Sheet} sheet
 * @returns {number} 實際列號 (1-indexed)
 */
function getNextEmptyReceivableRow_(sheet) {
  const lastRow = sheet.getLastRow();
  if (lastRow < 2) return 2;
  const checkRows = lastRow - 1;
  const values = sheet.getRange(2, 1, checkRows, 2).getValues();
  for (let i = 0; i < values.length; i++) {
    const a = values[i][0];
    const b = values[i][1];
    if ((a === '' || a === null || a === undefined) &&
        (b === '' || b === null || b === undefined)) {
      return i + 2;
    }
  }
  return lastRow + 1;
}

/**
 * 讀取「10. 待收款追蹤表」，回傳所有狀態為「待收款」之明細與待收總額統計
 * @returns {Object} { success, totalReceivable, count, data }
 */
function getReceivables() {
  try {
    const ss = getSpreadsheet();
    if (!ss) throw new Error('無法取得試算表實例');
    const sheet = ensureReceivablesSheet_(ss);

    const lastRow = sheet.getLastRow();
    if (lastRow <= 1) {
      return {
        success: true,
        totalReceivable: 0,
        count: 0,
        data: []
      };
    }

    const allValues = sheet.getDataRange().getValues();
    const items = [];
    let totalReceivable = 0;

    for (let i = 1; i < allValues.length; i++) {
      const row = allValues[i];
      const rawDate = row[0];
      let formattedDate = '';
      let sortTime = 0;

      if (rawDate instanceof Date) {
        formattedDate = formatDate(rawDate);
        sortTime = rawDate.getTime();
      } else if (rawDate) {
        formattedDate = String(rawDate).trim();
        const parsed = Date.parse(formattedDate.replace(/\//g, '-'));
        if (!isNaN(parsed)) sortTime = parsed;
      }

      const targetPerson = String(row[1] || '').trim();
      const reason = String(row[2] || '').trim();
      const totalAmount = Number(row[3]) || 0;
      const receivedAmount = Number(row[4]) || 0;
      const returnTarget = String(row[5] || '').trim();
      const status = String(row[6] || '').trim();

      // 略過全空白列
      if (!formattedDate && !targetPerson && !reason && totalAmount === 0) {
        continue;
      }

      if (status !== '待收款') {
        continue;
      }

      const remainingAmount = Math.max(0, totalAmount - receivedAmount);
      const parts = returnTarget.split('|').map(s => s.trim());
      const targetBank = parts[0] || '';
      const targetAccount = parts[1] || '';
      const targetPurpose = parts[2] || '';

      totalReceivable += remainingAmount;

      items.push({
        rowIndex: i + 1,
        date: formattedDate,
        targetPerson: targetPerson,
        reason: reason,
        amount: totalAmount,
        receivedAmount: receivedAmount,
        remainingAmount: remainingAmount,
        returnTarget: returnTarget,
        targetBank: targetBank,
        targetAccount: targetAccount,
        targetPurpose: targetPurpose,
        status: status,
        _sortTime: sortTime
      });
    }

    // 依發生日期由新到舊排序
    items.sort((a, b) => {
      if (b._sortTime !== a._sortTime) return b._sortTime - a._sortTime;
      return b.rowIndex - a.rowIndex;
    });

    const cleanItems = items.map(item => ({
      rowIndex: item.rowIndex,
      date: item.date,
      targetPerson: item.targetPerson,
      reason: item.reason,
      amount: item.amount,
      receivedAmount: item.receivedAmount,
      remainingAmount: item.remainingAmount,
      returnTarget: item.returnTarget,
      targetBank: item.targetBank,
      targetAccount: item.targetAccount,
      targetPurpose: item.targetPurpose,
      status: item.status
    }));

    return {
      success: true,
      totalReceivable: totalReceivable,
      count: cleanItems.length,
      data: cleanItems
    };
  } catch (error) {
    Logger.log('getReceivables 失敗: ' + error.message);
    return {
      success: false,
      error: error.message || '讀取待收款清單失敗',
      totalReceivable: 0,
      count: 0,
      data: []
    };
  }
}

/**
 * 新增待收款 / 代墊款項至「10. 待收款追蹤表」
 * 若 payload.deductNow 為 true，同步在「4. 儲蓄與分配紀錄」寫入一筆對應支出紀錄（說明自動附帶 [待收] 標記）
 * @param {Object} payload { date, targetPerson, reason, amount, bank, account, purpose, deductNow }
 * @returns {Object} 執行結果
 */
function addReceivable(payload) {
  try {
    const ss = getSpreadsheet();
    if (!ss) throw new Error('無法取得試算表實例');
    const sheet = ensureReceivablesSheet_(ss);

    if (!payload) {
      throw new Error('未提供待收款資料');
    }

    const rawDate = String(payload.date || '').trim();
    const formattedDate = rawDate ? rawDate.replace(/-/g, '/') : formatDate(new Date());
    const targetPerson = String(payload.targetPerson || '').trim();
    const reason = String(payload.reason || '').trim();
    const numAmount = Number(payload.amount);
    const bank = String(payload.bank || '').trim();
    const account = String(payload.account || '').trim();
    const purpose = String(payload.purpose || '').trim();
    const deductNow = payload.deductNow !== false;

    if (!targetPerson) throw new Error('請輸入債務對象');
    if (!reason) throw new Error('請輸入款項事由');
    if (isNaN(numAmount) || numAmount <= 0) throw new Error('請輸入大於 0 的有效應收金額');
    if (!bank || !account || !purpose) throw new Error('請選擇完整的回補目標水庫（銀行 / 戶頭 / 名目）');

    const returnTarget = `${bank}|${account}|${purpose}`;
    const targetRow = getNextEmptyReceivableRow_(sheet);
    const maxRows = sheet.getMaxRows();
    if (targetRow > maxRows) {
      sheet.insertRowsAfter(maxRows, targetRow - maxRows);
    }

    const rowData = [
      formattedDate, // A: 發生日期
      targetPerson,  // B: 債務對象
      reason,        // C: 款項事由
      numAmount,     // D: 應收總額
      0,             // E: 已收金額
      returnTarget,  // F: 回補目標 (銀行|戶頭|名目)
      '待收款'       // G: 狀態
    ];

    sheet.getRange(targetRow, 1, 1, rowData.length).setValues([rowData]);
    sheet.getRange(targetRow, 1).setNumberFormat('yyyy/mm/dd').setHorizontalAlignment('center');
    sheet.getRange(targetRow, 4, 1, 2).setNumberFormat('#,##0');
    sheet.getRange(targetRow, 7).setHorizontalAlignment('center');

    // 若勾選同步扣款，寫入分頁 4 對應支出紀錄
    if (deductNow) {
      const txResult = recordTransaction({
        mode: 'single',
        date: formattedDate,
        bank: bank,
        account: account,
        purpose: purpose,
        type: 'expense',
        amount: numAmount,
        description: `[待收] ${targetPerson} - ${reason}`
      });
      if (!txResult || !txResult.success) {
        throw new Error('待收款已建檔，但同步扣除戶頭餘額失敗：' + (txResult ? txResult.error : '未知錯誤'));
      }
    }

    SpreadsheetApp.flush();

    return {
      success: true,
      rowIndex: targetRow,
      deducted: deductNow,
      message: deductNow
        ? `已新增待收款 $${numAmount.toLocaleString()}，並同步從 ${bank}-${account}(${purpose}) 扣款！`
        : `已新增待收款 $${numAmount.toLocaleString()}（僅建檔未扣款）！`
    };
  } catch (error) {
    Logger.log('addReceivable 失敗: ' + error.message);
    return {
      success: false,
      error: error.message || '新增待收款失敗'
    };
  }
}

/**
 * 結清或部分收回待收款項，並自動於「4. 儲蓄與分配紀錄」寫入收入紀錄回補指定水庫
 * @param {number} rowIndex 分頁 10 實際列號 (>= 2)
 * @param {number} receivedAmount 本次實收金額
 * @param {string} [targetBank] 回補銀行（未填則沿用該列預設）
 * @param {string} [targetAccount] 回補戶頭（未填則沿用該列預設）
 * @param {string} [targetPurpose] 回補名目（未填則沿用該列預設）
 * @returns {Object} 執行結果
 */
function settleReceivable(rowIndex, receivedAmount, targetBank, targetAccount, targetPurpose) {
  try {
    const ss = getSpreadsheet();
    if (!ss) throw new Error('無法取得試算表實例');
    const sheet = ensureReceivablesSheet_(ss);

    const rowNum = Number(rowIndex);
    if (isNaN(rowNum) || rowNum < 2 || rowNum > sheet.getLastRow()) {
      throw new Error(`無效的待收款列號: ${rowIndex}`);
    }

    const numReceived = Number(receivedAmount);
    if (isNaN(numReceived) || numReceived <= 0) {
      throw new Error('請輸入大於 0 的實收金額');
    }

    const row = sheet.getRange(rowNum, 1, 1, 7).getValues()[0];
    const targetPerson = String(row[1] || '').trim();
    const reason = String(row[2] || '').trim();
    const totalAmount = Number(row[3]) || 0;
    const prevReceived = Number(row[4]) || 0;
    const returnTarget = String(row[5] || '').trim();
    const currentStatus = String(row[6] || '').trim();

    if (!targetPerson && !reason && totalAmount === 0) {
      throw new Error('找不到該筆待收款紀錄');
    }
    if (currentStatus === '已結清') {
      throw new Error('此筆待收款已結清，無須重複操作');
    }

    const defaultParts = returnTarget.split('|').map(s => s.trim());
    const finalBank = String(targetBank || defaultParts[0] || '').trim();
    const finalAccount = String(targetAccount || defaultParts[1] || '').trim();
    const finalPurpose = String(targetPurpose || defaultParts[2] || '').trim();

    if (!finalBank || !finalAccount || !finalPurpose) {
      throw new Error('請指定完整的回補目標水庫（銀行 / 戶頭 / 名目）');
    }

    // 1. 累加已收金額，若已達應收總額則標記「已結清」
    const newReceived = prevReceived + numReceived;
    const isFullySettled = newReceived >= totalAmount;

    sheet.getRange(rowNum, 5).setValue(newReceived).setNumberFormat('#,##0');
    if (isFullySettled) {
      sheet.getRange(rowNum, 7).setValue('已結清').setHorizontalAlignment('center');
    }

    // 2. 自動寫入分頁 4 收入紀錄回補指定水庫
    const todayStr = formatDate(new Date());
    const descSuffix = isFullySettled ? '' : ' (部分還款)';
    const txResult = recordTransaction({
      mode: 'single',
      date: todayStr,
      bank: finalBank,
      account: finalAccount,
      purpose: finalPurpose,
      type: 'income',
      amount: numReceived,
      description: `收回待收款：${targetPerson}-${reason}${descSuffix}`
    });

    if (!txResult || !txResult.success) {
      throw new Error('待收款狀態已更新，但回補水庫寫入失敗：' + (txResult ? txResult.error : '未知錯誤'));
    }

    SpreadsheetApp.flush();

    const remainingAmount = Math.max(0, totalAmount - newReceived);
    return {
      success: true,
      isFullySettled: isFullySettled,
      newReceived: newReceived,
      remainingAmount: remainingAmount,
      message: isFullySettled
        ? `已全額結清「${targetPerson}」$${numReceived.toLocaleString()}，並自動回補至 ${finalBank}-${finalAccount}(${finalPurpose})！`
        : `已收回「${targetPerson}」$${numReceived.toLocaleString()}（剩餘未收 $${remainingAmount.toLocaleString()}），已回補至 ${finalBank}-${finalAccount}(${finalPurpose})！`
    };
  } catch (error) {
    Logger.log('settleReceivable 失敗: ' + error.message);
    return {
      success: false,
      error: error.message || '收款結清失敗'
    };
  }
}
