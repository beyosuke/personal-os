/**
 * State.gs — 自動処理の状態（Gym台帳・受信イベント・ログ）の保存
 *
 * 保存先はユーザー プロパティ（PropertiesService.getUserProperties）。
 * スクリプト プロパティは設定画面で一括保存されるため、そこに状態を置くと
 * 画面からの保存で状態が巻き戻る恐れがある。設定と状態を分けるためにこうしている。
 * Webアプリは「次のユーザーとして実行: 自分」、トリガーも同じ所有者で動くので同じ領域を共有する。
 *
 * キー:
 *   gym:YYYY-MM-DD           … Gym台帳（その日付について自動処理が知っていること）
 *   gymevt:YYYY-MM-DD:<uuid> … 受信したWebhookイベント（ロック外でも安全に書ける一意キー）
 *   log:recent               … 直近のログ（リングバッファ）
 */

function stateStore_() {
  return PropertiesService.getUserProperties();
}

/* ---------- Gym台帳 ---------- */

/**
 * 台帳エントリの形:
 * {
 *   autoValue: 0|1|null,  // 自動処理が最後に書き込んだ値（null=書いたことがない）
 *   autoWrittenAt, autoReason,
 *   gymSeen: boolean,     // その日のジム通知を受け取ったか
 *   firstSeenAt, lastSeenAt, seenCount,
 *   blockZero: {reason, at}|null, // 検知したエラーのため 0 確定をしない
 *   lastError: {code, message, at}|null,
 *   pageId
 * }
 */
function ledgerGet_(ymd) {
  var raw = stateStore_().getProperty('gym:' + ymd);
  return raw ? JSON.parse(raw) : null;
}

function ledgerPut_(ymd, entry) {
  stateStore_().setProperty('gym:' + ymd, JSON.stringify(entry));
}

function ledgerDelete_(ymd) {
  stateStore_().deleteProperty('gym:' + ymd);
}

function ledgerAll_() {
  var all = stateStore_().getProperties() || {};
  var out = {};
  Object.keys(all).forEach(function (k) {
    if (k.indexOf('gym:') === 0) out[k.slice(4)] = JSON.parse(all[k]);
  });
  return out;
}

function newLedgerEntry_() {
  return {
    autoValue: null,
    autoWrittenAt: null,
    autoReason: null,
    gymSeen: false,
    firstSeenAt: null,
    lastSeenAt: null,
    seenCount: 0,
    blockZero: null,
    lastError: null,
    pageId: null
  };
}

/** 保持期間より古い台帳を消す */
function ledgerPrune_(todayYmd, retentionDays) {
  var cutoff = addDaysYmd_(todayYmd, -retentionDays);
  var store = stateStore_();
  Object.keys(ledgerAll_()).forEach(function (ymd) {
    if (ymd < cutoff) store.deleteProperty('gym:' + ymd);
  });
}

/* ---------- 受信イベント（受信箱） ---------- */

/**
 * Webhookで受けた事実を、ロックを取る前に一意キーで記録する。
 * これによりロック待ちでタイムアウトしても通知は失われず、次の処理で台帳に取り込まれる。
 * @param {string} ymd
 * @param {Object} event {type:'seen'|'block', eventAt, receivedAt, reason?}
 */
function recordGymEvent_(ymd, event) {
  stateStore_().setProperty('gymevt:' + ymd + ':' + Utilities.getUuid(), JSON.stringify(event));
}

/**
 * 受信箱のイベントを台帳に取り込み、取り込んだイベントを消す。ロック内で呼ぶこと。
 * @return {string[]} 変更があった日付
 */
function mergeGymEvents_() {
  var store = stateStore_();
  var all = store.getProperties() || {};
  var touched = {};
  Object.keys(all)
    .filter(function (k) { return k.indexOf('gymevt:') === 0; })
    .sort()
    .forEach(function (k) {
      var ymd = k.split(':')[1];
      var ev;
      try {
        ev = JSON.parse(all[k]);
      } catch (e) {
        store.deleteProperty(k);
        return;
      }
      var entry = ledgerGet_(ymd) || newLedgerEntry_();
      if (ev.type === 'seen') {
        entry.gymSeen = true;
        entry.seenCount = (entry.seenCount || 0) + 1;
        if (!entry.firstSeenAt || ev.eventAt < entry.firstSeenAt) entry.firstSeenAt = ev.eventAt;
        if (!entry.lastSeenAt || ev.eventAt > entry.lastSeenAt) entry.lastSeenAt = ev.eventAt;
      } else if (ev.type === 'block') {
        entry.blockZero = { reason: ev.reason, at: ev.receivedAt };
      }
      ledgerPut_(ymd, entry);
      store.deleteProperty(k);
      touched[ymd] = true;
    });
  return Object.keys(touched).sort();
}

/* ---------- ログ ---------- */

var LOG_KEY = 'log:recent';
var LOG_MAX_ENTRIES = 40;
var LOG_MAX_BYTES = 8000; // プロパティ1件の上限(9KB)より小さく

/**
 * ログを残す。console（実行ログ / Cloud Logging）と、直近ログのリングバッファの両方に書く。
 * 秘密情報を渡さないこと。
 */
function logEvent_(level, job, message, ctx) {
  var entry = {
    at: new Date().toISOString(),
    level: level,
    job: job,
    message: truncate_(message, 300)
  };
  if (ctx) entry.ctx = ctx;
  var line = '[' + level + '][' + job + '] ' + entry.message + (ctx ? ' ' + JSON.stringify(ctx) : '');
  if (level === 'ERROR') console.error(line);
  else if (level === 'WARN') console.warn(line);
  else console.log(line);
  try {
    var store = stateStore_();
    var list = JSON.parse(store.getProperty(LOG_KEY) || '[]');
    list.push(entry);
    while (list.length > LOG_MAX_ENTRIES) list.shift();
    var s = JSON.stringify(list);
    while (s.length > LOG_MAX_BYTES && list.length > 1) {
      list.shift();
      s = JSON.stringify(list);
    }
    store.setProperty(LOG_KEY, s);
  } catch (e) {
    console.error('ログ保存に失敗: ' + errorMessage_(e));
  }
}

function getRecentLogs_() {
  return JSON.parse(stateStore_().getProperty(LOG_KEY) || '[]');
}
