/**
 * Notion.gs — Notion API クライアント（データソース API / Notion-Version 2025-09-03）
 */

var NOTION_API_BASE = 'https://api.notion.com/v1';
var NOTION_MAX_ATTEMPTS = 4;

/**
 * Notion API を呼ぶ。429 と 5xx・通信例外は待ってから再試行する。
 * @return {Object} レスポンスJSON
 */
function notionRequest_(cfg, method, path, body) {
  var params = {
    method: method,
    muteHttpExceptions: true,
    contentType: 'application/json',
    headers: {
      Authorization: 'Bearer ' + cfg.notionToken,
      'Notion-Version': NOTION_VERSION
    }
  };
  if (body !== undefined) params.payload = JSON.stringify(body);

  var lastErr = null;
  for (var attempt = 1; attempt <= NOTION_MAX_ATTEMPTS; attempt++) {
    var res;
    try {
      res = UrlFetchApp.fetch(NOTION_API_BASE + path, params);
    } catch (e) {
      lastErr = appError_('NOTION_NETWORK_ERROR', 'Notionへの通信に失敗: ' + errorMessage_(e));
      Utilities.sleep(1000 * attempt);
      continue;
    }
    var status = res.getResponseCode();
    var text = res.getContentText();
    if (status >= 200 && status < 300) return JSON.parse(text);

    var detail = '';
    try {
      var j = JSON.parse(text);
      detail = (j.code || '') + ' ' + (j.message || '');
    } catch (e2) {
      detail = truncate_(text, 200);
    }
    lastErr = appError_('NOTION_HTTP_ERROR', 'Notion API ' + method + ' ' + path + ' が ' + status + ' を返しました: ' + truncate_(detail, 200), { status: status });

    if (status === 429 || status >= 500) {
      var headers = res.getHeaders ? res.getHeaders() || {} : {};
      var ra = Number(headers['Retry-After'] || headers['retry-after']);
      var waitMs = isFinite(ra) && ra > 0 ? Math.min(ra, 30) * 1000 : 1000 * Math.pow(2, attempt - 1);
      Utilities.sleep(waitMs);
      continue;
    }
    throw lastErr; // 4xx（認証・権限・不正リクエスト）は再試行しない
  }
  throw lastErr;
}

/** 絵文字の異体字セレクタ(U+FE0F)や前後の空白の違いを無視して比較するための正規化 */
function normalizePropName_(s) {
  return String(s).normalize('NFC').replace(/️/g, '').replace(/\s+/g, ' ').trim();
}

/**
 * データソースのスキーマを取得し、使うプロパティの実名と型を確認する。
 * @return {{date:string, gym:string, github:string}} 実際のプロパティ名
 */
function notionResolveSchema_(cfg) {
  var ds = notionRequest_(cfg, 'get', '/data_sources/' + encodeURIComponent(cfg.notionDataSourceId));
  var props = ds.properties || {};
  var names = Object.keys(props);

  function resolve(wanted, type) {
    var name = null;
    if (props[wanted]) {
      name = wanted;
    } else {
      var hits = names.filter(function (n) {
        return normalizePropName_(n) === normalizePropName_(wanted);
      });
      if (hits.length > 1) {
        throw appError_('NOTION_SCHEMA_ERROR', 'プロパティ「' + wanted + '」に該当する候補が複数あります: ' + hits.join(', '));
      }
      name = hits[0] || null;
    }
    if (!name) {
      throw appError_('NOTION_SCHEMA_ERROR', 'Dailyにプロパティ「' + wanted + '」が見つかりません');
    }
    var actualType = props[name].type;
    if (actualType !== type) {
      throw appError_('NOTION_SCHEMA_ERROR', 'プロパティ「' + name + '」の型が ' + actualType + ' です（' + type + ' が必要）');
    }
    return name;
  }

  return {
    date: resolve(cfg.notionDateProperty, 'date'),
    gym: resolve(cfg.notionGymProperty, 'number'),
    github: resolve(cfg.notionGithubProperty, 'number')
  };
}

/**
 * Date が from〜to のDailyページを取得し、日付ごとにまとめる。
 * Notion側のタイムゾーン解釈の差を避けるため前後1日広く問い合わせ、
 * Date.start の先頭10文字（YYYY-MM-DD）で振り分け直す。
 * @return {Object<string, Object[]>} 日付 → ページ配列
 */
function notionFetchDailyPages_(cfg, schema, fromYmd, toYmd) {
  var body = {
    filter: {
      and: [
        { property: schema.date, date: { on_or_after: addDaysYmd_(fromYmd, -1) } },
        { property: schema.date, date: { on_or_before: addDaysYmd_(toYmd, 1) } }
      ]
    },
    page_size: 100
  };
  var byDate = {};
  ymdRange_(fromYmd, toYmd).forEach(function (d) { byDate[d] = []; });

  var cursor = null;
  var guard = 0;
  do {
    if (cursor) body.start_cursor = cursor;
    var res = notionRequest_(cfg, 'post', '/data_sources/' + encodeURIComponent(cfg.notionDataSourceId) + '/query', body);
    (res.results || []).forEach(function (page) {
      if (page.object !== 'page' || page.archived || page.in_trash) return;
      var p = page.properties && page.properties[schema.date];
      var start = p && p.date && p.date.start;
      if (!start) return;
      var ymd = String(start).slice(0, 10);
      if (byDate[ymd]) byDate[ymd].push(page);
    });
    cursor = res.has_more ? res.next_cursor : null;
    if (++guard > 50) throw appError_('NOTION_PAGINATION_ERROR', 'ページングが終わりません');
  } while (cursor);
  return byDate;
}

/**
 * 日付に対応するDailyがちょうど1件か確認する。0件・複数件はエラー（新規作成・更新しない）。
 */
function pickSingleDaily_(byDate, ymd) {
  var pages = byDate[ymd] || [];
  if (pages.length === 0) {
    throw appError_('NO_DAILY_PAGE', ymd + ' のDailyが見つかりません（0件）');
  }
  if (pages.length > 1) {
    throw appError_('MULTIPLE_DAILY_PAGES', ymd + ' のDailyが ' + pages.length + ' 件あります', {
      pageIds: pages.map(function (p) { return p.id; })
    });
  }
  return pages[0];
}

/** ページの数値プロパティを読む。空欄は null。 */
function readNumberProp_(page, propName) {
  var p = page.properties && page.properties[propName];
  if (!p || p.type !== 'number') {
    throw appError_('NOTION_SCHEMA_ERROR', 'ページに数値プロパティ「' + propName + '」がありません');
  }
  return p.number === undefined ? null : p.number;
}

/** ページの数値プロパティを更新する（指定したプロパティ以外は変更しない）。 */
function notionUpdateNumber_(cfg, pageId, propName, value) {
  var properties = {};
  properties[propName] = { number: value };
  return notionRequest_(cfg, 'patch', '/pages/' + encodeURIComponent(pageId), { properties: properties });
}
