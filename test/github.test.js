'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createEnv, plain, jst } = require('./harness');

const NOW = jst('2026-12-06T06:10:00');

function setup(opts) {
  const env = createEnv(opts);
  // Daily: 11/20〜12/6
  for (let d = '2026-11-20'; d <= '2026-12-06'; d = env.ctx.addDaysYmd_(d, 1)) env.notion.addPage(d);
  // GitHub: 11/20〜12/6、値 = 日にち % 4（0 を含む）
  for (let d = '2026-11-20'; d <= '2026-12-06'; d = env.ctx.addDaysYmd_(d, 1)) env.github.days[d] = Number(d.slice(8)) % 4;
  return env;
}

test('GitHub: 直近14日（11/23〜12/6）をそのままの日付で反映、0 は 0 で保存', () => {
  const env = setup();
  const r = plain(env.ctx.syncGitHub_(NOW));
  assert.equal(r.errors.length, 0);
  for (let d = '2026-11-23'; d <= '2026-12-06'; d = env.ctx.addDaysYmd_(d, 1)) {
    assert.equal(env.notion.githubOf(d), Number(d.slice(8)) % 4, d);
  }
  assert.equal(env.notion.githubOf('2026-11-24'), 0);
  assert.equal(env.notion.githubOf('2026-11-22'), null, '14日より前は触らない');
  assert.equal(env.notion.patches().length, 14);
  // Gymは変更しない
  assert.ok(env.notion.pages.every((p) => p.gym === null));
});

test('GitHub: 再実行で値が同じなら書き込まない、変わった日だけ更新', () => {
  const env = setup();
  env.ctx.syncGitHub_(NOW);
  const before = env.notion.patches().length;
  env.ctx.syncGitHub_(NOW);
  assert.equal(env.notion.patches().length, before);
  env.github.days['2026-12-05'] = 9;
  env.ctx.syncGitHub_(NOW);
  assert.equal(env.notion.patches().length, before + 1);
  assert.equal(env.notion.githubOf('2026-12-05'), 9);
});

for (const mode of ['http500', 'graphqlError', 'nullUser', 'throw', 'badCount']) {
  test('GitHub: 取得失敗(' + mode + ')なら以前の値を壊さない', () => {
    const env = setup();
    env.notion.page('2026-12-05')[0].github = 7;
    env.github.mode = mode;
    assert.throws(() => env.ctx.syncGitHub_(NOW));
    assert.equal(env.notion.patches().length, 0);
    assert.equal(env.notion.githubOf('2026-12-05'), 7);
  });
}

test('GitHub: 応答に無い日付は更新しない（今日の分が未反映のケース）', () => {
  const env = setup();
  delete env.github.days['2026-12-06'];
  env.notion.page('2026-12-06')[0].github = 5;
  const r = plain(env.ctx.syncGitHub_(NOW));
  assert.equal(env.notion.githubOf('2026-12-06'), 5);
  assert.equal(r.results.find((x) => x.date === '2026-12-06').reason, 'not_in_github_calendar');
});

test('GitHub: Dailyが0件・複数件の日はエラーにして他の日は反映', () => {
  const env = setup();
  env.notion.pages = env.notion.pages.filter((p) => p.date !== '2026-12-01');
  env.notion.addPage('2026-12-02');
  const r = plain(env.ctx.syncGitHub_(NOW));
  const codes = Object.fromEntries(r.errors.map((e) => [e.date, e.code]));
  assert.deepEqual(codes, { '2026-12-01': 'NO_DAILY_PAGE', '2026-12-02': 'MULTIPLE_DAILY_PAGES' });
  assert.equal(env.notion.page('2026-12-01').length, 0, '新規作成しない');
  assert.ok(env.notion.page('2026-12-02').every((p) => p.github === null));
  assert.equal(env.notion.githubOf('2026-12-03'), 3);
  assert.throws(() => env.ctx.runGitHubSync(), /GitHub同期で 2 件/);
});

test('GitHub: GraphQLに送る期間とユーザー', () => {
  const env = setup();
  env.ctx.syncGitHub_(NOW);
  const v = env.github.calls[0].variables;
  assert.equal(v.login, 'beyosuke');
  assert.equal(v.from, '2026-11-21T00:00:00Z');
  assert.equal(v.to, NOW.toISOString());
});

test('GitHub: DRY_RUN（プレビュー）では書き込まない', () => {
  const env = setup();
  const r = plain(env.ctx.syncGitHub_(NOW, { dryRun: true }));
  assert.equal(env.notion.patches().length, 0);
  assert.equal(r.results.filter((x) => x.action === 'dry_run').length, 14);
});

test('GitHub: トークン未設定なら何もしない', () => {
  const env = setup({ scriptProps: { GITHUB_TOKEN: '' } });
  assert.throws(() => env.ctx.syncGitHub_(NOW), /GITHUB_TOKEN/);
  assert.equal(env.github.calls.length, 0);
});
