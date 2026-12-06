/**
 * Main.gs — 入口（Webアプリ・トリガー・エディタから手動実行する管理用関数）
 *
 * エディタの「実行」で使う関数:
 *   checkSetup            設定・Notion・GitHubの接続確認（書き込みなし）
 *   generateWebhookSecret Webhook用シークレットを生成して保存（初回のみ）
 *   setupTriggers         定期実行トリガーを作り直す
 *   previewGitHubSync     GitHubの値とNotionの現在値を並べて表示（書き込みなし）
 *   previewGymFinalize    翌朝の確定処理で何が起きるか表示（書き込みなし）
 *   runGymFinalize        確定処理を今すぐ実行
 *   runGitHubSync         GitHub同期を今すぐ実行
 *   showRecentLogs        直近ログを表示
 *   showGymLedger         Gym台帳を表示
 *   adminUnlockGymDate    ADMIN_TARGET_DATE の日の台帳を消し、自動処理の対象に戻す
 *   rotateWebhookSecret / clearPreviousWebhookSecret  シークレットの入れ替え
 */

/* ---------- Webアプリ ---------- */

function doPost(e) {
  var result;
  try {
    var body = e && e.postData ? e.postData.contents : '';
    result = handleGymWebhook_(body, new Date());
  } catch (err) {
    logEvent_('ERROR', 'webhook', errorMessage_(err), { code: errorCode_(err) });
    result = { ok: false, error: errorCode_(err) };
  }
  // Apps Script のWebアプリはHTTPステータスを選べないため、常に200で ok フィールドで成否を返す
  return ContentService.createTextOutput(JSON.stringify(result)).setMimeType(ContentService.MimeType.JSON);
}

function doGet() {
  return ContentService.createTextOutput(JSON.stringify({ ok: true })).setMimeType(ContentService.MimeType.JSON);
}

/* ---------- トリガー ---------- */

/** 毎朝: 前日のGymを確定する。エラーがあれば最後に例外を投げ、実行を「失敗」にして通知メールを出させる。 */
function runGymFinalize() {
  var r;
  try {
    r = finalizeGym_(new Date());
  } catch (e) {
    logEvent_('ERROR', 'finalize', errorMessage_(e), { code: errorCode_(e) });
    throw e;
  }
  console.log(JSON.stringify(r.results));
  throwIfErrors_('Gym確定', r.errors);
}

/** 毎日: GitHubの直近14日を反映する。 */
function runGitHubSync() {
  var r;
  try {
    r = syncGitHub_(new Date());
  } catch (e) {
    logEvent_('ERROR', 'github', '同期を中止しました（Notionは変更していません）: ' + errorMessage_(e), { code: errorCode_(e) });
    throw e;
  }
  console.log(JSON.stringify(r.results));
  throwIfErrors_('GitHub同期', r.errors);
}

function throwIfErrors_(label, errors) {
  if (errors && errors.length) {
    throw new Error(label + 'で ' + errors.length + ' 件のエラー: ' +
      errors.map(function (e) { return e.date + ' ' + e.code; }).join(', ') + '（詳細は showRecentLogs）');
  }
}

var TRIGGER_HANDLERS = { runGymFinalize: 5, runGitHubSync: 6 }; // 実行する時（日本時間、その1時間内のどこか）

/** 定期実行トリガーを作り直す（何度実行しても重複しない）。 */
function setupTriggers() {
  removeTriggers();
  Object.keys(TRIGGER_HANDLERS).forEach(function (fn) {
    ScriptApp.newTrigger(fn).timeBased().everyDays(1).atHour(TRIGGER_HANDLERS[fn]).inTimezone(TIMEZONE).create();
  });
  console.log('トリガーを作成しました: ' + JSON.stringify(TRIGGER_HANDLERS));
}

function removeTriggers() {
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (TRIGGER_HANDLERS.hasOwnProperty(t.getHandlerFunction())) ScriptApp.deleteTrigger(t);
  });
}

/* ---------- 確認・プレビュー ---------- */

function checkSetup() {
  var report = [];
  function ok(m) { report.push('OK   ' + m); }
  function ng(m) { report.push('NG   ' + m); }
  var cfg;
  try {
    cfg = getConfig_();
    ok('設定値の形式');
  } catch (e) {
    ng(errorMessage_(e));
    console.log(report.join('\n'));
    return;
  }
  (cfg.notionToken ? ok : ng)('NOTION_TOKEN ' + (cfg.notionToken ? '設定あり' : '未設定'));
  (cfg.githubToken ? ok : ng)('GITHUB_TOKEN ' + (cfg.githubToken ? '設定あり' : '未設定'));
  var secret = PropertiesService.getScriptProperties().getProperty('WEBHOOK_SECRET') || '';
  (secret.length >= 32 ? ok : ng)('WEBHOOK_SECRET ' + (secret ? secret.length + '文字' : '未設定') + '（32文字以上を推奨）');
  (cfg.gymStartDate ? ok : ng)('GYM_START_DATE ' + (cfg.gymStartDate || '未設定'));
  report.push('INFO DRY_RUN=' + cfg.dryRun);

  if (cfg.notionToken) {
    try {
      var schema = notionResolveSchema_(cfg);
      ok('Notion データソースとプロパティ: ' + JSON.stringify(schema));
      var today = toJstYmd_(new Date());
      var byDate = notionFetchDailyPages_(cfg, schema, addDaysYmd_(today, -3), today);
      Object.keys(byDate).forEach(function (d) {
        var n = byDate[d].length;
        (n === 1 ? ok : ng)('Daily ' + d + ': ' + n + '件');
      });
    } catch (e2) {
      ng('Notion: ' + errorMessage_(e2));
    }
  }
  if (cfg.githubToken) {
    try {
      var now = new Date();
      var gh = fetchGitHubContributions_(cfg, addDaysYmd_(toJstYmd_(now), -3) + 'T00:00:00Z', now.toISOString());
      ok('GitHub: user=' + gh.login + ' tokenの持ち主=' + gh.viewerLogin + ' 非公開分(restricted)=' + gh.restrictedCount);
      if (gh.viewerLogin && gh.viewerLogin.toLowerCase() !== cfg.githubLogin.toLowerCase()) {
        report.push('WARN トークンが ' + cfg.githubLogin + ' 本人のものではありません');
      }
    } catch (e3) {
      ng('GitHub: ' + errorMessage_(e3));
    }
  }
  var triggers = ScriptApp.getProjectTriggers().map(function (t) { return t.getHandlerFunction(); });
  Object.keys(TRIGGER_HANDLERS).forEach(function (fn) {
    (triggers.indexOf(fn) >= 0 ? ok : ng)('トリガー ' + fn);
  });
  console.log(report.join('\n'));
  return report;
}

function previewGitHubSync() {
  var r = syncGitHub_(new Date(), { dryRun: true });
  var lines = ['日付        GitHub  Notion現在  予定'];
  r.results.forEach(function (x) {
    lines.push([x.date, pad_(x.github), pad_(x.current), x.action === 'dry_run' ? '更新' : x.reason].join('  '));
  });
  r.errors.forEach(function (x) { lines.push(x.date + '  エラー ' + x.code + ' ' + x.message); });
  lines.push('非公開分(restrictedContributionsCount)=' + r.github.restrictedCount);
  console.log(lines.join('\n'));
}

function previewGymFinalize() {
  var r = finalizeGym_(new Date(), { dryRun: true });
  console.log(JSON.stringify(r, null, 2));
}

function pad_(v) {
  var s = v === undefined ? '-' : v === null ? '空欄' : String(v);
  return (s + '      ').slice(0, 6);
}

/* ---------- 運用 ---------- */

function showRecentLogs() {
  getRecentLogs_().forEach(function (l) {
    console.log(l.at + ' ' + l.level + ' ' + l.job + ' ' + l.message + (l.ctx ? ' ' + JSON.stringify(l.ctx) : ''));
  });
}

function showGymLedger() {
  console.log(JSON.stringify(ledgerAll_(), null, 2));
}

/**
 * スクリプト プロパティ ADMIN_TARGET_DATE（YYYY-MM-DD）の日のGym台帳を消す。
 * 「手動修正」「エラー保留」の扱いを解除し、次回の確定処理の対象に戻すために使う。
 * （Notionの値は変更しない）
 */
function adminUnlockGymDate() {
  var props = PropertiesService.getScriptProperties();
  var ymd = (props.getProperty('ADMIN_TARGET_DATE') || '').trim();
  if (!isValidYmd_(ymd)) throw new Error('ADMIN_TARGET_DATE に YYYY-MM-DD を設定してください');
  withScriptLock_(JOB_LOCK_TIMEOUT_MS, function () {
    mergeGymEvents_();
    var before = ledgerGet_(ymd);
    ledgerDelete_(ymd);
    logEvent_('INFO', 'admin', 'Gym台帳を解除しました', { date: ymd, before: before });
  });
  props.deleteProperty('ADMIN_TARGET_DATE');
}

/** Webhook用シークレットを生成して保存する。値はログに出さない。 */
function generateWebhookSecret() {
  var props = PropertiesService.getScriptProperties();
  if (props.getProperty('WEBHOOK_SECRET')) {
    throw new Error('WEBHOOK_SECRET は設定済みです。入れ替えるときは rotateWebhookSecret を使ってください');
  }
  props.setProperty('WEBHOOK_SECRET', newSecret_());
  console.log('WEBHOOK_SECRET を生成しました。プロジェクトの設定画面を再読み込みして値を確認してください。');
}

/** 現在のシークレットを WEBHOOK_SECRET_PREVIOUS に移し、新しいものを生成する（切替期間は両方有効）。 */
function rotateWebhookSecret() {
  var props = PropertiesService.getScriptProperties();
  var current = props.getProperty('WEBHOOK_SECRET');
  if (current) props.setProperty('WEBHOOK_SECRET_PREVIOUS', current);
  props.setProperty('WEBHOOK_SECRET', newSecret_());
  console.log('新しい WEBHOOK_SECRET を生成しました。ショートカットを更新したら clearPreviousWebhookSecret を実行してください。');
}

function clearPreviousWebhookSecret() {
  PropertiesService.getScriptProperties().deleteProperty('WEBHOOK_SECRET_PREVIOUS');
  console.log('WEBHOOK_SECRET_PREVIOUS を削除しました（古いシークレットは無効）。');
}

function newSecret_() {
  // Utilities.getUuid は乱数ベースのUUID v4。2つつなげて約244ビット。
  return (Utilities.getUuid() + Utilities.getUuid()).replace(/-/g, '');
}
