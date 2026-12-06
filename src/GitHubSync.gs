/**
 * GitHubSync.gs — 直近N日（既定14日）のコントリビューション数を Daily に反映する
 *
 * - GitHubのグラフ上の日付をそのまま Daily の Date に対応させる（タイムゾーン変換しない）
 * - 取得に失敗したら何も書かない（以前の値を壊さない）
 * - 0 は 0 として保存する
 * - 値が同じなら書き込まない（再実行しても結果は同じ）
 */
function syncGitHub_(now, options) {
  options = options || {};
  var cfg = getConfig_();
  if (options.dryRun) cfg.dryRun = true;
  requireConfig_(cfg, ['notionToken', 'githubToken']);

  var today = toJstYmd_(now);
  var from = addDaysYmd_(today, -(cfg.githubSyncDays - 1));

  // GitHub取得はロックの外で行い、ロックを持つ時間を短くする。
  // グラフの日付とJSTのずれを吸収するため2日広く取得し、対象日だけ使う。
  var gh = fetchGitHubContributions_(cfg, addDaysYmd_(from, -2) + 'T00:00:00Z', now.toISOString());

  var targets = ymdRange_(from, today);
  var missing = targets.filter(function (d) { return gh.days[d] === undefined; });

  return withScriptLock_(JOB_LOCK_TIMEOUT_MS, function () {
    var schema = notionResolveSchema_(cfg);
    var byDate = notionFetchDailyPages_(cfg, schema, from, today);
    var results = [];
    var errors = [];
    targets.forEach(function (ymd) {
      if (gh.days[ymd] === undefined) {
        results.push({ date: ymd, action: 'none', reason: 'not_in_github_calendar' });
        return;
      }
      var count = gh.days[ymd];
      try {
        var page = pickSingleDaily_(byDate, ymd);
        var current = readNumberProp_(page, schema.github);
        if (current === count) {
          results.push({ date: ymd, action: 'none', reason: 'unchanged', github: count, current: current });
          return;
        }
        if (!cfg.dryRun) notionUpdateNumber_(cfg, page.id, schema.github, count);
        results.push({ date: ymd, action: cfg.dryRun ? 'dry_run' : 'write', reason: 'updated', github: count, current: current });
      } catch (e) {
        errors.push({ date: ymd, code: errorCode_(e), message: errorMessage_(e), github: count });
      }
    });

    // 今日の分はグラフ側の日付がまだ来ていないことがあるので、欠けてもエラーにしない
    var unexpectedMissing = missing.filter(function (d) { return d !== today; });
    if (unexpectedMissing.length) {
      logEvent_('WARN', 'github', 'GitHubの応答に含まれない日付がありました（未更新）', { dates: unexpectedMissing });
    }
    var written = results.filter(function (r) { return r.action === 'write'; });
    logEvent_('INFO', 'github', 'GitHub同期 ' + written.length + '件更新', {
      updated: written.map(function (r) { return r.date + '=' + r.github; }),
      restrictedCount: gh.restrictedCount
    });
    errors.forEach(function (er) { logEvent_('ERROR', 'github', er.message, { date: er.date, code: er.code }); });
    return { results: results, errors: errors, github: gh };
  });
}
