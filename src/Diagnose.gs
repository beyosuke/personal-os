function diagnoseGitHub() {
  var cfg = getConfig_();
  requireConfig_(cfg, ['githubToken']);
  var now = new Date();
  var from = addDaysYmd_(toJstYmd_(now), -364) + 'T00:00:00Z';
  var gh = fetchGitHubContributions_(cfg, from, now.toISOString());
  var dates = Object.keys(gh.days).sort();
  var nonzero = dates.filter(function (d) { return gh.days[d] > 0; });
  var total = dates.reduce(function (s, d) { return s + gh.days[d]; }, 0);
  console.log([
    'user=' + gh.login + ' tokenの持ち主=' + gh.viewerLogin,
    '期間 ' + dates[0] + '〜' + dates[dates.length - 1] + '（' + dates.length + '日）',
    '合計=' + total + ' 件数のある日=' + nonzero.length + ' 非公開分(restricted)=' + gh.restrictedCount,
    '件数のある直近20日: ' + nonzero.slice(-20).map(function (d) { return d + '=' + gh.days[d]; }).join(', ')
  ].join('\n'));
}