/**
 * Gym.gs — ジム通知（Webhook）と翌朝の 0 確定
 *
 * 「🏋 Gym」の値は Notion にあり、手動入力と自動入力を値だけでは区別できない。
 * そこで「自動処理が最後に書いた値」を台帳(State.gs)に持ち、
 *   Notionの現在値 ≠ 台帳の自動書込値  → 人が手で直した（手動優先、上書きしない）
 * と判定する。台帳に記録がなく値が入っている場合も手動扱い。
 */

var GYM_EVENT_NAMES = ['gym_checkin'];
var WEBHOOK_LOCK_TIMEOUT_MS = 25 * 1000;
var JOB_LOCK_TIMEOUT_MS = 120 * 1000;

/**
 * 現在値と台帳から、何をすべきか決める（副作用なし）。
 * @param {number|null} current Notionの現在値（空欄は null）
 * @param {Object|null} entry 台帳エントリ
 * @param {'webhook'|'today'|'finalize'} mode  'today' は確定処理での当日分（1 は書くが 0 は書かない）
 * @return {{action:'write'|'none'|'skip', value?:number, reason:string}}
 */
function decideGymAction_(current, entry, mode) {
  var auto = entry && entry.autoValue !== null && entry.autoValue !== undefined ? entry.autoValue : null;
  var seen = !!(entry && entry.gymSeen);

  // 自動処理が書いた値から変わっていれば、人が直したもの。触らない。
  if (auto !== null && current !== auto) return { action: 'skip', reason: 'manual_override' };

  if (seen) {
    if (current === 1) return { action: 'none', reason: 'already_one' };
    if (current === null) return { action: 'write', value: 1, reason: 'gym_detected' };
    // 自動で 0 確定した後に遅れて通知が届いた → 1 に訂正
    if (auto === 0 && current === 0) return { action: 'write', value: 1, reason: 'late_notification' };
    // 台帳に記録のない 0 等は手動入力とみなす
    return { action: 'skip', reason: 'manual_override' };
  }

  if (mode !== 'finalize') return { action: 'none', reason: 'not_seen' };
  if (current !== null) return { action: 'none', reason: 'already_decided' };
  if (entry && entry.blockZero) return { action: 'skip', reason: 'blocked_by_error' };
  return { action: 'write', value: 0, reason: 'no_gym_detected' };
}

/**
 * 1日分を Notion と突き合わせて反映する。ロック内・台帳取り込み後に呼ぶ。
 * @return {{date, action, reason, value?, current?, error?}}
 */
function applyGymForDate_(cfg, schema, byDate, ymd, mode, nowIso) {
  var entry = ledgerGet_(ymd) || newLedgerEntry_();
  var page;
  try {
    page = pickSingleDaily_(byDate, ymd);
  } catch (e) {
    entry.lastError = { code: errorCode_(e), message: errorMessage_(e), at: nowIso };
    ledgerPut_(ymd, entry);
    throw e;
  }
  var current = readNumberProp_(page, schema.gym);
  var d = decideGymAction_(current, entry, mode);
  var result = { date: ymd, action: d.action, reason: d.reason, current: current };

  if (d.action === 'write') {
    result.value = d.value;
    if (cfg.dryRun) {
      result.action = 'dry_run';
    } else {
      try {
        notionUpdateNumber_(cfg, page.id, schema.gym, d.value);
      } catch (e2) {
        entry.lastError = { code: errorCode_(e2), message: errorMessage_(e2), at: nowIso };
        ledgerPut_(ymd, entry);
        throw e2;
      }
      entry.autoValue = d.value;
      entry.autoWrittenAt = nowIso;
      entry.autoReason = d.reason;
      entry.pageId = page.id;
      entry.lastError = null;
      ledgerPut_(ymd, entry);
    }
  } else if (entry.lastError && d.action === 'none') {
    entry.lastError = null; // 解消済み
    ledgerPut_(ymd, entry);
  }
  return result;
}

/**
 * Webhook本体。認証 → 日付決定 → 受信箱へ記録 → ロック内で反映。
 * @param {string} rawBody POST本文(JSON)
 * @param {Date} now 受信時刻
 * @return {Object} ショートカットへ返すJSON（秘密情報は含めない）
 */
function handleGymWebhook_(rawBody, now) {
  var cfg = getConfig_();
  if (cfg.webhookSecrets.length === 0) {
    console.error('WEBHOOK_SECRET が未設定のため全リクエストを拒否しています');
    return { ok: false, error: 'NOT_CONFIGURED' };
  }

  var payload;
  try {
    payload = JSON.parse(rawBody || '');
  } catch (e) {
    console.warn('[webhook] JSONでない本文を拒否しました');
    return { ok: false, error: 'BAD_REQUEST' };
  }
  if (!payload || typeof payload !== 'object' || typeof payload.secret !== 'string') {
    console.warn('[webhook] secret のない要求を拒否しました');
    return { ok: false, error: 'UNAUTHORIZED' };
  }
  var authed = cfg.webhookSecrets.some(function (s) { return safeEquals_(payload.secret, s); });
  if (!authed) {
    // 認証前の要求は状態ストアに書かない（第三者にログを埋められないように）
    console.warn('[webhook] UNAUTHORIZED: シークレット不一致');
    return { ok: false, error: 'UNAUTHORIZED' };
  }
  if (GYM_EVENT_NAMES.indexOf(payload.event) < 0) {
    logEvent_('WARN', 'webhook', '未知のイベント: ' + truncate_(payload.event, 50));
    return { ok: false, error: 'UNKNOWN_EVENT' };
  }

  var nowIso = now.toISOString();
  var receivedYmd = toJstYmd_(now);
  requireGymStartDate_(cfg);

  // 接続時刻（ショートカットが付ける）を優先。なければ受信時刻。
  var eventAt = now;
  if (payload.timestamp !== undefined && payload.timestamp !== null && payload.timestamp !== '') {
    eventAt = parseIsoTimestamp_(payload.timestamp);
    var bad = null;
    if (!eventAt) bad = 'INVALID_TIMESTAMP';
    else if (eventAt.getTime() - now.getTime() > cfg.gymMaxFutureSkewMinutes * 60000) bad = 'FUTURE_TIMESTAMP';
    if (bad) {
      // 日付を特定できない通知。受信日の 0 確定を止めて人の確認を待つ。
      if (!cfg.dryRun) recordGymEvent_(receivedYmd, { type: 'block', reason: bad, receivedAt: nowIso });
      logEvent_('ERROR', 'webhook', 'タイムスタンプ異常のため受信日の0確定を保留しました', {
        date: receivedYmd, code: bad, timestamp: truncate_(payload.timestamp, 40)
      });
      return { ok: false, error: bad, date: receivedYmd };
    }
  }
  var ymd = toJstYmd_(eventAt);
  if (ymd < addDaysYmd_(receivedYmd, -cfg.gymMaxEventAgeDays)) {
    logEvent_('ERROR', 'webhook', '古すぎる通知のため反映しません。必要なら手動で入力してください', { date: ymd });
    return { ok: false, error: 'EVENT_TOO_OLD', date: ymd };
  }
  if (ymd < cfg.gymStartDate) {
    logEvent_('INFO', 'webhook', '運用開始日より前の通知のため無視しました', { date: ymd });
    return { ok: true, date: ymd, action: 'ignored', reason: 'before_start_date' };
  }

  if (cfg.dryRun) return previewGymWebhook_(cfg, ymd);

  // まずロックなしで受信箱に記録（ロック待ちで失敗しても通知を失わない）
  recordGymEvent_(ymd, { type: 'seen', eventAt: eventAt.toISOString(), receivedAt: nowIso });

  try {
    return withScriptLock_(WEBHOOK_LOCK_TIMEOUT_MS, function () {
      mergeGymEvents_();
      var schema = notionResolveSchema_(cfg);
      var byDate = notionFetchDailyPages_(cfg, schema, ymd, ymd);
      var r = applyGymForDate_(cfg, schema, byDate, ymd, 'webhook', nowIso);
      var level = r.reason === 'manual_override' ? 'WARN' : 'INFO';
      logEvent_(level, 'webhook', 'Gym通知を処理しました', r);
      return { ok: true, date: ymd, action: r.action, reason: r.reason };
    });
  } catch (e) {
    if (errorCode_(e) === 'LOCK_TIMEOUT') {
      console.warn('[webhook] ロック待ちタイムアウト。通知は記録済みで翌朝の確定処理で反映されます');
      return { ok: true, date: ymd, action: 'queued', reason: 'busy' };
    }
    if (errorCode_(e) === 'NO_DAILY_PAGE' && ymd === receivedYmd) {
      // 当日の Daily は Notion の繰り返しテンプレートが深夜に作る。作られる前の通知は
      // 記録済みなので、朝の確定処理（当日分も対象）で 1 になる。
      logEvent_('INFO', 'webhook', '当日のDailyがまだないため受付済みにしました（朝の確定処理で反映）', { date: ymd });
      return { ok: true, date: ymd, action: 'queued', reason: 'daily_not_created_yet' };
    }
    logEvent_('ERROR', 'webhook', errorMessage_(e), { date: ymd, code: errorCode_(e) });
    return { ok: false, error: errorCode_(e), date: ymd };
  }
}

/**
 * DRY_RUN 中のWebhook：台帳・受信箱・Notionのどれも変えずに、本番なら何をするかだけ返す。
 * （初回確認の試し送信が、本番切替後に「通知あり」として残らないように）
 */
function previewGymWebhook_(cfg, ymd) {
  try {
    var schema = notionResolveSchema_(cfg);
    var byDate = notionFetchDailyPages_(cfg, schema, ymd, ymd);
    var page = pickSingleDaily_(byDate, ymd);
    var entry = ledgerGet_(ymd) || newLedgerEntry_();
    entry.gymSeen = true;
    var d = decideGymAction_(readNumberProp_(page, schema.gym), entry, 'webhook');
    logEvent_('INFO', 'webhook', 'DRY_RUN: Gym通知を確認しました（書き込みなし）', { date: ymd, action: d.action, reason: d.reason });
    return { ok: true, date: ymd, action: d.action === 'write' ? 'dry_run' : d.action, reason: d.reason };
  } catch (e) {
    logEvent_('ERROR', 'webhook', 'DRY_RUN: ' + errorMessage_(e), { date: ymd, code: errorCode_(e) });
    return { ok: false, error: errorCode_(e), date: ymd };
  }
}

function requireGymStartDate_(cfg) {
  requireConfig_(cfg, ['notionToken', 'gymStartDate']);
}

/**
 * 翌朝の確定処理。前日まで（既定3日分）を見て、
 *  - 通知を受けていれば 1（Webhook時の反映失敗の再試行）
 *  - 空欄で通知もエラーもなければ 0
 *  - 検知済みのエラーがある日・手動で直した日はそのまま
 * 当日は、通知を受けている場合だけ 1 を書く（0 は書かない）。
 * 深夜、当日の Daily が作られる前にジムへ行った分をその朝のうちに反映するため。
 * @return {{results:Object[], errors:Object[]}}
 */
function finalizeGym_(now, options) {
  options = options || {};
  var cfg = getConfig_();
  if (options.dryRun) cfg.dryRun = true;
  requireGymStartDate_(cfg);
  var nowIso = now.toISOString();
  var today = toJstYmd_(now);
  var from = addDaysYmd_(today, -cfg.gymFinalizeLookbackDays);
  var to = addDaysYmd_(today, -1);
  if (from < cfg.gymStartDate) from = cfg.gymStartDate;

  return withScriptLock_(JOB_LOCK_TIMEOUT_MS, function () {
    mergeGymEvents_();
    var results = [];
    var errors = [];
    var targets = from <= to ? ymdRange_(from, to).map(function (d) { return { ymd: d, mode: 'finalize' }; }) : [];
    var todayEntry = ledgerGet_(today);
    if (today >= cfg.gymStartDate && todayEntry && todayEntry.gymSeen) targets.push({ ymd: today, mode: 'today' });
    if (targets.length) {
      var schema = notionResolveSchema_(cfg);
      var byDate = notionFetchDailyPages_(cfg, schema, targets[0].ymd, targets[targets.length - 1].ymd);
      targets.forEach(function (t) {
        var ymd = t.ymd;
        try {
          var r = applyGymForDate_(cfg, schema, byDate, ymd, t.mode, nowIso);
          results.push(r);
          if (r.reason === 'blocked_by_error') {
            var entry = ledgerGet_(ymd);
            errors.push({ date: ymd, code: 'BLOCKED_BY_ERROR', message: '検知済みエラーのため空欄のままです: ' + (entry.blockZero && entry.blockZero.reason) });
          }
        } catch (e) {
          errors.push({ date: ymd, code: errorCode_(e), message: errorMessage_(e) });
        }
      });
    }
    if (!cfg.dryRun) ledgerPrune_(today, cfg.gymLedgerRetentionDays);
    results.forEach(function (r) {
      if (r.action !== 'none') logEvent_(r.reason === 'manual_override' ? 'WARN' : 'INFO', 'finalize', 'Gym確定', r);
    });
    errors.forEach(function (er) { logEvent_('ERROR', 'finalize', er.message, { date: er.date, code: er.code }); });
    return { results: results, errors: errors };
  });
}
