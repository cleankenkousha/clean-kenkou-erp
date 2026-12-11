/**
 * Clean KENKOU ERP - 公式LINE・Googleフォーム受付 自動連携 Google Apps Script (GAS)
 *
 * 【機能】
 * 1. Googleフォーム送信時（onFormSubmit）に、最新行の12項目を Clean KENKOU ERP の Edge Function へリアルタイム送信
 * 2. スプレッドシート末尾に管理用3列（ERP連携ステータス / ERP連携日時 / ERP管理番号・結果）を自動追加・記録
 * 3. メニューから「最新行テスト送信」「未連携行の一括同期」「トリガー設定ガイド」を実行可能
 *
 * 【セキュリティ注意】
 * WEBHOOK_SECRET は実運用キーをこのファイル（Git）に直書きせず、
 * GASエディタの「プロジェクトの設定 > スクリプト プロパティ」または GAS上の一時定数に設定してください。
 */

const ERP_CONFIG = {
  WEBHOOK_URL: 'https://cnwlcxfhxaugqtatibav.supabase.co/functions/v1/ingest-line-form',
  // スクリプトプロパティ 'ERP_WEBHOOK_SECRET' を優先参照し、未設定時のみ下記定数を使用します
  WEBHOOK_SECRET: 'PASTE_YOUR_WEBHOOK_SECRET_HERE',
  SHEET_NAME: '', // 空文字の場合はアクティブシート / 先頭シートを対象
};

// スプレッドシートのフォーム質問12項目（完全一致ヘッダー名）
const FORM_HEADERS = {
  timestamp: 'タイムスタンプ',
  email: 'メールアドレス',
  serviceType: '質問1：ご希望のサービスを選択してください',
  wasteType: 'ごみの種類',
  items: '廃棄したい品目',
  quantity: '数量',
  name: 'お名前',
  lineDisplayName: 'LINE表示名',
  address: '回収先のご住所（山鹿市内に限ります）',
  requests: 'ご希望・ご質問',
  phone: '電話番号',
  pastUsage: '過去に当社をご利用いただいたことはございますか？',
};

// GASが自動管理する連携結果列
const STATUS_HEADERS = {
  status: 'ERP連携ステータス',
  syncedAt: 'ERP連携日時',
  result: 'ERP管理番号・結果',
};

/**
 * スプレッドシートを開いたときにカスタムメニューを追加
 */
function onOpen() {
  SpreadsheetApp.getUi()
    .createMenu('Clean KENKOU ERP連携')
    .addItem('最新行をテスト送信', 'testSendLatestRow')
    .addItem('未連携行をすべて送信', 'syncUnsentRows')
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
 * ※ インストール型トリガー「スプレッドシートから > フォーム送信時」にこの関数を割り当ててください
 */
function onFormSubmit(e) {
  try {
    const sheet = getTargetSheet_(e && e.range ? e.range.getSheet() : null);
    const rowNumber = e && e.range ? e.range.getRow() : sheet.getLastRow();
    if (rowNumber <= 1) return;

    // 送信直後に別プロセスと競合しないよう短時間ロック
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
 * メニュー用：最終行を手動テスト送信
 */
function testSendLatestRow() {
  const ui = SpreadsheetApp.getUi();
  const sheet = getTargetSheet_(null);
  const lastRow = sheet.getLastRow();
  if (lastRow <= 1) {
    ui.alert('送信対象のデータ行がありません。');
    return;
  }
  const outcome = sendRowToErp_(sheet, lastRow);
  ui.alert(
    outcome.ok
      ? `送信完了（${lastRow}行目）\n${outcome.summary}`
      : `送信エラー（${lastRow}行目）\n${outcome.summary}`
  );
}

/**
 * メニュー用：ステータスが空またはエラーの未連携行を一括同期
 */
function syncUnsentRows() {
  const ui = SpreadsheetApp.getUi();
  const sheet = getTargetSheet_(null);
  const lastRow = sheet.getLastRow();
  if (lastRow <= 1) {
    ui.alert('データ行がありません。');
    return;
  }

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

  ui.alert(`未連携行の同期が完了しました。\n成功/重複: ${sentCount}件\nエラー: ${errorCount}件`);
}

/**
 * 指定行のデータを読み取り、ERP Edge Function へ POST 送信
 */
function sendRowToErp_(sheet, rowNumber) {
  const colMap = ensureStatusColumns_(sheet);
  const lastCol = sheet.getLastColumn();
  const headers = sheet.getRange(1, 1, 1, lastCol).getDisplayValues()[0];
  const values = sheet.getRange(rowNumber, 1, 1, lastCol).getDisplayValues()[0];

  const rowRecord = {};
  headers.forEach((h, idx) => {
    const key = String(h || '').trim();
    if (key) {
      rowRecord[key] = String(values[idx] || '').trim();
    }
  });

  // タイムスタンプと最低限の識別情報がない空行はスキップ
  if (!rowRecord[FORM_HEADERS.name] && !rowRecord[FORM_HEADERS.lineDisplayName] && !rowRecord[FORM_HEADERS.phone]) {
    const msg = 'スキップ（お名前・LINE表示名・電話番号が未入力）';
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
      if (json.duplicated) {
        const msg = `重複スキップ (${json.receptionId || ''}) / 案件ID: ${json.jobId || '-'}`;
        writeRowStatus_(sheet, rowNumber, colMap, '重複スキップ', msg);
        return { ok: true, summary: msg };
      }
      const customerBadge = json.isNewCustomer ? '新規顧客登録' : '既存顧客紐付';
      const msg = `${customerBadge} (${json.receptionId || ''}) / 案件ID: ${json.jobId || '-'} / 顧客ID: ${json.customerId || '-'}`;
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

function getWebhookSecret_() {
  const prop = PropertiesService.getScriptProperties().getProperty('ERP_WEBHOOK_SECRET');
  if (prop && prop.trim()) return prop.trim();
  return (ERP_CONFIG.WEBHOOK_SECRET || '').trim();
}

function getTargetSheet_(fallbackSheet) {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  if (ERP_CONFIG.SHEET_NAME) {
    const named = ss.getSheetByName(ERP_CONFIG.SHEET_NAME);
    if (named) return named;
  }
  return fallbackSheet || ss.getActiveSheet() || ss.getSheets()[0];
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
