/**
 * GitHub.gs — GitHub GraphQL API から草グラフ（contributionCalendar）の日別件数を取得する
 */

var GITHUB_GRAPHQL_URL = 'https://api.github.com/graphql';

var GITHUB_CONTRIB_QUERY = [
  'query($login: String!, $from: DateTime!, $to: DateTime!) {',
  '  viewer { login }',
  '  user(login: $login) {',
  '    login',
  '    contributionsCollection(from: $from, to: $to) {',
  '      hasAnyRestrictedContributions',
  '      restrictedContributionsCount',
  '      contributionCalendar {',
  '        totalContributions',
  '        weeks { contributionDays { date contributionCount } }',
  '      }',
  '    }',
  '  }',
  '}'
].join('\n');

/**
 * 日別コントリビューション数を取得する。少しでもおかしな応答なら例外を投げ、
 * 呼び出し側は何も書き込まない（以前の値を壊さないため）。
 * @return {{login:string, viewerLogin:string, days:Object<string,number>, restrictedCount:number, hasRestricted:boolean}}
 */
function fetchGitHubContributions_(cfg, fromIso, toIso) {
  var res;
  try {
    res = UrlFetchApp.fetch(GITHUB_GRAPHQL_URL, {
      method: 'post',
      muteHttpExceptions: true,
      contentType: 'application/json',
      headers: {
        Authorization: 'bearer ' + cfg.githubToken,
        'User-Agent': 'personal-os-habits-gas'
      },
      payload: JSON.stringify({
        query: GITHUB_CONTRIB_QUERY,
        variables: { login: cfg.githubLogin, from: fromIso, to: toIso }
      })
    });
  } catch (e) {
    throw appError_('GITHUB_NETWORK_ERROR', 'GitHubへの通信に失敗: ' + errorMessage_(e));
  }
  var status = res.getResponseCode();
  var text = res.getContentText();
  if (status !== 200) {
    throw appError_('GITHUB_HTTP_ERROR', 'GitHub API が ' + status + ' を返しました: ' + truncate_(text, 200), { status: status });
  }
  var json;
  try {
    json = JSON.parse(text);
  } catch (e3) {
    throw appError_('GITHUB_BAD_RESPONSE', 'GitHub API の応答がJSONではありません');
  }
  if (json.errors && json.errors.length) {
    throw appError_('GITHUB_GRAPHQL_ERROR', 'GitHub GraphQL エラー: ' + truncate_(json.errors.map(function (x) { return x.message; }).join(' / '), 200));
  }
  var user = json.data && json.data.user;
  if (!user) throw appError_('GITHUB_USER_NOT_FOUND', 'GitHubユーザー ' + cfg.githubLogin + ' が見つかりません');
  if (String(user.login).toLowerCase() !== String(cfg.githubLogin).toLowerCase()) {
    throw appError_('GITHUB_BAD_RESPONSE', '想定外のユーザーの応答です: ' + user.login);
  }
  var coll = user.contributionsCollection;
  var weeks = coll && coll.contributionCalendar && coll.contributionCalendar.weeks;
  if (!Array.isArray(weeks)) throw appError_('GITHUB_BAD_RESPONSE', 'contributionCalendar がありません');

  var days = {};
  weeks.forEach(function (w) {
    (w.contributionDays || []).forEach(function (d) {
      var n = d.contributionCount;
      if (!isValidYmd_(d.date) || typeof n !== 'number' || n < 0 || Math.floor(n) !== n) {
        throw appError_('GITHUB_BAD_RESPONSE', '不正な日別データ: ' + JSON.stringify(d));
      }
      days[d.date] = n;
    });
  });
  return {
    login: user.login,
    viewerLogin: json.data.viewer ? json.data.viewer.login : null,
    days: days,
    restrictedCount: coll.restrictedContributionsCount || 0,
    hasRestricted: !!coll.hasAnyRestrictedContributions
  };
}
