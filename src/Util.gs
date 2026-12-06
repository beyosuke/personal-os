/**
 * Util.gs — 日付・エラー・比較などの共通処理
 */

/**
 * コード付きのエラーを作る。
 * @param {string} code 例: NO_DAILY_PAGE, MULTIPLE_DAILY_PAGES, NOTION_HTTP_ERROR
 * @param {string} message 人が読む説明（秘密情報を含めないこと）
 * @param {Object=} details
 */
function appError_(code, message, details) {
  var e = new Error(message);
  e.code = code;
  if (details) e.details = details;
  return e;
}

function errorCode_(e) {
  return (e && e.code) || 'UNEXPECTED';
}

function errorMessage_(e) {
  return truncate_((e && e.message) || String(e), 300);
}

function truncate_(s, n) {
  s = String(s === undefined || s === null ? '' : s);
  return s.length > n ? s.slice(0, n) + '…' : s;
}

/** Date → 日本時間の 'YYYY-MM-DD' */
function toJstYmd_(date) {
  return new Date(date.getTime() + TZ_OFFSET_MINUTES * 60 * 1000).toISOString().slice(0, 10);
}

/** 'YYYY-MM-DD' として実在する日付か */
function isValidYmd_(s) {
  if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  var d = new Date(s + 'T00:00:00Z');
  return !isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

/** 'YYYY-MM-DD' に n 日足す */
function addDaysYmd_(ymd, n) {
  var d = new Date(ymd + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

/** from〜to（両端含む）の 'YYYY-MM-DD' 配列 */
function ymdRange_(from, to) {
  var out = [];
  for (var d = from; d <= to; d = addDaysYmd_(d, 1)) out.push(d);
  return out;
}

/**
 * ショートカットから届く ISO 8601 の日時（タイムゾーン付き必須）を解析する。
 * 例: 2026-12-06T07:15:32+09:00 / 2026-12-06T07:15:32+0900 / 2026-12-05T22:15:32Z
 * @return {Date|null} 解析できなければ null
 */
function parseIsoTimestamp_(s) {
  if (typeof s !== 'string') return null;
  var m = s.trim().match(/^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})(:\d{2}(?:\.\d{1,3})?)?(Z|[+-]\d{2}:?\d{2})$/);
  if (!m) return null;
  var tz = m[4] === 'Z' ? 'Z' : m[4].replace(/^([+-]\d{2}):?(\d{2})$/, '$1:$2');
  var d = new Date(m[1] + 'T' + m[2] + (m[3] || ':00') + tz);
  return isNaN(d.getTime()) || !isValidYmd_(m[1]) ? null : d;
}

/** タイミング攻撃を避けるための定数時間比較 */
function safeEquals_(a, b) {
  a = String(a);
  b = String(b);
  var diff = a.length ^ b.length;
  var len = Math.max(a.length, b.length);
  for (var i = 0; i < len; i++) {
    diff |= (a.charCodeAt(i % (a.length || 1)) || 0) ^ (b.charCodeAt(i % (b.length || 1)) || 0);
  }
  return diff === 0;
}

/**
 * スクリプトロックを取って fn を実行する。取れなければ LOCK_TIMEOUT。
 * Webhook・確定処理・GitHub同期はすべて同じロックで直列化する。
 */
function withScriptLock_(timeoutMs, fn) {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(timeoutMs)) {
    throw appError_('LOCK_TIMEOUT', '他の処理が実行中のためロックを取得できませんでした');
  }
  try {
    return fn();
  } finally {
    lock.releaseLock();
  }
}
