/**
 * Clean KENKOU ERP - 公式LINE・Googleフォーム受付 自動連携 Google Apps Script (GAS)
 * 個人様フォーム（12列）・法人様フォーム（18列・重複見出し＆複数シート）両対応版
 *
 * 【機能】
 * 1. Googleフォーム送信時（onFormSubmit）に、送信元のシート（個人／法人）を自動判定し Clean KENKOU ERP へ送信
 * 2. 法人フォームでセクション分岐により発生する重複見出し（例：「業種」「ごみの種類」の複数列）を
 *    空値で上書きせず自動マージして送信
 * 3. スプレッドシート末尾に管理用3列（ERP連携ステータス / ERP連携日時 / ERP管理番号・結果）を自動追加・記録
 * 4. メニューから「現在のシートテスト送信」「現在のシート未連携行送信」「全フォームシート一括送信」を実行可能
 *
 * 【セキュリティ注意】
 * WEBHOOK_SECRET は実運用キーをこのファイル（Git）に直書きせず、
 * GASエディタの「プロジェクトの設定 > スクリプト プロパティ」または上部メニューから設定してください。
 */

const ERP_CONFIG = {
  WEBHOOK_URL: 'https://cnwlcxfhxaugqtatibav.supabase.co/functions/v1/ingest-line-form',
  // スクリプトプロパティ 'ERP_WEBHOOK_SECRET' を優先参照し、未設定時のみ下記定数を使用します
  WEBHOOK_SECRET: 'PASTE_YOUR_WEBHOOK_SECRET_HERE',
};

// GASが自動管理する連携結果列
const STATUS_HEADERS = {
  status: 'ERP連携ステータス',
  syncedAt: 'ERP連携日時',
  result: 'ERP管理番号・結果',
};

const STATUS_HEADER_SET = new Set(Object.values(STATUS_HEADERS));

/**
 * スプレッドシートを開いたときにカスタムメニューを追加
 */
function onOpen() {
  SpreadsheetApp.getUi()
    .createMenu('Clean KENKOU ERP連携')
    .addItem('現在のシートの最新行をテスト送信', 'testSendLatestRow')
    .addItem('現在のシートの未連携行を送信', 'syncUnsentRows')
    .addItem('全フォームシート（個人・法人）の未連携行を一括送信', 'syncAllFormSheets')
    .addSeparator()
    .addItem('Webhookシークレットをプロパティに設定', 'promptAndSaveSecret')
    .addToUi();
}

/**
 * ダイアログからスクリプトプロパティへ WEBHOOK_SECRET を安全に保存
 */
function promptAndSaveSecret() {
  const ui = SpreadsheetApp.getUi();
  const res = ui.prompt(
    'ERP Webhook シークレット設定',
    'Clean KENKOU ERP 用の X-Webhook-Secret を入力してください（スクリプトプロパティに保存されます）:',
    ui.ButtonSet.OK_CANCEL
  );
  if (res.getSelectedButton() !== ui.Button.OK) return;
  const val = (res.getResponseText() || '').trim();
  if (!val) {
    ui.alert('空の値は保存できません。');
    return;
  }
  PropertiesService.getScriptProperties().setProperty('ERP_WEBHOOK_SECRET', val);
  ui.alert('保存しました。以降の送信ではスクリプトプロパティの値が使用されます。');
}

/**
 * Googleフォーム送信時トリガー用ハンドラ
 * ※ 1つのスプレッドシート内の別シート（個人／法人）どちらのフォームから送信されても e.range.getSheet() で自動処理されます
 */
function onFormSubmit(e) {
  try {
    const sheet = e && e.range ? e.range.getSheet() : SpreadsheetApp.getActiveSheet();
    if (!sheet || !isTargetFormSheet_(sheet)) return;

    const rowNumber = e && e.range ? e.range.getRow() : sheet.getLastRow();
    if (rowNumber <= 1) return;

    const lock = LockService.getScriptLock();
    lock.waitLock(10000);
    try {
      sendRowToErp_(sheet, rowNumber);
    } finally {
      lock.releaseLock();
    }
  } catch (err) {
    console.error('onFormSubmit error:', err);
  }
}

/**
 * メニュー用：現在表示中シートの最終行を手動テスト送信
 */
function testSendLatestRow() {
  const ui = SpreadsheetApp.getUi();
  const sheet = SpreadsheetApp.getActiveSheet();
  if (!isTargetFormSheet_(sheet)) {
    ui.alert('現在のシートはフォーム回答シート（タイムスタンプ＋お名前/会社・店舗名）として認識できません。対象シートを開いて実行してください。');
    return;
  }
  const lastRow = sheet.getLastRow();
  if (lastRow <= 1) {
    ui.alert('送信対象のデータ行がありません。');
    return;
  }
  const outcome = sendRowToErp_(sheet, lastRow);
  ui.alert(
    outcome.ok
      ? `送信完了（${sheet.getName()} / ${lastRow}行目）\n${outcome.summary}`
      : `送信エラー（${sheet.getName()} / ${lastRow}行目）\n${outcome.summary}`
  );
}

/**
 * メニュー用：現在表示中シートの未連携行を一括同期
 */
function syncUnsentRows() {
  const ui = SpreadsheetApp.getUi();
  const sheet = SpreadsheetApp.getActiveSheet();
  if (!isTargetFormSheet_(sheet)) {
    ui.alert('現在のシートはフォーム回答シートとして認識できません。対象シートを開いて実行してください。');
    return;
  }
  const summary = syncSheetUnsentRows_(sheet);
  ui.alert(
    `未連携行の同期が完了しました（${sheet.getName()}）。\n成功/重複: ${summary.sentCount}件\nエラー: ${summary.errorCount}件`
  );
}

/**
 * メニュー用：スプレッドシート内の全フォーム回答シート（個人・法人）を一括同期
 */
function syncAllFormSheets() {
  const ui = SpreadsheetApp.getUi();
  const sheets = SpreadsheetApp.getActiveSpreadsheet().getSheets();
  let totalSent = 0;
  let totalErrors = 0;
  const processedSheets = [];

  sheets.forEach((sheet) => {
    if (!isTargetFormSheet_(sheet)) return;
    const res = syncSheetUnsentRows_(sheet);
    totalSent += res.sentCount;
    totalErrors += res.errorCount;
    processedSheets.push(`${sheet.getName()} (成功/重複:${res.sentCount}, エラー:${res.errorCount})`);
  });

  if (processedSheets.length === 0) {
    ui.alert('対象となるフォーム回答シートが見つかりませんでした。');
    return;
  }

  ui.alert(
    `全フォームシートの同期が完了しました。\n合計 成功/重複: ${totalSent}件 / エラー: ${totalErrors}件\n\n内訳:\n- ${processedSheets.join('\n- ')}`
  );
}

function syncSheetUnsentRows_(sheet) {
  const lastRow = sheet.getLastRow();
  if (lastRow <= 1) return { sentCount: 0, errorCount: 0 };

  const colMap = ensureStatusColumns_(sheet);
  const statusCol = colMap[STATUS_HEADERS.status];
  let sentCount = 0;
  let errorCount = 0;

  for (let row = 2; row <= lastRow; row++) {
    const currentStatus = String(sheet.getRange(row, statusCol).getValue() || '').trim();
    if (currentStatus === '連携済' || currentStatus === '重複スキップ') {
      continue;
    }
    const outcome = sendRowToErp_(sheet, row);
    if (outcome.ok) sentCount++;
    else errorCount++;
    Utilities.sleep(200);
  }
  return { sentCount, errorCount };
}

/**
 * 指定行のデータを読み取り、重複見出しを安全にマージして ERP Edge Function へ POST 送信
 */
function sendRowToErp_(sheet, rowNumber) {
  const colMap = ensureStatusColumns_(sheet);
  const lastCol = sheet.getLastColumn();
  const headers = sheet.getRange(1, 1, 1, lastCol).getDisplayValues()[0];
  const values = sheet.getRange(rowNumber, 1, 1, lastCol).getDisplayValues()[0];

  const rowRecord = {};
  headers.forEach((h, idx) => {
    const key = String(h || '').trim();
    if (!key || STATUS_HEADER_SET.has(key)) return;

    const val = String(values[idx] || '').trim();
    if (!val) return; // 空セルは既存値を上書きしない（重複見出し対策）

    if (!rowRecord[key]) {
      rowRecord[key] = val;
    } else if (rowRecord[key] !== val) {
      // 同一見出し（「業種」「ごみの種類」等）に両方別値が入っている場合は連結
      const existingParts = rowRecord[key].split(' / ');
      if (!existingParts.includes(val)) {
        rowRecord[key] = `${rowRecord[key]} / ${val}`;
      }
    }
  });

  const formType = detectFormType_(headers);

  // 個人・法人どちらの識別情報も空の行はスキップ
  const hasIdentifier = Boolean(
    rowRecord['お名前'] ||
      rowRecord['会社・店舗名'] ||
      rowRecord['ご担当者名'] ||
      rowRecord['LINE表示名'] ||
      rowRecord['電話番号']
  );
  if (!hasIdentifier) {
    const msg = 'スキップ（氏名・会社名・LINE表示名・電話番号がすべて未入力）';
    writeRowStatus_(sheet, rowNumber, colMap, '対象外', msg);
    return { ok: false, summary: msg };
  }

  const secret = getWebhookSecret_();
  if (!secret || secret === 'PASTE_YOUR_WEBHOOK_SECRET_HERE') {
    const msg = 'WEBHOOK_SECRET が未設定です。メニューから設定してください。';
    writeRowStatus_(sheet, rowNumber, colMap, '設定エラー', msg);
    return { ok: false, summary: msg };
  }

  const payload = Object.assign({}, rowRecord, {
    formType: formType,
    rowNumber: rowNumber,
    spreadsheetId: sheet.getParent().getId(),
    sheetName: sheet.getName(),
  });

  try {
    const response = UrlFetchApp.fetch(ERP_CONFIG.WEBHOOK_URL, {
      method: 'post',
      contentType: 'application/json',
      headers: {
        'X-Webhook-Secret': secret,
      },
      payload: JSON.stringify(payload),
      muteHttpExceptions: true,
    });

    const code = response.getResponseCode();
    const rawText = response.getContentText() || '';
    let json = {};
    try {
      json = JSON.parse(rawText);
    } catch (_) {
      json = { raw: rawText };
    }

    if (code >= 200 && code < 300 && json.success) {
      const formLabel = json.formType === 'corporate' ? '法人' : '個人';
      if (json.duplicated) {
        const msg = `[${formLabel}] 重複スキップ (${json.receptionId || ''}) / 案件ID: ${json.jobId || '-'}`;
        writeRowStatus_(sheet, rowNumber, colMap, '重複スキップ', msg);
        return { ok: true, summary: msg };
      }
      const customerBadge = json.isNewCustomer ? '新規顧客登録' : '既存顧客紐付';
      const msg = `[${formLabel}] ${customerBadge} (${json.receptionId || ''}) / 案件ID: ${json.jobId || '-'} / 顧客ID: ${json.customerId || '-'}`;
      writeRowStatus_(sheet, rowNumber, colMap, '連携済', msg);
      return { ok: true, summary: msg };
    }

    const errMsg = `HTTP ${code}: ${json.error || rawText.slice(0, 200)}`;
    writeRowStatus_(sheet, rowNumber, colMap, '送信エラー', errMsg);
    return { ok: false, summary: errMsg };
  } catch (err) {
    const errMsg = String(err && err.message ? err.message : err);
    writeRowStatus_(sheet, rowNumber, colMap, '通信エラー', errMsg);
    return { ok: false, summary: errMsg };
  }
}

function detectFormType_(headers) {
  const headerSet = new Set(headers.map((h) => String(h || '').trim()));
  if (
    headerSet.has('会社・店舗名') ||
    headerSet.has('ご担当者名') ||
    headerSet.has('回収場所・排出場所の住所')
  ) {
    return 'corporate';
  }
  return 'personal';
}

function isTargetFormSheet_(sheet) {
  if (!sheet || sheet.getLastColumn() < 2) return false;
  const headers = sheet
    .getRange(1, 1, 1, sheet.getLastColumn())
    .getDisplayValues()[0]
    .map((h) => String(h || '').trim());
  const headerSet = new Set(headers);
  return (
    headerSet.has('タイムスタンプ') &&
    (headerSet.has('お名前') || headerSet.has('会社・店舗名') || headerSet.has('ご担当者名'))
  );
}

function getWebhookSecret_() {
  const prop = PropertiesService.getScriptProperties().getProperty('ERP_WEBHOOK_SECRET');
  if (prop && prop.trim()) return prop.trim();
  return (ERP_CONFIG.WEBHOOK_SECRET || '').trim();
}

function ensureStatusColumns_(sheet) {
  const lastCol = Math.max(sheet.getLastColumn(), 1);
  const headers = sheet.getRange(1, 1, 1, lastCol).getDisplayValues()[0].map((h) => String(h || '').trim());
  const colMap = {};

  headers.forEach((h, i) => {
    if (h) colMap[h] = i + 1;
  });

  let nextCol = lastCol;
  Object.values(STATUS_HEADERS).forEach((headerName) => {
    if (!colMap[headerName]) {
      nextCol += 1;
      sheet.getRange(1, nextCol).setValue(headerName);
      colMap[headerName] = nextCol;
    }
  });

  return colMap;
}

function writeRowStatus_(sheet, rowNumber, colMap, statusLabel, detailMessage) {
  const nowStr = Utilities.formatDate(new Date(), 'Asia/Tokyo', 'yyyy/MM/dd HH:mm:ss');
  sheet.getRange(rowNumber, colMap[STATUS_HEADERS.status]).setValue(statusLabel);
  sheet.getRange(rowNumber, colMap[STATUS_HEADERS.syncedAt]).setValue(nowStr);
  sheet.getRange(rowNumber, colMap[STATUS_HEADERS.result]).setValue(detailMessage);
}
