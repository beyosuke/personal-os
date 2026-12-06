/**
 * Config.gs — 設定値の読み込み
 *
 * 秘密情報（トークン・シークレット）はコードに書かず、
 * 「プロジェクトの設定 → スクリプト プロパティ」にだけ保存する。
 * 秘密でない設定は下の既定値を使い、同名のスクリプト プロパティがあればそれで上書きする。
 */

/** タイムゾーン。Asia/Tokyo は夏時間がないため、UTC+9 の固定オフセットで日付計算する。 */
var TIMEZONE = 'Asia/Tokyo';
var TZ_OFFSET_MINUTES = 9 * 60;

/** Notion API のバージョン（データソース API を使うため 2025-09-03 以降が必要）。 */
var NOTION_VERSION = '2025-09-03';

/** 秘密でない設定の既定値（スクリプト プロパティで上書き可）。 */
var CONFIG_DEFAULTS = {
  NOTION_DATA_SOURCE_ID: 'a9b295ea-263b-4333-bb2d-2f70410d2e2a',
  NOTION_DATE_PROPERTY: 'Date',
  NOTION_GYM_PROPERTY: '🏋 Gym',
  NOTION_GITHUB_PROPERTY: 'GitHub Contributions',
  GITHUB_LOGIN: 'beyosuke',
  GITHUB_SYNC_DAYS: '14',
  GYM_FINALIZE_LOOKBACK_DAYS: '3',
  GYM_MAX_EVENT_AGE_DAYS: '7',
  GYM_MAX_FUTURE_SKEW_MINUTES: '10',
  GYM_LEDGER_RETENTION_DAYS: '60',
  DRY_RUN: 'false'
};

/** スクリプト プロパティにだけ置く秘密情報のキー。 */
var SECRET_KEYS = ['NOTION_TOKEN', 'GITHUB_TOKEN', 'WEBHOOK_SECRET', 'WEBHOOK_SECRET_PREVIOUS'];

/**
 * 設定を読み込む。秘密情報の有無は呼び出し側で requireConfig_ を使って検査する。
 * @return {Object}
 */
function getConfig_() {
  var props = PropertiesService.getScriptProperties().getProperties() || {};
  function raw(key) {
    var v = props[key];
    return v === undefined || v === null ? '' : String(v).trim();
  }
  function get(key) {
    var v = raw(key);
    return v === '' ? CONFIG_DEFAULTS[key] : v;
  }
  function int(key, min, max) {
    var n = Number(get(key));
    if (!isFinite(n) || Math.floor(n) !== n || n < min || n > max) {
      throw appError_('CONFIG_INVALID', key + ' は ' + min + '〜' + max + ' の整数にしてください');
    }
    return n;
  }
  var startDate = raw('GYM_START_DATE');
  if (startDate !== '' && !isValidYmd_(startDate)) {
    throw appError_('CONFIG_INVALID', 'GYM_START_DATE は YYYY-MM-DD 形式にしてください');
  }
  return {
    notionToken: raw('NOTION_TOKEN'),
    githubToken: raw('GITHUB_TOKEN'),
    webhookSecrets: [raw('WEBHOOK_SECRET'), raw('WEBHOOK_SECRET_PREVIOUS')].filter(function (s) {
      return s !== '';
    }),
    notionDataSourceId: get('NOTION_DATA_SOURCE_ID'),
    notionDateProperty: get('NOTION_DATE_PROPERTY'),
    notionGymProperty: get('NOTION_GYM_PROPERTY'),
    notionGithubProperty: get('NOTION_GITHUB_PROPERTY'),
    githubLogin: get('GITHUB_LOGIN'),
    githubSyncDays: int('GITHUB_SYNC_DAYS', 1, 60),
    gymStartDate: startDate,
    gymFinalizeLookbackDays: int('GYM_FINALIZE_LOOKBACK_DAYS', 1, 14),
    gymMaxEventAgeDays: int('GYM_MAX_EVENT_AGE_DAYS', 1, 30),
    gymMaxFutureSkewMinutes: int('GYM_MAX_FUTURE_SKEW_MINUTES', 0, 120),
    gymLedgerRetentionDays: int('GYM_LEDGER_RETENTION_DAYS', 30, 365),
    dryRun: get('DRY_RUN').toLowerCase() === 'true'
  };
}

/**
 * 必須設定がそろっているか確認する。足りなければ CONFIG_MISSING を投げる。
 * @param {Object} cfg
 * @param {string[]} names cfg のフィールド名（notionToken / githubToken / webhookSecrets / gymStartDate）
 */
function requireConfig_(cfg, names) {
  var labels = {
    notionToken: 'NOTION_TOKEN',
    githubToken: 'GITHUB_TOKEN',
    webhookSecrets: 'WEBHOOK_SECRET',
    gymStartDate: 'GYM_START_DATE'
  };
  var missing = names.filter(function (n) {
    var v = cfg[n];
    return Array.isArray(v) ? v.length === 0 : !v;
  });
  if (missing.length) {
    throw appError_(
      'CONFIG_MISSING',
      'スクリプト プロパティが未設定です: ' + missing.map(function (n) { return labels[n] || n; }).join(', ')
    );
  }
}
